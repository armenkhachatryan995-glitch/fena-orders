import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { StockService } from '../catalog/stock.service';
import { ENV, type Env } from '../config/config.module';
import { DomainError } from '../common/domain-error';
import { replayOrRethrow } from '../common/idempotency';
import { OutboxService } from '../outbox/outbox.service';
import type { DbClient } from '../prisma/db-client';
import { PrismaService } from '../prisma/prisma.service';
import { WRITE_TRANSACTION_OPTIONS } from '../prisma/write-transaction';
import type { OrderDto } from './dto/order-response';
import { OrderDraftService } from './order-draft.service';
import {
  type NormalizedOrderInput,
  type OrderInput,
  hashOrderInput,
  normalizeOrderInput,
} from './order-input';
import { OrderQueryService } from './order-query.service';

export interface CreateOrderResult {
  order: OrderDto;
  /** False when the idempotency key was seen before and the stored order is returned. */
  created: boolean;
}

@Injectable()
export class CreateOrderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly drafts: OrderDraftService,
    private readonly stock: StockService,
    private readonly outbox: OutboxService,
    private readonly orders: OrderQueryService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /**
   * Creates the order, reserves stock and the coupon and records the
   * `order.created` event, all in one transaction. Repeating a request with
   * the same idempotency key returns the order created the first time.
   */
  async create(input: OrderInput, idempotencyKey: string): Promise<CreateOrderResult> {
    const normalized = normalizeOrderInput(input);
    const requestHash = hashOrderInput(normalized);

    const existingId = await this.findReplay(idempotencyKey, requestHash);
    if (existingId) return { order: await this.orders.getDetail(existingId), created: false };

    let orderId: string;
    try {
      orderId = await this.prisma.$transaction(
        (tx) => this.createInTransaction(tx, normalized, idempotencyKey, requestHash),
        WRITE_TRANSACTION_OPTIONS,
      );
    } catch (error) {
      const winnerId = await replayOrRethrow(error, () =>
        this.findReplay(idempotencyKey, requestHash),
      );
      return { order: await this.orders.getDetail(winnerId), created: false };
    }
    return { order: await this.orders.getDetail(orderId), created: true };
  }

  /**
   * The id of the order already stored under this key, or null when the key is
   * new. 409 IDEMPOTENCY_KEY_REUSED when the key belongs to a different request.
   */
  private async findReplay(idempotencyKey: string, requestHash: string): Promise<string | null> {
    const existing = await this.prisma.order.findUnique({
      where: { idempotencyKey },
      select: { id: true, requestHash: true },
    });
    if (!existing) return null;
    if (existing.requestHash !== requestHash) {
      throw new DomainError(
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was already used for a different request',
        HttpStatus.CONFLICT,
      );
    }
    return existing.id;
  }

  private async createInTransaction(
    tx: DbClient,
    input: NormalizedOrderInput,
    idempotencyKey: string,
    requestHash: string,
  ): Promise<string> {
    // 1. One clock: the payment deadline is set on the database clock, the
    //    same clock that later decides between paying and expiring.
    const [{ expiresAt }] = await tx.$queryRaw<[{ expiresAt: Date }]>`
      SELECT now() + ${this.env.ORDER_EXPIRY_SECONDS}::int * interval '1 second' AS "expiresAt"`;

    // 2. Validate and price inside the transaction.
    const draft = await this.drafts.buildNormalized(input, tx);

    // The customer agreed to the total of the quote on screen. If a price or
    // coupon changed since, charging another amount without asking would be
    // wrong: refuse before anything is written.
    if (input.expectedTotalMinor !== null && input.expectedTotalMinor !== draft.totalMinor) {
      throw new DomainError(
        'PRICE_CHANGED',
        'The total of this order has changed since it was shown; check the new total',
        HttpStatus.CONFLICT,
        { expectedTotalMinor: input.expectedTotalMinor, totalMinor: draft.totalMinor },
      );
    }

    // 3. Reserve stock; throws and rolls everything back when a line is short.
    await this.stock.reserve(tx, draft.lines);

    // 4. The order with its lines: a snapshot of prices, VAT rate and coupon.
    const order = await tx.order.create({
      data: {
        customerId: draft.customer.id,
        currency: draft.currency,
        deliveryCountry: draft.deliveryCountry,
        vatRateBps: draft.vatRateBps,
        couponCode: draft.coupon?.code ?? null,
        couponPercentage: draft.coupon?.discountPercentage ?? null,
        couponCategory: draft.coupon?.category ?? null,
        subtotalMinor: draft.subtotalMinor,
        discountMinor: draft.discountMinor,
        vatMinor: draft.vatMinor,
        totalMinor: draft.totalMinor,
        expiresAt,
        idempotencyKey,
        requestHash,
        lines: {
          create: draft.lines.map((line, position) => ({
            position,
            productId: line.productId,
            productName: line.productName,
            category: line.category,
            unitPriceMinor: line.unitPriceMinor,
            quantity: line.quantity,
            subtotalMinor: line.subtotalMinor,
            discountMinor: line.discountMinor,
            netMinor: line.netMinor,
            vatMinor: line.vatMinor,
            totalMinor: line.totalMinor,
          })),
        },
      },
      select: { id: true },
    });

    // 5. Reserve the coupon. The draft saw it free, but another order of the
    //    same customer may have taken it since; the WHERE clause lets one win.
    if (draft.coupon) {
      const { count } = await tx.discountCoupon.updateMany({
        where: { id: draft.coupon.id, expired: false, usedAt: null, reservedByOrderId: null },
        data: { reservedByOrderId: order.id },
      });
      if (count === 0) {
        throw new DomainError(
          'COUPON_ALREADY_USED',
          `Coupon ${draft.coupon.code} is no longer available`,
          HttpStatus.CONFLICT,
          { couponCode: draft.coupon.code },
        );
      }
    }

    // 6. Same transaction: the expiry job of a committed order cannot be lost.
    await this.outbox.add(tx, 'order.created', {
      orderId: order.id,
      expiresAt: expiresAt.toISOString(),
    });
    return order.id;
  }
}

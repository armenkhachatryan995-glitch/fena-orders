import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { byProductId } from '../catalog/stock-lock-order';
import { ENV, type Env } from '../config/config.module';
import { DomainError } from '../common/domain-error';
import { OutboxService } from '../outbox/outbox.service';
import type { DbClient } from '../prisma/db-client';
import { PrismaService } from '../prisma/prisma.service';
import type { OrderDto } from './dto/order-response';
import { type OrderDraft, OrderDraftService, outOfStock } from './order-draft.service';
import {
  type NormalizedOrderInput,
  type OrderInput,
  hashOrderInput,
  normalizeOrderInput,
} from './order-input';
import { OrderQueryService } from './order-query.service';

/** Limits for the create transaction: wait for a connection, then run. */
const TRANSACTION_MAX_WAIT_MS = 5_000;
const TRANSACTION_TIMEOUT_MS = 10_000;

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
        { maxWait: TRANSACTION_MAX_WAIT_MS, timeout: TRANSACTION_TIMEOUT_MS },
      );
    } catch (error) {
      // Another request with the same key may have committed after the lookup
      // above. This one then fails on the unique key (Prisma P2002), or earlier
      // on stock or the coupon that the winner has just taken. Whatever the
      // failure, a stored order for this key decides the answer.
      const winnerId = await this.findReplay(idempotencyKey, requestHash);
      if (!winnerId) throw error;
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
    // 1. Validate and price inside the transaction.
    const draft = await this.drafts.buildNormalized(input, tx);

    // 2. Reserve stock.
    await this.reserveStock(tx, draft);

    // 3. The order with its lines: a snapshot of prices, VAT rate and coupon.
    const expiresAt = new Date(Date.now() + this.env.ORDER_EXPIRY_SECONDS * 1000);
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

    // 4. Reserve the coupon. The draft saw it free, but another order of the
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

    // 5. Same transaction: the expiry job of a committed order cannot be lost.
    await this.outbox.add(tx, 'order.created', {
      orderId: order.id,
      expiresAt: expiresAt.toISOString(),
    });
    return order.id;
  }

  /**
   * Takes stock line by line. Each UPDATE checks and decrements in one
   * statement, under the row lock it takes, so two orders can never both get
   * the last unit: the WHERE clause is the oversell guard. Lines are processed
   * in product id order, so concurrent orders lock rows in the same order and
   * cannot deadlock. Throwing rolls back the stock already taken.
   */
  private async reserveStock(tx: DbClient, draft: OrderDraft): Promise<void> {
    for (const line of [...draft.lines].sort(byProductId)) {
      const updated = await tx.$executeRaw`
        UPDATE "Product" SET "inStock" = "inStock" - ${line.quantity}
        WHERE "id" = ${line.productId}
          AND ("allowSellingWhenOutOfStock" = true OR "inStock" >= ${line.quantity})`;
      if (updated === 0) {
        const product = await tx.product.findUnique({
          where: { id: line.productId },
          select: { inStock: true },
        });
        throw outOfStock([{ ...line, requested: line.quantity, available: product?.inStock ?? 0 }]);
      }
    }
  }
}

/**
 * The API contract as the browser sees it. These mirror the DTO classes in
 * apps/api (which cannot be imported: they carry NestJS decorators). Enums and
 * error codes come from @fena/shared so both sides share one definition.
 * Dates arrive as ISO strings. All `*Minor` amounts are integer minor units.
 */
import type {
  Category,
  Country,
  CouponUnusableReason,
  Currency,
  OrderStatus,
  PaymentStatus,
  ProductNotOrderableReason,
} from '@fena/shared';

export type { CouponUnusableReason, ProductNotOrderableReason };

export interface Coupon {
  code: string;
  discountPercentage: number;
  /** null = the coupon discounts every product. */
  category: Category;
  usable: boolean;
  reason: CouponUnusableReason | null;
}

export interface Customer {
  name: string;
  email: string;
  deliveryCountry: Country;
  orderCurrency: Currency;
  vatRateBps: number;
  coupons: Coupon[];
}

export interface Product {
  id: string;
  name: string;
  shortDescription: string;
  category: Category;
  /** null when the product is not sold in the customer's currency. */
  priceMinor: number | null;
  inStock: number;
  /** Out of stock but still sold (ships later). */
  backorder: boolean;
  /** Sold beyond its stock, with or without stock now. When false, `inStock` limits the quantity. */
  backorderAllowed: boolean;
  orderable: boolean;
  reason: ProductNotOrderableReason | null;
}

export interface ProductList {
  currency: Currency;
  products: Product[];
}

export interface BasketItem {
  productId: string;
  quantity: number;
}

/** Body of both `POST /orders/quote` and `POST /orders`. */
export interface OrderRequest {
  email: string;
  items: BasketItem[];
  couponCode: string | null;
}

/** An order request with the total of the quote the customer saw (409 PRICE_CHANGED otherwise). */
export interface PlaceOrderRequest extends OrderRequest {
  expectedTotalMinor: number;
}

export interface AppliedCoupon {
  code: string;
  discountPercentage: number;
  category: Category;
}

export interface PricedLine {
  productId: string;
  productName: string;
  category: Category;
  unitPriceMinor: number;
  quantity: number;
  subtotalMinor: number;
  discountMinor: number;
  netMinor: number;
  vatMinor: number;
  totalMinor: number;
}

/** The amounts shared by a quote and an order. Calculated by the server only. */
export interface PriceSummary {
  currency: Currency;
  vatRateBps: number;
  coupon: AppliedCoupon | null;
  subtotalMinor: number;
  discountMinor: number;
  vatMinor: number;
  totalMinor: number;
}

export interface Quote extends PriceSummary {
  deliveryCountry: Country;
  lines: PricedLine[];
}

export interface PaymentAttempt {
  id: string;
  outcome: 'succeeded' | 'failed';
  failureReason: string | null;
  createdAt: string;
}

export interface OrderRefund {
  status: 'pending' | 'completed';
  amountMinor: number;
  requestedAt: string;
  completedAt: string | null;
}

export interface OrderEmail {
  type: string;
  status: 'pending' | 'sent' | 'failed';
  attempts: number;
  sentAt: string | null;
}

export type OrderAction = 'pay' | 'refund';

export interface Order extends Quote {
  id: string;
  createdAt: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  /** Name only: the API never returns the customer's email with an order. */
  customer: { name: string };
  expiresAt: string;
  /** Seconds left to pay on the SERVER clock at the time of the response. */
  secondsUntilExpiry: number;
  paidAt: string | null;
  /** Newest first. */
  paymentAttempts: PaymentAttempt[];
  refund: OrderRefund | null;
  emails: OrderEmail[];
  /** The only source for which buttons to show. */
  availableActions: OrderAction[];
}

export interface OrderSummary {
  id: string;
  createdAt: string;
  totalMinor: number;
  currency: Currency;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  /** Still `pending` but past its deadline on the server clock: expiry is about to run. */
  paymentDeadlinePassed: boolean;
  /** Units in the order (sum of the quantities). */
  itemCount: number;
  /** Lines (distinct products) in the order. */
  lineCount: number;
}

export interface OrderList {
  data: OrderSummary[];
  meta: { page: number; pageSize: number; total: number };
}

export type PaymentRequestOutcome = 'succeed' | 'fail';

export interface PaymentResult {
  order: Order;
  attempt: PaymentAttempt;
}

// --- System demo tools (exist only when the API runs with ENABLE_SYSTEM_TOOLS=true) ---

export interface OutboxEvent {
  id: string;
  type: string;
  payload: unknown;
  createdAt: string;
  publishedAt: string | null;
  attempts: number;
  /** Set on a dead letter: a row the relay gave up on. */
  failedAt: string | null;
  lastError: string | null;
}

export type JobState = 'waiting' | 'delayed' | 'active' | 'completed' | 'failed';

export interface Job {
  id: string;
  name: string;
  state: JobState;
  data: unknown;
  attemptsMade: number;
  maxAttempts: number;
  failedReason: string | null;
  createdAt: string;
  processedAt: string | null;
  finishedAt: string | null;
}

export interface QueueOverview {
  name: string;
  counts: Record<JobState, number>;
  jobs: Job[];
}

export interface SystemEmail {
  orderId: string;
  type: string;
  status: 'pending' | 'sent' | 'failed';
  attempts: number;
  lastError: string | null;
  sentAt: string | null;
  /** Creation, latest send attempt or latest automatic retry by the email sweep. */
  lastActivityAt: string;
  recipient: string;
}

export interface SystemOverview {
  emailFailureMode: boolean;
  /** Where the browser opens the fake inbox; only the deployment knows the port. */
  mailInboxUrl: string;
  outbox: { unpublished: number; deadLettered: number; events: OutboxEvent[] };
  /** `redis: 'unavailable'` means Redis did not answer; `queues` is then empty. */
  queues: { redis: 'ok' | 'unavailable'; queues: QueueOverview[] };
  emails: SystemEmail[];
}

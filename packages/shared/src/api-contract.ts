/**
 * The HTTP contract: one definition for both sides. The API's DTO classes
 * `implement` these interfaces (the classes carry the Swagger and validation
 * decorators, which the browser cannot load), so a DTO that drifts from the
 * contract fails to compile. The web app reads responses as `Json<...>` of
 * these types, because JSON turns every `Date` into its ISO string.
 * All `*Minor` amounts are integer minor units.
 */
import type {
  Category,
  Country,
  CouponUnusableReason,
  Currency,
  OrderStatus,
  PaymentStatus,
  ProductNotOrderableReason,
} from './index';

/** A value as it arrives after `JSON.stringify` and `JSON.parse`: every Date is an ISO string. */
export type Json<T> = T extends Date
  ? string
  : T extends readonly (infer Item)[]
    ? Json<Item>[]
    : T extends object
      ? { [Key in keyof T]: Json<T[Key]> }
      : T;

/**
 * Body of every error response. `code` is an ErrorCode, except for an HTTP
 * error Nest raises by itself, whose code is the status name (for example
 * METHOD_NOT_ALLOWED): hence `string`.
 */
export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}

// --- Customers and products ---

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

// --- Quotes and orders ---

export interface BasketItem {
  productId: string;
  quantity: number;
}

/** Body of both `POST /orders/quote` and `POST /orders`. */
export interface OrderRequest {
  email: string;
  items: BasketItem[];
  couponCode?: string | null;
}

/** Body of `POST /orders`: with the quote's total, the order is refused with 409 PRICE_CHANGED if it would cost something else. */
export interface PlaceOrderRequest extends OrderRequest {
  expectedTotalMinor?: number | null;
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
  createdAt: Date;
}

export interface OrderRefund {
  status: 'pending' | 'completed';
  amountMinor: number;
  requestedAt: Date;
  completedAt: Date | null;
}

export type EmailStatus = 'pending' | 'sent' | 'failed';

/** The raw send error is not part of it: a mail server error can name internal hosts. */
export interface OrderEmail {
  type: string;
  status: EmailStatus;
  attempts: number;
  sentAt: Date | null;
}

export const ORDER_ACTIONS = ['pay', 'refund'] as const;
export type OrderAction = (typeof ORDER_ACTIONS)[number];

/** Name only: an order, which anyone holding its id can read, never reveals the email. */
export interface OrderCustomer {
  name: string;
}

export interface Order extends Quote {
  id: string;
  createdAt: Date;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  customer: OrderCustomer;
  expiresAt: Date;
  /** Seconds left to pay on the SERVER clock at the time of the response. */
  secondsUntilExpiry: number;
  paidAt: Date | null;
  /** Newest first. */
  paymentAttempts: PaymentAttempt[];
  refund: OrderRefund | null;
  emails: OrderEmail[];
  /** The only source for which buttons to show. */
  availableActions: OrderAction[];
}

export interface OrderSummary {
  id: string;
  createdAt: Date;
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

export interface PageMeta {
  page: number;
  pageSize: number;
  total: number;
}

export interface OrderList {
  data: OrderSummary[];
  meta: PageMeta;
}

// --- Payments ---

export const PAYMENT_REQUEST_OUTCOMES = ['succeed', 'fail'] as const;
export type PaymentRequestOutcome = (typeof PAYMENT_REQUEST_OUTCOMES)[number];

/** Body of `POST /orders/:id/payments`. */
export interface PaymentRequest {
  outcome: PaymentRequestOutcome;
}

export interface PaymentResult {
  order: Order;
  attempt: PaymentAttempt;
}

// --- System demo tools (exist only when the API runs with ENABLE_SYSTEM_TOOLS=true) ---

/** Body of `PUT /system/email-failure`, and its answer. */
export interface EmailFailureSetting {
  enabled: boolean;
}

export interface EmailRetry {
  orderId: string;
  status: 'pending';
}

export interface OutboxEvent {
  id: string;
  type: string;
  payload: unknown;
  createdAt: Date;
  publishedAt: Date | null;
  attempts: number;
  /** Set on a dead letter: a row the relay gave up on. */
  failedAt: Date | null;
  lastError: string | null;
}

export const JOB_STATES = ['waiting', 'delayed', 'active', 'completed', 'failed'] as const;
export type JobState = (typeof JOB_STATES)[number];

export interface Job {
  id: string;
  name: string;
  state: JobState;
  data: unknown;
  attemptsMade: number;
  maxAttempts: number;
  failedReason: string | null;
  createdAt: Date;
  processedAt: Date | null;
  finishedAt: Date | null;
}

export interface QueueOverview {
  name: string;
  counts: Record<JobState, number>;
  jobs: Job[];
}

export interface SystemEmail {
  orderId: string;
  type: string;
  status: EmailStatus;
  attempts: number;
  lastError: string | null;
  sentAt: Date | null;
  /** Creation, latest send attempt or latest automatic retry by the email sweep. */
  lastActivityAt: Date;
  recipient: string;
}

export interface OutboxOverview {
  unpublished: number;
  deadLettered: number;
  events: OutboxEvent[];
}

/** `redis: 'unavailable'` means Redis did not answer; `queues` is then empty. */
export interface QueuesOverview {
  redis: 'ok' | 'unavailable';
  queues: QueueOverview[];
}

export interface SystemOverview {
  emailFailureMode: boolean;
  /** Where the browser opens the fake inbox; only the deployment knows the port. */
  mailInboxUrl: string;
  outbox: OutboxOverview;
  queues: QueuesOverview;
  emails: SystemEmail[];
}

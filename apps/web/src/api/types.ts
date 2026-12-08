/**
 * The API contract as the browser sees it: the shared definitions from
 * @fena/shared (which the API's DTOs implement), read through `Json<...>`
 * because JSON turns every Date into its ISO string.
 */
import type * as Contract from '@fena/shared';
import type { Json } from '@fena/shared';

export type {
  BasketItem,
  CouponUnusableReason,
  JobState,
  OrderAction,
  PaymentRequestOutcome,
  ProductNotOrderableReason,
} from '@fena/shared';

/** The web app always sends every field: `couponCode: null` for none, and the price check. */
export type OrderRequest = Required<Contract.OrderRequest>;
export type PlaceOrderRequest = Required<Contract.PlaceOrderRequest>;

export type Coupon = Json<Contract.Coupon>;
export type Customer = Json<Contract.Customer>;
export type Product = Json<Contract.Product>;
export type ProductList = Json<Contract.ProductList>;
export type PricedLine = Json<Contract.PricedLine>;
export type PriceSummary = Json<Contract.PriceSummary>;
export type Quote = Json<Contract.Quote>;
export type PaymentAttempt = Json<Contract.PaymentAttempt>;
export type Order = Json<Contract.Order>;
export type OrderSummary = Json<Contract.OrderSummary>;
export type OrderList = Json<Contract.OrderList>;
export type PaymentResult = Json<Contract.PaymentResult>;
export type EmailFailureSetting = Json<Contract.EmailFailureSetting>;
export type EmailRetry = Json<Contract.EmailRetry>;
export type OutboxEvent = Json<Contract.OutboxEvent>;
export type Job = Json<Contract.Job>;
export type QueueOverview = Json<Contract.QueueOverview>;
export type SystemEmail = Json<Contract.SystemEmail>;
export type SystemOverview = Json<Contract.SystemOverview>;

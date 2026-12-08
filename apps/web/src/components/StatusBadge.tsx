import type { OrderStatus, PaymentStatus } from '@fena/shared';
import { ORDER_STATUS, PAYMENT_STATUS, type Tone } from '../lib/labels';

/** A status as words in a coloured pill. The words carry the meaning; colour only helps. */
export function Badge({ text, tone }: { text: string; tone: Tone }) {
  return <span className={`badge badge-${tone}`}>{text}</span>;
}

export function OrderStatusBadge({ status }: { status: OrderStatus }) {
  return <Badge {...ORDER_STATUS[status]} />;
}

export function PaymentStatusBadge({ status }: { status: PaymentStatus }) {
  return <Badge {...PAYMENT_STATUS[status]} />;
}

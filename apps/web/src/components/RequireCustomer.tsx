import type { ReactNode } from 'react';
import { useCustomer } from '../api/hooks';
import type { Customer } from '../api/types';
import { useSession } from '../lib/session';
import { EmailGate } from './EmailGate';
import { ErrorBlock } from './ErrorBlock';

interface Props {
  children: (customer: Customer) => ReactNode;
}

/** Shows the email gate until a customer is known, then renders the page for them. */
export function RequireCustomer({ children }: Props) {
  const { email } = useSession();
  if (!email) return <EmailGate />;
  // The key gives each customer a fresh page: no state of the previous one survives.
  return (
    <LoadedCustomer key={email} email={email}>
      {children}
    </LoadedCustomer>
  );
}

function LoadedCustomer({ email, children }: Props & { email: string }) {
  const customer = useCustomer(email);

  if (customer.isPending) return <p className="loading">Loading your details…</p>;
  if (customer.isError) {
    return <ErrorBlock error={customer.error} onRetry={() => void customer.refetch()} />;
  }
  return <>{children(customer.data)}</>;
}

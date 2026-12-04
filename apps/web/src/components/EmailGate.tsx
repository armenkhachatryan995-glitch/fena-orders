import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { api, errorMessage, hasCode } from '../api/client';
import { queryKeys } from '../api/hooks';
import { useSession } from '../lib/session';

/**
 * The "who are you" step. There is no password in this assessment: the email
 * identifies the customer. It is checked against the API before it is stored,
 * so an unknown email never gets past this screen.
 */
export function EmailGate() {
  const { signIn } = useSession();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const inputId = useId();
  const errorId = useId();

  const lookup = useMutation({
    mutationFn: (value: string) => api.lookupCustomer(value),
    onSuccess: (customer) => {
      // The API answers with the normalised email (trimmed, lower case): store
      // that one, so the basket and query keys do not depend on how it was typed.
      queryClient.setQueryData(queryKeys.customer(customer.email), customer);
      signIn(customer.email);
    },
  });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (email.trim() === '' || lookup.isPending) return;
    lookup.mutate(email.trim());
  };

  const message = hasCode(lookup.error, 'VALIDATION_FAILED')
    ? 'Enter a valid email address.'
    : errorMessage(lookup.error);

  return (
    <div className="gate">
      <form className="card stack" onSubmit={onSubmit} noValidate>
        <div>
          <h1>Welcome</h1>
          <p className="muted">Enter your email to see prices in your currency.</p>
        </div>
        <div className="field">
          <label htmlFor={inputId}>Email</label>
          <input
            id={inputId}
            className="input"
            type="email"
            name="email"
            autoComplete="email"
            inputMode="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            aria-invalid={lookup.isError}
            aria-describedby={lookup.isError ? errorId : undefined}
          />
          {lookup.isError && (
            <p id={errorId} className="inline-error" role="alert">
              {message}
            </p>
          )}
        </div>
        <button type="submit" className="button button-primary" disabled={lookup.isPending}>
          {lookup.isPending ? 'Checking…' : 'Continue'}
        </button>
        <p className="muted small">
          Demo customers: alice@example.test (UK, pounds), brian@example.test (Ireland, euros),
          chloe@example.test (UK, euros).
        </p>
      </form>
    </div>
  );
}

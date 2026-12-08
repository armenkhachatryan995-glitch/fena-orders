import { errorMessage } from '../api/client';

interface Props {
  error: unknown;
  /** Shown as a "Try again" button when given. */
  onRetry?: () => void;
  title?: string;
}

/** The per-page error state: what went wrong, in the API's words, and a way out. */
export function ErrorBlock({ error, onRetry, title = 'That did not work' }: Props) {
  return (
    <div className="notice notice-danger" role="alert">
      <p className="notice-title">{title}</p>
      <p>{errorMessage(error)}</p>
      {onRetry && (
        <button type="button" className="button button-secondary" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

/** Inline variant, placed next to the control that caused the error. */
export function InlineError({ error }: { error: unknown }) {
  return (
    <p className="inline-error" role="alert">
      {errorMessage(error)}
    </p>
  );
}

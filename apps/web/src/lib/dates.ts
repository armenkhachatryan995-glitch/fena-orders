const dateTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const timeOnly = new Intl.DateTimeFormat('en-GB', { timeStyle: 'medium' });

/** An ISO timestamp from the API as `4 Dec 2026, 14:05`. */
export function formatDateTime(iso: string): string {
  return dateTime.format(new Date(iso));
}

/** An ISO timestamp from the API as `14:05:09` (for the system page). */
export function formatTime(iso: string): string {
  return timeOnly.format(new Date(iso));
}

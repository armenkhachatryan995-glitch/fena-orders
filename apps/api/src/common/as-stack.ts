/** What to log for a caught error: its stack when it has one. */
export function asStack(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}

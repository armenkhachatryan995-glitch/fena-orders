/**
 * Runs a task on a fixed interval, for the background loops of the worker
 * (outbox relay, expiry sweep).
 *
 * - Runs never overlap: a tick that arrives while the previous run is still
 *   going is skipped, so a slow run cannot pile up behind itself.
 * - A failed run is reported and the loop carries on.
 * - `stop()` ends the loop and resolves only when the run in flight has
 *   finished, so a shutdown never cuts a run in half.
 */
export class PollingLoop {
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<void> | undefined;

  constructor(
    private readonly task: () => Promise<unknown>,
    private readonly intervalMs: number,
    private readonly onError: (error: unknown) => void,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.run(), this.intervalMs);
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.inFlight;
  }

  private run(): void {
    if (this.inFlight) return;
    this.inFlight = Promise.resolve()
      .then(() => this.task())
      .then(() => undefined, this.onError)
      .finally(() => {
        this.inFlight = undefined;
      });
  }
}

/**
 * Runs a task on a fixed interval, for the background loops of the worker
 * (outbox relay, expiry sweep, refund sweep, email sweep).
 *
 * - Runs never overlap: a tick that arrives while the previous run is still
 *   going is skipped, so a slow run cannot pile up behind itself.
 * - A failed run is reported and the loop carries on.
 * - `stop()` ends the loop and resolves only when the run in flight has
 *   finished, so a shutdown never cuts a run in half.
 * - A run that works through a backlog in batches should check `stopping`
 *   between batches and return, so that `stop()` waits for one batch and not
 *   for the whole backlog.
 */
export class PollingLoop {
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<void> | undefined;
  private stopRequested = false;

  constructor(
    private readonly task: () => Promise<unknown>,
    private readonly intervalMs: number,
    private readonly onError: (error: unknown) => void,
  ) {}

  /** True from the moment `stop()` is called (until the loop is started again). */
  get stopping(): boolean {
    return this.stopRequested;
  }

  start(): void {
    if (this.timer) return;
    this.stopRequested = false;
    this.timer = setInterval(() => this.run(), this.intervalMs);
  }

  async stop(): Promise<void> {
    this.stopRequested = true;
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

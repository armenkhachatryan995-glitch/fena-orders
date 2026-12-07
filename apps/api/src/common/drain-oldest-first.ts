/**
 * Most rows one poll steps over after they failed. Past it the poll ends:
 * that many failing rows mean something is broken, not one bad row.
 */
const MAX_SKIPPED_PER_POLL = 1_000;

/** What a sweep that works through rows oldest first (expiry, refund) supplies. */
export interface OldestFirstSweep {
  /** Ids of the next batch, oldest first, leaving out `skipped`. Claims nothing. */
  select(batchSize: number, skipped: string[]): Promise<string[]>;
  /** Handles one row; true when this call did the work, false when someone else had. */
  handle(id: string): Promise<boolean>;
  /** Reports a row that failed. */
  onError(id: string, error: unknown): void;
}

/**
 * One batch: selects it and handles row after row. A row that fails is
 * reported and added to `skipped`; one bad row must not hold up the others,
 * and the next poll tries it again.
 */
export async function sweepBatch(
  sweep: OldestFirstSweep,
  batchSize: number,
  skipped: string[],
): Promise<{ selected: number; handled: number }> {
  const ids = await sweep.select(batchSize, skipped);
  let handled = 0;
  for (const id of ids) {
    try {
      if (await sweep.handle(id)) handled++;
    } catch (error) {
      sweep.onError(id, error);
      skipped.push(id);
    }
  }
  return { selected: ids.length, handled };
}

/**
 * One poll: batch after batch, so that a backlog drains at once.
 *
 * It goes on while the batch was full, which means there may be more.
 * "Full" counts the rows found, not the rows this sweeper handled: with two
 * workers sweeping at once each handles only part of a batch, and counting
 * those would make both stop with the backlog still there.
 * A row that fails is not selected again in the same poll: oldest first, a
 * full batch of rows that always fail would otherwise be the whole selection
 * every time, and every newer row would wait behind it for ever. The next
 * poll tries them all again.
 * It stops when a batch brought no progress and no new failure (another
 * sweeper took them all), because repeating that at once would only spin,
 * and after MAX_SKIPPED_PER_POLL failures. And it stops between batches when
 * `stopping()` says the worker is shutting down: SIGTERM waits for one
 * batch, not for the backlog.
 */
export async function drainOldestFirst(
  sweep: OldestFirstSweep,
  batchSize: number,
  stopping: () => boolean,
): Promise<void> {
  const skipped: string[] = [];
  while (!stopping() && skipped.length < MAX_SKIPPED_PER_POLL) {
    const failedBefore = skipped.length;
    const { selected, handled } = await sweepBatch(sweep, batchSize, skipped);
    if (selected < batchSize) return;
    if (handled === 0 && skipped.length === failedBefore) return;
  }
}

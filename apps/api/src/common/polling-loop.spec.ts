import { PollingLoop } from './polling-loop';

/** A promise the test settles by hand. */
function deferred(): { promise: Promise<void>; resolve: () => void; reject: (e: Error) => void } {
  let resolve!: () => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('PollingLoop', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('runs the task once per interval after start', async () => {
    const task = jest.fn().mockResolvedValue(undefined);
    const loop = new PollingLoop(task, 100, jest.fn());

    loop.start();
    expect(task).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(350);

    expect(task).toHaveBeenCalledTimes(3);
    await loop.stop();
  });

  it('never starts a run while the previous one is still going', async () => {
    const first = deferred();
    const task = jest.fn().mockReturnValueOnce(first.promise).mockResolvedValue(undefined);
    const loop = new PollingLoop(task, 100, jest.fn());

    loop.start();
    await jest.advanceTimersByTimeAsync(550);
    expect(task).toHaveBeenCalledTimes(1);

    first.resolve();
    await jest.advanceTimersByTimeAsync(100);
    expect(task).toHaveBeenCalledTimes(2);
    await loop.stop();
  });

  it('reports a failed run and keeps polling', async () => {
    const failure = new Error('database is down');
    const task = jest.fn().mockRejectedValueOnce(failure).mockResolvedValue(undefined);
    const onError = jest.fn();
    const loop = new PollingLoop(task, 100, onError);

    loop.start();
    await jest.advanceTimersByTimeAsync(250);

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(failure);
    expect(task).toHaveBeenCalledTimes(2);
    await loop.stop();
  });

  it('reports a task that throws instead of returning a promise', async () => {
    const failure = new Error('thrown synchronously');
    const onError = jest.fn();
    const loop = new PollingLoop(
      () => {
        throw failure;
      },
      100,
      onError,
    );

    loop.start();
    await jest.advanceTimersByTimeAsync(100);

    expect(onError).toHaveBeenCalledWith(failure);
    await loop.stop();
  });

  it('stop waits for the run in flight and starts no further run', async () => {
    const running = deferred();
    const task = jest.fn().mockReturnValue(running.promise);
    const loop = new PollingLoop(task, 100, jest.fn());
    loop.start();
    await jest.advanceTimersByTimeAsync(100);

    let stopped = false;
    const stopping = loop.stop().then(() => {
      stopped = true;
    });
    await jest.advanceTimersByTimeAsync(500);
    expect(stopped).toBe(false);

    running.resolve();
    await stopping;
    expect(stopped).toBe(true);
    await jest.advanceTimersByTimeAsync(500);
    expect(task).toHaveBeenCalledTimes(1);
  });

  it('tells a long run that a stop was requested, so it can end early', async () => {
    const running = deferred();
    const loop = new PollingLoop(() => running.promise, 100, jest.fn());
    loop.start();
    await jest.advanceTimersByTimeAsync(100);
    expect(loop.stopping).toBe(false);

    const stopped = loop.stop();
    // Already true while the run is still in flight: that run is who asks.
    expect(loop.stopping).toBe(true);

    running.resolve();
    await stopped;
    loop.start();
    expect(loop.stopping).toBe(false);
    await loop.stop();
  });

  it('stop is safe when the loop was never started, and start is idempotent', async () => {
    const task = jest.fn().mockResolvedValue(undefined);
    const loop = new PollingLoop(task, 100, jest.fn());
    await expect(loop.stop()).resolves.toBeUndefined();

    loop.start();
    loop.start();
    await jest.advanceTimersByTimeAsync(100);
    expect(task).toHaveBeenCalledTimes(1);
    await loop.stop();
  });
});

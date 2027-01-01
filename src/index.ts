/** Throw this from `fetchBatch` when the API says "not now" (429, 503). Any other error ends the whole load. */
export class RetryLater extends Error {
  readonly afterMs: number | undefined;
  constructor(afterMs?: number) {
    super('The API asked to retry later');
    this.name = 'RetryLater';
    this.afterMs = afterMs;
  }
}

export interface Clock {
  now(): number;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

export interface Options<T> {
  /** The most ids the API takes in one request. */
  batchSize: number;
  /** The most requests in flight together. */
  atOnce: number;
  /** The most requests the API allows in any one second. */
  perSecond: number;
  /** How many times one batch may be retried. Default 3. */
  retries?: number;
  /** Reads the id from an item, to match answers to what was asked for. */
  idOf: (item: T) => string;
  /** Called after each batch, for example to fill the page as items arrive. */
  onProgress?: (loaded: number, total: number) => void;
  signal?: AbortSignal;
  /** Replaced in tests, so they don't wait for real seconds. */
  clock?: Clock;
}

export interface Result<T> {
  /** In the order the ids were given, whichever batch answered first. */
  items: T[];
  /** Ids the API answered without, such as deleted products. */
  missing: string[];
}

export async function fetchWithinLimits<T>(
  ids: readonly string[],
  fetchBatch: (ids: string[], signal: AbortSignal) => Promise<T[]>,
  options: Options<T>,
): Promise<Result<T>> {
  const { batchSize, atOnce, perSecond, retries = 3, idOf, onProgress, clock = realClock } = options;
  for (const [name, value] of Object.entries({ batchSize, atOnce, perSecond })) {
    if (!Number.isInteger(value) || value < 1) throw new RangeError(`${name} must be a whole number above 0`);
  }

  const unique = [...new Set(ids)];
  const batches: string[][] = [];
  for (let i = 0; i < unique.length; i += batchSize) batches.push(unique.slice(i, i + batchSize));

  // One failed batch cancels the rest: nobody is waiting for them any more.
  const failed = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, failed.signal]) : failed.signal;
  const gate = createGate(perSecond, clock);
  const found = new Map<string, T>();

  async function load(batch: string[]): Promise<T[]> {
    for (let attempt = 0; ; attempt++) {
      await gate.enter(signal);
      try {
        return await fetchBatch(batch, signal);
      } catch (error) {
        if (!(error instanceof RetryLater) || attempt >= retries) throw error;
        gate.pause(error.afterMs ?? 500 * 2 ** attempt);
      }
    }
  }

  // Each worker takes the next batch as soon as it is free, so one slow batch doesn't hold up the others.
  let next = 0;
  async function work(): Promise<void> {
    for (let batch = batches[next++]; batch; batch = batches[next++]) {
      for (const item of await load(batch)) found.set(idOf(item), item);
      onProgress?.(found.size, unique.length);
    }
  }

  try {
    signal.throwIfAborted();
    await Promise.all(Array.from({ length: Math.min(atOnce, batches.length) }, work));
  } catch (error) {
    failed.abort(error);
    throw error;
  }

  return {
    items: ids.flatMap((id) => (found.has(id) ? [found.get(id) as T] : [])),
    missing: unique.filter((id) => !found.has(id)),
  };
}

/** Lets through at most `perSecond` requests in any one second, and nobody while paused. */
function createGate(perSecond: number, clock: Clock) {
  const starts: number[] = []; // the last `perSecond` start times, oldest first
  let pausedUntil = 0;
  let line: Promise<void> = Promise.resolve();

  async function pass(signal: AbortSignal): Promise<void> {
    for (;;) {
      signal.throwIfAborted();
      const oldest = starts.length === perSecond ? starts[0]! + 1000 : 0;
      const wait = Math.max(oldest, pausedUntil) - clock.now();
      if (wait <= 0) break;
      await clock.sleep(wait, signal);
    }
    starts.push(clock.now());
    if (starts.length > perSecond) starts.shift();
  }

  return {
    /** Callers queue, so two of them can't take the same free place. */
    enter(signal: AbortSignal): Promise<void> {
      const turn = line.then(() => pass(signal));
      line = turn.catch(() => {});
      return turn;
    },
    /** The limit belongs to the whole account, so one "not now" holds back every batch. */
    pause(ms: number): void {
      pausedUntil = Math.max(pausedUntil, clock.now() + ms);
    },
  };
}

const realClock: Clock = {
  now: () => performance.now(),
  sleep: (ms, signal) =>
    new Promise((resolve, reject) => {
      const stop = () => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', stop);
        resolve();
      }, ms);
      signal.addEventListener('abort', stop, { once: true });
    }),
};

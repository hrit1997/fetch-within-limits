import assert from 'node:assert/strict';
import { test } from 'node:test';
import { productIds, startApi } from '../demo/api.ts';
import { fetchWithinLimits, RetryLater } from '../src/index.ts';
import { fakeClock } from './clock.ts';

interface Item { id: string }
const idOf = (item: Item) => item.id;
const none = new AbortController().signal;

/** Answers every batch after `ms`, and writes down what happened. */
function setup(ms: number | ((ids: string[]) => number) = 100) {
  const clock = fakeClock();
  const log = { starts: [] as number[], batches: [] as string[][], most: 0 };
  let open = 0;
  const fetchBatch = async (ids: string[]): Promise<Item[]> => {
    log.starts.push(clock.now());
    log.batches.push(ids);
    log.most = Math.max(log.most, ++open);
    await clock.sleep(typeof ms === 'number' ? ms : ms(ids), none);
    open--;
    return ids.map((id) => ({ id }));
  };
  return { clock, log, fetchBatch };
}

test('splits the ids into batches the API accepts, and reports progress', async () => {
  const { clock, log, fetchBatch } = setup();
  const progress: string[] = [];
  const onProgress = (loaded: number, total: number) => progress.push(`${loaded} of ${total}`);
  await fetchWithinLimits(productIds(7), fetchBatch, { batchSize: 3, atOnce: 2, perSecond: 10, idOf, clock, onProgress });
  assert.deepEqual(log.batches.map((batch) => batch.length), [3, 3, 1]);
  assert.deepEqual(progress, ['3 of 7', '6 of 7', '7 of 7']);
});

test('keeps the order of the ids when a later batch answers first', async () => {
  const { clock, fetchBatch } = setup((ids) => (ids.includes('p1') ? 900 : 10));
  const { items } = await fetchWithinLimits(productIds(6), fetchBatch, { batchSize: 2, atOnce: 3, perSecond: 10, idOf, clock });
  assert.deepEqual(items.map(idOf), productIds(6));
});

test('never has more requests open than allowed', async () => {
  const { clock, log, fetchBatch } = setup(300);
  await fetchWithinLimits(productIds(20), fetchBatch, { batchSize: 1, atOnce: 4, perSecond: 100, idOf, clock });
  assert.equal(log.most, 4);
});

test('never starts more requests in any one second than allowed', async () => {
  const { clock, log, fetchBatch } = setup(10);
  await fetchWithinLimits(productIds(23), fetchBatch, { batchSize: 1, atOnce: 23, perSecond: 5, idOf, clock });
  assert.equal(log.starts.length, 23);
  for (const start of log.starts) {
    assert.ok(log.starts.filter((other) => other >= start && other < start + 1000).length <= 5);
  }
  assert.equal(log.starts.at(-1), 4000, 'and it does not wait longer than it has to');
});

test('asks once for an id given twice, and returns it in both places', async () => {
  const { clock, log, fetchBatch } = setup();
  const { items } = await fetchWithinLimits(['a', 'b', 'a'], fetchBatch, { batchSize: 5, atOnce: 1, perSecond: 5, idOf, clock });
  assert.deepEqual(log.batches, [['a', 'b']]);
  assert.deepEqual(items.map(idOf), ['a', 'b', 'a']);
});

test('reports ids the API has nothing for', async () => {
  const result = await fetchWithinLimits(['a', 'gone', 'b'], async (ids) => ids.filter((id) => id !== 'gone').map((id) => ({ id })),
    { batchSize: 2, atOnce: 2, perSecond: 5, idOf, clock: fakeClock() });
  assert.deepEqual(result, { items: [{ id: 'a' }, { id: 'b' }], missing: ['gone'] });
});

test('makes every batch wait when the API says to retry later', async () => {
  const { clock, log, fetchBatch } = setup(100);
  let refused = false;
  const { items } = await fetchWithinLimits(productIds(4), async (ids) => {
    if (!refused) {
      refused = true;
      throw new RetryLater(2000);
    }
    return fetchBatch(ids);
  }, { batchSize: 1, atOnce: 2, perSecond: 10, idOf, clock });
  assert.equal(items.length, 4);
  // The second request was already on its way. Nothing else starts before the two seconds are up.
  assert.deepEqual(log.starts.filter((start) => start > 0 && start < 2000), []);
});

test('gives up after the allowed number of retries', async () => {
  let calls = 0;
  await assert.rejects(fetchWithinLimits<Item>(['a'], async () => {
    calls++;
    throw new RetryLater();
  }, { batchSize: 1, atOnce: 1, perSecond: 5, retries: 2, idOf, clock: fakeClock() }), RetryLater);
  assert.equal(calls, 3);
});

test('stops the other batches when one fails for good', async () => {
  const { clock, log, fetchBatch } = setup(100);
  await assert.rejects(fetchWithinLimits(productIds(10), async (ids) => {
    if (ids.includes('p2')) throw new Error('broken');
    return fetchBatch(ids);
  }, { batchSize: 1, atOnce: 2, perSecond: 100, idOf, clock }), /broken/);
  await clock.sleep(5000, none);
  assert.equal(log.starts.length, 1);
});

test('stops when the caller cancels', async () => {
  const { clock, log, fetchBatch } = setup(100);
  const leave = new AbortController();
  const loading = fetchWithinLimits(productIds(10), async (ids) => {
    if (ids.includes('p3')) leave.abort(new Error('left the page'));
    return fetchBatch(ids);
  }, { batchSize: 1, atOnce: 1, perSecond: 100, idOf, clock, signal: leave.signal });
  await assert.rejects(loading, /left the page/);
  assert.equal(log.starts.length, 3);
});

test('handles an empty list, and refuses limits that make no sense', async () => {
  const { clock, log, fetchBatch } = setup();
  const options = { batchSize: 5, atOnce: 1, perSecond: 5, idOf, clock };
  assert.deepEqual(await fetchWithinLimits([], fetchBatch, options), { items: [], missing: [] });
  await assert.rejects(fetchWithinLimits(['a'], fetchBatch, { ...options, perSecond: 0 }), RangeError);
  assert.equal(log.starts.length, 0);
});

test('loads everything from a real server that enforces its limits', async () => {
  const api = await startApi({ maxIds: 10, perSecond: 4, baseMs: 5, perItemMs: 0 });
  try {
    const { items, missing } = await fetchWithinLimits(productIds(60), api.getProducts, { batchSize: 10, atOnce: 6, perSecond: 4, idOf });
    assert.deepEqual(items.map(idOf), productIds(60));
    assert.deepEqual(missing, []);
  } finally {
    await api.close();
  }
});

// Loads the same 126 products four ways. Each way gets its own copy of the API, so they can run side by side.
import { fetchWithinLimits } from '../src/index.ts';
import { productIds, startApi } from './api.ts';
import type { Product } from './api.ts';

const limits = { maxIds: 30, perSecond: 7, baseMs: 145, perItemMs: 20 };
const ids = productIds(126);
type Get = (ids: string[], signal?: AbortSignal) => Promise<Product[]>;

const ways: [string, (get: Get) => Promise<Product[]>][] = [
  ['One product at a time', async (get) => {
    const all: Product[] = [];
    for (const id of ids) all.push(...(await get([id])));
    return all;
  }],
  ['Everything at once', async (get) => {
    const answers = await Promise.allSettled(ids.map((id) => get([id])));
    return answers.flatMap((answer) => (answer.status === 'fulfilled' ? answer.value : []));
  }],
  ['Batches, one after another', async (get) =>
    (await fetchWithinLimits(ids, get, { batchSize: limits.maxIds, atOnce: 1, perSecond: limits.perSecond, idOf: (p) => p.id })).items],
  ['Batches, side by side', async (get) =>
    (await fetchWithinLimits(ids, get, { batchSize: limits.maxIds, atOnce: 5, perSecond: limits.perSecond, idOf: (p) => p.id })).items],
];

const rows = await Promise.all(ways.map(async ([name, load]) => {
  const api = await startApi(limits);
  const start = performance.now();
  const products = await load(api.getProducts);
  const seconds = (performance.now() - start) / 1000;
  await api.close();
  return { Way: name, Seconds: seconds.toFixed(1), Products: `${products.length} of ${ids.length}`, Requests: api.seen.answered + api.seen.refused, Refused: api.seen.refused };
}));
console.table(rows);

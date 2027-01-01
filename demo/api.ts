// A made-up product API with the limits real content APIs have: so many ids in a request, so many requests a second.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { RetryLater } from '../src/index.ts';

export interface Product {
  id: string;
  name: string;
}

export interface Limits {
  maxIds: number;
  perSecond: number;
  /** Time to answer: a fixed part, and a part for each product. */
  baseMs: number;
  perItemMs: number;
}

const kinds = ['Soap', 'Tea', 'Rice', 'Candle', 'Notebook', 'Honey'];
export const productIds = (count: number) => Array.from({ length: count }, (_, i) => `p${i + 1}`);
const productFor = (id: string): Product => ({ id, name: `${kinds[Number(id.slice(1)) % kinds.length]} ${id.slice(1)}` });

export async function startApi(limits: Limits) {
  let recent: number[] = [];
  const seen = { answered: 0, refused: 0 };

  const server = createServer((request, response) => {
    const ids = new URL(request.url ?? '/', 'http://api').searchParams.get('ids')?.split(',') ?? [];
    const now = performance.now();
    recent = recent.filter((time) => now - time < 1000);

    if (ids.length > limits.maxIds) {
      response.writeHead(400).end();
    } else if (recent.length >= limits.perSecond) {
      seen.refused++;
      response.writeHead(429, { 'retry-after': '1' }).end();
    } else {
      recent.push(now);
      seen.answered++;
      const body = JSON.stringify(ids.map(productFor));
      setTimeout(() => response.writeHead(200, { 'content-type': 'application/json' }).end(body), limits.baseMs + limits.perItemMs * ids.length);
    }
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  const { port } = server.address() as AddressInfo;

  return {
    seen,
    async getProducts(ids: string[], signal?: AbortSignal): Promise<Product[]> {
      const response = await fetch(`http://127.0.0.1:${port}/products?ids=${ids.join(',')}`, signal ? { signal } : {});
      if (response.status === 429) {
        await response.body?.cancel();
        throw new RetryLater(Number(response.headers.get('retry-after')) * 1000);
      }
      if (!response.ok) throw new Error(`The API answered ${response.status}`);
      return (await response.json()) as Product[];
    },
    close() {
      server.closeAllConnections();
      return new Promise((done) => server.close(done));
    },
  };
}

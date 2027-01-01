# fetch-within-limits

Load many items from a rate-limited API quickly, in parallel batches that stay inside its limits.

Say a page needs 126 products. Asking for them one at a time is slow. Asking for all of them at once gets most requests refused. This is the middle way, in one TypeScript file with no dependencies.

| 126 products | Seconds | Loaded | Requests | Refused |
| --- | ---: | ---: | ---: | ---: |
| One product at a time | 21.3 | 126 | 126 | 0 |
| Everything at once | 0.2 | **7** | 126 | 119 |
| Batches, one after another | 3.3 | 126 | 5 | 0 |
| **Batches, side by side** | **0.8** | **126** | **5** | **0** |

These are from `npm run benchmark` on my laptop, against a made-up API in [`demo/api.ts`](demo/api.ts). It takes at most 30 ids in a request and 7 requests a second. An answer takes 145 ms, plus 20 ms for each product. I chose those numbers so that the slow way takes about 21 seconds, like a page I once sped up at work. That page went to about 4.5 seconds. It used a different API with its own limits, so the two results can't be compared. None of its code is here.

## Try it

You need Node 24, which runs TypeScript as it is.

```sh
git clone https://github.com/hrit1997/fetch-within-limits.git
cd fetch-within-limits
npm install
npm test
npm run benchmark
```

## Use it

Copy [`src/index.ts`](src/index.ts) into your project. It isn't on npm.

```ts
import { fetchWithinLimits, RetryLater } from './fetch-within-limits.ts';

const { items, missing } = await fetchWithinLimits(
  productIds,
  async (ids, signal) => {
    const response = await fetch(`/api/products?ids=${ids.join(',')}`, { signal });
    if (response.status === 429) throw new RetryLater(2000);
    if (!response.ok) throw new Error(`The API answered ${response.status}`);
    return (await response.json()) as Product[];
  },
  { batchSize: 30, atOnce: 5, perSecond: 7, idOf: (product) => product.id },
);
```

Take `batchSize` and `perSecond` from your API's documentation. `atOnce` is yours to choose.

## What it does, and why

- **Keeps your order.** Batches answer in any order. The items come back in the order you asked for.
- **Starts the next batch as soon as there is room.** One slow batch doesn't hold up the others.
- **Counts any one second, not each clock second.** Otherwise 7 requests at the end of one second and 7 at the start of the next would be 14 almost together.
- **Makes every batch wait on a 429.** The limit belongs to the whole account, so the other batches would only be refused too.
- **Retries only when you throw `RetryLater`.** Any other error stops the load and cancels the remaining batches, because a mistake in the request won't fix itself.
- **Tells you what's missing.** A deleted product shows up in `missing` instead of leaving a quiet gap.

## What it doesn't do

- It counts only its own requests, and each call counts from zero. If two calls or two servers share one API key, they can go over the limit together. `RetryLater` handles some of that. A shared counter, for example in Redis, handles it properly.
- It gives you everything or an error. It doesn't return half a page.
- It doesn't cache.

## The tests

Most tests run on a [fake clock](test/clock.ts), so they check exact timings without waiting for them. The last one loads 60 products from a real local server that refuses anything over its limit.

MIT licence. Made by [Hrithik Agrawal](https://hrithik-agrawal.netlify.app).

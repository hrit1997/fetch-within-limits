import type { Clock } from '../src/index.ts';

/** A clock that jumps to the next sleeper once nothing else is left to do. Seconds pass at once, in the right order. */
export function fakeClock(): Clock {
  let time = 0;
  let due = false;
  const sleepers: { at: number; wake: () => void }[] = [];

  function tick() {
    due = false;
    sleepers.sort((a, b) => a.at - b.at);
    const first = sleepers.shift();
    if (!first) return;
    time = Math.max(time, first.at);
    first.wake();
    plan();
  }
  function plan() {
    if (due || !sleepers.length) return;
    due = true;
    setImmediate(tick);
  }

  return {
    now: () => time,
    sleep: (ms, signal) =>
      new Promise((resolve, reject) => {
        const sleeper = { at: time + ms, wake: resolve };
        sleepers.push(sleeper);
        signal.addEventListener('abort', () => {
          const place = sleepers.indexOf(sleeper);
          if (place >= 0) sleepers.splice(place, 1);
          reject(signal.reason);
        }, { once: true });
        plan();
      }),
  };
}

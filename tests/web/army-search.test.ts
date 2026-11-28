/**
 * Tools → Monsters' and → Citadel's count search off the page's thread
 * (lib/army-search.js, lib/battle-worker.js): the worker's messages, the
 * main-thread fallback in slices, and a newer search cancelling the one before
 * — all giving exactly the counts plain optimizeArmy calls give. The search
 * runs the rows in several orders and keeps
 * the best: the page's own, then strongest and weakest first; past the time
 * limit only the page's own order counts, so no device does worse than one
 * search did.
 */
import { describe, expect, it } from 'vitest';
import { optimizeArmy } from '../../src/web/public/lib/battle-sim.js';
import { searchArmy, cancelArmySearch, inSlices, rowOrders } from '../../src/web/public/lib/army-search.js';
import { runSearchMessage } from '../../src/web/public/lib/battle-worker.js';
import { DEFENDERS, CITADELS, troopById } from '../../src/web/public/lib/citadel-sim.js';

const cards: Array<[string, number, number]> = [
  ['siege-ballistae-7', 2277, 1616.75], ['corax-1', 5226.5, 3936.75], ['fire-phoenix-1', 3736.5, 2794.75],
  ['royal-lion-1', 3736.5, 2794.75], ['griffin-7', 5326.5, 4036.75], ['vulture-7', 3636.5, 2694.75],
];
const e25 = CITADELS.find((c) => c.id === 'elven-25')!;
/** Plain data, as the page posts it to the worker (a structured clone keeps nothing else). */
const params = () => JSON.parse(JSON.stringify({
  army: cards.map(([id, strengthPct, healthPct]) => {
    const def = troopById(id)!;
    return { def, strengthPct, healthPct, protected: ['monsters', 'mercenaries'].includes(def.group), cap: 5000 };
  }),
  enemy: [...(e25.units as Array<[string, number]>).map(([id, n]) => ({ def: DEFENDERS[id], count: n })), { def: DEFENDERS.walls, count: e25.walls }],
  worstCase: true,
  work: 3e6,
}));
type Progress = { done: number; total: number; phase: string };
const plain = () => optimizeArmy({ ...params(), explore: true }).counts;
type Params = ReturnType<typeof params>;
/** A plain search with the rows in `order`, its counts back in the rows' own order. */
const inOrder = (p: Params, order: number[]) => {
  const res = optimizeArmy({ ...p, army: order.map((i) => p.army[i]), explore: true });
  const counts = Array(order.length).fill(0);
  order.forEach((i, j) => { counts[i] = res.counts[j]; });
  return { counts, res };
};
/** The same score order as the search: protected losses, other losses, march, strength (lower is better). */
const scoreOf = (r: unknown) => (r as { score: { prot: number; loss: number; size: number; power: number } }).score;
const notWorse = (a: ReturnType<typeof scoreOf>, b: ReturnType<typeof scoreOf>) => {
  if (Math.abs(a.prot - b.prot) > 1e-6) return a.prot < b.prot;
  if (Math.abs(a.loss - b.loss) > 1e-6) return a.loss < b.loss;
  if (Math.abs(a.size - b.size) > 1e-6) return a.size < b.size;
  return a.power <= b.power + 1e-6;
};

describe('the count search in a worker', () => {
  it('posts its progress, then the counts a plain call finds', () => {
    const posted: Array<Record<string, unknown>> = [];
    runSearchMessage({ id: 7, params: params() }, (m: Record<string, unknown>) => posted.push(m));
    const progress = posted.filter((m) => m.type === 'progress') as unknown as Array<Progress & { id: number }>;
    const result = posted.at(-1)!;
    expect(progress.length).toBeGreaterThan(10);
    expect(progress.every((m) => m.id === 7)).toBe(true);
    for (let i = 1; i < progress.length; i++) expect(progress[i].done).toBeGreaterThanOrEqual(progress[i - 1].done);
    expect(progress.at(-1)!.done).toBe(progress.at(-1)!.total);
    expect(result).toMatchObject({ id: 7, type: 'result', ok: true });
    expect(result.counts).toEqual(plain());
  });

  it('answers an error message, not silence, when the search throws', () => {
    const posted: Array<Record<string, unknown>> = [];
    runSearchMessage({ id: 3, params: { army: [{ def: null }], enemy: [] } }, (m: Record<string, unknown>) => posted.push(m));
    expect(posted.at(-1)).toMatchObject({ id: 3, type: 'error' });
  });
});

describe('the count search on the main thread (no worker)', () => {
  it('runs in slices and finds the same counts', async () => {
    const seen: Progress[] = [];
    const res = await searchArmy(params(), { onProgress: (p) => seen.push(p), orders: 1 });
    expect(res?.ok).toBe(true);
    expect(res?.counts).toEqual(plain());
    for (let i = 1; i < seen.length; i++) expect(seen[i].done).toBeGreaterThanOrEqual(seen[i - 1].done);
    expect(seen.at(-1)!.done).toBe(seen.at(-1)!.total);
  });

  it('gives the browser a turn between slices', async () => {
    let turns = 0;
    const tick = setInterval(() => { turns += 1; }, 0);
    await inSlices({ ...params(), work: 2e7 }, { cancelled: false }, () => {});
    clearInterval(tick);
    expect(turns).toBeGreaterThan(0);
  });

  it('tries the page’s order, strongest first and weakest first, and keeps the best', async () => {
    const p = params();
    const own = p.army.map((_: unknown, i: number) => i);
    const orders = [own, ...rowOrders(p.army).slice(0, 2)];
    const runs = orders.map((o: number[]) => inOrder(p, o));
    const res = await searchArmy(params(), { limitMs: 1e9 });
    expect(runs.map((r) => r.counts.join())).toContain(res?.counts.join());
    for (const r of runs) expect(notWorse(scoreOf(res!), scoreOf(r.res))).toBe(true);
  }, 30000);

  it('takes the troops’ own orders whatever the page’s, and is never worse than the page’s order alone', async () => {
    const p = params();
    const turned = [3, 0, 5, 1, 4, 2];
    const army = turned.map((i) => p.army[i]);
    // The same troops in the same sequences, whichever way the page lists them.
    const ids = (rows: typeof p.army, order: number[]) => order.map((i) => rows[i].def.id).join();
    expect(rowOrders(army).map((o: number[]) => ids(army, o))).toEqual(rowOrders(p.army).map((o: number[]) => ids(p.army, o)));
    const res = await searchArmy({ ...p, army }, { limitMs: 1e9 });
    const alone = inOrder({ ...p, army }, army.map((_: unknown, i: number) => i));
    expect(notWorse(scoreOf(res!), scoreOf(alone.res))).toBe(true);
  }, 60000);

  it('past the time limit keeps the page’s own order and starts no other', async () => {
    const res = await searchArmy(params(), { limitMs: 0 });
    expect(res?.counts).toEqual(plain());
  }, 30000);

  it('a newer search cancels the one before (its promise gives null)', async () => {
    const first = searchArmy(params(), { orders: 1 });
    const second = searchArmy(params(), { orders: 1 });
    expect(await first).toBeNull();
    expect((await second)?.counts).toEqual(plain());
    const third = searchArmy(params());
    cancelArmySearch();
    expect(await third).toBeNull();
  });
});

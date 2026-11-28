// Runs the count search (battle-sim.js optimizeArmySteps; Tools → Monsters and
// Tools → Citadel) without freezing the page: in module Web Workers
// (lib/battle-worker.js), or — where workers can't start — on the main thread
// in slices, giving the browser a turn between them. Either way the page gets
// progress reports. A newer search cancels the one before it.
//
// Row orders (the user, Nov 28 2026): a battle doesn't care what order the
// page lists the troops in, but the search's moves go row by row, so the same
// army listed another way could end on another answer (the user's Elven 30:
// 79 / 154 Corax I lost in one order, 74 / 148 in another). So the search runs
// the army in ORDERS orders — the page's own, then strongest first and
// weakest first (rowOrders: from the troops alone) — side by side in workers,
// and keeps the best answer. Measured on Citadel (docs/monster-simulator.md,
// "Row order"): better than the page's order alone in 193 of 639 (army,
// order) cases, worse in 4 (exact strength ties, which the battle breaks by
// row), the same score in every page order for 190 of 213 armies (149 before).
// Without the page's own order it was worse in 50.
//
// The time limit (the user: "don't want things to take too long" on slower
// devices): the page's order always runs to the end — so no device does worse
// than one search did; another order starts only while the search is younger
// than ORDERS_LIMIT_MS, and stops at that limit or, when the first took
// longer, ORDERS_GRACE after it is done. A desktop finishes all of them well
// inside it; a slow phone keeps what finished in time, and never waits more
// than a fifth longer than one search takes.
//
// The worker's URL is built from this module's own URL, so it carries the
// page's /v/<build>/ prefix like every other asset (docs/cloudflare-caching.md).

import { optimizeArmySteps } from './battle-sim.js';

/** Main-thread slices: give the browser a turn after this long. */
const SLICE_MS = 30;
const EPS = 1e-6;
/** How many row orders a search tries. */
export const ORDERS = 3;
/** The orders after the first start only before the search is this old, and stop then (once the first is done). */
export const ORDERS_LIMIT_MS = 6000;
/** …or, when the first order took longer than that, this share of its time after it. */
export const ORDERS_GRACE = 0.2;

const pool = [];
let workerBroken = typeof Worker === 'undefined';
let running = null;
let nextId = 1;

function startWorker() {
  try {
    return new Worker(new URL('./battle-worker.js', import.meta.url), { type: 'module' });
  } catch {
    workerBroken = true;
    return null;
  }
}

/** A busy worker can't read messages: stop it and take it out of the pool. */
function dropWorker(w) {
  w.terminate();
  const k = pool.indexOf(w);
  if (k >= 0) pool.splice(k, 1);
}

/** Stop whatever search is running (its promise resolves with null). */
export function cancelArmySearch() {
  if (!running) return;
  const r = running;
  running = null;
  r.cancelled = true;
  for (const w of r.busy) dropWorker(w);
  clearTimeout(r.timer);
  r.resolve(null);
}

/** The better of two finished searches: won first, then protected losses, other losses, the smaller march, a weaker army. */
function betterResult(a, b) {
  if (!b) return !!a;
  if (!a) return false;
  if (a.ok !== b.ok) return a.ok;
  const x = a.score;
  const y = b.score;
  if (!x || !y) return false;
  if (Math.abs(x.prot - y.prot) > EPS) return x.prot < y.prot;
  if (Math.abs(x.loss - y.loss) > EPS) return x.loss < y.loss;
  if (Math.abs((x.size ?? 0) - (y.size ?? 0)) > EPS) return (x.size ?? 0) < (y.size ?? 0);
  return x.power < y.power - EPS;
}

/** A row's place-independent name: its unit's id (battle data, or Citadel's troop id), else its name. */
const rowKey = (r) => String(r?.def?.id ?? r?.def?.unit ?? r?.def?.name ?? '');
const rowStrength = (r) => (Number(r?.def?.str) || 0) * (1 + (Number(r?.strengthPct) || 0) / 100);

/**
 * Orders of the rows that come from the troops alone, never the page's order,
 * as lists of row indices: strongest first, weakest first, then a shuffle
 * seeded by the troops' names (research; the page runs its own order and the
 * first two). Duplicates dropped (one or two rows have fewer orders).
 * @param {Array<{ def?: object, strengthPct?: number|null }>} army
 * @param {number} [k]
 * @returns {number[][]}
 */
export function rowOrders(army, k = ORDERS) {
  const idx = army.map((_, i) => i);
  const byKey = (a, b) => (rowKey(army[a]) < rowKey(army[b]) ? -1 : rowKey(army[a]) > rowKey(army[b]) ? 1 : a - b);
  const strong = [...idx].sort((a, b) => rowStrength(army[b]) - rowStrength(army[a]) || byKey(a, b));
  const weak = [...idx].sort((a, b) => rowStrength(army[a]) - rowStrength(army[b]) || byKey(a, b));
  // The shuffle's seed: the troops in the strongest-first order, so it too ignores the page's order.
  let seed = 2166136261;
  for (const i of strong) for (const ch of rowKey(army[i])) seed = Math.imul(seed ^ ch.charCodeAt(0), 16777619);
  const rand = () => { seed = (Math.imul(seed, 1103515245) + 12345) | 0; return ((seed >>> 0) % 2147483648) / 2147483648; };
  const mixed = [...strong];
  for (let i = mixed.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [mixed[i], mixed[j]] = [mixed[j], mixed[i]];
  }
  const out = [];
  for (const o of [strong, weak, mixed]) if (out.length < k && !out.some((x) => x.join() === o.join())) out.push(o);
  return out;
}

/** The search's arguments with the rows (and every per-row start) in `order`. */
function inOrder(params, order) {
  const n = params.army.length;
  const each = (list) => (Array.isArray(list) ? list.filter((s) => Array.isArray(s) && s.length === n).map((s) => order.map((i) => s[i])) : list);
  return { ...params, army: order.map((i) => params.army[i]), starts: each(params.starts), baselineStarts: each(params.baselineStarts) };
}

/** Counts found in `order`, back in the rows' own order. */
function backFrom(order, counts) {
  const out = Array(order.length).fill(0);
  order.forEach((i, j) => { out[i] = counts[j]; });
  return out;
}

const cores = () => (typeof navigator !== 'undefined' && Number(navigator.hardwareConcurrency)) || 2;

/**
 * Search counts for an army. `params` are optimizeArmySteps' (army rows with
 * plain-data defs, enemy, starts, worstCase…; no functions). Resolves with
 * { ok, counts, evaluations, score }, or null when a newer search (or
 * cancelArmySearch) replaced it. `orders`: how many row orders to try (1: the
 * rows as given, nothing else); `limitMs`: the time limit for the orders after
 * the first.
 * @param {object} params
 * @param {{ onProgress?: (p: {done: number, total: number, phase: string}) => void, useWorker?: boolean, orders?: number, limitMs?: number }} [opts]
 * @returns {Promise<{ok: boolean, counts: number[], evaluations: number, score?: object} | null>}
 */
export function searchArmy(params, { onProgress, useWorker = true, orders = ORDERS, limitMs = ORDERS_LIMIT_MS } = {}) {
  cancelArmySearch();
  const k = Math.max(1, Math.floor(orders) || 1);
  // The page's own order first (it always finishes), then the troops' own orders not already in.
  const perms = [params.army?.map((_, i) => i) ?? []];
  if (params.army?.length > 1) for (const o of rowOrders(params.army)) if (perms.length < k && !perms.some((p) => p.join() === o.join())) perms.push(o);
  return new Promise((resolve) => {
    const job = { id: nextId++, resolve, cancelled: false, busy: [], timer: null };
    running = job;
    const started = now();
    /** Too late to start another order. */
    const late = () => now() - started >= limitMs;
    /** When the orders still running stop: set once the first is done. */
    let stopAt = Infinity;
    const parts = perms.map((order, j) => ({ order, params: j === 0 ? params : inOrder(params, order), p: null, result: undefined, cut: false, worker: null, first: j === 0 }));
    let shown = 0;
    const report = () => {
      if (job.cancelled || !onProgress) return;
      // The bar: the mean of the orders still waited for (past the time limit, the first one's own).
      const frac = (x) => (x.result !== undefined ? 1 : x.p && x.p.total > 0 ? x.p.done / x.p.total : 0);
      const counted = parts.filter((x) => x.first || (!x.cut && (x.p || !late())));
      const f = counted.reduce((a, x) => a + frac(x), 0) / counted.length;
      shown = Math.max(shown, Math.round(f * 1000));
      onProgress({ done: shown, total: 1000, phase: parts.every((x) => !x.p || x.p.phase === 'improve' || x.result !== undefined) && parts[0].p ? 'improve' : 'starts' });
    };
    const settle = () => {
      if (job.cancelled) return;
      if (parts[0].result === undefined) return;
      if (stopAt === Infinity) stopAt = Math.max(limitMs, (now() - started) * (1 + ORDERS_GRACE));
      // Orders not started by the time limit never will be.
      if (late()) for (const x of parts) if (x.result === undefined && !x.cut && !x.p && !x.worker) cut(x);
      const open = parts.filter((x) => x.result === undefined && !x.cut);
      if (open.length && now() - started < stopAt) {
        // The first order is done; the others get until stopAt.
        clearTimeout(job.timer);
        job.timer = setTimeout(() => { for (const x of open) cut(x); settle(); }, Math.max(0, stopAt - (now() - started)));
        return;
      }
      for (const x of open) cut(x);
      clearTimeout(job.timer);
      if (running === job) running = null;
      let best = null;
      for (const x of parts) if (x.result && betterResult(x.result, best)) best = x.result;
      resolve(best ?? parts[0].result ?? null);
    };
    /** Stop one order: its worker (if any) is dropped, and it counts as not found. */
    const cut = (x) => {
      x.cut = true;
      if (x.worker) {
        job.busy = job.busy.filter((w) => w !== x.worker);
        dropWorker(x.worker);
        x.worker = null;
      }
    };
    const progress = (x) => (p) => { x.p = p; report(); };
    const done = (x) => (value) => {
      if (x.cut || x.result !== undefined) return;
      x.result = value && value.counts ? { ...value, counts: backFrom(x.order, value.counts) } : value;
      settle();
    };
    /** These orders on this thread, one after another; an order past the time limit isn't started. */
    const runInSlices = async (list) => {
      for (const x of list) {
        if (job.cancelled) return;
        if (!x.first && (x.cut || late())) { x.cut = true; continue; }
        const token = { get cancelled() { return job.cancelled || x.cut; } };
        const value = await inSlices(x.params, token, progress(x));
        if (job.cancelled) return;
        if (value) done(x)(value);
      }
      settle();
    };
    if (!useWorker || workerBroken) { runInSlices(parts); return; }
    // Workers: one per order, but leave a core for the page (the first order always gets one).
    const width = Math.max(1, Math.min(parts.length, cores() - 1));
    const queue = [...parts];
    const sliced = [];
    const next = (w) => {
      const x = queue.shift();
      if (!x) return;
      if (!x.first && (x.cut || late())) { x.cut = true; next(w); settle(); return; }
      x.worker = w;
      job.busy.push(w);
      const msgId = `${job.id}:${parts.indexOf(x)}`;
      w.onmessage = (e) => {
        const m = e.data || {};
        if (m.id !== msgId || job.cancelled || x.cut) return;
        if (m.type === 'progress') progress(x)(m);
        else {
          job.busy = job.busy.filter((v) => v !== w);
          x.worker = null;
          done(x)(m.type === 'result' ? { ok: m.ok, counts: m.counts, evaluations: m.evaluations, score: m.score } : null);
          next(w);
        }
      };
      // A module worker the browser can't run (older Safari, a blocked URL): this order and the next searches run in slices.
      w.onerror = (e) => {
        e?.preventDefault?.();
        if (job.cancelled) return;
        workerBroken = true;
        job.busy = job.busy.filter((v) => v !== w);
        x.worker = null;
        dropWorker(w);
        runInSlices([x, ...queue.splice(0)]);
      };
      w.postMessage({ id: msgId, params: x.params });
    };
    for (let j = 0; j < width; j++) {
      while (pool.length <= j && !workerBroken) {
        const w = startWorker();
        if (!w) break;
        pool.push(w);
      }
      if (pool[j]) next(pool[j]);
      else { sliced.push(...queue.splice(0)); break; }
    }
    if (sliced.length) runInSlices(sliced);
  });
}

/** The search on this thread, a slice at a time; null when cancelled. */
export async function inSlices(params, job, onProgress) {
  const gen = optimizeArmySteps(params);
  let until = now() + SLICE_MS;
  for (;;) {
    const step = gen.next();
    if (step.done) return step.value;
    onProgress(step.value);
    if (now() >= until) {
      await new Promise((r) => setTimeout(r, 0));
      if (job.cancelled) return null;
      until = now() + SLICE_MS;
    }
  }
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

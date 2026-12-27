import { describe, expect, it } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore - plain browser module, imported directly so the router's rule is testable here
import { createPageLoads } from '../../src/web/public/lib/page-loads.js';

type Outcome = 'current' | 'redraw' | 'superseded';
type PageLoads = { begin(): number; end(token: number): Outcome; fail(token: number): void; isLatest(token: number): boolean };

/**
 * The router's loadPage, reduced to its bookkeeping: every load is a page
 * that swallows its own aborts (the Events page) and so always finishes and
 * writes. `finishOrder` picks which in-flight load finishes next; a redraw
 * starts a new load, exactly as loadPage(currentPage) does.
 */
function simulate(
  loads: { begin(): number; end(token: number): Outcome },
  navigations: number,
  finishOrder: (inFlight: number[]) => number,
  cap = 200,
) {
  const inFlight: number[] = [];
  const writes: { token: number; outcome: Outcome }[] = [];
  let started = 0;
  const start = () => { inFlight.push(loads.begin()); started += 1; };
  for (let i = 0; i < navigations; i++) start();
  while (inFlight.length && started < cap) {
    const idx = finishOrder(inFlight);
    const [token] = inFlight.splice(idx, 1);
    const outcome = loads.end(token);
    writes.push({ token, outcome });
    if (outcome === 'redraw') start();
  }
  return { started, writes, stillRunning: inFlight.length };
}

const oldestFirst = () => 0;
const newestFirst = (inFlight: number[]) => inFlight.length - 1;

/** The rule before Dec 27 2026: any stale finish loaded the page again. */
function oldRule(): { begin(): number; end(token: number): Outcome } {
  let latest = 0;
  return {
    begin: () => ++latest,
    end: (token) => (token === latest ? 'current' : 'redraw'),
  };
}

describe('page loads (the router\'s superseded-render rule)', () => {
  it('the old rule turned two overlapping loads into an endless chain', () => {
    // The Events page on Dec 27 2026: a slow load, a click, the aborted load
    // finishing first — every round restarted the page and its dozen reads
    // until the /api limit refused the browser.
    const run = simulate(oldRule(), 2, oldestFirst);
    expect(run.started).toBe(200);
    expect(run.stillRunning).toBeGreaterThan(0);
  });

  it('a stale load that lands while the newest is still running starts nothing', () => {
    const run = simulate(createPageLoads(), 2, oldestFirst);
    expect(run.started).toBe(2);
    expect(run.writes.map((w) => w.outcome)).toEqual(['superseded', 'current']);
    expect(run.stillRunning).toBe(0);
  });

  it('a stale load that lands after the newest wrote its page redraws it once', () => {
    const run = simulate(createPageLoads(), 2, newestFirst);
    expect(run.writes.map((w) => w.outcome)).toEqual(['current', 'redraw', 'current']);
    expect(run.started).toBe(3);
    // The live page is the last thing written.
    expect(run.writes.at(-1)!.outcome).toBe('current');
  });

  it('many quick navigations end with one live page, whatever order they land in', () => {
    const orders: Array<[string, (inFlight: number[]) => number]> = [
      ['oldest first', oldestFirst],
      ['newest first', newestFirst],
      ['middle first', (f) => Math.floor(f.length / 2)],
    ];
    for (const [, order] of orders) {
      const run = simulate(createPageLoads(), 6, order);
      expect(run.stillRunning).toBe(0);
      // At most one redraw per stale load (5 here), and a redraw never sets
      // off another: it is the newest load while it runs.
      expect(run.started).toBeLessThanOrEqual(6 + 5);
      expect(run.writes.at(-1)!.outcome).toBe('current');
      expect(run.writes.filter((w) => w.outcome === 'current').length).toBeGreaterThanOrEqual(1);
    }
  });

  it('a newest load that threw counts as drawn: a stale write after it redraws', () => {
    const loads: PageLoads = createPageLoads();
    const a = loads.begin();
    const b = loads.begin();
    loads.fail(b);
    expect(loads.isLatest(b)).toBe(true);
    expect(loads.end(a)).toBe('redraw');
  });

  it('a stale load that threw changes nothing for the newest', () => {
    const loads: PageLoads = createPageLoads();
    const a = loads.begin();
    const b = loads.begin();
    loads.fail(a);
    expect(loads.isLatest(a)).toBe(false);
    expect(loads.end(b)).toBe('current');
  });
});

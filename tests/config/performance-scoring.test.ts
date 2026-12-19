/**
 * Guards for the Performance page's scoring config.
 *
 * In tests/config because `npm run build` runs this directory, and the config
 * is meant to be retuned by hand as the clans use the page. Every mistake below
 * is silent at runtime: an event key with a typo just scores no runs, a negative
 * weight quietly inverts a signal, a timeframe with no label reads as its raw key.
 * Both configs are held to it: the default and the Seasonal Kingdom one.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PERFORMANCE_CONFIG,
  PERFORMANCE_SIGNALS,
  SEASONAL_KINGDOM_PERFORMANCE_CONFIG,
  resolvePerformanceConfig,
} from '../../src/config/performance-scoring.js';
import { EVENT_CATALOG } from '../../src/config/event-catalog.js';
import { CLOSING_READ_LEAD_S, FINAL_READ_WITHIN_S, SEASON_EVENT_CODES } from '../../src/config/season-events.js';
import { GUARDS_MAX_LEVEL, GUARDS_MIN_LEVEL } from '../../src/config/guards-levels.js';

const PAGE = fs.readFileSync(
  path.resolve(fileURLToPath(new URL('../../src/web/public/pages/performance.js', import.meta.url))),
  'utf8',
);

describe.each([
  ['default', DEFAULT_PERFORMANCE_CONFIG],
  ['Seasonal Kingdom', SEASONAL_KINGDOM_PERFORMANCE_CONFIG],
])('performance scoring config (%s)', (_name, C) => {
  it('weighs every signal with a finite, non-negative weight, and something counts', () => {
    for (const s of PERFORMANCE_SIGNALS) {
      expect(Number.isFinite(C.weights[s]), s).toBe(true);
      expect(C.weights[s], s).toBeGreaterThanOrEqual(0);
    }
    expect(PERFORMANCE_SIGNALS.some((s) => C.weights[s] > 0)).toBe(true);
  });

  it('asks every signal for at least one whole unit', () => {
    for (const s of PERFORMANCE_SIGNALS) {
      expect(Number.isInteger(C.minUnits[s]), s).toBe(true);
      expect(C.minUnits[s], s).toBeGreaterThanOrEqual(1);
    }
  });

  it('has thresholds that leave room for "on track" around 100%', () => {
    expect(C.ratioCap).toBeGreaterThanOrEqual(1);
    expect(C.underThreshold).toBeGreaterThan(0);
    expect(C.underThreshold).toBeLessThanOrEqual(1);
    expect(C.overThreshold).toBeGreaterThan(1);
    // An over threshold the cap makes unreachable would leave the card empty forever.
    expect(C.overThreshold).toBeLessThanOrEqual(C.ratioCap);
  });

  it('curves shares above its start down, never up', () => {
    if (C.overCurve === null) return;
    const { from, perDoubling } = C.overCurve;
    // Starting below 100% would shrink a share that merely meets the goal;
    // starting at or past the cap would never curve anything.
    expect(from).toBeGreaterThanOrEqual(1);
    expect(from).toBeLessThan(C.ratioCap);
    expect(perDoubling).toBeGreaterThan(0);
    // from + p·log2(x/from) ≤ x for every x ≥ from exactly when its slope at
    // `from` (p / (from·ln 2)) is at most 1: past that, a share just over the
    // start would score more than it is.
    expect(perDoubling).toBeLessThanOrEqual(from * Math.LN2);
  });

  it('gives a near miss less than a hit, from somewhere short of the goal', () => {
    if (C.goalNearMiss === null) return;
    expect(C.goalNearMiss.credit).toBeGreaterThan(0);
    expect(C.goalNearMiss.credit).toBeLessThan(1);
    expect(C.goalNearMiss.from).toBeGreaterThan(0);
    expect(C.goalNearMiss.from).toBeLessThan(1);
  });

  it('has distinct timeframes, a default among them, and sane coverage', () => {
    const keys = C.timeframes.map((t) => t.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain(C.defaultTimeframe);
    for (const t of C.timeframes) {
      expect(t.key).toMatch(/^[a-z0-9-]+$/);
      if (t.days !== null) {
        expect(Number.isInteger(t.days), t.key).toBe(true);
        expect(t.days, t.key).toBeGreaterThan(0);
      }
      expect(t.minCoverage, t.key).toBeGreaterThanOrEqual(0);
      expect(t.minCoverage, t.key).toBeLessThanOrEqual(1);
      for (const [signal, n] of Object.entries(t.minUnits ?? {})) {
        expect(PERFORMANCE_SIGNALS as readonly string[], `${t.key}.minUnits`).toContain(signal);
        expect(Number.isInteger(n) && n >= 1, `${t.key}.minUnits.${signal}`).toBe(true);
      }
    }
    expect(C.minPresentDays).toBeGreaterThanOrEqual(0);
    expect(C.minPresentDaysMaxShare).toBeGreaterThan(0);
    expect(C.minPresentDaysMaxShare).toBeLessThanOrEqual(1);
  });

  it('gives every timeframe a label on the page', () => {
    for (const t of C.timeframes) {
      expect(PAGE, `TIMEFRAME_LABELS in pages/performance.js has no "${t.key}"`).toMatch(new RegExp(`\\n\\s*'?${t.key}'?: t\\(`));
    }
  });

  it('only counts events that exist in the catalog', () => {
    const known = new Set(EVENT_CATALOG.map((e) => e.key));
    for (const key of C.participationEvents) expect(known.has(key), key).toBe(true);
    expect(new Set(C.participationEvents).size).toBe(C.participationEvents.length);
  });

  it('counts game events by the game\'s code, each once, and only ones that get their final read', () => {
    for (const code of C.participationGameEvents) expect(code, code).toMatch(/^[a-z0-9_]+$/);
    expect(new Set(C.participationGameEvents).size).toBe(C.participationGameEvents.length);
    // A run counts only with a read in its last minutes, and only the season
    // events are given one (event-poller.ts): any other code would never count.
    for (const code of C.participationGameEvents) expect(SEASON_EVENT_CODES, code).toContain(code);
    expect(['run', 'event']).toContain(C.eventAveraging);
  });

  it('credits taking part with less than a whole run, and asks a guards level for real evidence', () => {
    // 1 would score every run taken part in the same, however little was done.
    expect(C.eventParticipationCredit).toBeGreaterThanOrEqual(0);
    expect(C.eventParticipationCredit).toBeLessThan(1);
    if (C.guardsBenchmark) {
      // One player is no level: they'd only ever be compared with themselves.
      expect(Number.isInteger(C.guardsBenchmark.minPlayers) && C.guardsBenchmark.minPlayers >= 2).toBe(true);
      expect(Number.isInteger(C.guardsBenchmark.minRuns) && C.guardsBenchmark.minRuns >= C.guardsBenchmark.minPlayers).toBe(true);
    }
  });

  it('assumes and scales real guards levels only', () => {
    expect(C.assumedGuardsLevel).toBeGreaterThanOrEqual(GUARDS_MIN_LEVEL);
    expect(C.assumedGuardsLevel).toBeLessThanOrEqual(GUARDS_MAX_LEVEL);
    for (const [level, factor] of Object.entries(C.weeklyGoalScaleByGuards)) {
      expect(Number(level), level).toBeGreaterThanOrEqual(GUARDS_MIN_LEVEL);
      expect(Number(level), level).toBeLessThanOrEqual(GUARDS_MAX_LEVEL);
      expect(factor, level).toBeGreaterThan(0);
    }
  });
});

describe('resolvePerformanceConfig', () => {
  it('scores a normal kingdom by the defaults and a Seasonal Kingdom by its own config', () => {
    expect(resolvePerformanceConfig({ seasonalKingdom: false })).toBe(DEFAULT_PERFORMANCE_CONFIG);
    expect(resolvePerformanceConfig({ seasonalKingdom: true })).toBe(SEASONAL_KINGDOM_PERFORMANCE_CONFIG);
  });

  it('measures Tin Man by targets in a normal kingdom and by the median player in a Seasonal Kingdom', () => {
    expect(DEFAULT_PERFORMANCE_CONFIG.tinmanBenchmark).toBe('target');
    expect(SEASONAL_KINGDOM_PERFORMANCE_CONFIG.tinmanBenchmark).toBe('median');
  });

  it('never counts Ancients twice: against the median it is already the Tin Man signal', () => {
    // Ancients' event units are its Tin Man totals against the run's median,
    // exactly what a median-benchmarked Tin Man signal measures.
    for (const c of [DEFAULT_PERFORMANCE_CONFIG, SEASONAL_KINGDOM_PERFORMANCE_CONFIG]) {
      if (c.tinmanBenchmark === 'median') expect(c.participationEvents).not.toContain('ancients');
    }
    // Against targets it measures something else, so a normal kingdom keeps it.
    expect(DEFAULT_PERFORMANCE_CONFIG.participationEvents).toContain('ancients');
  });

  it('counts a Seasonal Kingdom\'s own events, each event the same; a normal kingdom is unchanged', () => {
    const sk = SEASONAL_KINGDOM_PERFORMANCE_CONFIG;
    expect(sk.participationGameEvents).toEqual(SEASON_EVENT_CODES);
    expect(sk.participationEvents).toEqual(expect.arrayContaining(['armageddon', 'shadow-invasion', 'doomsday']));
    expect(sk.eventAveraging).toBe('event');
    expect(DEFAULT_PERFORMANCE_CONFIG.participationGameEvents).toEqual([]);
    expect(DEFAULT_PERFORMANCE_CONFIG.eventAveraging).toBe('run');
    // Taking part counts most and each guards level is held to its own in an SK;
    // a normal kingdom is unchanged.
    expect(sk.eventParticipationCredit).toBe(0.5);
    expect(sk.guardsBenchmark).not.toBeNull();
    expect(DEFAULT_PERFORMANCE_CONFIG.eventParticipationCredit).toBe(0);
    expect(DEFAULT_PERFORMANCE_CONFIG.guardsBenchmark).toBeNull();
  });
});

describe('season events', () => {
  it('reads a run before its end close enough for that read to count as final', () => {
    expect(CLOSING_READ_LEAD_S).toBeGreaterThan(0);
    // The closing read lands inside its lead, so the lead must fit in the final window.
    expect(CLOSING_READ_LEAD_S).toBeLessThanOrEqual(FINAL_READ_WITHIN_S);
    // And a minute of slack for the poller's tick, at least.
    expect(CLOSING_READ_LEAD_S).toBeGreaterThanOrEqual(2 * 60);
  });

  it('lists each code once', () => {
    expect(SEASON_EVENT_CODES.length).toBeGreaterThan(0);
    expect(new Set(SEASON_EVENT_CODES).size).toBe(SEASON_EVENT_CODES.length);
  });
});

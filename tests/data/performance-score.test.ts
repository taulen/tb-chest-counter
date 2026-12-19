import { describe, expect, it } from 'vitest';
import {
  applyGuardsFactors,
  compositeScore,
  eventScore,
  guardsFactors,
  guardsLevelOn,
  median,
  requiredPresentDays,
  scoredRatio,
  statusFor,
  summarizeSignals,
  unitRatio,
  type PerformanceUnit,
} from '../../src/data/performance-score.js';
import { DEFAULT_PERFORMANCE_CONFIG, type PerformanceConfig } from '../../src/config/performance-scoring.js';

const config: PerformanceConfig = {
  ...DEFAULT_PERFORMANCE_CONFIG,
  weights: { goalHits: 0.3, goalPoints: 0.2, tinman: 0.3, events: 0.2 },
  minUnits: { goalHits: 2, goalPoints: 2, tinman: 1, events: 2 },
  overCurve: { from: 1, perDoubling: 0.5 },
  ratioCap: 2,
  overThreshold: 1.2,
  underThreshold: 0.7,
  minPresentDays: 21,
  minPresentDaysMaxShare: 0.75,
  // The plain curve: how much alone (taking part is tested on its own below).
  eventParticipationCredit: 0,
};

const u = (ratio: number, hit = ratio >= 1): PerformanceUnit => ({ ratio, hit });
/** 1 + 0.5 × log2(share): what a share over 100% scores under `config`. */
const curve = (share: number) => 1 + 0.5 * Math.log2(share);

describe('unitRatio', () => {
  it('is the real share, uncapped', () => {
    expect(unitRatio(50_000, 10_000)).toBe(5);
    expect(unitRatio(5_000, 10_000)).toBe(0.5);
    expect(unitRatio(-5, 10)).toBe(0);
  });
  it('refuses an expectation it cannot measure against', () => {
    expect(() => unitRatio(1, 0)).toThrow();
  });
});

describe('scoredRatio', () => {
  it('scores a share up to 100% as it is', () => {
    expect(scoredRatio(0, config)).toBe(0);
    expect(scoredRatio(0.5, config)).toBe(0.5);
    expect(scoredRatio(1, config)).toBe(1);
  });
  it('adds 50% per doubling above it, so the cap takes 400%', () => {
    expect(scoredRatio(2, config)).toBeCloseTo(1.5);
    expect(scoredRatio(4, config)).toBeCloseTo(2);
    expect(scoredRatio(1.5, config)).toBeCloseTo(curve(1.5));
    // 200% and 400% no longer score the same; 400% and 800% do.
    expect(scoredRatio(4, config)).toBeGreaterThan(scoredRatio(2, config) + 0.4);
    expect(scoredRatio(8, config)).toBe(2);
  });
  it('still lets no single unit hide an empty one beyond the cap', () => {
    const s = summarizeSignals({ weeks: [u(10), u(0)], tinman: [], events: [] }, config);
    expect(s.goalPoints.value).toBeCloseTo(1);
    expect(s.goalPoints.share).toBeCloseTo(5);
  });
  it('is linear up to the cap with no curve', () => {
    const linear = { ...config, overCurve: null };
    expect(scoredRatio(1.5, linear)).toBe(1.5);
    expect(scoredRatio(3, linear)).toBe(2);
  });
  it('can start the curve higher up', () => {
    const late = { ...config, overCurve: { from: 2, perDoubling: 1 }, ratioCap: 3 };
    expect(scoredRatio(1.5, late)).toBe(1.5);
    expect(scoredRatio(2, late)).toBe(2);
    expect(scoredRatio(3, late)).toBeCloseTo(2 + Math.log2(1.5));
    expect(scoredRatio(4, late)).toBeCloseTo(3);
    expect(scoredRatio(9, late)).toBe(3);
  });
});

describe('median', () => {
  it('handles odd, even and empty lists', () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});

describe('summarizeSignals + compositeScore', () => {
  it('reads weeks twice: how often the goal was reached and by how much', () => {
    const s = summarizeSignals({ weeks: [u(2), u(0.5), u(1), u(1.5)], tinman: [], events: [] }, config);
    expect(s.goalHits).toMatchObject({ units: 4, hits: 3, value: 0.75, counted: true });
    // The score uses the curved shares, the page shows the real ones.
    expect(s.goalPoints.value).toBeCloseTo((1.5 + 0.5 + 1 + curve(1.5)) / 4);
    expect(s.goalPoints.share).toBeCloseTo(1.25);
    expect(s.tinman).toMatchObject({ units: 0, value: null, share: null, counted: false });
  });

  it('gives a near miss its partial credit toward the hit share', () => {
    const near = (ratio: number): PerformanceUnit => ({ ratio, hit: false, credit: 0.5 });
    const s = summarizeSignals({ weeks: [u(1), near(0.95), near(0.7), u(0.3, false)], tinman: [], events: [] }, config);
    // (1 + 0.5 + 0.5 + 0) / 4
    expect(s.goalHits).toMatchObject({ units: 4, hits: 1, near: 2, value: 0.5 });
    expect(s.goalPoints.value).toBeCloseTo((1 + 0.95 + 0.7 + 0.3) / 4);
  });

  it('re-normalises the weights over the signals a member has', () => {
    const s = summarizeSignals({ weeks: [u(1), u(1)], tinman: [], events: [] }, config);
    // Only the two weekly signals count: (0.3 × 1 + 0.2 × 1) / 0.5.
    expect(compositeScore(s, config)).toBeCloseTo(1);
  });

  it('leaves out a signal below its minimum', () => {
    const s = summarizeSignals({ weeks: [u(0)], tinman: [u(1.5)], events: [u(0, false)] }, config);
    expect(s.goalHits.counted).toBe(false);
    expect(s.events.counted).toBe(false);
    expect(compositeScore(s, config)).toBeCloseTo(curve(1.5));
  });

  it('is null with nothing to score', () => {
    const s = summarizeSignals({ weeks: [], tinman: [], events: [] }, config);
    expect(compositeScore(s, config)).toBeNull();
    expect(statusFor(null, config)).toBe('unscored');
  });

  it('weighs every signal when all are present', () => {
    const s = summarizeSignals({
      weeks: [u(2), u(2)], // hits 1.0, points 200% → 1.5
      tinman: [u(1.25)],
      events: [u(1), u(0, false)], // 0.5
    }, config);
    expect(compositeScore(s, config)).toBeCloseTo(0.3 * 1 + 0.2 * 1.5 + 0.3 * curve(1.25) + 0.2 * 0.5);
  });

  it('averages event runs per event when asked, so an event that runs often weighs no more', () => {
    const ev = (group: string, ratio: number): PerformanceUnit => ({ ratio, hit: ratio > 0, group });
    // Six runs of one event at 100%, two of another sat out.
    const events = [...Array.from({ length: 6 }, () => ev('often', 1)), ev('rare', 0), ev('rare', 0)];
    const byRun = summarizeSignals({ weeks: [], tinman: [], events }, config).events;
    expect(byRun.value).toBeCloseTo(6 / 8);
    expect(byRun.share).toBeCloseTo(6 / 8);
    const byEvent = summarizeSignals({ weeks: [], tinman: [], events }, { ...config, eventAveraging: 'event' }).events;
    expect(byEvent.value).toBeCloseTo((1 + 0) / 2);
    expect(byEvent.share).toBeCloseTo((1 + 0) / 2);
    // Counting runs is unchanged: the minimum is still in runs, hits still runs taken part in.
    expect(byEvent).toMatchObject({ units: 8, hits: 6, counted: true });
    // Curved per run, then averaged: 400% scores 200% in its event's mean.
    const curved = summarizeSignals({ weeks: [], tinman: [], events: [ev('a', 4), ev('a', 0), ev('b', 1)] }, { ...config, eventAveraging: 'event' }).events;
    expect(curved.value).toBeCloseTo(((2 + 0) / 2 + 1) / 2);
  });
});

describe('taking part (eventParticipationCredit)', () => {
  it('earns its share of a run whatever the points, the rest by how much', () => {
    const score = eventScore({ ...config, eventParticipationCredit: 0.5 });
    expect(score(u(1))).toBeCloseTo(1);
    expect(score(u(2))).toBeCloseTo(0.5 + 0.5 * 1.5);
    expect(score({ ratio: 0.1, hit: true })).toBeCloseTo(0.55);
    expect(score({ ratio: 0, hit: false })).toBe(0);
    // No credit: how much alone, as before.
    expect(eventScore({ ...config, eventParticipationCredit: 0 })(u(2))).toBeCloseTo(1.5);
  });

  it('ranks many runs at less above few runs at more', () => {
    const c = { ...config, eventParticipationCredit: 0.5 };
    const many = [...Array.from({ length: 9 }, () => ({ ratio: 0.8, hit: true })), { ratio: 0, hit: false }];
    const few = [...Array.from({ length: 5 }, () => ({ ratio: 2, hit: true })), ...Array.from({ length: 5 }, () => ({ ratio: 0, hit: false }))];
    const v = (units: PerformanceUnit[], cfg: PerformanceConfig) => summarizeSignals({ weeks: [], tinman: [], events: units }, cfg).events.value!;
    expect(v(many, c)).toBeGreaterThan(v(few, c));
    // Without it the few big runs won.
    expect(v(few, config)).toBeGreaterThan(v(many, config));
  });
});

describe('guardsFactors', () => {
  const unit = (tier: number, ratio: number, hit = true): PerformanceUnit => ({ ratio, hit, tier });
  const opts = { minPlayers: 2, minRuns: 3 };

  it('is each level\'s median share among runs taken part in; a thin level borrows the nearest, a tie the lower', () => {
    const units = new Map<number, PerformanceUnit[]>([
      [1, [unit(7, 1), unit(7, 0.8), unit(7, 0, false)]],
      [2, [unit(7, 0.6)]],
      [3, [unit(9, 5), unit(9, 7)]],
      [4, [unit(9, 6)]],
      [5, [unit(8, 3)]], // one G8 alone
    ]);
    const f = new Map(guardsFactors(units, opts).map((x) => [x.level, x]));
    expect(f.get(7)).toMatchObject({ factor: 0.8, players: 2, runs: 3, borrowed: false });
    expect(f.get(9)).toMatchObject({ factor: 6, players: 2, runs: 3, borrowed: false });
    // G8 sits between G7 and G9: the tie goes to the lower level.
    expect(f.get(8)).toMatchObject({ factor: 0.8, borrowed: true });
  });

  it('rescales nobody when no level has enough', () => {
    expect(guardsFactors(new Map([[1, [unit(7, 1)]]]), opts)).toEqual([]);
  });

  it('turns a ratio to the run median into one to the level\'s typical; Tin Man\'s hit follows it', () => {
    const units = new Map<number, PerformanceUnit[]>([[1, [unit(9, 3)]], [2, [{ ratio: 3, hit: true, tier: 9 }]]]);
    const factors = [{ level: 9, factor: 6, players: 2, runs: 3, borrowed: false }];
    applyGuardsFactors(new Map([[1, units.get(1)!]]), factors, { hitIsMet: true });
    expect(units.get(1)![0]).toMatchObject({ ratio: 0.5, hit: false });
    applyGuardsFactors(new Map([[2, units.get(2)!]]), factors, { hitIsMet: false });
    expect(units.get(2)![0]).toMatchObject({ ratio: 0.5, hit: true }); // an event's hit is taking part
  });
});

describe('statusFor', () => {
  it('splits at the thresholds', () => {
    expect(statusFor(1.2, config)).toBe('over');
    expect(statusFor(1.19, config)).toBe('on-track');
    expect(statusFor(0.7, config)).toBe('on-track');
    expect(statusFor(0.69, config)).toBe('under');
  });
});

describe('requiredPresentDays', () => {
  it('asks for the timeframe share of a full window', () => {
    expect(requiredPresentDays(30, 0.75, config)).toBe(23);
    expect(requiredPresentDays(91, 0.75, config)).toBe(69);
  });
  it('holds All time to the absolute floor', () => {
    expect(requiredPresentDays(190, 0, config)).toBe(21);
  });
  it('never asks more than the share of a short history', () => {
    // A clan tracked for 16 days: 12, not 16 or 21, so a member who joined a
    // day after tracking began is still shown.
    expect(requiredPresentDays(16, 0.75, config)).toBe(12);
    expect(requiredPresentDays(16, 0, config)).toBe(12);
  });
  it('is 0 for an empty window', () => {
    expect(requiredPresentDays(0, 0.75, config)).toBe(0);
  });
});

describe('guardsLevelOn', () => {
  const ups = [
    { from: 6, by: '2026-08-10' },
    { from: 7, by: '2026-10-01' },
  ];
  it('walks back through level-ups', () => {
    expect(guardsLevelOn('2026-10-15', 8, ups)).toBe(8);
    expect(guardsLevelOn('2026-10-01', 8, ups)).toBe(8);
    expect(guardsLevelOn('2026-09-30', 8, ups)).toBe(7);
    expect(guardsLevelOn('2026-08-09', 8, ups)).toBe(6);
  });
  it('is the current level with no level-ups', () => {
    expect(guardsLevelOn('2026-01-01', 5, [])).toBe(5);
  });
});

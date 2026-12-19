/**
 * Pure scoring for the Performance page: unit ratios → signal values → one
 * score and a status. No database, no clock, so the tests drive it directly.
 * The tunables live in src/config/performance-scoring.ts; the data that feeds
 * this is gathered in src/data/performance.ts.
 */
import {
  PERFORMANCE_SIGNALS,
  type PerformanceConfig,
  type PerformanceSignal,
} from '../config/performance-scoring.js';

/** One measured unit: a closed week, a finished Tin Man run or event run. */
export interface PerformanceUnit {
  /** Actual over expected, uncapped (the real share). 1 = exactly met. */
  ratio: number;
  /** Goal reached, target reached, or (events) took part. */
  hit: boolean;
  /**
   * What the unit counts toward a hit share (goalHits): 1 for a hit, partial
   * for a near miss. Absent = 1 for a hit, 0 otherwise.
   */
  credit?: number;
  /** Which event an event run is of, for `eventAveraging: 'event'`. */
  group?: string;
  /** The member's guards level on the unit's day, for `guardsBenchmark`. */
  tier?: number;
}

export interface SignalSummary {
  units: number;
  hits: number;
  /** Units that missed but earned partial credit (near misses). */
  near: number;
  /**
   * What the score uses: the mean of the SCORED unit ratios (see scoredRatio),
   * or for goalHits the hit share. Null with no units.
   */
  value: number | null;
  /**
   * Mean of the REAL unit ratios, uncurved and uncapped — what the page shows
   * as "% of the goal / target / median". Null with no units.
   */
  share: number | null;
  /**
   * `share` over the units hit only — for events, how much they scored in the
   * runs they took part in. Null with none hit.
   */
  shareWhenHit: number | null;
  /** Has enough units (config.minUnits) to count toward the score. */
  counted: boolean;
}

export type PerformanceStatus = 'over' | 'on-track' | 'under' | 'unscored';

/**
 * actual / expected, uncapped. Never negative. An expectation of zero or less
 * can't be measured against and must be filtered out by the caller.
 */
export function unitRatio(actual: number, expected: number): number {
  if (!(expected > 0)) throw new Error(`unitRatio: expected must be > 0, got ${expected}`);
  return Math.max(actual, 0) / expected;
}

/**
 * What one unit's real share counts for in the score. Up to `overCurve.from`
 * it counts as it is; above, every doubling adds `overCurve.perDoubling`
 * (from 1 at 0.5: 200% → 150%, 400% → 200%), and nothing counts for more than
 * `ratioCap`.
 */
export function scoredRatio(ratio: number, config: Pick<PerformanceConfig, 'overCurve' | 'ratioCap'>): number {
  const share = Math.max(ratio, 0);
  const c = config.overCurve;
  const curved = c && share > c.from ? c.from + c.perDoubling * Math.log2(share / c.from) : share;
  return Math.min(curved, config.ratioCap);
}

/** Median of a list, or null when it is empty. */
export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const creditOf = (u: PerformanceUnit) => u.credit ?? (u.hit ? 1 : 0);

const mean = (units: PerformanceUnit[], of: (u: PerformanceUnit) => number) =>
  units.reduce((s, u) => s + of(u), 0) / units.length;

/** Mean of each group's mean (units without a group form one group): every group counts the same. */
const meanOfGroups = (units: PerformanceUnit[], of: (u: PerformanceUnit) => number) => {
  const groups = new Map<string, PerformanceUnit[]>();
  for (const u of units) {
    const list = groups.get(u.group ?? '');
    if (list) list.push(u);
    else groups.set(u.group ?? '', [u]);
  }
  let sum = 0;
  for (const list of groups.values()) sum += mean(list, of);
  return sum / groups.size;
};

function summarize(
  units: PerformanceUnit[], value: (u: PerformanceUnit) => number, minUnits: number, byGroup = false,
): SignalSummary {
  const any = units.length > 0;
  const avg = byGroup ? meanOfGroups : mean;
  const hit = units.filter((u) => u.hit);
  return {
    units: units.length,
    hits: hit.length,
    near: units.filter((u) => !u.hit && creditOf(u) > 0).length,
    value: any ? avg(units, value) : null,
    share: any ? avg(units, (u) => u.ratio) : null,
    shareWhenHit: hit.length ? avg(hit, (u) => u.ratio) : null,
    counted: units.length >= minUnits && any,
  };
}

/**
 * Every signal for one member from their units. Weeks feed two signals: how
 * often the goal was reached (goalHits) and by how much (goalPoints). Event
 * runs are averaged per event first under `eventAveraging: 'event'`, and
 * taking part earns `eventParticipationCredit` of a run, how much the rest.
 */
export function summarizeSignals(
  units: { weeks: PerformanceUnit[]; tinman: PerformanceUnit[]; events: PerformanceUnit[] },
  config: PerformanceConfig,
): Record<PerformanceSignal, SignalSummary> {
  const scored = (u: PerformanceUnit) => scoredRatio(u.ratio, config);
  return {
    goalHits: summarize(units.weeks, creditOf, config.minUnits.goalHits),
    goalPoints: summarize(units.weeks, scored, config.minUnits.goalPoints),
    tinman: summarize(units.tinman, scored, config.minUnits.tinman),
    events: summarize(units.events, eventScore(config), config.minUnits.events, config.eventAveraging === 'event'),
  };
}

/**
 * One event run's score: 0 sat out; taken part, `eventParticipationCredit`
 * for being there and the rest for how much (its share on the curve).
 */
export function eventScore(
  config: Pick<PerformanceConfig, 'overCurve' | 'ratioCap' | 'eventParticipationCredit'>,
): (u: PerformanceUnit) => number {
  const c = config.eventParticipationCredit;
  return (u) => (u.hit ? c + (1 - c) * scoredRatio(u.ratio, config) : 0);
}

/** A guards level's typical share of the run median over a timeframe's runs (guardsBenchmark). */
export interface GuardsFactor {
  level: number;
  factor: number;
  /** Members at the level, and their runs taken part in, the factor is from. */
  players: number;
  runs: number;
  /** Too few of its own: the nearest level's factor. */
  borrowed: boolean;
}

/**
 * Each guards level's typical share of the run median: the median of its
 * members' ratios in the runs they took part in (`tier` on each unit). A
 * level with fewer than `minPlayers` members or `minRuns` such runs borrows
 * the nearest level's that has them (a tie: the lower). Empty when no level
 * has enough: then nobody is rescaled.
 */
export function guardsFactors(
  units: ReadonlyMap<number, readonly PerformanceUnit[]>,
  opts: { minPlayers: number; minRuns: number },
): GuardsFactor[] {
  const byLevel = new Map<number, { ratios: number[]; players: Set<number> }>();
  for (const [memberId, list] of units) {
    for (const u of list) {
      if (!u.hit || u.tier === undefined) continue;
      let l = byLevel.get(u.tier);
      if (!l) byLevel.set(u.tier, (l = { ratios: [], players: new Set() }));
      l.ratios.push(u.ratio);
      l.players.add(memberId);
    }
  }
  const own = new Map<number, number>();
  for (const [level, l] of byLevel) {
    if (l.players.size >= opts.minPlayers && l.ratios.length >= opts.minRuns) own.set(level, median(l.ratios)!);
  }
  if (!own.size) return [];
  const qualified = [...own.keys()].sort((a, b) => a - b);
  const levels = [...new Set([...byLevel.keys(), ...[...units.values()].flatMap((l) => l.flatMap((u) => (u.tier === undefined ? [] : [u.tier])))])]
    .sort((a, b) => a - b);
  return levels.map((level) => {
    const l = byLevel.get(level);
    const from = own.has(level)
      ? level
      : qualified.reduce((best, q) => (Math.abs(q - level) < Math.abs(best - level) ? q : best), qualified[0]);
    return { level, factor: own.get(from)!, players: l?.players.size ?? 0, runs: l?.ratios.length ?? 0, borrowed: from !== level };
  });
}

/**
 * Rescale every unit to its guards level's factor: a ratio to the run median
 * becomes a ratio to what the level typically scores. `hitIsMet`: the unit's
 * hit means "met its expectation" (Tin Man), so it follows the new ratio; an
 * event's hit is taking part and stays.
 */
export function applyGuardsFactors(
  units: ReadonlyMap<number, PerformanceUnit[]>,
  factors: readonly GuardsFactor[],
  opts: { hitIsMet: boolean },
): void {
  if (!factors.length) return;
  const byLevel = new Map(factors.map((f) => [f.level, f.factor]));
  for (const list of units.values()) {
    for (const u of list) {
      const f = u.tier === undefined ? undefined : byLevel.get(u.tier);
      if (!f || !(f > 0)) continue;
      u.ratio /= f;
      if (opts.hitIsMet) u.hit = u.ratio >= 1;
    }
  }
}

/**
 * Weighted mean of the counted signals, the weights re-normalised over them.
 * Null when no signal counts (or every counted signal weighs 0).
 */
export function compositeScore(
  signals: Record<PerformanceSignal, SignalSummary>,
  config: PerformanceConfig,
): number | null {
  let sum = 0;
  let weight = 0;
  for (const key of PERFORMANCE_SIGNALS) {
    const s = signals[key];
    const w = config.weights[key];
    if (!s.counted || s.value === null || !(w > 0)) continue;
    sum += s.value * w;
    weight += w;
  }
  return weight > 0 ? sum / weight : null;
}

export function statusFor(score: number | null, config: PerformanceConfig): PerformanceStatus {
  if (score === null) return 'unscored';
  if (score >= config.overThreshold) return 'over';
  if (score < config.underThreshold) return 'under';
  return 'on-track';
}

/**
 * Days a member must have been in the clan to be shown for a window of
 * `windowDays`: the timeframe's share of the window, and at least the absolute
 * floor — the floor itself capped at the same share of the window, so a clan
 * tracked for only a couple of weeks still gets a page.
 */
export function requiredPresentDays(windowDays: number, minCoverage: number, config: PerformanceConfig): number {
  if (windowDays <= 0) return 0;
  const share = Math.ceil(windowDays * minCoverage);
  const floor = Math.min(config.minPresentDays, Math.ceil(windowDays * config.minPresentDaysMaxShare));
  return Math.max(share, floor);
}

/**
 * Guards level on `day`, from the current level and its level-ups:
 * before a level-up was first seen, the member was still at the old level.
 */
export function guardsLevelOn(
  day: string,
  current: number,
  levelUps: ReadonlyArray<{ from: number; by: string }>,
): number {
  let level = current;
  for (let i = levelUps.length - 1; i >= 0; i--) {
    if (day < levelUps[i].by) level = levelUps[i].from;
  }
  return level;
}

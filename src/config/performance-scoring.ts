/**
 * Performance page scoring — every tunable in one place.
 *
 * The Performance page (admins only) ranks members against what the clan
 * expects of them and names the over- and underachievers. How much each signal
 * counts is expected to move as the clan uses it, so nothing about the scoring
 * lives anywhere else: change a number here, run `npm run build` (the guard in
 * tests/config/performance-scoring.test.ts checks the values are coherent), ship.
 *
 * How a score is built (see src/data/performance-score.ts):
 *
 *  - Each SIGNAL is measured per unit: a closed clan week, a finished Tin Man
 *    run, a finished event run. A unit only counts for a member who was in the
 *    clan for the whole of it, so a mid-week joiner is never held to that week.
 *  - A unit's SHARE of its expectation (1.0 = exactly met) is scored on a
 *    curve: as it is up to `overCurve.from` (100%), then each doubling adds
 *    `overCurve.perDoubling`, capped at `ratioCap`. So 400% stands out from
 *    200%, yet one huge week still can't hide a string of empty ones.
 *  - A signal's value is the mean of its scored units; it only counts once the
 *    member has `minUnits` of it in the window. The page shows the real
 *    shares beside it, uncurved.
 *  - The SCORE is the weighted mean of the signals the member has, the weights
 *    re-normalised over those. 1.0 (shown as 100%) = meeting every expectation.
 *
 * A Seasonal Kingdom clan is scored by SEASONAL_KINGDOM_PERFORMANCE_CONFIG:
 * the same signals and weights, but Tin Man against each run's median player
 * (an SK sets no targets), the SK's own events (its forest hunts and
 * tournaments included) each counting the same, and timeframes that fit a
 * 90-day season. See its comment for why.
 *
 * Later, admins may get to set weights per clan. `resolvePerformanceConfig` is
 * the one place that would merge such an override over these defaults (e.g. a
 * JSON column on `clans`, as `ancient_planner_defaults` does); every caller
 * already goes through it, and the page renders the weights from the API
 * response rather than from its own copy, so nothing else would need to change.
 */

import { SEASON_EVENT_CODES } from './season-events.js';

export const PERFORMANCE_SIGNALS = ['goalHits', 'goalPoints', 'tinman', 'events'] as const;
export type PerformanceSignal = (typeof PERFORMANCE_SIGNALS)[number];

export interface PerformanceTimeframe {
  key: string;
  /** Rolling length in game days, ending today; null = since the clan's data starts. */
  days: number | null;
  /**
   * Share of the window a member must have been in the clan for to be shown at
   * all. Measured against the part of the window the clan has data for, so a
   * 12-month view of a clan tracked for 6 months doesn't exclude everyone.
   */
  minCoverage: number;
  /**
   * Per-signal minimums for this timeframe, over the config-wide `minUnits`. A
   * longer window should see more of a signal before judging on it: 2 Tin Man
   * runs say something about a month, not about a year (~60 runs).
   */
  minUnits?: Partial<Record<PerformanceSignal, number>>;
}

export interface PerformanceConfig {
  /**
   * Relative weight of each signal in the score. They needn't sum to 1: the
   * score divides by the sum of the weights of the signals a member HAS, so a
   * clan with no weekly goal (or no Tin Man pastes) is scored on the rest.
   *
   *  - goalHits:   share of closed weeks the member reached the weekly points
   *                goal (the Leaderboard's goal) — the consistency signal. A
   *                near miss earns partial credit (goalNearMiss).
   *  - goalPoints: their weekly points as a share of that goal, scored on the
   *                `overCurve` — the "by how much" signal, so going over the
   *                goal counts.
   *  - tinman:     Tin Man points per finished run against their guards tier's
   *                target (the Ancient planner targets pasted on Events → Ancients).
   *  - events:     points per finished event run against the clan's median
   *                participant in that run; a run sat out counts as 0
   *                (averaged per `eventAveraging`).
   *
   * goalPoints weighs the same as tinman (both 0.3) so beating the weekly goal
   * lifts a score exactly as much as beating a Tin Man target by the same
   * share. Until 2026-11-08 it was goalHits 0.3 / goalPoints 0.2: goalHits tops
   * out at 100%, so a member at 176% of the goal every single week scored 117%
   * and could not reach Overachiever, while 176% of a Tin Man target could.
   */
  weights: Record<PerformanceSignal, number>;
  /**
   * Fewest units a signal needs before it counts toward the score. A timeframe
   * can raise (or lower) these with its own `minUnits`.
   */
  minUnits: Record<PerformanceSignal, number>;
  /**
   * Partial credit toward `goalHits` for a week that misses the goal but gets
   * close: a week that reaches `from` of its goal counts as `credit` of a hit.
   * Null = met or not met only.
   *
   * Until Nov 20 2026 `from` was the clan's "amber from %" setting (66% unless
   * changed), the Leaderboard's "close to goal" colour. Amber means "on pace"
   * now, which a finished week no longer has, so the near-miss line is this
   * page's own and lives here with the rest of its tuning.
   */
  goalNearMiss: { from: number; credit: number } | null;
  /**
   * How a unit's share ABOVE `from` turns into score. Up to `from` a share
   * scores as it is (half the goal = 50%). Above it, every doubling adds
   * `perDoubling`: from 1 at 0.5, 200% of the goal scores 150% and 400%
   * scores 200% (= `ratioCap`). Null = a share scores as it is, up to the cap.
   *
   * Since 2026-11-11, at the clan's request. Before that it was linear up to
   * the 200% cap: 210% of a target scored the same as 500%, and SIK had 19 of
   * 93 members over 120%, bunched at 116–153%. On SIK's live data the curve
   * leaves 7 overachievers, the ones big across the board, and the 5 members
   * it newly drops under 70% were weak on Tin Man and events, held up only
   * by weekly points. A unit still counts for at most 200%.
   *
   * Compared then and kept as the alternative: `from: 2` with a 300% cap
   * (nobody loses points; the top is raised instead). It flagged MORE
   * overachievers (SIK 19 → 24–27), the opposite of what the clan wanted.
   */
  overCurve: { from: number; perDoubling: number } | null;
  /** The most one unit can score (2 = 200%), after `overCurve`. */
  ratioCap: number;
  /** Score at or above this → Overachiever. */
  overThreshold: number;
  /** Score below this → Underachiever. */
  underThreshold: number;
  /**
   * Absolute floor on days in the clan, on top of a timeframe's minCoverage —
   * mostly for All time, which has no coverage share (a member there 2 months
   * of the clan's 6 is a fair All-time row; one there 3 days is not).
   */
  minPresentDays: number;
  /**
   * The floor never asks for more than this share of the window, so a clan
   * tracked for two weeks still gets a page rather than an empty one.
   */
  minPresentDaysMaxShare: number;
  timeframes: PerformanceTimeframe[];
  /** Default timeframe key. */
  defaultTimeframe: string;
  /**
   * Events (EVENT_CATALOG keys) whose runs count toward `events`. Left out on
   * purpose: Triumphal (purchases, not play), Citadels and Heroics (always on,
   * already inside the weekly points), and Runics (dropped 2026-11-05 at the
   * clan's request).
   */
  participationEvents: string[];
  /**
   * Game events (by the game's code, game_event_runs.code) whose runs count
   * toward `events` too, run by run on the game's Clan members tab — a
   * Seasonal Kingdom's own events (config/season-events.ts; each also has an
   * Events tab). A run counts only when it was read within
   * FINAL_READ_WITHIN_S of its end: earlier, its points are partway.
   */
  participationGameEvents: readonly string[];
  /**
   * How the `events` signal averages its runs:
   *
   *  - 'run': every run counts the same, so an event that runs more often
   *    weighs more.
   *  - 'event': each event's runs are averaged first, then the events — every
   *    event counts the same however often it runs.
   */
  eventAveraging: 'run' | 'event';
  /**
   * The share of an event run's score a member earns just by taking part;
   * the rest is how much they scored (its share of the expectation, on the
   * curve). 0.5: taking part at the expectation counts 100%, at twice it
   * 125%, a token hit 50%+, a run sat out 0. 0 = how much alone, where one
   * huge run makes up for several missed (SK7, Dec 19 2026: a member in 26 of
   * 48 runs at 162% outscored one in 44 at 98%).
   */
  eventParticipationCredit: number;
  /**
   * The runs measured against their median player (every event run; Tin Man
   * with `tinmanBenchmark: 'median'`) hold each guards level to what that
   * level typically scores instead: its median share of the run median, over
   * the timeframe's runs. A level with fewer than `minPlayers` members or
   * `minRuns` runs taken part in borrows the nearest level's that has them.
   * Null = the run median for everyone.
   *
   * Why: a G9 out-damages a G7 by far more than effort explains. SK7, a
   * month to Dec 18 2026, events: G7 0.85x the run median, G8 2.4x, G9 13x;
   * a G9 at their level's typical read 2,383%.
   */
  guardsBenchmark: { minPlayers: number; minRuns: number } | null;
  /** Guards level assumed when a member's is unknown — the Tin Man table's G7. */
  assumedGuardsLevel: number;
  /**
   * What a Tin Man run is measured against:
   *
   *  - 'target': the target for the member's tier, pasted on Events → Ancients
   *    (a run without targets: see `tinmanMedianFallback`).
   *  - 'median': the run's median scoring player, whatever targets say. For a
   *    Seasonal Kingdom, which sets none (see SEASONAL_KINGDOM_PERFORMANCE_CONFIG).
   */
  tinmanBenchmark: 'target' | 'median';
  /**
   * A Tin Man run with no targets pasted is measured against the median
   * scoring player instead, rather than dropped. False drops it. Only read
   * with `tinmanBenchmark: 'target'`.
   *
   * Off since 2026-11-05: Tin Man points are so skewed that the median is far
   * below what the clans' targets ask (CWB: median ~200k against a 1.11M G7
   * target), so a run without targets put a third of the clan at the 200% cap.
   */
  tinmanMedianFallback: boolean;
  /**
   * Weekly goal multiplier by guards level (level → factor; missing = 1), for
   * holding higher guards to a bigger weekly target than lower ones. All 1
   * today: the clans' goals are flat.
   */
  weeklyGoalScaleByGuards: Partial<Record<number, number>>;
}

export const DEFAULT_PERFORMANCE_CONFIG: PerformanceConfig = {
  weights: {
    goalHits: 0.2,
    goalPoints: 0.3,
    tinman: 0.3,
    events: 0.2,
  },
  minUnits: {
    goalHits: 2,
    goalPoints: 2,
    tinman: 2,
    events: 2,
  },
  goalNearMiss: { from: 0.66, credit: 0.5 },
  overCurve: { from: 1, perDoubling: 0.5 },
  ratioCap: 2,
  overThreshold: 1.2,
  underThreshold: 0.7,
  minPresentDays: 21,
  minPresentDaysMaxShare: 0.75,
  timeframes: [
    // Tin Man runs with targets: Ancients runs every 6 days (~5 a month), and
    // the minimum stays well under that so a few unpasted runs don't knock
    // Tin Man out of a long timeframe.
    { key: 'month', days: 30, minCoverage: 0.75, minUnits: { tinman: 2 } },
    { key: 'quarter', days: 91, minCoverage: 0.75, minUnits: { tinman: 4 } },
    { key: 'half', days: 182, minCoverage: 0.75, minUnits: { tinman: 6 } },
    { key: 'year', days: 365, minCoverage: 0.75, minUnits: { tinman: 8 } },
    { key: 'all', days: null, minCoverage: 0, minUnits: { tinman: 8 } },
  ],
  defaultTimeframe: 'month',
  participationEvents: [
    'ancients', 'ragnarok', 'olympus', 'dark-omens',
    'doomsday', 'arachnes-swarm', 'hell-forge', 'sands-of-eternity',
  ],
  participationGameEvents: [],
  eventAveraging: 'run',
  eventParticipationCredit: 0,
  guardsBenchmark: null,
  assumedGuardsLevel: 7,
  tinmanBenchmark: 'target',
  tinmanMedianFallback: false,
  weeklyGoalScaleByGuards: {},
};

/**
 * A Seasonal Kingdom clan's scoring (Dec 19 2026). Weights and thresholds are
 * the defaults; five things differ.
 *
 *  - Tin Man against the run's median player (`tinmanBenchmark: 'median'`).
 *    An SK sets no Tin Man targets: the clan's flat 100,000 for every tier
 *    was only a placeholder, and against it a real run read as 22,119%, so
 *    nearly everyone sat at the 200% cap and 33 of SK7's 76 scored members
 *    were overachievers. How much a member hits the Tin Man is still the point
 *    ("it shows how seriously you take SK", the clan's words), so the run is
 *    measured, against its median. A fixed number would go stale anyway: SK7's
 *    median went from 75k to 905k in its first three weeks. It is no more
 *    skewed than a normal kingdom's (Dec 3 backup: per run about a tenth of
 *    SK7 at 400%+ of the median and a fifth under half, as in SIK), so the
 *    reason the median fallback is off for targeted clans doesn't apply.
 *  - The events are the SK's own. No Ancients: it is scored by its Tin Man
 *    totals against the same median, so it would count the same number a
 *    second time. Armageddon and Shadow Invasion, which run every few days
 *    there (13 and 6 runs in SK7's first month). And the season's own events,
 *    the forest hunts and tournaments (Doomtree Invasion, Forest Fury, Forest
 *    Renegades … config/season-events.ts), on the game's Clan members tab,
 *    each run read in its last minutes for its final points.
 *  - Each event counts the same, however often it runs (`eventAveraging:
 *    'event'`). Run by run, the eight season events (~24 runs a month each)
 *    would be ~80% of the signal, and Doomsday's 12 runs a month would count
 *    twice what Ragnarök's 6 do.
 *  - Taking part counts most, and each guards level is held to its own
 *    (Dec 19 2026, the clan: "participating in almost double the amount I
 *    did, but less damage average per event, would be a lot better", and "a
 *    G8 or G9 will always do a lot more damage than G7"). Taking part earns
 *    half of an event run (`eventParticipationCredit`), and every run
 *    measured against its median — events and Tin Man — holds a member to
 *    what their guards level typically scores (`guardsBenchmark`). On live
 *    SK7 data (a month to Dec 18): the member in 44 of 48 runs at 98% now
 *    outscores the one in 26 at 162% (93% to 65%, was 85% to 71%), and how
 *    much a member takes part ranks with their events score far more
 *    closely (Spearman 0.61 → 0.83).
 *  - Timeframes for a 90-day season. Three, six and twelve months and All
 *    time all showed the same window, the whole season; a fortnight is the
 *    short view instead (two clan weeks, two or three 5-day Tin Man
 *    cycles). A clan's data in a SK starts with its season, so Season is
 *    everything the clan has.
 */
export const SEASONAL_KINGDOM_PERFORMANCE_CONFIG: PerformanceConfig = {
  ...DEFAULT_PERFORMANCE_CONFIG,
  tinmanBenchmark: 'median',
  participationEvents: [
    ...DEFAULT_PERFORMANCE_CONFIG.participationEvents.filter((key) => key !== 'ancients'),
    'armageddon', 'shadow-invasion',
  ],
  participationGameEvents: SEASON_EVENT_CODES,
  eventAveraging: 'event',
  eventParticipationCredit: 0.5,
  guardsBenchmark: { minPlayers: 3, minRuns: 10 },
  timeframes: [
    { key: 'fortnight', days: 14, minCoverage: 0.75, minUnits: { tinman: 2 } },
    { key: 'month', days: 30, minCoverage: 0.75, minUnits: { tinman: 3 } },
    { key: 'season', days: null, minCoverage: 0, minUnits: { tinman: 4 } },
  ],
  defaultTimeframe: 'month',
};

/**
 * The scoring config for one clan: the Seasonal Kingdom one for an SK clan,
 * else the defaults. Still the hook for a per-clan override (see the file header).
 */
export function resolvePerformanceConfig(clan: { seasonalKingdom: boolean }): PerformanceConfig {
  return clan.seasonalKingdom ? SEASONAL_KINGDOM_PERFORMANCE_CONFIG : DEFAULT_PERFORMANCE_CONFIG;
}

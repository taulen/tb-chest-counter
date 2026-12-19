"use strict";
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
Object.defineProperty(exports, "__esModule", { value: true });
exports.SEASONAL_KINGDOM_PERFORMANCE_CONFIG = exports.DEFAULT_PERFORMANCE_CONFIG = exports.PERFORMANCE_SIGNALS = void 0;
exports.resolvePerformanceConfig = resolvePerformanceConfig;
const season_events_js_1 = require("./season-events.js");
exports.PERFORMANCE_SIGNALS = ['goalHits', 'goalPoints', 'tinman', 'events'];
exports.DEFAULT_PERFORMANCE_CONFIG = {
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
exports.SEASONAL_KINGDOM_PERFORMANCE_CONFIG = {
    ...exports.DEFAULT_PERFORMANCE_CONFIG,
    tinmanBenchmark: 'median',
    participationEvents: [
        ...exports.DEFAULT_PERFORMANCE_CONFIG.participationEvents.filter((key) => key !== 'ancients'),
        'armageddon', 'shadow-invasion',
    ],
    participationGameEvents: season_events_js_1.SEASON_EVENT_CODES,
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
function resolvePerformanceConfig(clan) {
    return clan.seasonalKingdom ? exports.SEASONAL_KINGDOM_PERFORMANCE_CONFIG : exports.DEFAULT_PERFORMANCE_CONFIG;
}
//# sourceMappingURL=performance-scoring.js.map
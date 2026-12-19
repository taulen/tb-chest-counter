"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.unitRatio = unitRatio;
exports.scoredRatio = scoredRatio;
exports.median = median;
exports.summarizeSignals = summarizeSignals;
exports.eventScore = eventScore;
exports.guardsFactors = guardsFactors;
exports.applyGuardsFactors = applyGuardsFactors;
exports.compositeScore = compositeScore;
exports.statusFor = statusFor;
exports.requiredPresentDays = requiredPresentDays;
exports.guardsLevelOn = guardsLevelOn;
/**
 * Pure scoring for the Performance page: unit ratios → signal values → one
 * score and a status. No database, no clock, so the tests drive it directly.
 * The tunables live in src/config/performance-scoring.ts; the data that feeds
 * this is gathered in src/data/performance.ts.
 */
const performance_scoring_js_1 = require("../config/performance-scoring.js");
/**
 * actual / expected, uncapped. Never negative. An expectation of zero or less
 * can't be measured against and must be filtered out by the caller.
 */
function unitRatio(actual, expected) {
    if (!(expected > 0))
        throw new Error(`unitRatio: expected must be > 0, got ${expected}`);
    return Math.max(actual, 0) / expected;
}
/**
 * What one unit's real share counts for in the score. Up to `overCurve.from`
 * it counts as it is; above, every doubling adds `overCurve.perDoubling`
 * (from 1 at 0.5: 200% → 150%, 400% → 200%), and nothing counts for more than
 * `ratioCap`.
 */
function scoredRatio(ratio, config) {
    const share = Math.max(ratio, 0);
    const c = config.overCurve;
    const curved = c && share > c.from ? c.from + c.perDoubling * Math.log2(share / c.from) : share;
    return Math.min(curved, config.ratioCap);
}
/** Median of a list, or null when it is empty. */
function median(values) {
    if (values.length === 0)
        return null;
    const s = [...values].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
const creditOf = (u) => u.credit ?? (u.hit ? 1 : 0);
const mean = (units, of) => units.reduce((s, u) => s + of(u), 0) / units.length;
/** Mean of each group's mean (units without a group form one group): every group counts the same. */
const meanOfGroups = (units, of) => {
    const groups = new Map();
    for (const u of units) {
        const list = groups.get(u.group ?? '');
        if (list)
            list.push(u);
        else
            groups.set(u.group ?? '', [u]);
    }
    let sum = 0;
    for (const list of groups.values())
        sum += mean(list, of);
    return sum / groups.size;
};
function summarize(units, value, minUnits, byGroup = false) {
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
function summarizeSignals(units, config) {
    const scored = (u) => scoredRatio(u.ratio, config);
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
function eventScore(config) {
    const c = config.eventParticipationCredit;
    return (u) => (u.hit ? c + (1 - c) * scoredRatio(u.ratio, config) : 0);
}
/**
 * Each guards level's typical share of the run median: the median of its
 * members' ratios in the runs they took part in (`tier` on each unit). A
 * level with fewer than `minPlayers` members or `minRuns` such runs borrows
 * the nearest level's that has them (a tie: the lower). Empty when no level
 * has enough: then nobody is rescaled.
 */
function guardsFactors(units, opts) {
    const byLevel = new Map();
    for (const [memberId, list] of units) {
        for (const u of list) {
            if (!u.hit || u.tier === undefined)
                continue;
            let l = byLevel.get(u.tier);
            if (!l)
                byLevel.set(u.tier, (l = { ratios: [], players: new Set() }));
            l.ratios.push(u.ratio);
            l.players.add(memberId);
        }
    }
    const own = new Map();
    for (const [level, l] of byLevel) {
        if (l.players.size >= opts.minPlayers && l.ratios.length >= opts.minRuns)
            own.set(level, median(l.ratios));
    }
    if (!own.size)
        return [];
    const qualified = [...own.keys()].sort((a, b) => a - b);
    const levels = [...new Set([...byLevel.keys(), ...[...units.values()].flatMap((l) => l.flatMap((u) => (u.tier === undefined ? [] : [u.tier])))])]
        .sort((a, b) => a - b);
    return levels.map((level) => {
        const l = byLevel.get(level);
        const from = own.has(level)
            ? level
            : qualified.reduce((best, q) => (Math.abs(q - level) < Math.abs(best - level) ? q : best), qualified[0]);
        return { level, factor: own.get(from), players: l?.players.size ?? 0, runs: l?.ratios.length ?? 0, borrowed: from !== level };
    });
}
/**
 * Rescale every unit to its guards level's factor: a ratio to the run median
 * becomes a ratio to what the level typically scores. `hitIsMet`: the unit's
 * hit means "met its expectation" (Tin Man), so it follows the new ratio; an
 * event's hit is taking part and stays.
 */
function applyGuardsFactors(units, factors, opts) {
    if (!factors.length)
        return;
    const byLevel = new Map(factors.map((f) => [f.level, f.factor]));
    for (const list of units.values()) {
        for (const u of list) {
            const f = u.tier === undefined ? undefined : byLevel.get(u.tier);
            if (!f || !(f > 0))
                continue;
            u.ratio /= f;
            if (opts.hitIsMet)
                u.hit = u.ratio >= 1;
        }
    }
}
/**
 * Weighted mean of the counted signals, the weights re-normalised over them.
 * Null when no signal counts (or every counted signal weighs 0).
 */
function compositeScore(signals, config) {
    let sum = 0;
    let weight = 0;
    for (const key of performance_scoring_js_1.PERFORMANCE_SIGNALS) {
        const s = signals[key];
        const w = config.weights[key];
        if (!s.counted || s.value === null || !(w > 0))
            continue;
        sum += s.value * w;
        weight += w;
    }
    return weight > 0 ? sum / weight : null;
}
function statusFor(score, config) {
    if (score === null)
        return 'unscored';
    if (score >= config.overThreshold)
        return 'over';
    if (score < config.underThreshold)
        return 'under';
    return 'on-track';
}
/**
 * Days a member must have been in the clan to be shown for a window of
 * `windowDays`: the timeframe's share of the window, and at least the absolute
 * floor — the floor itself capped at the same share of the window, so a clan
 * tracked for only a couple of weeks still gets a page.
 */
function requiredPresentDays(windowDays, minCoverage, config) {
    if (windowDays <= 0)
        return 0;
    const share = Math.ceil(windowDays * minCoverage);
    const floor = Math.min(config.minPresentDays, Math.ceil(windowDays * config.minPresentDaysMaxShare));
    return Math.max(share, floor);
}
/**
 * Guards level on `day`, from the current level and its level-ups:
 * before a level-up was first seen, the member was still at the old level.
 */
function guardsLevelOn(day, current, levelUps) {
    let level = current;
    for (let i = levelUps.length - 1; i >= 0; i--) {
        if (day < levelUps[i].by)
            level = levelUps[i].from;
    }
    return level;
}
//# sourceMappingURL=performance-score.js.map
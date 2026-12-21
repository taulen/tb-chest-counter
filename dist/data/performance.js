"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.memberTenureStart = memberTenureStart;
exports.getPerformanceReport = getPerformanceReport;
/**
 * The Performance page's report: every active member scored against what the
 * clan expects of them over a timeframe, so admins can see who overachieves
 * and who falls short.
 *
 * Signals, scoring and every threshold are in src/config/performance-scoring.ts
 * (the tunables) and src/data/performance-score.ts (the pure maths). This file
 * only gathers the units:
 *
 *  - Weeks: the clan's closed game weeks (its own week start, Sunday or Tinman
 *    to Tinman), each member's earned points against the Leaderboard's weekly
 *    goal. Same numbers as the Leaderboard: chest_daily_summary's earned
 *    points, clan rewards out.
 *  - Tin Man runs: the run total against the run's target for the member's
 *    tier on that run's day (ancientTierOn: T9, else their guards level, from
 *    their research); never-read research = the configured assumed level. A
 *    Seasonal Kingdom clan has no targets: its runs are measured against the
 *    run's median scoring player (tinmanBenchmark, performance-scoring.ts).
 *  - Event runs: each finished run of the configured events, on the event's
 *    own result when there is one (member-events.ts eventRunRanking: the
 *    scores of Olympus, Ragnarok and Dark Omens, the game's standings of the
 *    others — the epic events' from the journal), else on chests, against the
 *    run's median participant. Sitting a run out is 0. A Seasonal Kingdom's
 *    own events (its forest hunts and tournaments) are counted by the game's
 *    code: each of their runs is the game's run, on its Clan members tab,
 *    counted only when read in its last minutes (config/season-events.ts).
 *
 * With `guardsBenchmark` (a Seasonal Kingdom) every run measured against its
 * median player is rescaled to what the member's guards level typically
 * scores over the timeframe (guardsFactors in performance-score.ts), and an
 * event run's score is part taking part (`eventParticipationCredit`).
 *
 * A unit is "in" a timeframe when it ENDED inside it, and counts for a member
 * only if they were in the clan for the whole of it — so a member who joined
 * mid-week is never held to that week, and the windows need no pro-rating.
 *
 * Tenure ("in the clan since") is the earliest of `members.first_seen`, their
 * first chest and their first might reading. `first_seen` alone is the
 * SURVIVING row's date after a player merge, i.e. the new nick's; the chests
 * and readings a merge repoints keep the old nick's history.
 */
const database_js_1 = require("./database.js");
const performance_scoring_js_1 = require("../config/performance-scoring.js");
const event_catalog_js_1 = require("../config/event-catalog.js");
const chest_summary_repo_js_1 = require("./repositories/chest-summary-repo.js");
const guards_repo_js_1 = require("./repositories/guards-repo.js");
const tinmanRepo = __importStar(require("./repositories/tinman-repo.js"));
const event_scores_js_1 = require("./event-scores.js");
const member_events_js_1 = require("./member-events.js");
const game_event_ranking_js_1 = require("./game-event-ranking.js");
const game_event_repo_js_1 = require("./repositories/game-event-repo.js");
const season_events_js_1 = require("../config/season-events.js");
const event_calendar_js_1 = require("../external/event-calendar.js");
const game_day_js_1 = require("../utils/game-day.js");
const ttl_cache_js_1 = require("../utils/ttl-cache.js");
const weekly_goal_js_1 = require("../utils/weekly-goal.js");
const goal_history_js_1 = require("./goal-history.js");
const tinman_parse_js_1 = require("./tinman-parse.js");
const performance_score_js_1 = require("./performance-score.js");
/**
 * Dropped under this same literal by notifyChestDataChanged (chest-summary-repo),
 * and every Tin Man write (tinman-repo). Guards levels change with a scan's
 * research reads, which the TTL covers.
 */
const CACHE_PREFIX = 'performance:';
const CACHE_TTL_MS = 5 * 60 * 1000;
/** Far more closed weeks than any clan has; only a guard on the walk back. */
const MAX_WEEKS = 600;
function addDays(day, n) {
    const d = new Date(`${day}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
}
const minDay = (...days) => days.filter((d) => !!d).sort()[0] ?? null;
function activeMembers(clanId, rollover, today) {
    const db = (0, database_js_1.getDb)();
    const rows = db.prepare('SELECT id, name, first_seen AS firstSeen FROM members WHERE clan_id = ? AND is_active = 1').all(clanId);
    const firstSnapshot = new Map(db.prepare(`
      SELECT member_id AS memberId, MIN(game_date) AS d FROM member_snapshots
      WHERE clan_id = ? AND game_date != '' GROUP BY member_id
    `).all(clanId).map((r) => [r.memberId, r.d]));
    const firstChest = (0, chest_summary_repo_js_1.getMemberFirstChestDays)(clanId);
    return rows.map((r) => {
        const seenMs = Date.parse(r.firstSeen);
        const seenDay = Number.isNaN(seenMs) ? null : (0, game_day_js_1.gameDateFor)(seenMs, rollover);
        return {
            id: r.id,
            name: r.name,
            tenureStart: minDay(seenDay, firstChest.get(r.id), firstSnapshot.get(r.id)) ?? today,
        };
    });
}
/**
 * One member's first game day in the clan, by the same rule as activeMembers:
 * the earliest of first seen, first chest and first snapshot (a player merge
 * repoints the merged-away row's chests and snapshots, which reach back past
 * the surviving row's first_seen). Null for a member id the clan doesn't have.
 */
function memberTenureStart(clanId, memberId, rollover) {
    const db = (0, database_js_1.getDb)();
    const row = db.prepare('SELECT first_seen AS firstSeen FROM members WHERE clan_id = ? AND id = ?')
        .get(clanId, memberId);
    if (!row)
        return null;
    const seenMs = Date.parse(row.firstSeen);
    const seenDay = Number.isNaN(seenMs) ? null : (0, game_day_js_1.gameDateFor)(seenMs, rollover);
    const snap = db.prepare(`
    SELECT MIN(game_date) AS d FROM member_snapshots
    WHERE clan_id = ? AND member_id = ? AND game_date != ''
  `).get(clanId, memberId);
    return minDay(seenDay, (0, chest_summary_repo_js_1.getMemberFirstChestDay)(clanId, memberId), snap?.d);
}
function levelOn(est, day) {
    return est ? (0, performance_score_js_1.guardsLevelOn)(day, est.level, est.levelUps) : null;
}
/** Closed weeks that ended in [windowFrom, today) and lie wholly inside the data. */
function closedWeeks(input, nowMs, windowFrom, dataStart) {
    const weeks = [];
    for (let offset = 1; offset <= MAX_WEEKS; offset++) {
        const w = (0, game_day_js_1.gameWindow)('weekly', offset, input.rolloverUtcHour, input.weekStart, nowMs);
        if (!w)
            break;
        const firstDay = (0, game_day_js_1.gameDateFor)(Date.parse(w.from), input.rolloverUtcHour);
        const lastDay = (0, game_day_js_1.gameDateFor)(Date.parse(w.to) - 1, input.rolloverUtcHour);
        if (lastDay < windowFrom || firstDay < dataStart)
            break;
        weeks.push({ firstDay, lastDay });
    }
    return weeks;
}
function goalsForWeeks(input, weeks) {
    if (!input.weeklyGoal || weeks.length === 0)
        return weeks.map(() => ({ goal: null }));
    const history = (0, goal_history_js_1.readGoalHistory)((0, database_js_1.getDb)(), input.clanId);
    return weeks.map((w) => ({
        goal: (0, weekly_goal_js_1.weeklyGoalForDays)(input.weeklyGoal, history, w.firstDay, w.lastDay),
    }));
}
/** The judged weeks' goals as steps, oldest first: one entry per change. */
function goalStepsOf(weeks, weekGoals) {
    const steps = [];
    for (let i = weeks.length - 1; i >= 0; i--) {
        const last = steps[steps.length - 1];
        if (last && last.weeklyPoints === weekGoals[i].goal)
            continue;
        steps.push({ from: weeks[i].firstDay, weeklyPoints: weekGoals[i].goal });
    }
    return steps;
}
function weekUnits(input, config, weeks, 
/** Per week, the goal it was played under (see goalsForWeeks). */
weekGoals, members, guards) {
    const out = new Map();
    if (!input.weeklyGoal || weeks.length === 0)
        return out;
    const dayToWeek = new Map();
    weeks.forEach((w, i) => {
        for (let d = w.firstDay; d <= w.lastDay; d = addDays(d, 1))
            dayToWeek.set(d, i);
    });
    const points = new Map();
    const oldest = weeks[weeks.length - 1].firstDay;
    for (const r of (0, chest_summary_repo_js_1.getClanDailyEarnedPoints)(input.clanId, oldest, weeks[0].lastDay)) {
        const i = dayToWeek.get(r.day);
        if (i === undefined)
            continue;
        let list = points.get(r.memberId);
        if (!list)
            points.set(r.memberId, (list = new Array(weeks.length).fill(0)));
        list[i] += r.points;
    }
    for (const m of members) {
        const units = [];
        weeks.forEach((w, i) => {
            if (m.tenureStart > w.firstDay)
                return;
            const { goal: weekGoal } = weekGoals[i];
            if (!weekGoal)
                return;
            const level = levelOn(guards.get(m.id), w.firstDay) ?? config.assumedGuardsLevel;
            const goal = weekGoal * (config.weeklyGoalScaleByGuards[level] ?? 1);
            if (!(goal > 0))
                return;
            const actual = points.get(m.id)?.[i] ?? 0;
            const hit = actual >= goal;
            const near = !hit && !!config.goalNearMiss && actual >= goal * config.goalNearMiss.from;
            units.push({
                ratio: (0, performance_score_js_1.unitRatio)(actual, goal),
                hit,
                credit: hit ? 1 : near ? config.goalNearMiss.credit : 0,
            });
        });
        out.set(m.id, units);
    }
    return out;
}
function tinmanUnits(clanId, config, today, windowFrom, members, guards) {
    const units = new Map(members.map((m) => [m.id, []]));
    const medianRuns = new Map();
    let runs = 0;
    let runsWithTargets = 0;
    // A run is in the window when its Tinman day (its last day) is, and only once
    // it's over: mid-run everyone simply reads as not there yet.
    const dates = (0, event_scores_js_1.eventScoreDates)(clanId, 'ancients', 10_000)
        .filter((d) => d < today && d >= windowFrom);
    for (const date of dates) {
        // The game's table, or a run pasted before the game was read (event-scores.ts).
        const standings = (0, event_scores_js_1.getEventScores)(clanId, 'ancients', date);
        if (!standings.players.length)
            continue;
        const totals = new Map();
        for (const p of standings.players)
            if (p.memberId !== null)
                totals.set(p.memberId, p.total);
        // Measured against the median, a run's targets (if any were pasted) are not read.
        const byMedian = config.tinmanBenchmark === 'median';
        const tiers = byMedian ? {} : tinmanRepo.getTinmanTargets(clanId, date)?.tiers ?? {};
        const hasTargets = Object.keys(tiers).length > 0;
        let fallback = null;
        if (!hasTargets) {
            if (!byMedian && !config.tinmanMedianFallback)
                continue;
            fallback = (0, performance_score_js_1.median)([...totals.values()].filter((v) => v > 0));
            if (!fallback)
                continue;
        }
        runs++;
        if (hasTargets)
            runsWithTargets++;
        // Day 1 is Ancients' Treasure, the Tinman day is day 2.
        const runFirstDay = addDays(date, -1);
        for (const m of members) {
            if (m.tenureStart > runFirstDay)
                continue;
            let expected = fallback;
            if (hasTargets) {
                const g = guards.get(m.id);
                const tier = g ? (0, guards_repo_js_1.ancientTierOn)(g, date) : `g${config.assumedGuardsLevel}`;
                expected = (0, tinman_parse_js_1.targetForTier)(tiers, tier);
            }
            if (!expected || !(expected > 0))
                continue;
            const actual = totals.get(m.id) ?? 0;
            const tier = levelOn(guards.get(m.id), runFirstDay) ?? config.assumedGuardsLevel;
            units.get(m.id).push({ ratio: (0, performance_score_js_1.unitRatio)(actual, expected), hit: actual >= expected, tier });
            // Only a targeted clan's run is an exception worth naming on the page.
            if (!hasTargets && !byMedian)
                medianRuns.set(m.id, (medianRuns.get(m.id) ?? 0) + 1);
        }
    }
    return { units, medianRuns, runs, runsWithTargets };
}
async function eventUnits(input, config, today, windowFrom, dataStart, members, guards) {
    const units = new Map(members.map((m) => [m.id, []]));
    const perEvent = [];
    const rollover = input.rolloverUtcHour;
    for (const key of config.participationEvents) {
        const def = (0, event_catalog_js_1.getEventDef)(key);
        if (!def)
            continue;
        const occurrences = await (0, event_calendar_js_1.getEventOccurrences)(key, input.clanId).catch(() => []);
        let runs = 0;
        for (const o of occurrences) {
            if (o.isCurrent)
                continue;
            const firstDay = (0, game_day_js_1.gameDateFor)(Date.parse(o.from), rollover);
            const lastDay = (0, game_day_js_1.gameDateFor)(Date.parse(o.resetAt) - 1, rollover);
            if (lastDay >= today || lastDay < windowFrom || firstDay < dataStart)
                continue;
            const ranked = (0, member_events_js_1.eventRunRanking)(key, input.clanId, { from: o.from, to: o.to, runDay: firstDay });
            const typical = (0, performance_score_js_1.median)([...ranked.byMember.values()].map((v) => v.points).filter((p) => p > 0));
            // Nobody scored: the run can't be measured against (or the event's chests
            // weren't recognised yet), so it counts for no one. Points are the event's
            // own when the run has them, else chest points: one unit per run, and the
            // ratio to the run's median is the same either way.
            if (!typical)
                continue;
            runs++;
            for (const m of members) {
                if (m.tenureStart > firstDay)
                    continue;
                const actual = ranked.byMember.get(m.id)?.points ?? 0;
                const tier = levelOn(guards.get(m.id), firstDay) ?? config.assumedGuardsLevel;
                units.get(m.id).push({ ratio: (0, performance_score_js_1.unitRatio)(actual, typical), hit: actual > 0, group: key, tier });
            }
        }
        perEvent.push({ key, name: def.name, runs });
    }
    // Events counted by the game's code: a Seasonal Kingdom's own
    // (config/season-events.ts). A run is the game's own run, on its Clan
    // members tab, and counts only when read within FINAL_READ_WITHIN_S of its
    // end — a read further from it has only part of the run's points.
    for (const code of config.participationGameEvents) {
        const all = (0, game_event_repo_js_1.listRunsByCode)(input.clanId, code);
        if (!all.length)
            continue;
        let runs = 0;
        for (const run of all) {
            const firstDay = (0, game_day_js_1.gameDateFor)(run.startsAt * 1000, rollover);
            const lastDay = (0, game_day_js_1.gameDateFor)(run.endsAt * 1000 - 1, rollover);
            if (lastDay >= today || lastDay < windowFrom || firstDay < dataStart)
                continue;
            const readMs = (0, game_event_repo_js_1.lastEventReadMs)(input.clanId, run);
            if (readMs === null || readMs < (run.endsAt - season_events_js_1.FINAL_READ_WITHIN_S) * 1000)
                continue;
            const ranked = (0, game_event_ranking_js_1.rankGameRun)(input.clanId, run);
            const typical = ranked ? (0, performance_score_js_1.median)([...ranked.byMember.values()].map((v) => v.points)) : null;
            if (!ranked || !typical)
                continue;
            runs++;
            for (const m of members) {
                if (m.tenureStart > firstDay)
                    continue;
                const actual = ranked.byMember.get(m.id)?.points ?? 0;
                const tier = levelOn(guards.get(m.id), firstDay) ?? config.assumedGuardsLevel;
                units.get(m.id).push({ ratio: (0, performance_score_js_1.unitRatio)(actual, typical), hit: actual > 0, group: `game:${code}`, tier });
            }
        }
        // The game's title, from the clan's newest run of it.
        perEvent.push({ key: code, name: all[0].title || code, runs, game: true });
    }
    return { units, perEvent };
}
async function buildReport(input, nowMs) {
    const clanConfig = (0, performance_scoring_js_1.resolvePerformanceConfig)(input);
    const tf = clanConfig.timeframes.find((t) => t.key === input.timeframe)
        ?? clanConfig.timeframes.find((t) => t.key === clanConfig.defaultTimeframe);
    // The timeframe's own minimums win: a year needs more Tin Man runs than a month.
    const config = { ...clanConfig, minUnits: { ...clanConfig.minUnits, ...tf.minUnits } };
    const today = (0, game_day_js_1.gameDateFor)(nowMs, input.rolloverUtcHour);
    const dataStart = (0, chest_summary_repo_js_1.getClanDataStartDay)(input.clanId);
    const base = {
        timeframe: tf.key,
        timeframes: config.timeframes.map((t) => ({ key: t.key, days: t.days })),
        today,
        windowFrom: null,
        windowTo: null,
        dataStart,
        windowDays: 0,
        requiredDays: 0,
        weeklyGoal: input.weeklyGoal,
        goalSteps: [],
        weekStart: input.weekStart,
        units: { weeks: 0, tinmanRuns: 0, tinmanRunsWithTargets: 0, eventRuns: 0 },
        events: [],
        scoring: {
            weights: config.weights,
            minUnits: config.minUnits,
            overCurve: config.overCurve,
            ratioCap: config.ratioCap,
            overThreshold: config.overThreshold,
            underThreshold: config.underThreshold,
            assumedGuardsLevel: config.assumedGuardsLevel,
            goalNearMiss: config.goalNearMiss,
            tinmanBenchmark: config.tinmanBenchmark,
            tinmanMedianFallback: config.tinmanMedianFallback,
            eventAveraging: config.eventAveraging,
            eventParticipationCredit: config.eventParticipationCredit,
            guardsBenchmark: config.guardsBenchmark,
        },
        guardsFactors: null,
        members: [],
        tooNew: [],
    };
    if (!dataStart || dataStart >= today)
        return base;
    const rawFrom = tf.days === null ? dataStart : addDays(today, -tf.days);
    const windowFrom = rawFrom < dataStart ? dataStart : rawFrom;
    const windowDays = (0, game_day_js_1.daysBetweenGameDates)(windowFrom, today) ?? 0;
    const requiredDays = (0, performance_score_js_1.requiredPresentDays)(windowDays, tf.minCoverage, config);
    const everyone = activeMembers(input.clanId, input.rolloverUtcHour, today);
    const eligible = [];
    const tooNew = [];
    for (const m of everyone) {
        const from = m.tenureStart > windowFrom ? m.tenureStart : windowFrom;
        const presentDays = Math.max(0, (0, game_day_js_1.daysBetweenGameDates)(from, today) ?? 0);
        if (presentDays >= requiredDays && presentDays > 0)
            eligible.push({ ...m, presentDays });
        else
            tooNew.push({ memberId: m.id, name: m.name, tenureStart: m.tenureStart, presentDays });
    }
    const guards = (0, guards_repo_js_1.getGuardsLevels)(input.clanId);
    const weeks = input.weeklyGoal ? closedWeeks(input, nowMs, windowFrom, dataStart) : [];
    const weekGoals = goalsForWeeks(input, weeks);
    const weekly = weekUnits(input, config, weeks, weekGoals, eligible, guards);
    const tinman = tinmanUnits(input.clanId, config, today, windowFrom, eligible, guards);
    const events = await eventUnits(input, config, today, windowFrom, dataStart, eligible, guards);
    // Each guards level held to what that level typically scores, wherever a
    // run is measured against its median player (performance-scoring.ts).
    let guardsFactorsOut = null;
    if (config.guardsBenchmark) {
        const tinmanFactors = config.tinmanBenchmark === 'median' ? (0, performance_score_js_1.guardsFactors)(tinman.units, config.guardsBenchmark) : [];
        const eventFactors = (0, performance_score_js_1.guardsFactors)(events.units, config.guardsBenchmark);
        (0, performance_score_js_1.applyGuardsFactors)(tinman.units, tinmanFactors, { hitIsMet: true });
        (0, performance_score_js_1.applyGuardsFactors)(events.units, eventFactors, { hitIsMet: false });
        guardsFactorsOut = { tinman: tinmanFactors, events: eventFactors };
    }
    const members = eligible.map((m) => {
        const signals = (0, performance_score_js_1.summarizeSignals)({
            weeks: weekly.get(m.id) ?? [],
            tinman: tinman.units.get(m.id) ?? [],
            events: events.units.get(m.id) ?? [],
        }, config);
        const score = (0, performance_score_js_1.compositeScore)(signals, config);
        return {
            memberId: m.id,
            name: m.name,
            guardsLevel: guards.get(m.id)?.level ?? null,
            tenureStart: m.tenureStart,
            presentDays: m.presentDays,
            score,
            status: (0, performance_score_js_1.statusFor)(score, config),
            signals,
            tinmanMedianRuns: tinman.medianRuns.get(m.id) ?? 0,
        };
    });
    members.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.name.localeCompare(b.name));
    tooNew.sort((a, b) => b.tenureStart.localeCompare(a.tenureStart) || a.name.localeCompare(b.name));
    return {
        ...base,
        windowFrom,
        windowTo: addDays(today, -1),
        windowDays,
        requiredDays,
        goalSteps: goalStepsOf(weeks, weekGoals),
        guardsFactors: guardsFactorsOut,
        units: {
            weeks: weeks.length,
            tinmanRuns: tinman.runs,
            tinmanRunsWithTargets: tinman.runsWithTargets,
            eventRuns: events.perEvent.reduce((s, e) => s + e.runs, 0),
        },
        events: events.perEvent,
        members,
        tooNew,
    };
}
/**
 * The report for one clan and timeframe, cached for a few minutes and dropped
 * whenever the chests or Tin Man pastes behind it change.
 */
function getPerformanceReport(input) {
    const nowMs = input.nowMs ?? Date.now();
    const today = (0, game_day_js_1.gameDateFor)(nowMs, input.rolloverUtcHour);
    const key = `${CACHE_PREFIX}${input.clanId}:${input.timeframe}:${today}:${input.weeklyGoal ?? 0}:${input.weekStart}:${input.seasonalKingdom ? 'sk' : 'n'}`;
    if (input.nowMs !== undefined)
        return buildReport(input, nowMs);
    const pending = (0, ttl_cache_js_1.cached)(key, CACHE_TTL_MS, () => buildReport(input, nowMs));
    // A failed build must not be served from the cache for the next five minutes.
    pending.catch(() => (0, ttl_cache_js_1.invalidate)(key));
    return pending;
}
//# sourceMappingURL=performance.js.map
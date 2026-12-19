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
exports.rankedRun = rankedRun;
exports.eventRunRanking = eventRunRanking;
exports.getMemberEventsOverview = getMemberEventsOverview;
/**
 * One member's event record, for the Events card on their profile: their
 * Tin Man standings over the last few Rise of the Ancients runs, and for every
 * event in the catalog their points and clan rank in each recent run.
 *
 * A run here is exactly the window the Events page shows for it — a calendar
 * occurrence, a Triumphal 30-day cycle, or a plain game week for the
 * schedule-less events (Citadels, Heroics) — and the rank is the Events page's
 * canonical one (countable points, then countable chests, then name). So a
 * number on the profile always matches the table its link opens.
 *
 * Recent runs only, never all-time: an all-time breakdown is ~0.5 s for the
 * biggest event on a 160k-row clan, against ~10 ms for one run. Each run's
 * ranking is cached per clan, not per member, so paging through profiles pays
 * for it once; a chest write drops the cache (notifyChestDataChanged).
 *
 * A run is ranked by the event's own result when there is one
 * (eventRunRanking) — that is the event's result; chests are only what it
 * paid out: Olympus, Ragnarok and Dark Omens by their scores, day by day
 * (Events → Scores; read from the game, or pasted before it was —
 * event-scores.ts); every other event by the game's standings for the run
 * (game-event-ranking.ts: its Clan members tab, or the epic events' result
 * from the journal, Dec 2026). A run without one falls back to the chest
 * ranking. Ancients is ranked by its Tin Man scores too (Dec 19 2026, the
 * user: the game's numbers everywhere) — filed under the run's Tinman day,
 * which may be the second day of its window (Ancients' Treasure comes first).
 */
const event_catalog_js_1 = require("../config/event-catalog.js");
const eventRepo = __importStar(require("./repositories/event-repo.js"));
const index_js_1 = require("../config/index.js");
const tinmanRepo = __importStar(require("./repositories/tinman-repo.js"));
const event_scores_js_1 = require("./event-scores.js");
const game_event_ranking_js_1 = require("./game-event-ranking.js");
const guards_repo_js_1 = require("./repositories/guards-repo.js");
const tinman_parse_js_1 = require("./tinman-parse.js");
const clan_repo_js_1 = require("./repositories/clan-repo.js");
const event_calendar_js_1 = require("../external/event-calendar.js");
const ttl_cache_js_1 = require("../utils/ttl-cache.js");
const game_day_js_1 = require("../utils/game-day.js");
const RUNS_PER_EVENT = 5;
const WEEKS_PER_FIXED_EVENT = 4;
const TINMAN_RUNS = 5;
/** Never-read research is held against the G7 target, as on the Tin Man table. */
const ASSUMED_TIER = 'g7';
const RUN_CACHE_TTL_MS = 10 * 60 * 1000;
/** Dropped by notifyChestDataChanged (chest-summary-repo.ts) under this same literal. */
const MEMBER_EVENTS_CACHE_PREFIX = 'memberEvents:';
/**
 * One event run ranked the Events page's way, cached per clan and run. Also
 * read by the Performance page (data/performance.ts), so both share the cache.
 */
function rankedRun(key, clanId, from, to) {
    return (0, ttl_cache_js_1.cached)(`${MEMBER_EVENTS_CACHE_PREFIX}${clanId}:${key}:${from}:${to}`, RUN_CACHE_TTL_MS, () => {
        const players = [...(eventRepo.getEventBreakdown(key, clanId, from, to)?.players ?? [])];
        players.sort((a, b) => (b.countablePoints - a.countablePoints)
            || (b.countableChests - a.countableChests)
            || a.memberName.localeCompare(b.memberName));
        const byMember = new Map();
        players.forEach((p, i) => {
            if (p.memberId !== null) {
                byMember.set(p.memberId, { rank: i + 1, points: p.countablePoints, chests: p.countableChests });
            }
        });
        return { byMember, participants: players.length };
    });
}
/** Events ranked by their own scores (see the file header). */
const SCORE_RANKING_EVENTS = new Set(['ancients', 'olympus', 'ragnarok', 'dark-omens']);
/** Scored runs looked up per event: far more than the recent runs shown. */
const SCORE_DATES_LOOKUP = 30;
function isScoreRankingEvent(key) {
    return SCORE_RANKING_EVENTS.has(key);
}
/**
 * One run of a catalog event ranked by the event's own result when there is
 * one (see the file header), else by chests the Events page's way. `runDay`
 * is the run's first game day, where its scores are filed. Read by the
 * profile's Events card and the Performance page's event runs.
 */
function eventRunRanking(key, clanId, w) {
    // The scored day in the window: its first day, or (Ancients) its Tinman day.
    const scoredDay = isScoreRankingEvent(key) ? scoredDayIn(clanId, key, w) : null;
    if (scoredDay && isScoreRankingEvent(key)) {
        // The game's table, or pasted before it was read; players in ranking order.
        const players = (0, event_scores_js_1.getEventScores)(clanId, key, scoredDay).players;
        const byMember = new Map();
        players.forEach((p, i) => {
            if (p.memberId !== null && !byMember.has(p.memberId))
                byMember.set(p.memberId, { rank: i + 1, points: p.total });
        });
        return { byMember, participants: players.length, source: 'scores' };
    }
    // The other events: the game's standings for the run (no scores of their own).
    if (!isScoreRankingEvent(key)) {
        const game = (0, game_event_ranking_js_1.gameRunRanking)(clanId, key, w.from, w.to);
        if (game)
            return { ...game, source: 'scores' };
    }
    const chests = rankedRun(key, clanId, w.from, w.to);
    return { byMember: chests.byMember, participants: chests.participants, source: 'chests' };
}
/** The newest game day with scores inside the run window [runDay, its last day], or null. */
function scoredDayIn(clanId, key, w) {
    const lastDay = (0, game_day_js_1.gameDateFor)(Date.parse(w.to) - 1, (0, index_js_1.loadConfig)().gameDayRolloverUtcHour);
    return (0, event_scores_js_1.eventScoreDates)(clanId, key, SCORE_DATES_LOOKUP).find((d) => d >= w.runDay && d <= lastDay) ?? null;
}
async function runWindows(key, clanId, rollover) {
    const def = (0, event_catalog_js_1.getEventDef)(key);
    if (def && (0, event_catalog_js_1.hasEventWindows)(def)) {
        const occurrences = await (0, event_calendar_js_1.getEventOccurrences)(key, clanId).catch(() => []);
        if (occurrences.length) {
            return {
                mode: (0, event_catalog_js_1.isRollingEvent)(def) ? 'cycle' : 'occurrences',
                windows: occurrences.slice(0, RUNS_PER_EVENT).map((o) => ({
                    label: o.label,
                    from: o.from,
                    to: o.to,
                    runDay: (0, game_day_js_1.gameDateFor)(Date.parse(o.from), rollover),
                    isCurrent: o.isCurrent,
                    estimated: o.estimated,
                })),
            };
        }
    }
    // No schedule (or the feed is down): the Events page falls back to game
    // weeks, so this does too.
    const weekStart = (0, clan_repo_js_1.getClanWeekStart)(clanId);
    const windows = [];
    for (let i = 0; i < WEEKS_PER_FIXED_EVENT; i++) {
        const w = (0, game_day_js_1.gameWindow)('weekly', i, rollover, weekStart);
        windows.push({
            label: null,
            from: w.from,
            to: w.to,
            runDay: (0, game_day_js_1.gameDateFor)(Date.parse(w.from), rollover),
            isCurrent: i === 0,
            estimated: false,
        });
    }
    return { mode: 'weekly', windows };
}
function tinmanOverview(clanId, memberId, today) {
    const dates = (0, event_scores_js_1.eventScoreDates)(clanId, 'ancients', TINMAN_RUNS);
    if (!dates.length)
        return null;
    const guards = (0, guards_repo_js_1.getGuardsLevels)(clanId).get(memberId);
    // Today's tier heads the card; each run is held to the tier held on its day.
    const tier = guards ? (0, guards_repo_js_1.ancientTierOn)(guards, today) : ASSUMED_TIER;
    const runs = dates.map((date) => {
        const standings = (0, event_scores_js_1.getEventScores)(clanId, 'ancients', date);
        const i = standings.players.findIndex((p) => p.memberId === memberId);
        const p = i >= 0 ? standings.players[i] : null;
        const runTier = guards ? (0, guards_repo_js_1.ancientTierOn)(guards, date) : ASSUMED_TIER;
        const tiers = tinmanRepo.getTinmanTargets(clanId, date)?.tiers;
        const target = tiers ? (0, tinman_parse_js_1.targetForTier)(tiers, runTier) : undefined;
        return {
            date,
            points: p?.total ?? 0,
            rank: p ? i + 1 : null,
            players: standings.players.length,
            played: p?.played ?? 0,
            summons: standings.game ? standings.game.columns.length : standings.summons.length,
            target: target ?? null,
            tier: runTier,
        };
    });
    return { tier, tierAssumed: !guards, runs };
}
async function getMemberEventsOverview(clanId, memberId, rollover) {
    const today = (0, game_day_js_1.gameDateFor)(Date.now(), rollover);
    const seasonalKingdom = !!(0, clan_repo_js_1.getClanById)(clanId)?.seasonalKingdom;
    const events = await Promise.all((0, event_catalog_js_1.getEventCatalogSummary)({ seasonalKingdom }).map(async (e) => {
        const { mode, windows } = await runWindows(e.key, clanId, rollover);
        const runs = windows.map((w) => {
            const mine = rankedRun(e.key, clanId, w.from, w.to).byMember.get(memberId);
            const ranking = eventRunRanking(e.key, clanId, w);
            const line = ranking.byMember.get(memberId);
            return {
                ...w,
                points: line?.points ?? 0,
                chests: mine?.chests ?? 0,
                source: ranking.source,
                rank: line?.rank ?? null,
                participants: ranking.participants,
                chestPoints: mine?.points ?? 0,
            };
        });
        return { key: e.key, name: e.name, mode, runs };
    }));
    return { tinman: tinmanOverview(clanId, memberId, today), events };
}
//# sourceMappingURL=member-events.js.map
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.dayEventGameRunDates = dayEventGameRunDates;
exports.buildGameDayEvent = buildGameDayEvent;
/**
 * Ragnarök and Dark Omens per-day tables built from the game (Events →
 * Ragnarok / Dark Omens, Tools → Rewards): points per day, total and rank,
 * read every scan the way every event is (game_event_runs / _standings /
 * _standing_history) instead of pasted.
 *
 * A run's ranking is cumulative, so a day's points are the step between a
 * member's points at the day's 17:00 UTC end and at the previous day's — a
 * member's points at a moment are their newest standing-history row at or
 * before it, as Olympus' are (olympus-game.ts). The last day keeps every read
 * until the run closes, so its cumulative points are the final ones. A
 * one-day run (Seasonal Kingdom Ragnarök, Nov 2026) is one column; a two-day
 * run two.
 *
 * Dark Omens has three rankings, each a game event of its own
 * (game-protocol/dark-omens.ts), split into days the same way — the card's
 * measures, in this order: Essence (the DARK OMENS run's Clan members ranking,
 * the Omen Essence each member put into the chalice — the first, and what the
 * player's own fields carry), Damage (Spoils of Dread: damage to the monsters
 * other clans summon on us) and Restoration of Balance (damage against the
 * Epic Arcanomancer). Plus the clan-vs-clan matchup, as Olympus'.
 *
 * Runs are found by title (event-mapping's catalogKeyForEventTitle) and keyed
 * like the pasted ones and the Events page's runs, by the game day they start
 * on.
 */
const game_day_js_1 = require("../utils/game-day.js");
const event_mapping_js_1 = require("../game-protocol/event-mapping.js");
const dark_omens_js_1 = require("../game-protocol/dark-omens.js");
const game_event_repo_js_1 = require("./repositories/game-event-repo.js");
const game_player_names_js_1 = require("./game-player-names.js");
const olympus_game_js_1 = require("./olympus-game.js");
const DARK_OMENS_MEASURES = ['essence', 'damage', 'restoration'];
const DAY_MS = 86_400_000;
/** When game day `date` starts (its rollover), epoch ms. */
function dayStartMs(date, rolloverUtcHour) {
    return Date.parse(`${date}T00:00:00Z`) + rolloverUtcHour * 3_600_000;
}
/** The game day a run starts on (or, with no start, the day holding its last moment). */
function runStartDay(run, rolloverUtcHour) {
    if (run.startsAt !== null)
        return (0, game_day_js_1.gameDateFor)(run.startsAt * 1000, rolloverUtcHour);
    if (run.endsAt !== null)
        return (0, game_day_js_1.gameDateFor)(run.endsAt * 1000 - 1, rolloverUtcHour);
    return null;
}
/** The clan's runs of the event that have standings, newest first, each with its start day. */
function eventRuns(clanId, key, rolloverUtcHour) {
    const out = [];
    for (const run of (0, game_event_repo_js_1.listEventRuns)(clanId)) {
        if ((0, event_mapping_js_1.catalogKeyForEventTitle)(run.title) !== key)
            continue;
        const date = runStartDay(run, rolloverUtcHour);
        if (date)
            out.push({ date, run });
    }
    return out;
}
/** Start days of the runs the game has standings for, newest first. */
function dayEventGameRunDates(clanId, key, rolloverUtcHour) {
    return [...new Set(eventRuns(clanId, key, rolloverUtcHour).map((r) => r.date))].sort().reverse();
}
/** A run's day columns, from its own span and the clock. */
function runDays(run, date, rolloverUtcHour, nowMs) {
    const start = dayStartMs(date, rolloverUtcHour);
    const endMs = run.endsAt !== null ? run.endsAt * 1000 : null;
    // Days the run spans (by its own end), else days begun by now; at least one.
    const span = endMs !== null ? Math.ceil((endMs - start) / DAY_MS) : Math.floor((nowMs - start) / DAY_MS) + 1;
    const total = Math.max(1, span);
    const begun = Math.min(total, Math.max(1, Math.floor((nowMs - start) / DAY_MS) + 1));
    return { start, total, days: Array.from({ length: begun }, (_, i) => i + 1) };
}
/** Every player of one run split into days (see the file header). */
function splitRun(clanId, run, frame, nowMs) {
    const standings = (0, game_event_repo_js_1.getEventStandings)(clanId, run);
    const history = (0, game_event_repo_js_1.listStandingHistory)(clanId, run);
    const out = new Map();
    for (const s of standings) {
        const h = history.get(s.playerId) ?? [];
        const pointsAt = (ms) => {
            const iso = new Date(ms).toISOString();
            let v = 0;
            for (const x of h) {
                if (x.at > iso)
                    break;
                v = x.points;
            }
            return v;
        };
        const cumulative = {};
        const perSummon = {};
        let prev = 0;
        for (const d of frame.days) {
            // The run's last day has no next day: it keeps every read until the run
            // closes, so its total is the final standing.
            const cum = d === frame.total ? s.points : Math.min(pointsAt(Math.min(frame.start + d * DAY_MS, nowMs)), s.points);
            cumulative[d] = cum;
            perSummon[d] = cum - prev;
            prev = cum;
        }
        out.set(s.playerId, {
            cumulative, perSummon, total: s.points,
            played: Object.values(perSummon).filter((v) => v > 0).length,
            rank: s.rank,
        });
    }
    return out;
}
const isLive = (r, nowMs) => {
    const nowSec = nowMs / 1000;
    return (r.startsAt ?? 0) <= nowSec && (r.endsAt === null || r.endsAt > nowSec);
};
/** A player absent from a ranking: nothing on any day. */
const emptySplit = (days) => ({
    cumulative: Object.fromEntries(days.map((d) => [d, 0])),
    perSummon: Object.fromEntries(days.map((d) => [d, 0])),
    total: 0, played: 0, rank: 0,
});
/**
 * The run that started on game day `date`, or null when the game has no
 * standings for one. Two runs on one start day (can't happen with one run per
 * day) keep the one read last.
 */
function buildGameDayEvent(clanId, key, date, rolloverUtcHour, nowMs = Date.now()) {
    // The run(s) of that day: Ragnarök's one; Dark Omens' three rankings by kind.
    const byMeasure = new Map();
    for (const r of eventRuns(clanId, key, rolloverUtcHour)) {
        if (r.date !== date)
            continue;
        const slot = key !== 'dark-omens' ? 'run'
            : r.run.eventType === dark_omens_js_1.DARK_OMENS_EVENT_TYPE ? 'essence'
                : (0, dark_omens_js_1.darkOmensSubEvent)(r.run) ?? 'run';
        if (slot === 'run' && key === 'dark-omens')
            continue; // a Dark Omens run of no known kind
        const had = byMeasure.get(slot);
        if (!had || r.run.lastRead > had.lastRead)
            byMeasure.set(slot, r.run);
    }
    const measureKeys = key === 'dark-omens' ? DARK_OMENS_MEASURES.filter((m) => byMeasure.has(m)) : [];
    const primary = key === 'dark-omens' ? (measureKeys[0] ? byMeasure.get(measureKeys[0]) : undefined) : byMeasure.get('run');
    if (!primary || !(0, game_event_repo_js_1.getEventStandings)(clanId, primary).length)
        return null;
    const frame = runDays(primary, date, rolloverUtcHour, nowMs);
    const dayLive = (d) => isLive(primary, nowMs) && nowMs >= frame.start + (d - 1) * DAY_MS && nowMs < frame.start + d * DAY_MS;
    const splits = new Map();
    if (key === 'dark-omens')
        for (const m of measureKeys)
            splits.set(m, splitRun(clanId, byMeasure.get(m), frame, nowMs));
    else
        splits.set('run', splitRun(clanId, primary, frame, nowMs));
    const first = key === 'dark-omens' ? measureKeys[0] : 'run';
    const ids = new Set();
    for (const s of splits.values())
        for (const id of s.keys())
            ids.add(id);
    const names = (0, game_player_names_js_1.gamePlayerNames)(clanId, [...ids]);
    const players = [...ids].map((playerId) => {
        const n = names.get(playerId);
        const name = n?.name || `#${playerId}`;
        const own = splits.get(first).get(playerId) ?? emptySplit(frame.days);
        const player = { memberId: n?.memberId ?? null, name, rawName: name, matchKind: 'game', ...own };
        if (key === 'dark-omens') {
            player.measures = Object.fromEntries(measureKeys.map((m) => [m, splits.get(m).get(playerId) ?? emptySplit(frame.days)]));
        }
        return player;
    });
    players.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
    const runs = [...byMeasure.values()];
    return {
        live: isLive(primary, nowMs),
        readAt: runs.reduce((m, r) => (r.lastRead > m ? r.lastRead : m), runs[0].lastRead),
        columns: frame.days.map((d) => ({ first: d, last: d, live: dayLive(d) })),
        days: frame.days,
        ...(key === 'dark-omens' ? {
            measures: measureKeys.map((m) => ({ key: m, title: byMeasure.get(m).title })),
            matchup: (0, olympus_game_js_1.matchupWithOwn)(clanId, byMeasure.get('essence') ?? null),
        } : {}),
        players,
    };
}
//# sourceMappingURL=day-event-game.js.map
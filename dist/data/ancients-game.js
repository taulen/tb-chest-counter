"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.toSummonReads = toSummonReads;
exports.tinmanDayOfRun = tinmanDayOfRun;
exports.ancientsRunForDay = ancientsRunForDay;
exports.summonOutcome = summonOutcome;
exports.standingTinman = standingTinman;
exports.buildGameTinman = buildGameTinman;
/**
 * The Tin Man per-summon table built from the game (Events → Ancients): the
 * same rows the hand-pasted view shows (routes/tinman.ts, v80) — points per
 * summon, total, rank — from every read of the run's standings.
 *
 * Summons are windows found by data/summon-windows.ts; a member's points in a
 * summon (or in a "Summons 2–3" group the reads can't split) = their points at
 * its end read − at its start read, each the member's newest standing-history
 * row at or before that read. Total and rank are the game's own.
 */
const game_day_js_1 = require("../utils/game-day.js");
const ancients_js_1 = require("../game-protocol/ancients.js");
const kingdom_epics_js_1 = require("../game-protocol/kingdom-epics.js");
const battle_data_js_1 = require("./battle-data.js");
const game_event_repo_js_1 = require("./repositories/game-event-repo.js");
const summon_windows_js_1 = require("./summon-windows.js");
const game_player_names_js_1 = require("./game-player-names.js");
/** The read rows a split works on. */
function toSummonReads(reads) {
    return reads.map((r) => ({
        at: Date.parse(r.readAt), left: r.summonsLeft, max: r.summonsMax, changed: r.changed, total: r.totalPoints, boss: r.bossObject ?? null, bossId: r.bossId,
    }));
}
/** A game run's Tinman day: the game day holding its last moment, as the site keys its runs (api.ts `tinmanDate`). */
function tinmanDayOfRun(run, rolloverUtcHour) {
    if (run.endsAt !== null)
        return (0, game_day_js_1.gameDateFor)(run.endsAt * 1000 - 1, rolloverUtcHour);
    if (run.startsAt !== null)
        return (0, game_day_js_1.gameDateFor)(run.startsAt * 1000, rolloverUtcHour);
    return null;
}
/** The clan's Rise of the Ancients run of one Tinman day, or null. */
function ancientsRunForDay(clanId, date, rolloverUtcHour) {
    return (0, game_event_repo_js_1.listRunsOfType)(clanId, ancients_js_1.ANCIENTS_EVENT_TYPE).find((r) => tinmanDayOfRun(r, rolloverUtcHour) === date) ?? null;
}
const iso = (sec) => (sec === null ? null : new Date(sec * 1000).toISOString());
/**
 * What a summon was: the header names the Ancient next in line before it, and
 * the next level's once he is dead — so the step between the read before the
 * summon and its last read is its kills.
 */
function summonOutcome(g, reads, data, 
/** The Ancient next in line by a later map read: a kill the event reads haven't seen yet. */
laterBossId = null) {
    const start = g.from === null ? null : reads[g.from].bossId;
    const level = (0, ancients_js_1.tinmanLevel)(start);
    const read = reads[g.to].bossId;
    // A later read may be of a later summon: this one's kills stop at its own count.
    const end = start !== null && laterBossId !== null ? Math.max(read ?? 0, Math.min(laterBossId, start + g.last - g.first + 1)) : read;
    if (start === null || level === null || end === null)
        return { level, kills: null, chests: null };
    const kills = end - start;
    if (kills < 0 || kills > g.last - g.first + 1)
        return { level, kills: null, chests: null };
    let chests = 0;
    for (let id = start; id < end && chests !== null; id++) {
        const n = data ? (0, kingdom_epics_js_1.epicTarget)(data, id)?.reward?.chests : undefined;
        chests = n === undefined ? null : chests + n;
    }
    return { level, kills, chests };
}
/** The Tin Man standing at the newest read — `map`, when a map read came after it — while his time lasts. */
function standingTinman(reads, data, nowMs, map = null) {
    const last = reads[reads.length - 1];
    const r = last && map
        ? { ...last, bossId: map.bossId, bossObject: map.objectId, bossHealth: map.health, bossStacks: map.stacks, bossEndsAt: map.endsAt }
        : last;
    if (!r?.bossObject || !r.bossEndsAt || r.bossEndsAt * 1000 <= nowMs)
        return null;
    const target = data && r.bossId ? (0, kingdom_epics_js_1.epicTarget)(data, r.bossId) : null;
    return {
        level: (0, ancients_js_1.tinmanLevel)(r.bossId),
        health: r.bossHealth ?? null,
        stacks: r.bossStacks ?? null,
        stacksTotal: target?.army.length ?? null,
        endsAt: new Date(r.bossEndsAt * 1000).toISOString(),
        chests: target?.reward?.chests ?? null,
        points: target?.reward?.points ?? null,
        tomeLevel: r.tomeLevel ?? null,
    };
}
function buildGameTinman(clanId, run, nowMs = Date.now()) {
    const key = { eventType: run.eventType, run: run.run, occurrence: run.occurrence };
    const standings = (0, game_event_repo_js_1.getEventStandings)(clanId, key);
    if (!standings.length)
        return null;
    const reads = (0, game_event_repo_js_1.listEventReads)(clanId, key);
    const nowSec = nowMs / 1000;
    const live = (run.startsAt ?? 0) <= nowSec && (run.endsAt === null || run.endsAt > nowSec);
    const split = (0, summon_windows_js_1.splitSummons)(toSummonReads(reads), { now: nowMs, running: live });
    const history = (0, game_event_repo_js_1.listStandingHistory)(clanId, key);
    const readTimes = reads.map((r) => r.readAt);
    const names = (0, game_player_names_js_1.gamePlayerNames)(clanId, standings.map((s) => s.playerId));
    /** Points scored by read time: what each read found new. */
    const scoredAt = new Map();
    const players = standings.map((s) => {
        const h = history.get(s.playerId) ?? [];
        const pointsAt = (i) => {
            let v = 0;
            for (const x of h) {
                if (x.at > readTimes[i])
                    break;
                v = x.points;
            }
            return v;
        };
        const per = (0, summon_windows_js_1.pointsPerGroup)(split.groups, pointsAt);
        const perSummon = {};
        let played = 0;
        split.groups.forEach((g, i) => {
            perSummon[g.first] = per[i];
            if (per[i] > 0)
                played++;
        });
        const n = names.get(s.playerId);
        const name = n?.name || `#${s.playerId}`;
        let before = 0;
        for (const x of h) {
            if (x.points > before)
                scoredAt.set(x.at, [...(scoredAt.get(x.at) ?? []), { memberId: n?.memberId ?? null, name, points: x.points - before }]);
            before = x.points;
        }
        return {
            memberId: n?.memberId ?? null, name, rawName: name, matchKind: 'game',
            cumulative: {}, perSummon, total: s.points, played, rank: s.rank,
        };
    });
    players.sort((a, b) => b.total - a.total || a.rank - b.rank || a.name.localeCompare(b.name));
    const data = (0, battle_data_js_1.loadBattleData)();
    const mapReads = (0, game_event_repo_js_1.listBossReads)(clanId, key);
    const lastReadAt = reads[reads.length - 1]?.readAt ?? '';
    const newestMap = mapReads[mapReads.length - 1];
    const map = newestMap && newestMap.readAt > lastReadAt ? newestMap : null;
    const columns = split.groups.map((g, gi) => {
        const later = gi === split.groups.length - 1 ? map : null;
        const outcome = summonOutcome(g, reads, data, later?.bossId ?? null);
        const timeline = [];
        let health = null;
        // What the map showed of this summon's Ancients, between the points reads.
        const firstId = g.from === null ? null : reads[g.from].bossId;
        const seen = firstId === null ? [] : mapReads.filter((m) => m.readAt > reads[g.from].readAt
            && (m.objectId ? m.bossId >= firstId && m.bossId <= firstId + g.last - g.first
                : m.bossId > firstId && m.bossId <= firstId + g.last - g.first + 1));
        const addSeen = (before) => {
            while (seen.length && (before === null || seen[0].readAt < before)) {
                const m = seen.shift();
                const h = m.objectId ? m.health : 0;
                if (h === null || h === health)
                    continue;
                timeline.push({ at: m.readAt, since: null, health: h, stacks: m.objectId ? m.stacks : 0, scored: [] });
                health = h;
            }
        };
        for (let i = g.from === null ? 0 : g.from + 1; i <= g.to; i++) {
            const r = reads[i];
            addSeen(r.readAt);
            const scored = (scoredAt.get(r.readAt) ?? []).sort((a, b) => b.points - a.points);
            // Gone after a read that saw him: killed, when the level went up (his time may also have run out).
            const killed = r.bossObject === 0 && outcome.kills && r.bossId !== reads[i - 1]?.bossId;
            const now = !killed ? r.bossHealth ?? null : health === 0 ? null : 0; // the map may have shown the kill already
            if (!scored.length && (now === null || now === health))
                continue;
            timeline.push({ at: r.readAt, since: reads[i - 1]?.readAt ?? null, health: now, stacks: now === 0 ? 0 : r.bossStacks ?? null, scored });
            if (now !== null)
                health = now;
        }
        addSeen(null);
        const over = later !== null && (later.objectId === 0 || (firstId !== null && later.bossId > firstId + g.last - g.first));
        return { first: g.first, last: g.last, live: g.live && !over, ...outcome, timeline };
    });
    const newest = reads.length ? reads[reads.length - 1].readAt
        : standings.reduce((m, s) => (s.updatedAt > m ? s.updatedAt : m), standings[0].updatedAt);
    return {
        run: { ...key, title: run.title },
        live,
        startsAt: iso(run.startsAt),
        endsAt: iso(run.endsAt),
        readAt: newest,
        reads: reads.filter((r) => r.summonsLeft !== null).length,
        summonsLeft: split.left,
        summonsMax: split.max,
        summonsUsed: split.used,
        columns,
        boss: live ? standingTinman(reads, data, nowMs, map) : null,
        pointsWait: live && map !== null,
        players,
    };
}
//# sourceMappingURL=ancients-game.js.map
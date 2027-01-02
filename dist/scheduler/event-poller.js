"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.POLL_TARTAROS_MS = exports.POLL_ACTIVE_MS = exports.POLL_IDLE_MS = exports.POLL_TICK_MS = void 0;
exports.pollDue = pollDue;
exports.reusableGameSession = reusableGameSession;
exports.keepGameSession = keepGameSession;
exports.dropGameSession = dropGameSession;
exports.dropAllGameSessions = dropAllGameSessions;
exports.keptGameSession = keptGameSession;
exports.keptSessionClans = keptSessionClans;
exports.withKeptGameSession = withKeptGameSession;
exports.startEventPoller = startEventPoller;
exports.stopEventPoller = stopEventPoller;
exports.setPollGateForTest = setPollGateForTest;
exports.closingReadDue = closingReadDue;
exports.pollTick = pollTick;
/**
 * Rise of the Ancients between scans: while the event runs, each clan's Tin Man
 * standings are read again every ~2 minutes (every ~30 seconds while a summon
 * is scoring, Jan 2 2027: who hits when), so the summons a run is split into
 * (data/summon-windows.ts) are not blurred by the scan interval. Two requests per clan per read: the window
 * header (38000, summons left) and the standings (38003) — event-read.ts.
 *
 * It never signs in. It reuses the game session the clan's last scan signed in
 * with (kept in memory by keepGameSession at the end of the scan), the way the
 * chat poller reuses its chat key. Nothing is kept across a restart.
 *
 * A read the game leaves unanswered (no 38003 in the reply, or no standings in
 * it) only makes that one reader wait — it asks again after its interval, on
 * the same session — and the session stays for the other readers on it (the
 * epic watch, chat tokens). Until Dec 22 2026 every unanswered read dropped
 * the session, which left the kingdom's epics unread until the clan's next
 * scan, up to an hour and a half. Those readers, whose asks the game always
 * answers, drop the session when theirs fails; so does a scan on the same
 * account.
 *
 * A reply that says "Session is expired" (SessionExpiredError) ends the event
 * reads on that session for good (Dec 27 2026): the scanner account was
 * signed in somewhere else since the scan — SK7's owner also plays it on
 * their own device, and a login takes the account's session over
 * (docs/game-protocol.md) — and the game's event service never answers that
 * session again, while the map's 601 does, so the epic watch keeps it. The
 * Dec 22 unanswered Tin Man reads were most likely the same thing before the
 * error said why: SK7's 38003 has answered up to 84 min after a scan's login
 * when nobody else signed in, so it is neither an idle timeout nor an age
 * limit. Nothing more is asked of the event service on such a session (the
 * clan's next scan signs in again), and each season run that ends meanwhile
 * is named once as ending without its closing read. The Tin Man himself is
 * still followed on the map meanwhile (Jan 2 2027, pollTinmanOnMap): his
 * health every tick, the next summon looked for every ~2 minutes.
 *
 * It respects the scan lanes: a clan is never read while its lane (its game
 * account) has a scan queued or running, and the read itself is queued on the
 * lane, so a scan that starts meanwhile waits for it (two requests). While the
 * login bridge is open, its own clan is read on the session the bridge's page
 * plays on (Jan 2 2027, loop.ts shareBridgeSession); the pause drops the
 * sessions on the bridge clan's account (its login supersedes them), and the
 * clans on other accounts are read as always.
 *
 * The same tick makes the closing reads (Dec 19 2026): a Seasonal Kingdom's
 * own events — 2-hour runs with no result in the journal — are read once
 * more in their last minutes, so a run's stored points are its final ones
 * (config/season-events.ts, pollClosingReads).
 *
 * And while a Trial of Tartaros (Olympus stage 4) runs, its standings every
 * ~10 minutes too (Dec 21 2026, pollTartaros): Tools → Crypts' Sigil planner
 * counts each member's personal goal down from them (data/tartaros-goal.ts).
 */
const client_js_1 = require("../game-protocol/client.js");
const ancients_js_1 = require("../game-protocol/ancients.js");
const game_event_repo_js_1 = require("../data/repositories/game-event-repo.js");
const season_events_js_1 = require("../config/season-events.js");
const tartaros_goals_js_1 = require("../config/tartaros-goals.js");
const olympus_js_1 = require("../game-protocol/olympus.js");
const summon_windows_js_1 = require("../data/summon-windows.js");
const ancients_game_js_1 = require("../data/ancients-game.js");
const event_read_js_1 = require("./event-read.js");
const tinman_map_js_1 = require("./tinman-map.js");
const game_day_js_1 = require("../utils/game-day.js");
const request_gap_js_1 = require("../utils/request-gap.js");
const logger_js_1 = require("../utils/logger.js");
const log_throttle_js_1 = require("../utils/log-throttle.js");
const log = (0, logger_js_1.childLogger)('event-poll');
const warner = (0, log_throttle_js_1.createCoalescedWarner)((m) => log.warn({ noAlert: true }, m), 60 * 60_000);
/** How often the poller looks (it reads only when a clan is due). */
exports.POLL_TICK_MS = 30_000;
/** Rise of the Ancients: reads at most this far apart while the event runs, so a summon's start is seen soon. */
exports.POLL_IDLE_MS = 2 * 60_000;
/** … and this far apart while a summon is scoring. */
exports.POLL_ACTIVE_MS = 30_000;
/** A running Trial of Tartaros: reads at most this far apart. */
exports.POLL_TARTAROS_MS = 10 * 60_000;
/**
 * Whether a clan's next read is due, checked once per tick: a read is made on
 * the last tick before the gap would pass the interval, so with ticks every
 * POLL_TICK_MS two reads are never more than the interval apart. A clan with
 * no read yet is due at once.
 */
function pollDue(nowMs, lastReadMs, interval) {
    if (lastReadMs === null)
        return true;
    return nowMs - lastReadMs + exports.POLL_TICK_MS > interval;
}
const kept = new Map();
let gate = null;
let timer = null;
let ticking = false;
/** A kept session older than this isn't scanned on: a sign-in a day keeps the saved website login in use. */
const REUSE_MAX_MS = 24 * 3600_000;
/**
 * The clan's kept session, for its next scan to run on instead of signing in
 * (Jan 2 2027). Not one the game has already refused an event read on.
 */
function reusableGameSession(clanId, nowMs = Date.now()) {
    const k = kept.get(clanId);
    if (!k || k.expiredAt !== undefined || nowMs - k.client.signedInAt > REUSE_MAX_MS)
        return undefined;
    return k.client;
}
/** After a clan's scan: its game session, for reads until the next scan, and that scan itself. */
function keepGameSession(clanId, client) {
    const k = kept.get(clanId);
    if (k?.client === client) { // scanned on the kept one: what the game refused on it stays refused
        k.keptAt = Date.now();
        k.unanswered.clear();
        return;
    }
    kept.set(clanId, { client, keptAt: Date.now(), unanswered: new Map() });
}
/** The kept session's age and last answers, for a failed read's warning ('' when the client can't say). */
function sessionNote(k, type) {
    const c = k.client;
    return typeof c.sessionNote === 'function' ? c.sessionNote(type) : `kept ${Math.round((Date.now() - k.keptAt) / 60_000)} min`;
}
/**
 * The game said this session's event reads expired: the account was signed in
 * somewhere else since the scan. Nothing more is asked of the event service on
 * it; the session stays for the epic watch (its 601 still answers).
 */
function markExpired(clanId, k, nowMs) {
    if (k.expiredAt !== undefined)
        return;
    k.expiredAt = nowMs;
    warner.warn(`expired:${clanId}`, `Clan #${clanId}: the game ended this session's event reads ("Session is expired"; ${sessionNote(k, 38003)}) — the scanner account was signed in somewhere else since the scan, e.g. someone playing it; Tin Man points, Trial of Tartaros and closing reads wait for the clan's next scan; the Tin Man's health and the epics are still read on the map`);
}
/**
 * On a session whose event reads expired: each season run now in its
 * closing-read window, named once — it ends at the points of its last read.
 */
function noteLostClosingReads(clanId, k, nowMs) {
    let ending;
    try {
        ending = (0, game_event_repo_js_1.endingEventRuns)(clanId, season_events_js_1.SEASON_EVENT_CODES, Math.floor(nowMs / 1000), season_events_js_1.CLOSING_READ_LEAD_S);
    }
    catch {
        return;
    }
    for (const run of ending) {
        const last = (0, game_event_repo_js_1.lastEventReadMs)(clanId, run);
        if (!closingReadDue(nowMs, run.endsAt, last))
            continue;
        const id = `${run.eventType}:${run.run}:${run.occurrence}`;
        if (k.missed?.has(id))
            continue;
        (k.missed ??= new Set()).add(id);
        const stays = last === null ? 'it has no read' : `its points stay at the read of ${new Date(last).toISOString().slice(11, 16)} UTC`;
        warner.warn(`lost-closing:${clanId}:${id}`, `Clan #${clanId}: ${run.title || run.code} ends without its closing read — the scanner account was signed in somewhere else since the scan, which ended this session's event reads; ${stays}`);
    }
}
/** The later of a run's last read and the reader's last unanswered ask on this session: what its interval counts from. */
function lastAsked(k, reader, lastReadMs) {
    const miss = k.unanswered.get(reader) ?? null;
    if (miss === null)
        return lastReadMs;
    return lastReadMs === null ? miss : Math.max(miss, lastReadMs);
}
/** Forget a clan's session (only that client's, when given: a newer scan's stays). */
function dropGameSession(clanId, client) {
    const k = kept.get(clanId);
    if (k && (!client || k.client === client))
        kept.delete(clanId);
}
/** Forget every session; the clans that had one. */
function dropAllGameSessions() {
    const clans = [...kept.keys()];
    kept.clear();
    return clans;
}
/** The clan's kept session, whoever signed in on it. */
function keptGameSession(clanId) {
    return kept.get(clanId)?.client;
}
/** Clans with a session kept. */
function keptSessionClans() {
    return [...kept.keys()];
}
/**
 * Run `job` with the clan's kept game session, queued on its lane like a read —
 * the chat invite replies between scans use it for a chat token (message 414,
 * scheduler/chat-invites.ts). Undefined when there is no session, scanning is
 * paused (the login bridge is open) or the lane is busy: the clan's next scan
 * answers instead. A failure drops the session and is rethrown: the jobs run
 * here (the epic watch's map reads, a chat token) are asks the game always
 * answers, unlike an event's standings.
 */
async function withKeptGameSession(clanId, job) {
    const g = gate;
    const k = kept.get(clanId);
    if (!g || !k || g.paused(clanId) || g.laneBusy(clanId))
        return undefined;
    try {
        return await g.runOnLane(clanId, async () => {
            if (g.paused(clanId) || kept.get(clanId)?.client !== k.client)
                return undefined;
            return job(k.client);
        });
    }
    catch (err) {
        dropGameSession(clanId, k.client);
        throw err;
    }
}
function startEventPoller(g) {
    gate = g;
    if (timer)
        return;
    timer = setInterval(() => { void pollTick(); }, exports.POLL_TICK_MS);
    timer.unref?.();
}
function stopEventPoller() {
    if (timer)
        clearInterval(timer);
    timer = null;
    gate = null;
    kept.clear();
}
/** For tests: install a gate without a timer. */
function setPollGateForTest(g) {
    gate = g;
}
/**
 * Whether a run ending at `endsAtSec` needs its closing read now: it ends
 * in its last minutes and wasn't read since the current window opened: once
 * when CLOSING_READ_LEAD_S opens (2–3 min out), then again in the final
 * FINAL_CLOSING_LEAD_S (~30 s out), so points scored after the first read
 * aren't lost. With ticks every POLL_TICK_MS a tick lands in each window.
 */
function closingReadDue(nowMs, endsAtSec, lastReadMs) {
    const endMs = endsAtSec * 1000;
    if (nowMs >= endMs)
        return false;
    // The final window reopens the read so the last minutes aren't lost.
    const finalOpens = endMs - season_events_js_1.FINAL_CLOSING_LEAD_S * 1000;
    const opens = nowMs >= finalOpens ? finalOpens : endMs - season_events_js_1.CLOSING_READ_LEAD_S * 1000;
    if (nowMs < opens)
        return false;
    return lastReadMs === null || lastReadMs < opens;
}
/**
 * One look at every kept clan: read the ones whose running Rise of the
 * Ancients or Trial of Tartaros is due, and every season event run about to
 * end (closingReadDue). Returns how many reads were made. Never throws.
 */
async function pollTick(nowMs = Date.now()) {
    const g = gate;
    if (!g || ticking)
        return 0;
    ticking = true;
    let done = 0;
    try {
        for (const [clanId, k] of [...kept]) {
            // The pause dropped the sessions the bridge's login supersedes (loop.ts dropBridgeSessions); the rest wait for
            // the resume — but the bridge clan is read on the bridge's own session (shareBridgeSession).
            if (g.paused(clanId))
                continue;
            // A session whose event reads expired (signed in elsewhere) is asked nothing more of the event service.
            if (k.expiredAt === undefined && await pollAncients(g, clanId, k, nowMs))
                done++;
            if (k.expiredAt !== undefined && await pollTinmanOnMap(g, clanId, k, nowMs))
                done++;
            // A scan, the bridge or another reader dropped or replaced the session meanwhile: nothing more for this clan.
            if (kept.get(clanId)?.client !== k.client)
                continue;
            if (k.expiredAt === undefined && await pollTartaros(g, clanId, k, nowMs))
                done++;
            if (kept.get(clanId)?.client !== k.client)
                continue;
            if (k.expiredAt === undefined)
                done += await pollClosingReads(g, clanId, k, nowMs);
            if (k.expiredAt !== undefined)
                noteLostClosingReads(clanId, k, nowMs);
        }
    }
    finally {
        ticking = false;
    }
    return done;
}
/** One clan's running Rise of the Ancients, when due: true when it was read. */
async function pollAncients(g, clanId, k, nowMs) {
    try {
        const run = (0, game_event_repo_js_1.liveEventRun)(clanId, ancients_js_1.ANCIENTS_EVENT_TYPE, Math.floor(nowMs / 1000));
        if (!run || g.laneBusy(clanId))
            return false;
        const key = { eventType: run.eventType, run: run.run, occurrence: run.occurrence };
        const reads = (0, ancients_game_js_1.toSummonReads)((0, game_event_repo_js_1.listEventReads)(clanId, key));
        const split = (0, summon_windows_js_1.splitSummons)(reads, { now: nowMs, running: true });
        const live = split.groups[split.groups.length - 1]?.live ?? false;
        if (!pollDue(nowMs, lastAsked(k, 'ancients', reads.length ? reads[reads.length - 1].at : null), live ? exports.POLL_ACTIVE_MS : exports.POLL_IDLE_MS))
            return false;
        const got = await g.runOnLane(clanId, async () => {
            // Re-checked on the lane: the bridge may have opened, or a scan kept a newer session.
            if (g.paused(clanId) || kept.get(clanId)?.client !== k.client)
                return undefined;
            const now = new Date().toISOString();
            return (0, event_read_js_1.readEventStandings)(clanId, k.client, key, {
                now,
                gameDate: (0, game_day_js_1.gameDateFor)(Date.parse(now), g.rolloverUtcHour()),
                source: 'poll',
                pause: () => (0, request_gap_js_1.requestGap)(request_gap_js_1.READ_GAP[0], request_gap_js_1.READ_GAP[1]),
            });
        });
        if (got === undefined)
            return false;
        if (got === null) {
            k.unanswered.set('ancients', nowMs);
            warner.warn(`empty:${clanId}`, `Clan #${clanId}: Tin Man standings came back empty between scans — asked again after the read interval`);
            return false;
        }
        k.unanswered.delete('ancients');
        log.debug(`Clan #${clanId} Tin Man read between scans: ${got.rows} members, ${got.changed} moved, summons left ${got.summonsLeft ?? '?'}`);
        return true;
    }
    catch (err) {
        if (err instanceof client_js_1.SessionExpiredError) {
            markExpired(clanId, k, nowMs);
            return false;
        }
        k.unanswered.set('ancients', nowMs);
        warner.warn(`fail:${clanId}`, `Clan #${clanId}: Tin Man standings not read between scans (${String(err)}; ${sessionNote(k, 38003)}) — asked again after the read interval; the session stays for the epic watch`);
        return false;
    }
}
/**
 * The Tin Man on the map, on a session whose event reads expired: his health
 * on every tick while he stands, a search for the next summon every
 * POLL_IDLE_MS otherwise (tinman-map.ts). True when something was stored.
 */
async function pollTinmanOnMap(g, clanId, k, nowMs) {
    try {
        const run = (0, game_event_repo_js_1.liveEventRun)(clanId, ancients_js_1.ANCIENTS_EVENT_TYPE, Math.floor(nowMs / 1000));
        if (!run || g.laneBusy(clanId))
            return false;
        const key = { eventType: run.eventType, run: run.run, occurrence: run.occurrence };
        const track = (0, tinman_map_js_1.bossTrackOf)(clanId, key, nowMs);
        if (!track)
            return false;
        if (!track.objectId) {
            if (track.left === 0 || !pollDue(nowMs, k.searchedAt ?? null, exports.POLL_IDLE_MS))
                return false;
            k.searchedAt = nowMs;
        }
        const got = await g.runOnLane(clanId, async () => {
            if (g.paused(clanId) || kept.get(clanId)?.client !== k.client)
                return null;
            return (0, tinman_map_js_1.readTinmanOnMap)(clanId, k.client, key, track, { nowMs, pause: () => (0, request_gap_js_1.requestGap)(request_gap_js_1.READ_GAP[0], request_gap_js_1.READ_GAP[1]) });
        });
        return got !== null;
    }
    catch (err) {
        warner.warn(`fail-map:${clanId}`, `Clan #${clanId}: the Tin Man could not be read on the map (${String(err)}) — tried again on the next ticks`);
        return false;
    }
}
/**
 * One clan's running Trial of Tartaros, when due (POLL_TARTAROS_MS since its last
 * read, the scan's included): one request (38003). Its points are the
 * Olympian Sigils each member has collected, which the Sigil planner counts
 * their personal goal down from. True when it was read.
 */
async function pollTartaros(g, clanId, k, nowMs) {
    try {
        const run = (0, game_event_repo_js_1.liveEventRunByTitle)(clanId, olympus_js_1.OLYMPUS_CODE, tartaros_goals_js_1.TARTAROS_STAGE_TITLE, Math.floor(nowMs / 1000));
        if (!run || g.laneBusy(clanId))
            return false;
        if (!pollDue(nowMs, lastAsked(k, 'tartaros', (0, game_event_repo_js_1.lastEventReadMs)(clanId, run)), exports.POLL_TARTAROS_MS))
            return false;
        const key = { eventType: run.eventType, run: run.run, occurrence: run.occurrence };
        const got = await g.runOnLane(clanId, async () => {
            if (g.paused(clanId) || kept.get(clanId)?.client !== k.client)
                return undefined;
            const now = new Date().toISOString();
            return (0, event_read_js_1.readEventStandings)(clanId, k.client, key, {
                now,
                gameDate: (0, game_day_js_1.gameDateFor)(Date.parse(now), g.rolloverUtcHour()),
                source: 'poll',
            });
        });
        if (got === undefined)
            return false;
        if (got === null) {
            k.unanswered.set('tartaros', nowMs);
            warner.warn(`empty-tartaros:${clanId}`, `Clan #${clanId}: Trial of Tartaros standings came back empty between scans — asked again after the read interval`);
            return false;
        }
        k.unanswered.delete('tartaros');
        log.debug(`Clan #${clanId} Trial of Tartaros read between scans: ${got.rows} members, ${got.changed} moved`);
        return true;
    }
    catch (err) {
        if (err instanceof client_js_1.SessionExpiredError) {
            markExpired(clanId, k, nowMs);
            return false;
        }
        k.unanswered.set('tartaros', nowMs);
        warner.warn(`fail-tartaros:${clanId}`, `Clan #${clanId}: Trial of Tartaros standings not read between scans (${String(err)}; ${sessionNote(k, 38003)}) — asked again after the read interval; the session stays for the epic watch`);
        return false;
    }
}
/**
 * A Seasonal Kingdom's own events (config/season-events.ts) never write their
 * result anywhere: a run's points are its Clan members tab as last read, and
 * a scan catches a 2-hour run partway. So each running one is read twice in
 * its last minutes (closingReadDue): ~3 min out and again ~30 s out, each one
 * request (38003) on the kept session, so points scored after the first read
 * aren't lost. A run the game leaves unanswered is asked again on the next
 * tick, still inside its window. Returns how many were read.
 */
async function pollClosingReads(g, clanId, k, nowMs) {
    let done = 0;
    let asked = 0;
    let ending;
    try {
        ending = (0, game_event_repo_js_1.endingEventRuns)(clanId, season_events_js_1.SEASON_EVENT_CODES, Math.floor(nowMs / 1000), season_events_js_1.CLOSING_READ_LEAD_S);
    }
    catch (err) {
        warner.warn(`fail-closing:${clanId}`, `Clan #${clanId}: the events ending soon could not be listed: ${String(err)}`);
        return 0;
    }
    for (const run of ending) {
        const name = run.title || run.code;
        try {
            if (!closingReadDue(nowMs, run.endsAt, (0, game_event_repo_js_1.lastEventReadMs)(clanId, run)))
                continue;
            if (g.laneBusy(clanId))
                break; // the next tick tries again, still before the end
            if (asked++)
                await (0, request_gap_js_1.requestGap)(request_gap_js_1.READ_GAP[0], request_gap_js_1.READ_GAP[1]);
            const key = { eventType: run.eventType, run: run.run, occurrence: run.occurrence };
            const got = await g.runOnLane(clanId, async () => {
                if (g.paused(clanId) || kept.get(clanId)?.client !== k.client)
                    return undefined;
                const now = new Date().toISOString();
                return (0, event_read_js_1.readEventStandings)(clanId, k.client, key, {
                    now,
                    gameDate: (0, game_day_js_1.gameDateFor)(Date.parse(now), g.rolloverUtcHour()),
                    source: 'poll',
                });
            });
            if (got === undefined)
                break;
            if (got === null) {
                warner.warn(`empty-closing:${clanId}`, `Clan #${clanId}: ${name} standings came back empty just before its end — asked again on the next tick`);
                continue;
            }
            done++;
            log.debug(`Clan #${clanId} ${name} read before its end: ${got.rows} members, ${got.changed} moved`);
        }
        catch (err) {
            if (err instanceof client_js_1.SessionExpiredError) {
                markExpired(clanId, k, nowMs); // pollTick then names every run this leaves without its closing read
                break;
            }
            warner.warn(`fail-closing:${clanId}`, `Clan #${clanId}: ${name} not read just before its end (${String(err)}; ${sessionNote(k, 38003)}) — asked again on the next tick; the session stays for the epic watch`);
        }
    }
    return done;
}
//# sourceMappingURL=event-poller.js.map
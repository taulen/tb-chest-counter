"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.KILLED_MAX_HEALTH = exports.FIRST_READ_BACK_MS = exports.EPIC_TICK_MS = void 0;
exports.readKingdomChat = readKingdomChat;
exports.goneReason = goneReason;
exports.refreshKingdomEpics = refreshKingdomEpics;
exports.refreshAtScan = refreshAtScan;
exports.epicWatchTick = epicWatchTick;
exports.startEpicWatch = startEpicWatch;
exports.stopEpicWatch = stopEpicWatch;
exports.resetEpicWatchForTests = resetEpicWatchForTests;
exports.clanKingdom = clanKingdom;
const chat_js_1 = require("../game-protocol/chat.js");
const messages_js_1 = require("../game-protocol/messages.js");
const kingdom_epics_js_1 = require("../game-protocol/kingdom-epics.js");
const kingdom_epic_repo_js_1 = require("../data/repositories/kingdom-epic-repo.js");
const battle_data_js_1 = require("../data/battle-data.js");
const database_js_1 = require("../data/database.js");
const request_gap_js_1 = require("../utils/request-gap.js");
const logger_js_1 = require("../utils/logger.js");
const log_throttle_js_1 = require("../utils/log-throttle.js");
const chat_capture_js_1 = require("./chat-capture.js");
const event_poller_js_1 = require("./event-poller.js");
const log = (0, logger_js_1.childLogger)('epics');
const warner = (0, log_throttle_js_1.createCoalescedWarner)((m) => log.warn({ noAlert: true }, m), 60 * 60_000);
/** How often standing epics are read (tbclanportal reads every ~25–30 s; the user, Dec 19 2026). */
exports.EPIC_TICK_MS = 30_000;
/** A kingdom's first chat read goes this far back: an epic lives 26 h. */
exports.FIRST_READ_BACK_MS = 27 * 3600_000;
/** An epic the chat announced this recently and not on its tile yet is looked for again, not called gone. */
const FRESH_POST_GRACE_MS = 2 * 60_000;
/** An epic gone within this long of its expiry ran out of time rather than being taken down. */
const EXPIRY_SLACK_S = 60;
/**
 * An epic that leaves the map before its time was killed when its last read
 * had at most this share of its health left. With more, it went early: its
 * event ended (Doomtree and other Seasonal Kingdom epics stay 2 hours — all
 * ten Doomtrees of Dec 19 2026 left at 12:00:17, most at 98–100 %). A read
 * every 30 s leaves no time to take a quarter of an epic's health.
 */
exports.KILLED_MAX_HEALTH = 0.25;
/** Reads further apart than this can't tell a kill from an early end on health alone. */
const STALE_READ_MS = 5 * 60_000;
/** … so then a kill is one whose health was still moving at its last read. */
const HIT_AT_LAST_READ_MS = 2 * 60_000;
/** Map tiles per 312 request; ids per 601 request (the client's own sizes). */
const TILE_BATCH = 9;
const CITY_BATCH = 20;
const pause = () => (0, request_gap_js_1.requestGap)(request_gap_js_1.READ_GAP[0], request_gap_js_1.READ_GAP[1]);
// ── 1. The kingdom chat ──────────────────────────────────────────────────────
/**
 * New epic posts in the kingdom's chat since the last read. Chat service
 * only. Returns how many epics were new.
 */
async function readKingdomChat(session, realm, nowMs = Date.now()) {
    const url = (0, kingdom_epics_js_1.kingdomChannelUrl)(realm);
    const from = (0, kingdom_epic_repo_js_1.kingdomChatReadTo)(realm);
    const messages = from === null
        ? (await (0, chat_js_1.readMessagesBefore)(session, url, nowMs, 20_000, nowMs - exports.FIRST_READ_BACK_MS)).messages
        : await (0, chat_js_1.readMessages)(session, url, from, 2_000);
    const posts = messages.map((m) => (0, kingdom_epics_js_1.epicSpawnOf)(m)).filter((p) => p !== null && p.realm === realm);
    const added = (0, kingdom_epic_repo_js_1.recordEpicSpawns)(posts);
    const newest = messages.reduce((t, m) => Math.max(t, m.createdAt), from ?? 0);
    // A first read with nothing in it still starts the cursor (now), so the
    // next read goes forward rather than 27 h back again.
    (0, kingdom_epic_repo_js_1.setKingdomChatReadTo)(realm, newest || nowMs, new Date(nowMs).toISOString());
    return added;
}
/**
 * How an epic that is no longer on the map went: at its time (expired), with
 * little health left at its last read (killed), else early (its event
 * ended). After a long gap between reads (a restart: no game session until
 * the clan's next scan) an epic still being hit at its last read is counted
 * killed — nobody saw the end.
 */
function goneReason(e, nowMs) {
    if (e.expiresAt !== null && nowMs / 1000 >= e.expiresAt - EXPIRY_SLACK_S)
        return 'expired';
    if (e.health !== null && e.health <= exports.KILLED_MAX_HEALTH)
        return 'killed';
    const stale = e.checkedAt === null || nowMs - e.checkedAt > STALE_READ_MS;
    const beingHit = e.changedAt !== null && e.checkedAt !== null && e.checkedAt - e.changedAt <= HIT_AT_LAST_READ_MS;
    return stale && beingHit ? 'killed' : 'early';
}
async function refreshKingdomEpics(client, opts = {}) {
    const realm = client.realmId;
    const nowMs = opts.nowMs ?? Date.now();
    const gap = opts.gap ?? pause;
    const nowS = Math.floor(nowMs / 1000);
    const out = { found: 0, read: 0, gone: 0, requests: 0 };
    const data = opts.data !== undefined ? opts.data : (0, battle_data_js_1.loadBattleData)();
    let live = [];
    for (const e of (0, kingdom_epic_repo_js_1.liveKingdomEpics)(realm)) {
        // Past its expiry: gone on its own, nothing to ask.
        if (e.expiresAt !== null && nowS >= e.expiresAt) {
            (0, kingdom_epic_repo_js_1.markEpicGone)(e.id, 'expired', nowMs);
            out.gone++;
        }
        else {
            live.push(e);
        }
    }
    if (!live.length)
        return out;
    // Map objects on the tiles holding `epics` (one 312 per TILE_BATCH tiles).
    const onTiles = async (epics) => {
        const tiles = [...new Set(epics.map((e) => (0, messages_js_1.tileOf)(e.x, e.y)))];
        const found = new Map();
        for (let i = 0; i < tiles.length; i += TILE_BATCH) {
            if (out.requests)
                await gap();
            const frame = await client.mapTiles(tiles.slice(i, i + TILE_BATCH));
            out.requests++;
            const objects = (0, messages_js_1.parseMapObjects)(frame);
            for (const e of epics) {
                const o = objects.find((m) => m.type === e.staticId && m.x === e.x && m.y === e.y && (m.realm === null || m.realm === realm));
                if (o)
                    found.set(e.id, { objectId: o.objectId, expiresAt: o.expiresAt });
            }
        }
        return found;
    };
    // 2. New epics: their map object.
    const unplaced = live.filter((e) => e.objectId === null);
    if (unplaced.length) {
        const found = await onTiles(unplaced);
        for (const e of unplaced) {
            const f = found.get(e.id);
            if (f) {
                (0, kingdom_epic_repo_js_1.setEpicObject)(e.id, f.objectId, f.expiresAt);
                e.objectId = f.objectId;
                if (f.expiresAt !== null)
                    e.expiresAt = f.expiresAt;
                out.found++;
            }
            else if (nowMs - e.postedAt > FRESH_POST_GRACE_MS) {
                // Announced, and gone before we ever looked.
                (0, kingdom_epic_repo_js_1.markEpicGone)(e.id, 'unseen', nowMs);
                out.gone++;
            }
        }
        live = live.filter((e) => e.objectId !== null);
    }
    // 3. Every placed epic by id.
    const missing = [];
    for (let i = 0; i < live.length; i += CITY_BATCH) {
        const batch = live.slice(i, i + CITY_BATCH);
        if (out.requests)
            await gap();
        let bodies = [];
        try {
            bodies = (0, messages_js_1.splitCityReply)(await client.cities(batch.map((e) => e.objectId)));
        }
        catch (err) {
            // An answer without the reply (an object gone may do this): the tiles decide.
            log.debug(`Kingdom ${realm}: epic read of ${batch.length} came back without a reply (${String(err)}) — checking their tiles`);
        }
        out.requests++;
        const byId = new Map(bodies.map((b) => [b.cityId, b.body]));
        for (const e of batch) {
            const body = byId.get(e.objectId);
            const rec = body === undefined ? null : (0, kingdom_epics_js_1.parseEpicRecord)(body);
            if (!rec || rec.type !== e.staticId) {
                missing.push(e);
                continue;
            }
            const target = data ? (0, kingdom_epics_js_1.epicTarget)(data, e.staticId) : null;
            const state = data && target ? (0, kingdom_epics_js_1.epicState)(rec.army, target, data.units) : null;
            (0, kingdom_epic_repo_js_1.saveEpicRead)(e.id, {
                army: rec.army,
                health: state?.health ?? null,
                stacksAlive: state?.stacksAlive ?? rec.army.filter(([, n]) => n > 0).length,
                createdAt: rec.createdAt,
                expiresAt: rec.expiresAt,
                record: (0, kingdom_epics_js_1.epicRecordOf)(body),
            }, nowMs);
            out.read++;
            // No units left: killed, though the game still answers for its object.
            if (!rec.army.some(([, n]) => n > 0)) {
                (0, kingdom_epic_repo_js_1.markEpicGone)(e.id, 'killed', nowMs);
                out.gone++;
            }
        }
    }
    // 4. Not read: gone, unless its tile still holds it.
    if (missing.length) {
        const still = await onTiles(missing);
        for (const e of missing) {
            if (still.has(e.id))
                continue;
            (0, kingdom_epic_repo_js_1.markEpicGone)(e.id, goneReason(e, nowMs), nowMs);
            out.gone++;
        }
    }
    return out;
}
// ── At each scan ─────────────────────────────────────────────────────────────
/**
 * A scan's part (game-protocol-phase.ts collectExtras): note the clan's
 * kingdom and read its epics on the scan's own session. Returns a log note.
 */
async function refreshAtScan(clanId, client) {
    const realm = client.realmId;
    if (!realm)
        return 'epics: no kingdom';
    (0, kingdom_epic_repo_js_1.setClanGameRealm)(clanId, realm);
    const session = (0, chat_capture_js_1.chatSessionFor)(clanId);
    let added = 0;
    if (session)
        added = await readKingdomChat(session, realm);
    if (!(0, kingdom_epic_repo_js_1.liveKingdomEpics)(realm).length)
        return `epics: none standing in kingdom ${realm}${added ? ` (${added} new)` : ''}`;
    const r = await refreshKingdomEpics(client);
    lastRefresh.set(realm, Date.now());
    return `epics: ${r.read} read, ${r.found} found, ${r.gone} gone in ${r.requests} requests${added ? `; ${added} new in chat` : ''}`;
}
// ── Between scans ────────────────────────────────────────────────────────────
const lastRefresh = new Map();
let timer = null;
let ticking = false;
/** Clans by kingdom: every clan whose game account is in it. */
function clansByRealm() {
    const rows = (0, database_js_1.getDb)().prepare('SELECT id, game_realm FROM clans WHERE game_realm IS NOT NULL AND is_active = 1').all();
    const out = new Map();
    for (const r of rows)
        out.set(r.game_realm, [...(out.get(r.game_realm) ?? []), r.id]);
    return out;
}
/**
 * One tick: per kingdom, read its chat (any of its clans' chat sessions), read
 * its standing epics on a kept game session, then post new epics to the
 * Discord of every clan that wants them. Never throws.
 */
async function epicWatchTick(nowMs = Date.now()) {
    if (ticking)
        return;
    ticking = true;
    try {
        const kept = new Set((0, event_poller_js_1.keptSessionClans)());
        for (const [realm, clans] of clansByRealm()) {
            // 1. The chat — from the first clan with a chat session.
            let added = 0;
            for (const clanId of clans) {
                const session = (0, chat_capture_js_1.chatSessionFor)(clanId);
                if (!session)
                    continue;
                try {
                    added = await readKingdomChat(session, realm, nowMs);
                    if (added)
                        log.info(`Kingdom ${realm}: ${added} new epic${added === 1 ? '' : 's'} in the kingdom chat`);
                }
                catch (err) {
                    warner.warn(`chat:${realm}`, `Kingdom ${realm}: kingdom chat not read this time (clan #${clanId}'s chat session): ${String(err)}`);
                    continue;
                }
                break;
            }
            // 2. The map — due, with something standing, on a kept session.
            const due = nowMs - (lastRefresh.get(realm) ?? 0) >= exports.EPIC_TICK_MS - 5_000 || added > 0;
            if (due && (0, kingdom_epic_repo_js_1.liveKingdomEpics)(realm).length) {
                for (const clanId of clans) {
                    if (!kept.has(clanId))
                        continue;
                    try {
                        const r = await (0, event_poller_js_1.withKeptGameSession)(clanId, (client) => (client.realmId === realm ? refreshKingdomEpics(client) : Promise.resolve(undefined)));
                        if (!r)
                            continue;
                        lastRefresh.set(realm, Date.now());
                        if (r.found || r.gone)
                            log.info(`Kingdom ${realm}: epics ${r.found} found, ${r.gone} gone, ${r.read} read (${r.requests} requests)`);
                        break;
                    }
                    catch (err) {
                        warner.warn(`map:${realm}:${clanId}`, `Kingdom ${realm}: epics not read on clan #${clanId}'s session (dropped until its next scan): ${String(err)}`);
                    }
                }
            }
            // 3. Discord, for the clans that post epics — after the map read, so a
            // post carries the epic's end and health, and one already taken down
            // is never posted. Without a kept session it goes out on the chat alone.
            try {
                const { postKingdomEpics } = await import('../discord/bot.js');
                for (const clanId of clans)
                    await postKingdomEpics(clanId);
            }
            catch (err) {
                warner.warn(`discord:${realm}`, `Kingdom ${realm}: epics not posted to Discord this time: ${String(err)}`);
            }
        }
    }
    finally {
        ticking = false;
    }
}
/** Start the watch (idempotent). */
function startEpicWatch() {
    if (timer)
        return;
    timer = setInterval(() => { void epicWatchTick(); }, exports.EPIC_TICK_MS);
    timer.unref?.();
}
function stopEpicWatch() {
    if (timer)
        clearInterval(timer);
    timer = null;
}
/** For tests. */
function resetEpicWatchForTests() {
    lastRefresh.clear();
    ticking = false;
}
/** The clan's kingdom, for the page (null before its first scan). */
function clanKingdom(clanId) {
    return (0, kingdom_epic_repo_js_1.getClanGameRealm)(clanId);
}
//# sourceMappingURL=kingdom-epics.js.map
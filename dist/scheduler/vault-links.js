"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.LOOKUP_MS = void 0;
exports.hasWaitingVaultLinks = hasWaitingVaultLinks;
exports.lookUpLinkedVaults = lookUpLinkedVaults;
exports.vaultWatchTick = vaultWatchTick;
exports.startVaultWatch = startVaultWatch;
exports.stopVaultWatch = stopVaultWatch;
/**
 * Who raised a vault the moment it is linked (the user, Jan 1 2027): the
 * between-scans chat poll brings new lines every minute, a raid on a vault
 * takes 2-3, so the linked tile is read right after the line arrives and the
 * map names the owner. Until then a vault was seen only by a scan, up to an
 * hour later, and a third of them were gone by then.
 *
 * Reads only the tiles of links the map can't explain yet (312, nine tiles a
 * request), on the game session the clan's last scan kept. With none kept the
 * link waits, and chat-capture.ts asks for a scan, which keeps one.
 *
 * The vault watch (same day): while Ancients' Treasure is on, every standing
 * vault of the clan is checked each minute, so the site knows when one was
 * taken down and which still stood as the event closed (data/vault-outcome.ts).
 */
const game_event_repo_js_1 = require("../data/repositories/game-event-repo.js");
const battle_report_repo_js_1 = require("../data/repositories/battle-report-repo.js");
const game_protocol_repo_js_1 = require("../data/repositories/game-protocol-repo.js");
const vault_posts_js_1 = require("../data/vault-posts.js");
const ancients_js_1 = require("../game-protocol/ancients.js");
const messages_js_1 = require("../game-protocol/messages.js");
const static_data_js_1 = require("../game-protocol/static-data.js");
const request_gap_js_1 = require("../utils/request-gap.js");
const logger_js_1 = require("../utils/logger.js");
const log_throttle_js_1 = require("../utils/log-throttle.js");
const event_poller_js_1 = require("./event-poller.js");
const log = (0, logger_js_1.childLogger)('vaults');
const warner = (0, log_throttle_js_1.createCoalescedWarner)((m) => log.warn({ noAlert: true }, m), 60 * 60_000);
/** How long a link is worth looking up: a vault left alone stands for hours. */
exports.LOOKUP_MS = 60 * 60_000;
/** Reads that failed before a link is given up. */
const MAX_TRIES = 3;
const TILE_BATCH = 9;
const AROUND_MS = 30 * 3_600_000;
/** Links read (or given up), by clan and message. In memory: a restart reads the last hour's once more. */
const done = new Map();
const tries = new Map();
const waiting = new Set();
/** A vault link waits for a game session (chat-capture.ts asks for a scan). */
function hasWaitingVaultLinks(clanId) {
    return waiting.has(clanId);
}
/** Read these tiles: every vault on them is stored, every one gone from them marked. */
async function readVaultTiles(clanId, client, tiles) {
    const names = (0, static_data_js_1.cachedGameNames)()?.objects;
    const out = { fresh: 0, gone: 0 };
    for (let i = 0; i < tiles.length; i += TILE_BATCH) {
        if (i)
            await (0, request_gap_js_1.requestGap)(request_gap_js_1.READ_GAP[0], request_gap_js_1.READ_GAP[1]);
        const batch = tiles.slice(i, i + TILE_BATCH);
        const vaults = (0, messages_js_1.parseMapObjects)(await client.mapTiles(batch)).filter((o) => (0, vault_posts_js_1.isVaultType)(o.type));
        const now = new Date().toISOString();
        out.fresh += (0, game_protocol_repo_js_1.saveMapObjects)(clanId, vaults.map((o) => ({
            objectId: o.objectId, type: o.type, name: names?.[String(o.type)] || 'Vault of the Ancients',
            level: o.level ?? (0, vault_posts_js_1.vaultLevel)(o.type), realm: o.realm, x: o.x, y: o.y, ownerId: o.ownerId, expiresAt: o.expiresAt,
        })), now);
        out.gone += (0, game_protocol_repo_js_1.markVaultsGone)(clanId, client.realmId, batch, new Set(vaults.map((o) => o.objectId)), now);
    }
    return out;
}
/** Read the tiles of newly linked vaults. Returns a note for the log ('' = nothing read). Throws when the read fails. */
async function lookUpLinkedVaults(clanId, nowMs = Date.now()) {
    waiting.delete(clanId);
    if (!(0, battle_report_repo_js_1.vaultChats)(clanId).length)
        return '';
    for (const [k, at] of done)
        if (nowMs - at > 2 * exports.LOOKUP_MS) {
            done.delete(k);
            tries.delete(k);
        }
    const keyOf = (messageId) => `${clanId}:${messageId}`;
    const known = (0, game_protocol_repo_js_1.listRaisedVaults)(clanId, new Date(nowMs - AROUND_MS).toISOString(), null);
    const links = (0, vault_posts_js_1.linkedVaults)(clanId, new Date(nowMs - exports.LOOKUP_MS).toISOString(), null, known).posts
        .filter((p) => p.via === 'link' && p.objectId === null && p.x !== null && p.y !== null && !done.has(keyOf(p.messageId)));
    if (!links.length)
        return '';
    waiting.add(clanId);
    try {
        const r = await (0, event_poller_js_1.withKeptGameSession)(clanId, async (client) => {
            const here = links.filter((p) => p.realm === null || p.realm === client.realmId);
            const tiles = [...new Set(here.map((p) => (0, messages_js_1.tileOf)(p.x, p.y)))];
            const { fresh } = await readVaultTiles(clanId, client, tiles);
            return { fresh, tiles: tiles.length };
        });
        if (!r)
            return ''; // no session, or a scan is running: the next minute
        waiting.delete(clanId);
        for (const p of links)
            done.set(keyOf(p.messageId), nowMs);
        return `vault links: ${links.length} looked up on ${r.tiles} tiles, ${r.fresh} new vaults`;
    }
    catch (err) {
        for (const p of links) {
            const n = (tries.get(keyOf(p.messageId)) ?? 0) + 1;
            tries.set(keyOf(p.messageId), n);
            if (n >= MAX_TRIES)
                done.set(keyOf(p.messageId), nowMs);
        }
        if (links.every((p) => done.has(keyOf(p.messageId))))
            waiting.delete(clanId);
        throw err;
    }
}
// ── The watch ────────────────────────────────────────────────────────────────
const WATCH_MS = 60_000;
let timer = null;
let ticking = false;
/** Check every standing vault of each clan whose Ancients' Treasure is on. Never throws. */
async function vaultWatchTick(nowMs = Date.now()) {
    if (ticking)
        return;
    ticking = true;
    try {
        for (const clanId of (0, event_poller_js_1.keptSessionClans)()) {
            try {
                if (!(0, game_event_repo_js_1.liveEventRun)(clanId, ancients_js_1.ANCIENTS_TREASURE_EVENT_TYPE, Math.floor(nowMs / 1000)))
                    continue;
                const standing = (0, game_protocol_repo_js_1.listRaisedVaults)(clanId, new Date(nowMs - AROUND_MS).toISOString(), null)
                    .filter((v) => v.inClan && v.goneAt === null && v.x !== null && v.y !== null);
                if (!standing.length)
                    continue;
                const r = await (0, event_poller_js_1.withKeptGameSession)(clanId, (client) => readVaultTiles(clanId, client, [...new Set(standing.filter((v) => v.realm === null || v.realm === client.realmId).map((v) => (0, messages_js_1.tileOf)(v.x, v.y)))]));
                if (r && (r.fresh || r.gone))
                    log.info(`Clan #${clanId} vaults: ${standing.length} checked, ${r.gone} gone, ${r.fresh} new`);
            }
            catch (err) {
                warner.warn(`watch:${clanId}`, `Clan #${clanId}: standing vaults not checked this time (the game session is dropped until the next scan): ${String(err)}`);
            }
        }
    }
    finally {
        ticking = false;
    }
}
/** Start the watch (idempotent). */
function startVaultWatch() {
    if (timer)
        return;
    timer = setInterval(() => { void vaultWatchTick(); }, WATCH_MS);
    timer.unref?.();
}
function stopVaultWatch() {
    if (timer)
        clearInterval(timer);
    timer = null;
}
//# sourceMappingURL=vault-links.js.map
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.LOOKUP_MS = void 0;
exports.hasWaitingVaultLinks = hasWaitingVaultLinks;
exports.lookUpLinkedVaults = lookUpLinkedVaults;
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
 */
const battle_report_repo_js_1 = require("../data/repositories/battle-report-repo.js");
const game_protocol_repo_js_1 = require("../data/repositories/game-protocol-repo.js");
const vault_posts_js_1 = require("../data/vault-posts.js");
const messages_js_1 = require("../game-protocol/messages.js");
const static_data_js_1 = require("../game-protocol/static-data.js");
const request_gap_js_1 = require("../utils/request-gap.js");
const event_poller_js_1 = require("./event-poller.js");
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
    const links = (0, vault_posts_js_1.listVaultPosts)(clanId, new Date(nowMs - exports.LOOKUP_MS).toISOString(), null, known)
        .filter((p) => p.via === 'link' && p.objectId === null && p.x !== null && p.y !== null && !done.has(keyOf(p.messageId)));
    if (!links.length)
        return '';
    waiting.add(clanId);
    try {
        const r = await (0, event_poller_js_1.withKeptGameSession)(clanId, async (client) => {
            const here = links.filter((p) => p.realm === null || p.realm === client.realmId);
            const tiles = [...new Set(here.map((p) => (0, messages_js_1.tileOf)(p.x, p.y)))];
            const names = (0, static_data_js_1.cachedGameNames)()?.objects;
            let fresh = 0;
            for (let i = 0; i < tiles.length; i += TILE_BATCH) {
                if (i)
                    await (0, request_gap_js_1.requestGap)(request_gap_js_1.READ_GAP[0], request_gap_js_1.READ_GAP[1]);
                const vaults = (0, messages_js_1.parseMapObjects)(await client.mapTiles(tiles.slice(i, i + TILE_BATCH))).filter((o) => (0, vault_posts_js_1.isVaultType)(o.type));
                fresh += (0, game_protocol_repo_js_1.saveMapObjects)(clanId, vaults.map((o) => ({
                    objectId: o.objectId, type: o.type, name: names?.[String(o.type)] || 'Vault of the Ancients',
                    level: o.level ?? (0, vault_posts_js_1.vaultLevel)(o.type), realm: o.realm, x: o.x, y: o.y, ownerId: o.ownerId, expiresAt: o.expiresAt,
                })));
            }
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
//# sourceMappingURL=vault-links.js.map
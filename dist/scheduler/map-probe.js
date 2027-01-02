"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.CENTER_TILES = void 0;
exports.probeWithoutSession = probeWithoutSession;
exports.sweepKingdom = sweepKingdom;
exports.writeProbeFile = writeProbeFile;
exports.census = census;
exports.startMapProbe = startMapProbe;
/**
 * Map probe (Jan 2 2027, a superadmin one-off): read a whole kingdom's map
 * tiles on a game session that is already open, to see everything a 312 hands
 * back — and, first, one 312 with NO session, to show the game refuses it.
 *
 * It is the answer to "can the map be pulled without an account?": no. Every
 * game request authenticates by the session id in its head, so the session-less
 * attempt is refused, and the sweep only works because it borrows a session a
 * scan or the login bridge already opened. Read-only on the game; the full
 * result goes to data/exports/. Never part of a scan — removable.
 */
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const client_js_1 = require("../game-protocol/client.js");
const messages_js_1 = require("../game-protocol/messages.js");
const request_gap_js_1 = require("../utils/request-gap.js");
const logger_js_1 = require("../utils/logger.js");
const log = (0, logger_js_1.childLogger)('map-probe');
/** A kingdom is 1000×1000 squares = 50×50 tiles of 20×20: tile ids 0 … 2499. */
const KINGDOM_TILES = 2500;
/** Tiles per 312, as the game client itself asks (game-protocol-phase.ts). */
const TILE_BATCH = 9;
/** A client on the same server carrying an EMPTY session and access token — no identity at all. */
function sessionless(live) {
    return client_js_1.GameClient.onSharedSession({
        url: live.url, realmId: live.realmId, playerId: live.playerId, clanId: 0, session: '', accessToken: '',
    });
}
/** Objects a 312 for `tiles` returns on `client` (one request). */
async function readObjects(client, tiles) {
    return (0, messages_js_1.parseMapObjects)(await client.mapTiles(tiles)).length;
}
/**
 * Read `tiles` (known to hold `liveObjects` on the live session) with no
 * session, and judge what comes back. Reading tiles we KNOW are full is the
 * real test: an empty corner answering "0 objects" proves nothing.
 */
async function probeWithoutSession(live, tiles, liveObjects) {
    const base = { anonymousObjects: 0, liveObjects, tiles };
    let anonymousObjects;
    try {
        anonymousObjects = await readObjects(sessionless(live), tiles);
    }
    catch (err) {
        return { ...base, refused: true, verdict: 'refused', detail: `the game REFUSED a session-less 312: ${String(err instanceof Error ? err.message : err)}` };
    }
    if (anonymousObjects > 0) {
        return { ...base, anonymousObjects, refused: false, verdict: 'answered-with-data', detail: `the game ANSWERED a session-less 312 with ${anonymousObjects} objects (live sees ${liveObjects} on the same tiles) — NO session needed to read the map` };
    }
    return { ...base, anonymousObjects, refused: false, verdict: 'answered-empty', detail: `the game answered a session-less 312 but with 0 objects where the live session sees ${liveObjects} — the data is gated behind a logged-in session` };
}
/** Read every tile of the session's kingdom, a batch at a time like the client, gently gapped. */
async function sweepKingdom(live, onProgress, gap = () => (0, request_gap_js_1.requestGap)(request_gap_js_1.READ_GAP[0], request_gap_js_1.READ_GAP[1])) {
    const objects = new Map();
    const cities = new Map();
    let read = 0;
    for (let first = 0; first < KINGDOM_TILES; first += TILE_BATCH) {
        const batch = Array.from({ length: Math.min(TILE_BATCH, KINGDOM_TILES - first) }, (_, i) => first + i);
        const frame = await live.mapTiles(batch);
        for (const o of (0, messages_js_1.parseMapObjects)(frame))
            objects.set(o.objectId, o);
        for (const c of (0, messages_js_1.parseMapCities)(frame))
            cities.set(c.cityId, c);
        read += batch.length;
        if (read % 90 === 0)
            onProgress?.(read);
        await gap();
    }
    return { kingdom: live.realmId, tilesRead: read, objects: [...objects.values()], cities: [...cities.values()] };
}
/** The full result to data/exports/, returning the file path. */
function writeProbeFile(result, anon) {
    const dir = path_1.default.resolve('data', 'exports');
    fs_1.default.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path_1.default.join(dir, `map-probe-k${result.kingdom}-${stamp}.json`);
    fs_1.default.writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), anonymousAttempt: anon, ...result }, null, 2));
    return file;
}
/** A one-line census of the sweep for the log. */
function census(r) {
    const byType = new Map();
    for (const o of r.objects)
        byType.set(o.type, (byType.get(o.type) ?? 0) + 1);
    const top = [...byType.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([t, n]) => `type ${t}×${n}`).join(', ');
    const shielded = r.cities.filter((c) => c.shielded).length;
    const burning = r.cities.filter((c) => c.burning).length;
    const clans = new Set(r.cities.map((c) => c.clanId).filter((c) => c !== null)).size;
    return `${r.tilesRead} tiles → ${r.objects.length} objects (${top || 'none'}), ${r.cities.length} cities (${shielded} shielded, ${burning} burning, ${clans} clans)`;
}
/** A 3×3 block of tiles at the middle of the map — where a kingdom is densest, so the session-less test reads tiles that hold something. */
exports.CENTER_TILES = (() => {
    const out = [];
    for (let ty = 24; ty <= 26; ty++)
        for (let tx = 24; tx <= 26; tx++)
            out.push((0, messages_js_1.tileOf)(tx * 20, ty * 20));
    return out;
})();
/**
 * Run the probe on a live session: read a known-populated central region, run
 * the session-less test against those same tiles (returned at once — the
 * conclusive verdict), then the whole-kingdom sweep in the background, logged
 * and written to a file. Never throws from the background work.
 */
async function startMapProbe(clanId, live) {
    const liveObjects = await readObjects(live, exports.CENTER_TILES).catch(() => 0);
    const anon = await probeWithoutSession(live, exports.CENTER_TILES, liveObjects);
    log.info(`Map probe clan #${clanId}: session-less read of ${exports.CENTER_TILES.length} central tiles — ${anon.detail}`);
    void (async () => {
        try {
            const result = await sweepKingdom(live, (n) => log.info(`Map probe clan #${clanId}: ${n}/${KINGDOM_TILES} tiles read`));
            const file = writeProbeFile(result, anon);
            log.info(`Map probe clan #${clanId} kingdom ${result.kingdom}: ${census(result)} — full detail in ${file}`);
        }
        catch (err) {
            log.warn({ noAlert: true }, `Map probe clan #${clanId} sweep failed: ${String(err instanceof Error ? err.message : err)}`);
        }
    })();
    return anon;
}
//# sourceMappingURL=map-probe.js.map
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SEARCH_RADIUS = void 0;
exports.trackBoss = trackBoss;
exports.bossTrackOf = bossTrackOf;
exports.readTinmanOnMap = readTinmanOnMap;
const kingdom_epics_js_1 = require("../game-protocol/kingdom-epics.js");
const messages_js_1 = require("../game-protocol/messages.js");
const battle_data_js_1 = require("../data/battle-data.js");
const game_clan_repo_js_1 = require("../data/repositories/game-clan-repo.js");
const game_event_repo_js_1 = require("../data/repositories/game-event-repo.js");
/** How far from the Capital (squares, each way) a summon is looked for. */
exports.SEARCH_RADIUS = 50;
/** Tiles per 312 ask, as the scan's map pass reads them. */
const TILE_BATCH = 9;
/** Gone this close to the end of his time: he left, he wasn't killed. */
const LEFT_ALONE_MS = 5_000;
/**
 * Pure: the newest event read, moved on by the map reads made since. Null when
 * the read doesn't say which Ancient is next.
 */
function trackBoss(read, mapReads, nowMs) {
    if (!read || read.bossId === null)
        return null;
    const since = mapReads.filter((m) => m.readAt > read.readAt);
    const newest = since[since.length - 1];
    const summoned = new Set(since.map((m) => m.objectId).filter((id) => id !== 0 && id !== (read.bossObject ?? 0)));
    const at = newest
        ? { bossId: newest.bossId, objectId: newest.objectId, endsAt: newest.endsAt }
        : { bossId: read.bossId, objectId: read.bossObject ?? 0, endsAt: read.bossEndsAt ?? null };
    if (at.objectId && at.endsAt !== null && at.endsAt * 1000 <= nowMs)
        at.objectId = 0; // his time is up
    return { ...at, left: Math.max(0, (read.summonsLeft ?? 0) - summoned.size) };
}
/** Whether a look at the map is worth a request: he stands, or a summon is left to find. */
function bossTrackOf(clanId, key, nowMs) {
    return trackBoss((0, game_event_repo_js_1.lastEventRead)(clanId, key), (0, game_event_repo_js_1.listBossReads)(clanId, key), nowMs);
}
/**
 * One look: his health while he stands, else a search for the next summon.
 * Returns what was stored, or null when there was nothing new to store.
 * Throws when the map doesn't answer a search (nothing is stored then).
 */
async function readTinmanOnMap(clanId, client, key, track, opts) {
    const readAt = new Date(opts.nowMs).toISOString();
    const save = (r) => {
        const row = { readAt, ...r };
        (0, game_event_repo_js_1.saveBossRead)(clanId, key, row);
        return row;
    };
    const standing = async (objectId) => {
        const body = (0, messages_js_1.splitCityReply)(await client.cities([objectId])).find((b) => b.cityId === objectId)?.body;
        const rec = body === undefined ? null : (0, kingdom_epics_js_1.parseEpicRecord)(body);
        if (!rec || rec.type !== track.bossId || rec.clanId !== client.clanId)
            return null;
        if (!rec.army.some(([, n]) => n > 0))
            return 'dead';
        const data = (0, battle_data_js_1.loadBattleData)();
        const target = data ? (0, kingdom_epics_js_1.epicTarget)(data, rec.type) : null;
        const state = data && target ? (0, kingdom_epics_js_1.epicState)(rec.army, target, data.units) : null;
        return save({
            bossId: rec.type, objectId, health: state?.health ?? null,
            stacks: state?.stacksAlive ?? rec.army.filter(([, n]) => n > 0).length, endsAt: rec.expiresAt ?? track.endsAt,
        });
    };
    const gone = () => {
        const killed = track.endsAt === null || track.endsAt * 1000 - opts.nowMs > LEFT_ALONE_MS;
        return save({ bossId: track.bossId + (killed ? 1 : 0), objectId: 0, health: null, stacks: null, endsAt: null });
    };
    if (track.objectId) {
        // A reply without him (or none at all): the map's tiles decide below.
        const seen = await standing(track.objectId).catch(() => null);
        if (seen === 'dead')
            return gone();
        if (seen)
            return seen;
        await opts.pause?.();
    }
    else if (track.left === 0) {
        return null;
    }
    const capital = (0, game_clan_repo_js_1.getClanInfo)(clanId);
    if (!capital || capital.capitalX === null || capital.capitalY === null)
        return null;
    const tiles = (0, messages_js_1.tilesInBox)(capital.capitalX, capital.capitalY, exports.SEARCH_RADIUS);
    for (let i = 0; i < tiles.length; i += TILE_BATCH) {
        if (i)
            await opts.pause?.();
        const objects = (0, messages_js_1.parseMapObjects)(await client.mapTiles(tiles.slice(i, i + TILE_BATCH)));
        if (track.objectId) {
            if (objects.some((o) => o.objectId === track.objectId))
                return null; // still there: the next tick reads him
            continue;
        }
        for (const o of objects.filter((x) => x.type === track.bossId)) {
            await opts.pause?.();
            const seen = await standing(o.objectId).catch(() => null);
            if (seen && seen !== 'dead')
                return seen;
        }
    }
    return track.objectId ? gone() : null;
}
//# sourceMappingURL=tinman-map.js.map
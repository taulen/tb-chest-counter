/**
 * The Tin Man from the map alone (Jan 2 2027). When someone signs in to the
 * scanner account, the game stops answering the kept session's event asks —
 * the window header (38000) and the ranking (38003) — but still answers the
 * map (312, 601). Every account of a competitive clan is played, so that is an
 * ordinary evening, not a fault. Until the clan's next scan:
 *
 *   - a standing Tin Man's health is read on every tick (601 on his object);
 *   - between summons he is looked for around the clan's Capital: of SK7's
 *     summons of Nov 17 – Jan 2 (the tile is in every shared battle report)
 *     none stood more than 38 squares from it either way. His level is known
 *     — the header names the next one, one up per kill — and his map object
 *     names its clan (601 field 28), so another clan's is never taken for ours.
 *
 * Who scored is not on the map: points wait for the next scan. So these reads
 * are kept apart (game_boss_reads, v170) and never split a run into summons.
 */
import type { GameClient } from '../game-protocol/client.js';
import { epicState, epicTarget, parseEpicRecord } from '../game-protocol/kingdom-epics.js';
import { parseMapObjects, splitCityReply, tilesInBox } from '../game-protocol/messages.js';
import { loadBattleData } from '../data/battle-data.js';
import { getClanInfo } from '../data/repositories/game-clan-repo.js';
import { lastEventRead, listBossReads, saveBossRead, type BossRead, type EventRunKey } from '../data/repositories/game-event-repo.js';

/** How far from the Capital (squares, each way) a summon is looked for. */
export const SEARCH_RADIUS = 50;
/** Tiles per 312 ask, as the scan's map pass reads them. */
const TILE_BATCH = 9;
/** Gone this close to the end of his time: he left, he wasn't killed. */
const LEFT_ALONE_MS = 5_000;

/** Where the Tin Man is, as far as the header and the map reads after it say. */
export interface BossTrack {
  /** The Ancient standing, or next in line (T7 id). */
  bossId: number;
  /** His map object, 0 = none standing. */
  objectId: number;
  /** When his time is up (unix s). */
  endsAt: number | null;
  /** Summons left to look for. */
  left: number;
}

/**
 * Pure: the newest event read, moved on by the map reads made since. Null when
 * the read doesn't say which Ancient is next.
 */
export function trackBoss(
  read: { readAt: string; bossId: number | null; bossObject?: number | null; bossEndsAt?: number | null; summonsLeft: number | null } | null,
  mapReads: readonly BossRead[], nowMs: number,
): BossTrack | null {
  if (!read || read.bossId === null) return null;
  const since = mapReads.filter((m) => m.readAt > read.readAt);
  const newest = since[since.length - 1];
  const summoned = new Set(since.map((m) => m.objectId).filter((id) => id !== 0 && id !== (read.bossObject ?? 0)));
  const at = newest
    ? { bossId: newest.bossId, objectId: newest.objectId, endsAt: newest.endsAt }
    : { bossId: read.bossId, objectId: read.bossObject ?? 0, endsAt: read.bossEndsAt ?? null };
  if (at.objectId && at.endsAt !== null && at.endsAt * 1000 <= nowMs) at.objectId = 0; // his time is up
  return { ...at, left: Math.max(0, (read.summonsLeft ?? 0) - summoned.size) };
}

/** Whether a look at the map is worth a request: he stands, or a summon is left to find. */
export function bossTrackOf(clanId: number, key: EventRunKey, nowMs: number): BossTrack | null {
  return trackBoss(lastEventRead(clanId, key), listBossReads(clanId, key), nowMs);
}

/**
 * One look: his health while he stands, else a search for the next summon.
 * Returns what was stored, or null when there was nothing new to store.
 * Throws when the map doesn't answer a search (nothing is stored then).
 */
export async function readTinmanOnMap(
  clanId: number, client: GameClient, key: EventRunKey, track: BossTrack,
  opts: { nowMs: number; pause?: () => Promise<void> },
): Promise<BossRead | null> {
  const readAt = new Date(opts.nowMs).toISOString();
  const save = (r: Omit<BossRead, 'readAt'>): BossRead => {
    const row = { readAt, ...r };
    saveBossRead(clanId, key, row);
    return row;
  };
  const standing = async (objectId: number): Promise<BossRead | 'dead' | null> => {
    const body = splitCityReply(await client.cities([objectId])).find((b) => b.cityId === objectId)?.body;
    const rec = body === undefined ? null : parseEpicRecord(body);
    if (!rec || rec.type !== track.bossId || rec.clanId !== client.clanId) return null;
    if (!rec.army.some(([, n]) => n > 0)) return 'dead';
    const data = loadBattleData();
    const target = data ? epicTarget(data, rec.type) : null;
    const state = data && target ? epicState(rec.army, target, data.units) : null;
    return save({
      bossId: rec.type, objectId, health: state?.health ?? null,
      stacks: state?.stacksAlive ?? rec.army.filter(([, n]) => n > 0).length, endsAt: rec.expiresAt ?? track.endsAt,
    });
  };
  const gone = (): BossRead => {
    const killed = track.endsAt === null || track.endsAt * 1000 - opts.nowMs > LEFT_ALONE_MS;
    return save({ bossId: track.bossId + (killed ? 1 : 0), objectId: 0, health: null, stacks: null, endsAt: null });
  };

  if (track.objectId) {
    // A reply without him (or none at all): the map's tiles decide below.
    const seen = await standing(track.objectId).catch(() => null);
    if (seen === 'dead') return gone();
    if (seen) return seen;
    await opts.pause?.();
  } else if (track.left === 0) {
    return null;
  }

  const capital = getClanInfo(clanId);
  if (!capital || capital.capitalX === null || capital.capitalY === null) return null;
  const tiles = tilesInBox(capital.capitalX, capital.capitalY, SEARCH_RADIUS);
  for (let i = 0; i < tiles.length; i += TILE_BATCH) {
    if (i) await opts.pause?.();
    const objects = parseMapObjects(await client.mapTiles(tiles.slice(i, i + TILE_BATCH)));
    if (track.objectId) {
      if (objects.some((o) => o.objectId === track.objectId)) return null; // still there: the next tick reads him
      continue;
    }
    for (const o of objects.filter((x) => x.type === track.bossId)) {
      await opts.pause?.();
      const seen = await standing(o.objectId).catch(() => null);
      if (seen && seen !== 'dead') return seen;
    }
  }
  return track.objectId ? gone() : null;
}

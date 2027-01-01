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
import { vaultChats } from '../data/repositories/battle-report-repo.js';
import { listRaisedVaults, saveMapObjects } from '../data/repositories/game-protocol-repo.js';
import { isVaultType, listVaultPosts, vaultLevel } from '../data/vault-posts.js';
import { parseMapObjects, tileOf } from '../game-protocol/messages.js';
import { cachedGameNames } from '../game-protocol/static-data.js';
import { READ_GAP, requestGap } from '../utils/request-gap.js';
import { withKeptGameSession } from './event-poller.js';

/** How long a link is worth looking up: a vault left alone stands for hours. */
export const LOOKUP_MS = 60 * 60_000;
/** Reads that failed before a link is given up. */
const MAX_TRIES = 3;
const TILE_BATCH = 9;
const AROUND_MS = 30 * 3_600_000;

/** Links read (or given up), by clan and message. In memory: a restart reads the last hour's once more. */
const done = new Map<string, number>();
const tries = new Map<string, number>();
const waiting = new Set<number>();

/** A vault link waits for a game session (chat-capture.ts asks for a scan). */
export function hasWaitingVaultLinks(clanId: number): boolean {
  return waiting.has(clanId);
}

/** Read the tiles of newly linked vaults. Returns a note for the log ('' = nothing read). Throws when the read fails. */
export async function lookUpLinkedVaults(clanId: number, nowMs = Date.now()): Promise<string> {
  waiting.delete(clanId);
  if (!vaultChats(clanId).length) return '';
  for (const [k, at] of done) if (nowMs - at > 2 * LOOKUP_MS) { done.delete(k); tries.delete(k); }
  const keyOf = (messageId: number) => `${clanId}:${messageId}`;
  const known = listRaisedVaults(clanId, new Date(nowMs - AROUND_MS).toISOString(), null);
  const links = listVaultPosts(clanId, new Date(nowMs - LOOKUP_MS).toISOString(), null, known)
    .filter((p) => p.via === 'link' && p.objectId === null && p.x !== null && p.y !== null && !done.has(keyOf(p.messageId)));
  if (!links.length) return '';
  waiting.add(clanId);
  try {
    const r = await withKeptGameSession(clanId, async (client) => {
      const here = links.filter((p) => p.realm === null || p.realm === client.realmId);
      const tiles = [...new Set(here.map((p) => tileOf(p.x as number, p.y as number)))];
      const names = cachedGameNames()?.objects;
      let fresh = 0;
      for (let i = 0; i < tiles.length; i += TILE_BATCH) {
        if (i) await requestGap(READ_GAP[0], READ_GAP[1]);
        const vaults = parseMapObjects(await client.mapTiles(tiles.slice(i, i + TILE_BATCH))).filter((o) => isVaultType(o.type));
        fresh += saveMapObjects(clanId, vaults.map((o) => ({
          objectId: o.objectId, type: o.type, name: names?.[String(o.type)] || 'Vault of the Ancients',
          level: o.level ?? vaultLevel(o.type), realm: o.realm, x: o.x, y: o.y, ownerId: o.ownerId, expiresAt: o.expiresAt,
        })));
      }
      return { fresh, tiles: tiles.length };
    });
    if (!r) return ''; // no session, or a scan is running: the next minute
    waiting.delete(clanId);
    for (const p of links) done.set(keyOf(p.messageId), nowMs);
    return `vault links: ${links.length} looked up on ${r.tiles} tiles, ${r.fresh} new vaults`;
  } catch (err) {
    for (const p of links) {
      const n = (tries.get(keyOf(p.messageId)) ?? 0) + 1;
      tries.set(keyOf(p.messageId), n);
      if (n >= MAX_TRIES) done.set(keyOf(p.messageId), nowMs);
    }
    if (links.every((p) => done.has(keyOf(p.messageId)))) waiting.delete(clanId);
    throw err;
  }
}

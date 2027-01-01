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
import { liveEventRun } from '../data/repositories/game-event-repo.js';
import { vaultChats } from '../data/repositories/battle-report-repo.js';
import { listRaisedVaults, markVaultsGone, saveMapObjects } from '../data/repositories/game-protocol-repo.js';
import { isVaultType, linkedVaults, vaultLevel } from '../data/vault-posts.js';
import { ANCIENTS_TREASURE_EVENT_TYPE } from '../game-protocol/ancients.js';
import type { GameClient } from '../game-protocol/client.js';
import { parseMapObjects, tileOf } from '../game-protocol/messages.js';
import { cachedGameNames } from '../game-protocol/static-data.js';
import { READ_GAP, requestGap } from '../utils/request-gap.js';
import { childLogger } from '../utils/logger.js';
import { createCoalescedWarner } from '../utils/log-throttle.js';
import { keptSessionClans, withKeptGameSession } from './event-poller.js';

const log = childLogger('vaults');
const warner = createCoalescedWarner((m) => log.warn({ noAlert: true }, m), 60 * 60_000);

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

/** Read these tiles: every vault on them is stored, every one gone from them marked. */
async function readVaultTiles(clanId: number, client: Pick<GameClient, 'realmId' | 'mapTiles'>, tiles: number[]): Promise<{ fresh: number; gone: number }> {
  const names = cachedGameNames()?.objects;
  const out = { fresh: 0, gone: 0 };
  for (let i = 0; i < tiles.length; i += TILE_BATCH) {
    if (i) await requestGap(READ_GAP[0], READ_GAP[1]);
    const batch = tiles.slice(i, i + TILE_BATCH);
    const vaults = parseMapObjects(await client.mapTiles(batch)).filter((o) => isVaultType(o.type));
    const now = new Date().toISOString();
    out.fresh += saveMapObjects(clanId, vaults.map((o) => ({
      objectId: o.objectId, type: o.type, name: names?.[String(o.type)] || 'Vault of the Ancients',
      level: o.level ?? vaultLevel(o.type), realm: o.realm, x: o.x, y: o.y, ownerId: o.ownerId, expiresAt: o.expiresAt,
    })), now);
    out.gone += markVaultsGone(clanId, client.realmId, batch, new Set(vaults.map((o) => o.objectId)), now);
  }
  return out;
}

/** Read the tiles of newly linked vaults. Returns a note for the log ('' = nothing read). Throws when the read fails. */
export async function lookUpLinkedVaults(clanId: number, nowMs = Date.now()): Promise<string> {
  waiting.delete(clanId);
  if (!vaultChats(clanId).length) return '';
  for (const [k, at] of done) if (nowMs - at > 2 * LOOKUP_MS) { done.delete(k); tries.delete(k); }
  const keyOf = (messageId: number) => `${clanId}:${messageId}`;
  const known = listRaisedVaults(clanId, new Date(nowMs - AROUND_MS).toISOString(), null);
  const links = linkedVaults(clanId, new Date(nowMs - LOOKUP_MS).toISOString(), null, known).posts
    .filter((p) => p.via === 'link' && p.objectId === null && p.x !== null && p.y !== null && !done.has(keyOf(p.messageId)));
  if (!links.length) return '';
  waiting.add(clanId);
  try {
    const r = await withKeptGameSession(clanId, async (client) => {
      const here = links.filter((p) => p.realm === null || p.realm === client.realmId);
      const tiles = [...new Set(here.map((p) => tileOf(p.x as number, p.y as number)))];
      const { fresh } = await readVaultTiles(clanId, client, tiles);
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

// ── The watch ────────────────────────────────────────────────────────────────

const WATCH_MS = 60_000;
let timer: ReturnType<typeof setInterval> | null = null;
let ticking = false;

/** Check every standing vault of each clan whose Ancients' Treasure is on. Never throws. */
export async function vaultWatchTick(nowMs = Date.now()): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    for (const clanId of keptSessionClans()) {
      try {
        if (!liveEventRun(clanId, ANCIENTS_TREASURE_EVENT_TYPE, Math.floor(nowMs / 1000))) continue;
        const standing = listRaisedVaults(clanId, new Date(nowMs - AROUND_MS).toISOString(), null)
          .filter((v) => v.inClan && v.goneAt === null && v.x !== null && v.y !== null);
        if (!standing.length) continue;
        const r = await withKeptGameSession(clanId, (client) => readVaultTiles(clanId, client, [...new Set(
          standing.filter((v) => v.realm === null || v.realm === client.realmId).map((v) => tileOf(v.x as number, v.y as number)),
        )]));
        if (r && (r.fresh || r.gone)) log.info(`Clan #${clanId} vaults: ${standing.length} checked, ${r.gone} gone, ${r.fresh} new`);
      } catch (err) {
        warner.warn(`watch:${clanId}`, `Clan #${clanId}: standing vaults not checked this time (the game session is dropped until the next scan): ${String(err)}`);
      }
    }
  } finally {
    ticking = false;
  }
}

/** Start the watch (idempotent). */
export function startVaultWatch(): void {
  if (timer) return;
  timer = setInterval(() => { void vaultWatchTick(); }, WATCH_MS);
  timer.unref?.();
}

export function stopVaultWatch(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

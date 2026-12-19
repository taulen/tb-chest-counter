/**
 * The epic watch (docs/kingdom-epics.md): every epic in a clan's kingdom, from
 * the moment the kingdom chat announces it until it is taken down or runs out
 * of time, with its health, stacks and chests read every EPIC_TICK_MS.
 *
 *   1. The kingdom chat (chat service only — no game traffic) is read on each
 *      tick from where the last read stopped; each `spawn` post the game makes
 *      is an epic (game-protocol/kingdom-epics.ts epicSpawnOf). The first read
 *      of a kingdom goes back FIRST_READ_BACK_MS: everything still standing.
 *   2. A new epic is found on its map tile (312, nine tiles a request) — its
 *      map object id and expiry.
 *   3. Every standing epic is read by id with the request that reads a city
 *      (601, CITY_BATCH ids a request): its army, so its health.
 *   4. An epic missing from that reply is looked for on its tile: gone from
 *      it = taken down (or run out, past its expiry). A tile that still holds
 *      it keeps it standing. One the reply still has, with no units left, is
 *      killed there and then: the game answers for a dead epic's object for a
 *      read or two after the kill (army []), which kept it on the page at 0 %.
 *
 * The game reads run on the game session the clan's last scan kept, on its
 * lane, like the Tin Man reads between scans (event-poller.ts) — never a login
 * of its own — and each scan runs them too (refreshAtScan). A kingdom is read
 * once per tick whichever of its clans has a session. Nothing here may fail a
 * scan or the chat poll: every entry point catches and logs.
 */
import type { GameClient } from '../game-protocol/client.js';
import type { ChatSession } from '../game-protocol/chat.js';
import { readMessages, readMessagesBefore } from '../game-protocol/chat.js';
import { parseMapObjects, splitCityReply, tileOf } from '../game-protocol/messages.js';
import {
  epicSpawnOf, epicState, epicTarget, kingdomChannelUrl, parseEpicRecord, epicRecordOf,
} from '../game-protocol/kingdom-epics.js';
import {
  getClanGameRealm, kingdomChatReadTo, liveKingdomEpics, markEpicGone, recordEpicSpawns, saveEpicRead,
  setClanGameRealm, setEpicObject, setKingdomChatReadTo, type KingdomEpicRow,
} from '../data/repositories/kingdom-epic-repo.js';
import { loadBattleData } from '../data/battle-data.js';
import type { BattleData } from '../game-protocol/battle-data.js';
import type { Wire } from '../game-protocol/codec.js';
import { getDb } from '../data/database.js';
import { READ_GAP, requestGap } from '../utils/request-gap.js';
import { childLogger } from '../utils/logger.js';
import { createCoalescedWarner } from '../utils/log-throttle.js';
import { chatSessionFor } from './chat-capture.js';
import { keptSessionClans, withKeptGameSession } from './event-poller.js';

const log = childLogger('epics');
const warner = createCoalescedWarner((m) => log.warn({ noAlert: true }, m), 60 * 60_000);

/** How often standing epics are read (tbclanportal reads every ~25–30 s; the user, Dec 19 2026). */
export const EPIC_TICK_MS = 30_000;
/** A kingdom's first chat read goes this far back: an epic lives 26 h. */
export const FIRST_READ_BACK_MS = 27 * 3600_000;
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
export const KILLED_MAX_HEALTH = 0.25;
/** Reads further apart than this can't tell a kill from an early end on health alone. */
const STALE_READ_MS = 5 * 60_000;
/** … so then a kill is one whose health was still moving at its last read. */
const HIT_AT_LAST_READ_MS = 2 * 60_000;
/** Map tiles per 312 request; ids per 601 request (the client's own sizes). */
const TILE_BATCH = 9;
const CITY_BATCH = 20;

const pause = (): Promise<void> => requestGap(READ_GAP[0], READ_GAP[1]);

// ── 1. The kingdom chat ──────────────────────────────────────────────────────

/**
 * New epic posts in the kingdom's chat since the last read. Chat service
 * only. Returns how many epics were new.
 */
export async function readKingdomChat(session: ChatSession, realm: number, nowMs = Date.now()): Promise<number> {
  const url = kingdomChannelUrl(realm);
  const from = kingdomChatReadTo(realm);
  const messages = from === null
    ? (await readMessagesBefore(session, url, nowMs, 20_000, nowMs - FIRST_READ_BACK_MS)).messages
    : await readMessages(session, url, from, 2_000);
  const posts = messages.map((m) => epicSpawnOf(m)).filter((p): p is NonNullable<typeof p> => p !== null && p.realm === realm);
  const added = recordEpicSpawns(posts);
  const newest = messages.reduce((t, m) => Math.max(t, m.createdAt), from ?? 0);
  // A first read with nothing in it still starts the cursor (now), so the
  // next read goes forward rather than 27 h back again.
  setKingdomChatReadTo(realm, newest || nowMs, new Date(nowMs).toISOString());
  return added;
}

// ── 2–4. The map ─────────────────────────────────────────────────────────────

export interface EpicRefresh {
  /** Epics found on their tile this time. */
  found: number;
  /** Epics read (601). */
  read: number;
  /** Epics found gone. */
  gone: number;
  requests: number;
}

/**
 * How an epic that is no longer on the map went: at its time (expired), with
 * little health left at its last read (killed), else early (its event
 * ended). After a long gap between reads (a restart: no game session until
 * the clan's next scan) an epic still being hit at its last read is counted
 * killed — nobody saw the end.
 */
export function goneReason(e: KingdomEpicRow, nowMs: number): 'killed' | 'early' | 'expired' {
  if (e.expiresAt !== null && nowMs / 1000 >= e.expiresAt - EXPIRY_SLACK_S) return 'expired';
  if (e.health !== null && e.health <= KILLED_MAX_HEALTH) return 'killed';
  const stale = e.checkedAt === null || nowMs - e.checkedAt > STALE_READ_MS;
  const beingHit = e.changedAt !== null && e.checkedAt !== null && e.checkedAt - e.changedAt <= HIT_AT_LAST_READ_MS;
  return stale && beingHit ? 'killed' : 'early';
}

/**
 * Read every standing epic of the client's kingdom: find the new ones on the
 * map, read them all, and mark the ones that are gone. Throws only when the
 * game session itself fails (a tile read refused) — the caller drops it.
 */
export interface EpicRefreshOptions {
  nowMs?: number;
  /** The wait between two requests (READ_GAP). */
  gap?: () => Promise<void>;
  /** The game's files (battle-data.json); default the newest built. */
  data?: BattleData | null;
}

export async function refreshKingdomEpics(
  client: Pick<GameClient, 'realmId' | 'mapTiles' | 'cities'>, opts: EpicRefreshOptions = {},
): Promise<EpicRefresh> {
  const realm = client.realmId;
  const nowMs = opts.nowMs ?? Date.now();
  const gap = opts.gap ?? pause;
  const nowS = Math.floor(nowMs / 1000);
  const out: EpicRefresh = { found: 0, read: 0, gone: 0, requests: 0 };
  const data = opts.data !== undefined ? opts.data : loadBattleData();

  let live: KingdomEpicRow[] = [];
  for (const e of liveKingdomEpics(realm)) {
    // Past its expiry: gone on its own, nothing to ask.
    if (e.expiresAt !== null && nowS >= e.expiresAt) {
      markEpicGone(e.id, 'expired', nowMs);
      out.gone++;
    } else {
      live.push(e);
    }
  }
  if (!live.length) return out;

  // Map objects on the tiles holding `epics` (one 312 per TILE_BATCH tiles).
  const onTiles = async (epics: KingdomEpicRow[]): Promise<Map<number, { objectId: number; expiresAt: number | null }>> => {
    const tiles = [...new Set(epics.map((e) => tileOf(e.x, e.y)))];
    const found = new Map<number, { objectId: number; expiresAt: number | null }>();
    for (let i = 0; i < tiles.length; i += TILE_BATCH) {
      if (out.requests) await gap();
      const frame = await client.mapTiles(tiles.slice(i, i + TILE_BATCH));
      out.requests++;
      const objects = parseMapObjects(frame);
      for (const e of epics) {
        const o = objects.find((m) => m.type === e.staticId && m.x === e.x && m.y === e.y && (m.realm === null || m.realm === realm));
        if (o) found.set(e.id, { objectId: o.objectId, expiresAt: o.expiresAt });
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
        setEpicObject(e.id, f.objectId, f.expiresAt);
        e.objectId = f.objectId;
        if (f.expiresAt !== null) e.expiresAt = f.expiresAt;
        out.found++;
      } else if (nowMs - e.postedAt > FRESH_POST_GRACE_MS) {
        // Announced, and gone before we ever looked.
        markEpicGone(e.id, 'unseen', nowMs);
        out.gone++;
      }
    }
    live = live.filter((e) => e.objectId !== null);
  }

  // 3. Every placed epic by id.
  const missing: KingdomEpicRow[] = [];
  for (let i = 0; i < live.length; i += CITY_BATCH) {
    const batch = live.slice(i, i + CITY_BATCH);
    if (out.requests) await gap();
    let bodies: Array<{ cityId: number; body: Wire[] }> = [];
    try {
      bodies = splitCityReply(await client.cities(batch.map((e) => e.objectId as number)));
    } catch (err) {
      // An answer without the reply (an object gone may do this): the tiles decide.
      log.debug(`Kingdom ${realm}: epic read of ${batch.length} came back without a reply (${String(err)}) — checking their tiles`);
    }
    out.requests++;
    const byId = new Map(bodies.map((b) => [b.cityId, b.body]));
    for (const e of batch) {
      const body = byId.get(e.objectId as number);
      const rec = body === undefined ? null : parseEpicRecord(body);
      if (!rec || rec.type !== e.staticId) {
        missing.push(e);
        continue;
      }
      const target = data ? epicTarget(data, e.staticId) : null;
      const state = data && target ? epicState(rec.army, target, data.units) : null;
      saveEpicRead(e.id, {
        army: rec.army,
        health: state?.health ?? null,
        stacksAlive: state?.stacksAlive ?? rec.army.filter(([, n]) => n > 0).length,
        createdAt: rec.createdAt,
        expiresAt: rec.expiresAt,
        record: epicRecordOf(body as Wire),
      }, nowMs);
      out.read++;
      // No units left: killed, though the game still answers for its object.
      if (!rec.army.some(([, n]) => n > 0)) {
        markEpicGone(e.id, 'killed', nowMs);
        out.gone++;
      }
    }
  }

  // 4. Not read: gone, unless its tile still holds it.
  if (missing.length) {
    const still = await onTiles(missing);
    for (const e of missing) {
      if (still.has(e.id)) continue;
      markEpicGone(e.id, goneReason(e, nowMs), nowMs);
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
export async function refreshAtScan(clanId: number, client: GameClient): Promise<string> {
  const realm = client.realmId;
  if (!realm) return 'epics: no kingdom';
  setClanGameRealm(clanId, realm);
  const session = chatSessionFor(clanId);
  let added = 0;
  if (session) added = await readKingdomChat(session, realm);
  if (!liveKingdomEpics(realm).length) return `epics: none standing in kingdom ${realm}${added ? ` (${added} new)` : ''}`;
  const r = await refreshKingdomEpics(client);
  lastRefresh.set(realm, Date.now());
  return `epics: ${r.read} read, ${r.found} found, ${r.gone} gone in ${r.requests} requests${added ? `; ${added} new in chat` : ''}`;
}

// ── Between scans ────────────────────────────────────────────────────────────

const lastRefresh = new Map<number, number>();
let timer: ReturnType<typeof setInterval> | null = null;
let ticking = false;

/** Clans by kingdom: every clan whose game account is in it. */
function clansByRealm(): Map<number, number[]> {
  const rows = getDb().prepare('SELECT id, game_realm FROM clans WHERE game_realm IS NOT NULL AND is_active = 1').all() as Array<{ id: number; game_realm: number }>;
  const out = new Map<number, number[]>();
  for (const r of rows) out.set(r.game_realm, [...(out.get(r.game_realm) ?? []), r.id]);
  return out;
}

/**
 * One tick: per kingdom, read its chat (any of its clans' chat sessions), read
 * its standing epics on a kept game session, then post new epics to the
 * Discord of every clan that wants them. Never throws.
 */
export async function epicWatchTick(nowMs = Date.now()): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    const kept = new Set(keptSessionClans());
    for (const [realm, clans] of clansByRealm()) {
      // 1. The chat — from the first clan with a chat session.
      let added = 0;
      for (const clanId of clans) {
        const session = chatSessionFor(clanId);
        if (!session) continue;
        try {
          added = await readKingdomChat(session, realm, nowMs);
          if (added) log.info(`Kingdom ${realm}: ${added} new epic${added === 1 ? '' : 's'} in the kingdom chat`);
        } catch (err) {
          warner.warn(`chat:${realm}`, `Kingdom ${realm}: kingdom chat not read this time (clan #${clanId}'s chat session): ${String(err)}`);
          continue;
        }
        break;
      }
      // 2. The map — due, with something standing, on a kept session.
      const due = nowMs - (lastRefresh.get(realm) ?? 0) >= EPIC_TICK_MS - 5_000 || added > 0;
      if (due && liveKingdomEpics(realm).length) {
        for (const clanId of clans) {
          if (!kept.has(clanId)) continue;
          try {
            const r = await withKeptGameSession(clanId, (client) => (client.realmId === realm ? refreshKingdomEpics(client) : Promise.resolve(undefined)));
            if (!r) continue;
            lastRefresh.set(realm, Date.now());
            if (r.found || r.gone) log.info(`Kingdom ${realm}: epics ${r.found} found, ${r.gone} gone, ${r.read} read (${r.requests} requests)`);
            break;
          } catch (err) {
            warner.warn(`map:${realm}:${clanId}`, `Kingdom ${realm}: epics not read on clan #${clanId}'s session (dropped until its next scan): ${String(err)}`);
          }
        }
      }
      // 3. Discord, for the clans that post epics — after the map read, so a
      // post carries the epic's end and health, and one already taken down
      // is never posted. Without a kept session it goes out on the chat alone.
      try {
        const { postKingdomEpics } = await import('../discord/bot.js');
        for (const clanId of clans) await postKingdomEpics(clanId);
      } catch (err) {
        warner.warn(`discord:${realm}`, `Kingdom ${realm}: epics not posted to Discord this time: ${String(err)}`);
      }
    }
  } finally {
    ticking = false;
  }
}

/** Start the watch (idempotent). */
export function startEpicWatch(): void {
  if (timer) return;
  timer = setInterval(() => { void epicWatchTick(); }, EPIC_TICK_MS);
  timer.unref?.();
}

export function stopEpicWatch(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

/** For tests. */
export function resetEpicWatchForTests(): void {
  lastRefresh.clear();
  ticking = false;
}

/** The clan's kingdom, for the page (null before its first scan). */
export function clanKingdom(clanId: number): number | null {
  return getClanGameRealm(clanId);
}

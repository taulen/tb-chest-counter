/**
 * The clan's buildings (v148; game-protocol/clan-buildings.ts): every
 * clan-owned object as the scan last read it, what happened to each (built,
 * level-ups, gone, fire, Conflagration, shield) and the day's warehouse
 * reading of each production building and the Altar. Written by the scan
 * (game-protocol-phase.ts collectClanObjects), read by My Clan → Buildings
 * (/api/game/clan/buildings).
 */
import { getDb } from '../database.js';
import { inConflagration, isShielded, type ClanObject } from '../../game-protocol/clan-buildings.js';

/** A clan object as read, with its warehouse when it has one. */
export interface ClanObjectInput extends ClanObject {
  mineId: number | null;
  /** Items in its warehouse (a production building's ItemsLeft, the Altar's essence). */
  stock: number | null;
  /** Unix s the stock was counted at (the game's RecountTs, or the read). */
  stockAt: number | null;
  /** The Altar: when its last bonus tier ends. Unix s. */
  dryAt: number | null;
}

export type ClanObjectEvent = 'built' | 'level' | 'gone' | 'fire' | 'fire_out' | 'conflagration' | 'shield' | 'shield_off';

interface StoredState {
  object_id: number;
  type: number;
  level: number | null;
  on_fire: number;
  conflagration_until: number | null;
  shield_active: number;
  shield_start: number | null;
  shield_end: number | null;
  gone_at: string | null;
}

/**
 * Store one read of the clan's objects. The clan's first read ever is the
 * baseline: no events. After that an event row for each object that is new
 * (or back), changed level, caught fire or went out, entered a Conflagration,
 * or had its shield go up or down. `listed` is the clan record's own list of
 * its objects (f5): any stored one it no longer holds is gone. Leave it out
 * when the read isn't the whole clan (an archive day).
 */
export function saveClanObjects(
  clanId: number,
  gameDate: string,
  objects: ClanObjectInput[],
  opts: { now?: string; listed?: readonly number[] } = {},
): { events: number; stored: number } {
  const db = getDb();
  const now = opts.now ?? new Date().toISOString();
  const at = Math.floor(Date.parse(now) / 1000);
  const before = new Map(
    (db.prepare(`SELECT object_id, type, level, on_fire, conflagration_until, shield_active, shield_start, shield_end, gone_at
                   FROM game_clan_objects WHERE clan_id = ?`).all(clanId) as StoredState[]).map((r) => [r.object_id, r]),
  );
  const baseline = before.size === 0;
  const upsert = db.prepare(`
    INSERT INTO game_clan_objects (clan_id, object_id, type, level, realm, x, y, created_at, placed_at, on_fire,
      conflagration_until, shield_active, shield_start, shield_end, guests, garrison, items, mine_id, stock, stock_at, dry_at,
      first_seen, last_seen, gone_at)
    VALUES (@clanId, @objectId, @type, @level, @realm, @x, @y, @createdAt, @placedAt, @onFire,
      @conflagrationUntil, @shieldActive, @shieldStart, @shieldEnd, @guests, @garrison, @items, @mineId, @stock, @stockAt, @dryAt,
      @now, @now, NULL)
    ON CONFLICT (clan_id, object_id) DO UPDATE SET
      type = excluded.type, level = COALESCE(excluded.level, game_clan_objects.level),
      realm = excluded.realm, x = excluded.x, y = excluded.y,
      created_at = excluded.created_at, placed_at = excluded.placed_at, on_fire = excluded.on_fire,
      conflagration_until = excluded.conflagration_until, shield_active = excluded.shield_active,
      shield_start = excluded.shield_start, shield_end = excluded.shield_end, guests = excluded.guests,
      garrison = excluded.garrison, items = excluded.items,
      mine_id = COALESCE(excluded.mine_id, game_clan_objects.mine_id),
      stock = COALESCE(excluded.stock, game_clan_objects.stock),
      stock_at = COALESCE(excluded.stock_at, game_clan_objects.stock_at),
      dry_at = CASE WHEN excluded.stock IS NOT NULL THEN excluded.dry_at ELSE game_clan_objects.dry_at END,
      last_seen = excluded.last_seen, gone_at = NULL
  `);
  const event = db.prepare(`
    INSERT OR IGNORE INTO game_clan_object_events (clan_id, object_id, type, at, event, level, until_at) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const stock = db.prepare(`
    INSERT OR REPLACE INTO game_clan_object_stock (clan_id, object_id, game_date, stock, captured_at) VALUES (?, ?, ?, ?, ?)
  `);
  let events = 0;
  const add = (o: { objectId: number; type: number }, ev: ClanObjectEvent, level: number | null, until: number | null = null): void => {
    if (baseline) return;
    events += event.run(clanId, o.objectId, o.type, now, ev, level, until).changes;
  };

  db.transaction(() => {
    for (const o of objects) {
      const prev = before.get(o.objectId);
      if (!prev || prev.gone_at) {
        add(o, 'built', o.level);
        if (o.onFire) add(o, 'fire', o.level);
        if (inConflagration(o, at)) add(o, 'conflagration', o.level, o.conflagrationUntil);
        if (isShielded(o, at)) add(o, 'shield', o.level, o.shieldEnd);
      } else {
        if (o.level !== null && prev.level !== null && o.level !== prev.level) add(o, 'level', o.level);
        if (o.onFire && !prev.on_fire) add(o, 'fire', o.level);
        if (!o.onFire && prev.on_fire) add(o, 'fire_out', o.level);
        if (inConflagration(o, at) && o.conflagrationUntil !== prev.conflagration_until) add(o, 'conflagration', o.level, o.conflagrationUntil);
        const was = isShielded({ shieldActive: !!prev.shield_active, shieldStart: prev.shield_start, shieldEnd: prev.shield_end }, at);
        const is = isShielded(o, at);
        if (is && (!was || o.shieldEnd !== prev.shield_end)) add(o, 'shield', o.level, o.shieldEnd);
        if (!is && was) add(o, 'shield_off', o.level);
      }
      upsert.run({
        clanId,
        objectId: o.objectId,
        type: o.type,
        level: o.level,
        realm: o.realm,
        x: o.x,
        y: o.y,
        createdAt: o.createdAt,
        placedAt: o.placedAt,
        onFire: o.onFire ? 1 : 0,
        conflagrationUntil: o.conflagrationUntil,
        shieldActive: o.shieldActive ? 1 : 0,
        shieldStart: o.shieldStart,
        shieldEnd: o.shieldEnd,
        guests: o.guests,
        garrison: o.garrison.length ? JSON.stringify(o.garrison) : null,
        items: Object.keys(o.items).length ? JSON.stringify(o.items) : null,
        mineId: o.mineId,
        stock: o.stock,
        stockAt: o.stockAt,
        dryAt: o.dryAt,
        now,
      });
      if (o.stock !== null) stock.run(clanId, o.objectId, gameDate, o.stock, now);
    }
    if (opts.listed) {
      const held = new Set(opts.listed);
      for (const prev of before.values()) {
        if (prev.gone_at || held.has(prev.object_id)) continue;
        db.prepare('UPDATE game_clan_objects SET gone_at = ? WHERE clan_id = ? AND object_id = ?').run(now, clanId, prev.object_id);
        add({ objectId: prev.object_id, type: prev.type }, 'gone', prev.level);
      }
    }
  })();
  return { events, stored: objects.length };
}

export function hasClanObjects(clanId: number): boolean {
  return !!getDb().prepare('SELECT 1 FROM game_clan_objects WHERE clan_id = ? LIMIT 1').get(clanId);
}

// ---------------------------------------------------------------------------
// Reads (My Clan → Buildings)
// ---------------------------------------------------------------------------

export interface ClanObjectRow {
  objectId: number;
  type: number;
  level: number | null;
  realm: number | null;
  x: number | null;
  y: number | null;
  createdAt: number | null;
  placedAt: number | null;
  onFire: boolean;
  conflagrationUntil: number | null;
  shieldActive: boolean;
  shieldStart: number | null;
  shieldEnd: number | null;
  guests: number;
  garrison: Array<{ unitId: number; count: number }>;
  items: Record<string, number>;
  mineId: number | null;
  stock: number | null;
  stockAt: number | null;
  dryAt: number | null;
  /** The warehouse on the latest earlier game day it was read (for the change). */
  previousStock: number | null;
  previousDate: string | null;
  firstSeen: string;
  lastSeen: string;
}

/** Every object the clan holds now (not gone), with yesterday's warehouse beside today's. */
export function getClanObjects(clanId: number): ClanObjectRow[] {
  const rows = getDb().prepare(`
    SELECT o.object_id AS objectId, o.type, o.level, o.realm, o.x, o.y, o.created_at AS createdAt, o.placed_at AS placedAt,
           o.on_fire AS onFire, o.conflagration_until AS conflagrationUntil, o.shield_active AS shieldActive,
           o.shield_start AS shieldStart, o.shield_end AS shieldEnd, o.guests, o.garrison, o.items,
           o.mine_id AS mineId, o.stock, o.stock_at AS stockAt, o.dry_at AS dryAt,
           o.first_seen AS firstSeen, o.last_seen AS lastSeen,
           p.stock AS previousStock, p.game_date AS previousDate
      FROM game_clan_objects o
      LEFT JOIN game_clan_object_stock p ON p.clan_id = o.clan_id AND p.object_id = o.object_id
       AND p.game_date = (SELECT MAX(q.game_date) FROM game_clan_object_stock q
                           WHERE q.clan_id = o.clan_id AND q.object_id = o.object_id
                             AND q.game_date < (SELECT MAX(r.game_date) FROM game_clan_object_stock r
                                                 WHERE r.clan_id = o.clan_id AND r.object_id = o.object_id))
     WHERE o.clan_id = ? AND o.gone_at IS NULL
     ORDER BY o.type, o.level DESC, o.object_id
  `).all(clanId) as Array<Omit<ClanObjectRow, 'onFire' | 'shieldActive' | 'garrison' | 'items'> & {
    onFire: number; shieldActive: number; garrison: string | null; items: string | null;
  }>;
  return rows.map((r) => ({
    ...r,
    onFire: !!r.onFire,
    shieldActive: !!r.shieldActive,
    garrison: r.garrison ? (JSON.parse(r.garrison) as ClanObjectRow['garrison']) : [],
    items: r.items ? (JSON.parse(r.items) as Record<string, number>) : {},
  }));
}

export interface ClanObjectEventRow {
  objectId: number;
  type: number;
  at: string;
  event: ClanObjectEvent;
  level: number | null;
  untilAt: number | null;
  x: number | null;
  y: number | null;
}

/** What happened to the clan's buildings since `sinceIso`, newest first. */
export function getClanObjectEvents(clanId: number, sinceIso: string, limit = 100): ClanObjectEventRow[] {
  return getDb().prepare(`
    SELECT e.object_id AS objectId, e.type, e.at, e.event, e.level, e.until_at AS untilAt, o.x, o.y
      FROM game_clan_object_events e
      LEFT JOIN game_clan_objects o ON o.clan_id = e.clan_id AND o.object_id = e.object_id
     WHERE e.clan_id = ? AND e.at >= ?
     ORDER BY e.at DESC, e.type, e.object_id
     LIMIT ?
  `).all(clanId, sinceIso, limit) as ClanObjectEventRow[];
}

/** When the clan's buildings were last read. */
export function clanObjectsReadAt(clanId: number): string | null {
  const r = getDb().prepare('SELECT MAX(last_seen) AS t FROM game_clan_objects WHERE clan_id = ?').get(clanId) as { t: string | null };
  return r.t;
}

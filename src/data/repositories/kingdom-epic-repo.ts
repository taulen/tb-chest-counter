/**
 * The epic watch's store (v159, docs/kingdom-epics.md): every epic the
 * kingdom chat announced, per kingdom (realm), with its last read; how far
 * each kingdom's chat was read; and each clan's Discord post of an epic.
 */
import zlib from 'zlib';
import { getDb } from '../database.js';
import type { EpicSpawnPost } from '../../game-protocol/kingdom-epics.js';

/**
 * How an epic left the map: killed (little health left at its last read),
 * early (before its time with plenty left — its event ended: Doomtree and
 * other Seasonal Kingdom epics stay 2 hours, the user, Dec 19 2026), expired
 * (at its time), unseen (gone before it was ever read).
 */
export type EpicGoneReason = 'killed' | 'early' | 'expired' | 'unseen';

export interface KingdomEpicRow {
  id: number;
  realm: number;
  staticId: number;
  x: number;
  y: number;
  /** Epoch ms of the kingdom-chat post. */
  postedAt: number;
  objectId: number | null;
  /** Unix s, the game's own. */
  createdAt: number | null;
  expiresAt: number | null;
  /** [unitId, count] at the last read; null before the first. */
  army: Array<[number, number]> | null;
  health: number | null;
  stacksAlive: number | null;
  /** Epoch ms. */
  checkedAt: number | null;
  changedAt: number | null;
  goneAt: number | null;
  goneReason: EpicGoneReason | null;
}

type Raw = {
  id: number; realm: number; static_id: number; x: number; y: number; posted_at: number; object_id: number | null;
  created_at: number | null; expires_at: number | null; army: string | null; health: number | null; stacks_alive: number | null;
  checked_at: number | null; changed_at: number | null; gone_at: number | null; gone_reason: string | null;
};

const COLS = 'id, realm, static_id, x, y, posted_at, object_id, created_at, expires_at, army, health, stacks_alive, checked_at, changed_at, gone_at, gone_reason';

function toRow(r: Raw): KingdomEpicRow {
  let army: KingdomEpicRow['army'] = null;
  if (r.army) {
    try { army = JSON.parse(r.army) as Array<[number, number]>; } catch { army = null; }
  }
  return {
    id: r.id, realm: r.realm, staticId: r.static_id, x: r.x, y: r.y, postedAt: r.posted_at, objectId: r.object_id,
    createdAt: r.created_at, expiresAt: r.expires_at, army, health: r.health, stacksAlive: r.stacks_alive,
    checkedAt: r.checked_at, changedAt: r.changed_at, goneAt: r.gone_at,
    goneReason: (r.gone_reason as EpicGoneReason | null) ?? null,
  };
}

/** Record the kingdom chat's epic posts (a post already held is left as is). Returns how many were new. */
export function recordEpicSpawns(posts: EpicSpawnPost[]): number {
  const ins = getDb().prepare(
    'INSERT OR IGNORE INTO kingdom_epics (realm, static_id, x, y, posted_at, message_id) VALUES (?, ?, ?, ?, ?, ?)',
  );
  let n = 0;
  for (const p of posts) n += ins.run(p.realm, p.staticId, p.x, p.y, p.postedAt, p.messageId).changes;
  return n;
}

/** The epics of a kingdom not known to be gone, oldest post first. */
export function liveKingdomEpics(realm: number): KingdomEpicRow[] {
  return (getDb().prepare(`SELECT ${COLS} FROM kingdom_epics WHERE realm = ? AND gone_at IS NULL ORDER BY posted_at, id`)
    .all(realm) as Raw[]).map(toRow);
}

/** A kingdom's epics still standing plus those gone since `goneSinceMs`, oldest post first. */
export function kingdomEpicsForPage(realm: number, goneSinceMs: number): KingdomEpicRow[] {
  return (getDb().prepare(
    `SELECT ${COLS} FROM kingdom_epics WHERE realm = ? AND (gone_at IS NULL OR gone_at >= ?) ORDER BY posted_at, id`,
  ).all(realm, goneSinceMs) as Raw[]).map(toRow);
}

/** A kingdom's epics that went (taken down, ran out, never seen) between two times (epoch ms), in the order they went. */
export function kingdomEpicsGoneBetween(realm: number, fromMs: number, toMs: number): KingdomEpicRow[] {
  return (getDb().prepare(
    `SELECT ${COLS} FROM kingdom_epics WHERE realm = ? AND gone_at >= ? AND gone_at < ? ORDER BY gone_at, id`,
  ).all(realm, fromMs, toMs) as Raw[]).map(toRow);
}

/** Epics of a kind that must have gone early before its usual lifetime is trusted. */
export const EARLY_LIFE_MIN_SAMPLES = 3;

/**
 * Per epic type, how long its epics usually stay when they go early (seconds,
 * the median from creation to gone): an event's epics leave when the event
 * ends — Doomtree after 2 hours — long before the 26-hour expiry the game
 * gives each one. Only types with EARLY_LIFE_MIN_SAMPLES such epics in the
 * last `days`.
 */
export function typicalEarlyLifetimes(realm: number, nowMs: number, days = 14): Map<number, number> {
  const rows = getDb().prepare(`
    SELECT static_id, gone_at / 1000 - created_at AS life FROM kingdom_epics
     WHERE realm = ? AND gone_reason = 'early' AND created_at IS NOT NULL AND gone_at >= ?
  `).all(realm, nowMs - days * 86_400_000) as Array<{ static_id: number; life: number }>;
  const by = new Map<number, number[]>();
  for (const r of rows) if (r.life > 0) by.set(r.static_id, [...(by.get(r.static_id) ?? []), r.life]);
  const out = new Map<number, number>();
  for (const [type, lives] of by) {
    if (lives.length < EARLY_LIFE_MIN_SAMPLES) continue;
    const sorted = [...lives].sort((a, b) => a - b);
    out.set(type, Math.round(sorted[Math.floor(sorted.length / 2)]));
  }
  return out;
}

/** Epoch ms of the kingdom's last epic read, or null before the first. */
export function lastEpicReadAt(realm: number): number | null {
  const r = getDb().prepare('SELECT MAX(checked_at) AS at FROM kingdom_epics WHERE realm = ?').get(realm) as { at: number | null } | undefined;
  return r?.at ?? null;
}

/** The map object a posted epic is, found on its tile (created/expires as the tile gives them). */
export function setEpicObject(id: number, objectId: number, expiresAt: number | null): void {
  getDb().prepare('UPDATE kingdom_epics SET object_id = ?, expires_at = COALESCE(?, expires_at) WHERE id = ?')
    .run(objectId, expiresAt, id);
}

export interface EpicRead {
  army: Array<[number, number]>;
  health: number | null;
  stacksAlive: number;
  createdAt: number | null;
  expiresAt: number | null;
  /** The 601 record as read, kept gzipped for fields not decoded yet. */
  record: unknown;
}

/** One read of an epic (message 601). `changed_at` moves only when its health did. */
export function saveEpicRead(id: number, read: EpicRead, nowMs: number): void {
  const raw = zlib.gzipSync(Buffer.from(JSON.stringify(read.record, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v)), 'utf8'));
  getDb().prepare(`
    UPDATE kingdom_epics SET
      changed_at = CASE WHEN health IS NOT NULL AND (? IS NULL OR ABS(health - ?) > 1e-12) THEN ? ELSE changed_at END,
      army = ?, health = ?, stacks_alive = ?, checked_at = ?,
      created_at = COALESCE(?, created_at), expires_at = COALESCE(?, expires_at), raw = ?
    WHERE id = ?
  `).run(
    read.health, read.health, nowMs,
    JSON.stringify(read.army), read.health, read.stacksAlive, nowMs,
    read.createdAt, read.expiresAt, raw, id,
  );
}

/** The epic is no longer on the map. */
export function markEpicGone(id: number, reason: EpicGoneReason, nowMs: number): void {
  getDb().prepare('UPDATE kingdom_epics SET gone_at = ?, gone_reason = ? WHERE id = ? AND gone_at IS NULL').run(nowMs, reason, id);
}

/** Epoch ms the kingdom's chat has been read up to, or null before its first read. */
export function kingdomChatReadTo(realm: number): number | null {
  const r = getDb().prepare('SELECT read_to_ms FROM kingdom_chat_reads WHERE realm = ?').get(realm) as { read_to_ms: number } | undefined;
  return r?.read_to_ms ?? null;
}

export function setKingdomChatReadTo(realm: number, readToMs: number, nowIso: string): void {
  getDb().prepare(`
    INSERT INTO kingdom_chat_reads (realm, read_to_ms, read_at) VALUES (?, ?, ?)
    ON CONFLICT(realm) DO UPDATE SET read_to_ms = MAX(read_to_ms, excluded.read_to_ms), read_at = excluded.read_at
  `).run(realm, readToMs, nowIso);
}

/** The kingdom the clan's game account is in (set by every scan), or null. */
export function getClanGameRealm(clanId: number): number | null {
  const r = getDb().prepare('SELECT game_realm FROM clans WHERE id = ?').get(clanId) as { game_realm: number | null } | undefined;
  return r?.game_realm ?? null;
}

export function setClanGameRealm(clanId: number, realm: number): void {
  getDb().prepare('UPDATE clans SET game_realm = ? WHERE id = ? AND (game_realm IS NULL OR game_realm <> ?)').run(realm, clanId, realm);
}

// ── Discord (discord/epic-posts.ts) ─────────────────────────────────────────

export interface EpicToPost {
  epic: KingdomEpicRow;
  attempts: number;
  /** Epoch ms of the last failed try. */
  triedAt: number | null;
}

/**
 * The kingdom's epics the clan has not posted yet: announced since `sinceMs`
 * (the switch went on) and since `freshMs` (a Discord outage never posts a
 * backlog of old epics), still standing, oldest first.
 */
export function listEpicsToPost(
  clanId: number, realm: number, sinceMs: number, freshMs: number, nowS: number, maxAttempts: number, limit: number,
): EpicToPost[] {
  const rows = getDb().prepare(`
    SELECT ${COLS.split(', ').map((c) => `e.${c}`).join(', ')}, p.attempts AS attempts, p.tried_at AS tried_at
      FROM kingdom_epics e
      LEFT JOIN kingdom_epic_posts p ON p.clan_id = ? AND p.epic_id = e.id
     WHERE e.realm = ? AND e.posted_at >= ? AND e.posted_at >= ? AND e.gone_at IS NULL
       AND (e.expires_at IS NULL OR e.expires_at > ?)
       AND p.posted_at IS NULL AND COALESCE(p.attempts, 0) < ?
     ORDER BY e.posted_at, e.id LIMIT ?
  `).all(clanId, realm, sinceMs, freshMs, nowS, maxAttempts, limit) as Array<Raw & { attempts: number | null; tried_at: number | null }>;
  return rows.map((r) => ({ epic: toRow(r), attempts: r.attempts ?? 0, triedAt: r.tried_at }));
}

export function markEpicPosted(clanId: number, epicId: number, nowIso: string): void {
  getDb().prepare(`
    INSERT INTO kingdom_epic_posts (clan_id, epic_id, posted_at) VALUES (?, ?, ?)
    ON CONFLICT(clan_id, epic_id) DO UPDATE SET posted_at = excluded.posted_at
  `).run(clanId, epicId, nowIso);
}

/** One more failed post; returns the failures so far. */
export function markEpicPostFailed(clanId: number, epicId: number, nowMs: number): number {
  const r = getDb().prepare(`
    INSERT INTO kingdom_epic_posts (clan_id, epic_id, attempts, tried_at) VALUES (?, ?, 1, ?)
    ON CONFLICT(clan_id, epic_id) DO UPDATE SET attempts = attempts + 1, tried_at = excluded.tried_at
    RETURNING attempts
  `).get(clanId, epicId, nowMs) as { attempts: number } | undefined;
  return r?.attempts ?? 0;
}

/** Start the tries over for every epic post that failed (the settings were saved). */
export function retryEpicPosts(clanId: number): number {
  return getDb().prepare('DELETE FROM kingdom_epic_posts WHERE clan_id = ? AND posted_at IS NULL').run(clanId).changes;
}

/** The last epic post attempt, for the settings card: error '' = it went out. */
export function setClanEpicPostStatus(clanId: number, status: { at: string; error: string }): void {
  getDb().prepare('UPDATE clans SET last_epic_post_at = ?, last_epic_post_error = ? WHERE id = ?').run(status.at, status.error, clanId);
}

// ── Stack alerts (discord/epic-posts.ts postStackAlerts, v161) ─────────────

export interface EpicAlertCandidate {
  epic: KingdomEpicRow;
  attempts: number;
  /** Epoch ms of the last failed try. */
  triedAt: number | null;
}

/**
 * The kingdom's standing, read epics the clan has not alerted on yet (whether
 * one is at the clan's stack target needs its full army: the caller decides).
 */
export function listEpicAlertCandidates(clanId: number, realm: number, nowS: number, maxAttempts: number): EpicAlertCandidate[] {
  const rows = getDb().prepare(`
    SELECT ${COLS.split(', ').map((c) => `e.${c}`).join(', ')}, a.attempts AS attempts, a.tried_at AS tried_at
      FROM kingdom_epics e
      LEFT JOIN kingdom_epic_alerts a ON a.clan_id = ? AND a.epic_id = e.id
     WHERE e.realm = ? AND e.gone_at IS NULL AND e.stacks_alive IS NOT NULL
       AND (e.expires_at IS NULL OR e.expires_at > ?)
       AND a.posted_at IS NULL AND COALESCE(a.attempts, 0) < ?
     ORDER BY e.posted_at, e.id
  `).all(clanId, realm, nowS, maxAttempts) as Array<Raw & { attempts: number | null; tried_at: number | null }>;
  return rows.map((r) => ({ epic: toRow(r), attempts: r.attempts ?? 0, triedAt: r.tried_at }));
}

export function markEpicsAlerted(clanId: number, epicIds: number[], nowIso: string): void {
  const st = getDb().prepare(`
    INSERT INTO kingdom_epic_alerts (clan_id, epic_id, posted_at) VALUES (?, ?, ?)
    ON CONFLICT(clan_id, epic_id) DO UPDATE SET posted_at = excluded.posted_at
  `);
  getDb().transaction(() => { for (const id of epicIds) st.run(clanId, id, nowIso); })();
}

/** One more failed try for each; returns the most tries any of them has had. */
export function markEpicAlertsFailed(clanId: number, epicIds: number[], nowMs: number): number {
  const st = getDb().prepare(`
    INSERT INTO kingdom_epic_alerts (clan_id, epic_id, attempts, tried_at) VALUES (?, ?, 1, ?)
    ON CONFLICT(clan_id, epic_id) DO UPDATE SET attempts = attempts + 1, tried_at = excluded.tried_at
    RETURNING attempts
  `);
  let most = 0;
  getDb().transaction(() => {
    for (const id of epicIds) most = Math.max(most, (st.get(clanId, id, nowMs) as { attempts: number }).attempts);
  })();
  return most;
}

/** Start the tries over for every alert that failed (the settings were saved). */
export function retryEpicAlerts(clanId: number): number {
  return getDb().prepare('DELETE FROM kingdom_epic_alerts WHERE clan_id = ? AND posted_at IS NULL').run(clanId).changes;
}

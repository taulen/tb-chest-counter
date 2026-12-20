import { getDb } from '../database.js';
import { invalidate } from '../../utils/ttl-cache.js';
import type { ClanMember } from '../../models/types.js';
import { gameSpelling, type NameSpelling } from '../../game-protocol/name-spelling.js';

function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Drop the nav-badge caches that depend on the member set. A member rename
 * can move a row in or out of the blank/[Unknown]/inactive sentinel set
 * (changing the unknown-chest count), and create/remove/restore changes the
 * review-queue member list. We invalidate by key prefix directly rather than
 * importing the chest-repo / review-queue-repo invalidators to avoid an
 * import cycle (those repos already import this module's siblings).
 */
function invalidateMemberDerivedCaches(clanId: number): void {
  invalidate(`reviewQueueCount:${clanId}`);
}

function rowToMember(row: Record<string, unknown>): ClanMember {
  return {
    id: row.id as number,
    name: row.name as string,
    normalizedName: row.normalized_name as string,
    aliases: JSON.parse((row.aliases as string) || '[]'),
    firstSeen: row.first_seen as string,
    lastSeen: row.last_seen as string,
    isActive: !!(row.is_active as number),
  };
}

/**
 * The member a NAME with no game player behind it belongs to — the "[Unknown]"
 * sender placeholder, a row typed or imported by hand — creating it when
 * there is none.
 *
 * Only rows with no game link are candidates (Dec 6 2026): a player is who
 * their game id says, never whoever has their name. Matching a linked row by
 * name handed a newcomer who took a departed player's name "GamzeD" the
 * departed player's member, and reactivated it every other scan. A game
 * player's own member comes from createMemberForPlayer().
 */
export function upsertMember(name: string, clanId: number): ClanMember {
  const db = getDb();
  const normalized = normalizeName(name);
  const now = new Date().toISOString();

  // Exact name (case-folded) or an alias. No spacing-insensitive fallback any
  // more (Nov 25 2026): it existed for OCR spacing variants, and with exact game
  // names it could only hand a new player "Raven" an existing "Ra ven"'s row.
  const existing = db.prepare(
    'SELECT * FROM members WHERE clan_id = ? AND normalized_name = ? AND game_player_id IS NULL ORDER BY is_active DESC, id LIMIT 1',
  ).get(clanId, normalized) as Record<string, unknown> | undefined;

  if (existing) {
    // Seeing this name again auto-reactivates a previously removed
    // member so a returning player resumes their original identity
    // (and all their historical chest records) rather than landing
    // in a fresh row that the leaderboard treats as a new person.
    // left_at is cleared on the way back in, so the column always means
    // "gone, since" rather than "was gone once".
    db.prepare('UPDATE members SET last_seen = ?, is_active = 1, left_at = NULL WHERE id = ?').run(now, existing.id);
    return rowToMember({ ...existing, last_seen: now, is_active: 1 });
  }

  // Check aliases within this clan only, of rows no game player owns.
  const allMembers = db.prepare(
    'SELECT * FROM members WHERE clan_id = ? AND game_player_id IS NULL ORDER BY is_active DESC, id',
  ).all(clanId) as Record<string, unknown>[];
  for (const member of allMembers) {
    const aliases: string[] = JSON.parse((member.aliases as string) || '[]');
    if (aliases.some((a) => normalizeName(a) === normalized)) {
      db.prepare('UPDATE members SET last_seen = ?, is_active = 1, left_at = NULL WHERE id = ?').run(now, member.id);
      return rowToMember({ ...member, last_seen: now, is_active: 1 });
    }
  }

  const result = db.prepare(
    `INSERT INTO members (clan_id, name, normalized_name, aliases, first_seen, last_seen)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(clanId, name.trim(), normalized, '[]', now, now);

  return {
    id: result.lastInsertRowid as number,
    name: name.trim(),
    normalizedName: normalized,
    aliases: [],
    firstSeen: now,
    lastSeen: now,
    isActive: true,
  };
}

/**
 * A new member for a game player who has none, linked to the player's id and
 * named as the game names them. Always a new row — never a name match onto
 * another member, whoever holds the same name (two players may share one:
 * a newcomer can take the name a departed player gave up). `active` false for
 * a player outside the clan (a gift sender who has already left): no left_at,
 * since we never saw when they went.
 */
export function createMemberForPlayer(
  name: string,
  clanId: number,
  playerId: number,
  opts: { active: boolean; now?: string },
): ClanMember {
  const now = opts.now ?? new Date().toISOString();
  const trimmed = name.trim();
  const normalized = normalizeName(name);
  const result = getDb().prepare(
    `INSERT INTO members (clan_id, name, normalized_name, aliases, first_seen, last_seen, is_active, game_player_id)
     VALUES (?, ?, ?, '[]', ?, ?, ?, ?)`,
  ).run(clanId, trimmed, normalized, now, now, opts.active ? 1 : 0, playerId);
  invalidateMemberDerivedCaches(clanId);
  return {
    id: result.lastInsertRowid as number,
    name: trimmed,
    normalizedName: normalized,
    aliases: [],
    firstSeen: now,
    lastSeen: now,
    isActive: opts.active,
  };
}

/**
 * Record that these members were sighted, by id.
 *
 * The batch, id-addressed counterpart to what `upsertMember` does when it
 * recognises a name: refresh `last_seen` and flip `is_active` back on. Needed
 * because a sighting doesn't always arrive as an exact name — the game member
 * sync (game-protocol/member-sync.ts) resolves each roster entry to a member by
 * game player id or a match, and feeding that back through `upsertMember` could
 * create a near-duplicate member instead of updating the one it matched.
 *
 * Reactivation matches `upsertMember`'s long-standing behaviour deliberately: a
 * member who shows up again resumes their original identity (and chest history)
 * rather than being stranded as inactive.
 *
 * Returns how many rows were touched and how many of those were reactivated, so a
 * caller can report the interesting half without querying again.
 */
export function markMembersSeen(
  clanId: number,
  memberIds: number[],
  seenAtIso: string,
): { updated: number; reactivated: number } {
  if (memberIds.length === 0) return { updated: 0, reactivated: 0 };
  const db = getDb();
  const placeholders = memberIds.map(() => '?').join(',');

  const tx = db.transaction(() => {
    // Count the reactivations BEFORE the update, since afterwards they're
    // indistinguishable from members who were already active.
    const { cnt } = db.prepare(
      `SELECT COUNT(*) AS cnt FROM members
       WHERE clan_id = ? AND is_active = 0 AND id IN (${placeholders})`,
    ).get(clanId, ...memberIds) as { cnt: number };

    const res = db.prepare(
      `UPDATE members SET last_seen = ?, is_active = 1, left_at = NULL
       WHERE clan_id = ? AND id IN (${placeholders})`,
    ).run(seenAtIso, clanId, ...memberIds);

    return { updated: res.changes, reactivated: cnt };
  });

  const result = tx();
  // Reactivating moves rows into the active set, which is what the blank/unknown
  // sentinel counts and the review-queue member list key off. Only drop the caches
  // when something actually flipped — this runs daily and would otherwise clear
  // them every time for nothing.
  if (result.reactivated > 0) invalidateMemberDerivedCaches(clanId);
  return result;
}

/**
 * A name someone typed (a Discord command, a member URL by name) → the member
 * it most likely means. Names aren't unique (two players can share one over
 * time), so the one in the clan now wins, then the one seen last.
 *
 * With the game's name `spelling` (name-spelling.ts), a name typed the way the
 * game shows it outside Russian — "Follador" — also finds "Фолладор": what
 * an English player sees in the game is what they type.
 */
export function findMemberByName(name: string, clanId: number, spelling?: NameSpelling | null): ClanMember | null {
  const db = getDb();
  const normalized = normalizeName(name);

  const row = db.prepare(
    'SELECT * FROM members WHERE clan_id = ? AND normalized_name = ? ORDER BY is_active DESC, last_seen DESC, id DESC LIMIT 1',
  ).get(clanId, normalized) as Record<string, unknown> | undefined;
  if (row) return rowToMember(row);
  if (!spelling) return null;

  // Only names the game re-spells (all Cyrillic) can match this way; same order as above.
  const respelled = (db.prepare(
    'SELECT * FROM members WHERE clan_id = ? ORDER BY is_active DESC, last_seen DESC, id DESC',
  ).all(clanId) as Array<Record<string, unknown>>).find((r) => {
    const stored = String(r.name ?? '');
    const latin = gameSpelling(stored, spelling);
    return latin !== stored && normalizeName(latin) === normalized;
  });
  return respelled ? rowToMember(respelled) : null;
}

export function getAllMembers(activeOnly: boolean, clanId: number): ClanMember[] {
  const db = getDb();
  const query = activeOnly
    ? 'SELECT * FROM members WHERE clan_id = ? AND is_active = 1 ORDER BY name'
    : 'SELECT * FROM members WHERE clan_id = ? ORDER BY name';
  const rows = db.prepare(query).all(clanId) as Record<string, unknown>[];
  return rows.map(rowToMember);
}

/**
 * When a member who is off the roster was marked gone (members.left_at: the
 * scan that saw them leave, the same date Joins & leaves shows), or null while
 * they are active or no date was kept.
 */
export function getMemberLeftAt(id: number, clanId: number): string | null {
  const row = getDb().prepare('SELECT left_at FROM members WHERE id = ? AND clan_id = ? AND is_active = 0')
    .get(id, clanId) as { left_at: string | null } | undefined;
  return row?.left_at ?? null;
}

/**
 * Look up a member by primary key, scoped to the given clan. Returns null
 * for both "id not found" and "id belongs to another clan" — callers can
 * treat the response uniformly without leaking which case occurred.
 */
export function getMemberById(id: number, clanId: number): ClanMember | null {
  const db = getDb();
  const row = db.prepare(
    'SELECT * FROM members WHERE id = ? AND clan_id = ?',
  ).get(id, clanId) as Record<string, unknown> | undefined;
  return row ? rowToMember(row) : null;
}

/** The id of the member linked to this game player in the clan, or null when none is. */
export function memberIdForPlayer(clanId: number, playerId: number): number | null {
  const row = getDb().prepare(
    'SELECT id FROM members WHERE clan_id = ? AND game_player_id = ? ORDER BY is_active DESC, id DESC LIMIT 1',
  ).get(clanId, playerId) as { id: number } | undefined;
  return row?.id ?? null;
}

/**
 * Resolve which clan a member id belongs to. Used by routes that take a
 * raw memberId from the URL and need to authorize the caller before
 * loading the member proper. Returns null if the id is unknown.
 */
export function getMemberClanId(id: number): number | null {
  const db = getDb();
  const row = db.prepare('SELECT clan_id FROM members WHERE id = ?').get(id) as { clan_id: number } | undefined;
  return row?.clan_id ?? null;
}

export function addAlias(memberId: number, alias: string, clanId: number): void {
  const db = getDb();
  const row = db.prepare(
    'SELECT aliases FROM members WHERE id = ? AND clan_id = ?',
  ).get(memberId, clanId) as { aliases: string } | undefined;
  if (!row) return;

  const aliases: string[] = JSON.parse(row.aliases || '[]');
  if (!aliases.includes(alias.trim())) {
    aliases.push(alias.trim());
    db.prepare('UPDATE members SET aliases = ? WHERE id = ? AND clan_id = ?').run(JSON.stringify(aliases), memberId, clanId);
  }
}

export function renameMember(id: number, newName: string, clanId: number): void {
  const db = getDb();
  const normalized = normalizeName(newName);
  db.prepare(
    'UPDATE members SET name = ?, normalized_name = ? WHERE id = ? AND clan_id = ?',
  ).run(newName.trim(), normalized, id, clanId);
  // Post-D4 there is no player_name column on chest_records — every
  // read resolves the display name via JOIN to members, so a rename
  // here propagates to every record that points at this member_id
  // automatically.
  //
  // A rename can also clear (or set) the blank/[Unknown]/inactive sentinel
  // name, which is exactly what the unknown-chest badge and review-queue
  // member list key off of, so drop those nav caches.
  invalidateMemberDerivedCaches(clanId);
}

/**
 * Remove a member from the active matching pool. Always soft-deletes
 * (is_active = 0) — even members with no recorded chests stay as a
 * row so the operator can recover from a misclick via the Admin →
 * "Show removed members" → Restore button. The previous behavior
 * (hard-delete when no history) was a sharp edge: an operator who
 * removed a freshly-captured member couldn't undo it from the UI.
 *
 * Soft-deleted members are excluded from `getAllMembers(true, ...)`,
 * which is what the scan pipeline uses for fuzzy name matching, so
 * a new player with a similar name to a removed one can no longer
 * collapse into the removed member's row.
 *
 * If the same name (or a stored alias) is seen again on a later
 * scan, `upsertMember()` auto-reactivates the row so a returning
 * player keeps their identity.
 */
export function removeMember(id: number, clanId: number): void {
  const db = getDb();
  // Only stamp left_at on an actual 0→1→0 transition. Removing an already
  // removed member (a double-click, a retried request) must not overwrite the
  // date they really went.
  db.prepare(
    'UPDATE members SET is_active = 0, left_at = ? WHERE id = ? AND clan_id = ? AND is_active = 1',
  ).run(new Date().toISOString(), id, clanId);
  invalidateMemberDerivedCaches(clanId);
}

/**
 * Flip a member back to active. Used by the Admin → "Show removed
 * members" → Restore button so an operator can undo a mistaken
 * removal without waiting for the player to be re-scanned.
 */
export function restoreMember(id: number, clanId: number): void {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    'UPDATE members SET is_active = 1, last_seen = ?, left_at = NULL WHERE id = ? AND clan_id = ?',
  ).run(now, id, clanId);
  invalidateMemberDerivedCaches(clanId);
}

/**
 * Active members last seen at or after `sinceIso` (any scan that read their
 * name), most recently seen first, at most `limit`.
 */
export function getRecentlySeenMembers(
  clanId: number,
  sinceIso: string,
  limit: number,
): Array<{ memberId: number; name: string; lastSeen: string }> {
  const db = getDb();
  return db.prepare(`
    SELECT id AS memberId, name, last_seen AS lastSeen
    FROM members
    WHERE clan_id = ? AND is_active = 1 AND last_seen >= ?
    ORDER BY last_seen DESC, name ASC
    LIMIT ?
  `).all(clanId, sinceIso, limit) as Array<{ memberId: number; name: string; lastSeen: string }>;
}

/**
 * Legacy hard-delete. Kept only for callers that explicitly want to
 * destroy the row (no current callers as of the soft-delete refactor —
 * the public DELETE /api/members/:id route now goes through
 * removeMember()). Will throw on FK conflict if the member has chest
 * history.
 */
export function deleteMember(id: number, clanId: number): void {
  const db = getDb();
  db.prepare('DELETE FROM members WHERE id = ? AND clan_id = ?').run(id, clanId);
}

export function getMemberCount(clanId: number): number {
  const db = getDb();
  const row = db.prepare(
    'SELECT COUNT(*) as count FROM members WHERE clan_id = ? AND is_active = 1',
  ).get(clanId) as { count: number };
  return row.count;
}


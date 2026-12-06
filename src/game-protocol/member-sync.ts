/**
 * Bring our members in line with what the game says, keyed on the game's
 * permanent player id (members.game_player_id, v103).
 *
 * Identity is the id, never the name (user, Dec 6 2026: "always use id going
 * forward, for all things, names was the old way"). For every member of the
 * clan record:
 *   1. the member linked to the player → that member;
 *   2. else a new member under the game's exact name, linked to the player.
 * There is no name step any more. It linked an existing row by exact name
 * (bridging OCR-era rows to their player), and once a newcomer took a departed
 * player's name ("GamzeD", clan 2, Dec 2026) it found the departed player's
 * row: the newcomer never got a member, their chests went to the departed
 * player, and the row was reactivated and marked left again every other scan.
 * Fuzzy matching and merge rules went on Nov 25 2026.
 * Then: the member takes the game's exact name (old name kept as an alias,
 * rename audited), is marked seen, gets the day's might/hero snapshot, and
 * members linked to players no longer in the clan record are marked as left.
 */
import { getDb } from '../data/database.js';
import {
  addAlias,
  createMemberForPlayer,
  getAllMembers,
  markMembersSeen,
  removeMember,
  renameMember,
  upsertMember,
} from '../data/repositories/member-repo.js';
import { saveSnapshots } from '../data/repositories/might-repo.js';
import { logSystemAction } from '../data/repositories/user-repo.js';
import { syncLinkedAccounts } from '../data/repositories/account-invite-repo.js';
import { invalidateGoalAwaySpans } from '../data/goal-away.js';
import { childLogger } from '../utils/logger.js';
import type { ClanMember as GameClanMember, PlayerRecord } from './messages.js';

/**
 * Members whose name an admin set by hand: their latest rename_member entry is
 * a manual one (the site's rename; the sync's own carry source "game") → the
 * name it set. Member ids are unique across clans.
 */
export function manuallyNamedMembers(): Map<number, string> {
  const rows = getDb().prepare(
    `SELECT CAST(json_extract(details, '$.id') AS INTEGER) AS memberId, json_extract(details, '$.newName') AS name,
            json_extract(details, '$.source') AS source
       FROM audit_log WHERE action = 'rename_member' ORDER BY created_at, audit_log.id`,
  ).all() as Array<{ memberId: number | null; name: string | null; source: string | null }>;
  const latest = new Map<number, { name: string | null; source: string | null }>();
  for (const r of rows) if (r.memberId) latest.set(r.memberId, { name: r.name, source: r.source });
  const out = new Map<number, string>();
  for (const [id, r] of latest) if (!r.source && r.name) out.set(id, r.name);
  return out;
}

const log = childLogger('member-sync');

/** The scan's placeholder for unreadable senders; never a clan member to retire. */
const UNKNOWN_MEMBER_NAME = '[Unknown]';
/** Never treat a member list this short as the whole clan (a bad read must not retire everyone). */
const MIN_ROSTER_FOR_DEPARTURES = 5;

export interface MemberSyncResult {
  linked: number;
  created: number;
  renamed: number;
  departed: number;
  /** game player id → our member id, for every current clan member. */
  memberIds: Map<number, number>;
}

function linkedMembers(clanId: number): Map<number, number> {
  return new Map(
    (getDb().prepare('SELECT game_player_id, id FROM members WHERE clan_id = ? AND game_player_id IS NOT NULL').all(clanId) as
      Array<{ game_player_id: number; id: number }>).map((r) => [r.game_player_id, r.id]),
  );
}

export function syncMembersFromGame(
  clanId: number,
  roster: GameClanMember[],
  players: PlayerRecord[],
  gameDate: string,
  now = new Date().toISOString(),
): MemberSyncResult {
  const byPlayer = new Map(players.map((p) => [p.playerId, p]));
  const linked = linkedMembers(clanId);
  const all = [...getAllMembers(true, clanId), ...getAllMembers(false, clanId).filter((m) => !m.isActive)];
  const result: MemberSyncResult = { linked: 0, created: 0, renamed: 0, departed: 0, memberIds: new Map() };
  /** Players whose member is linked to them — the only ones that may rename, re-role or snapshot it. */
  const owned = new Set<number>();
  const manualNames = manuallyNamedMembers();

  for (const rm of roster) {
    const p = byPlayer.get(rm.playerId);
    if (!p) continue;
    let memberId = linked.get(rm.playerId);
    if (memberId === undefined) {
      // A player we have no member for: their own, new — whoever else has the name.
      const created = createMemberForPlayer(p.name, clanId, rm.playerId, { active: true, now });
      memberId = created.id;
      linked.set(rm.playerId, memberId);
      all.push(created);
      result.created++;
    }
    result.memberIds.set(rm.playerId, memberId);
    owned.add(rm.playerId);

    // The name the site shows. An admin's choice wins over the game's spelling
    // (user, Nov 2026: "use the merges done manually as the truth"):
    //   1. a name an admin set by hand (latest rename was manual) → kept;
    //   2. else the game's spelling, the old name kept as an alias.
    // Player merge rules used to come first; they were removed Nov 25 2026.
    const member = all.find((m) => m.id === memberId);
    const manual = manualNames.get(memberId);
    const wanted = manual !== undefined && member?.name === manual ? manual : p.name;
    if (member && member.name !== wanted) {
      try {
        renameMember(memberId, wanted, clanId);
        addAlias(memberId, member.name, clanId);
        logSystemAction(clanId, 'rename_member', { id: memberId, from: member.name, newName: wanted, source: 'game', gameName: p.name });
        member.name = wanted;
        result.renamed++;
      } catch (err) {
        log.warn({ noAlert: true }, `Clan #${clanId}: kept "${member.name}" — renaming to "${wanted}" collided: ${String(err)}`);
      }
    }
    // The game's own spelling stays findable (search, gift senders) whatever the site shows.
    if (member && member.name !== p.name) {
      try { addAlias(memberId, p.name, clanId); } catch { /* already an alias */ }
    }
    getDb().prepare('UPDATE members SET clan_role = ? WHERE id = ? AND clan_id = ?').run(String(rm.role), memberId, clanId);
  }

  const ids = [...new Set(result.memberIds.values())];
  result.linked = owned.size;
  if (ids.length) markMembersSeen(clanId, ids, now);
  saveSnapshots(
    clanId,
    gameDate,
    now,
    roster
      .map((rm) => ({ rm, p: byPlayer.get(rm.playerId), id: result.memberIds.get(rm.playerId) }))
      .filter((x) => x.p && x.id !== undefined && x.p.might && owned.has(x.rm.playerId))
      .map((x) => ({ memberId: x.id as number, might: x.p!.might as number, level: x.p!.heroLevel ?? null })),
  );

  // Departures. The game's roster is the whole clan, so every active member it
  // does not account for is removed (soft delete: is_active = 0, left_at set,
  // history kept, restorable): a linked player who left, and an unlinked row —
  // a name OCR read off a gift from someone who has since gone, or an old
  // spelling. Rejoining reactivates the same member through the link.
  if (roster.length >= MIN_ROSTER_FOR_DEPARTURES) {
    const present = new Set(result.memberIds.values());
    const linkedIds = new Set(linked.values());
    for (const m of all) {
      if (!m.isActive || present.has(m.id) || m.name === UNKNOWN_MEMBER_NAME) continue;
      removeMember(m.id, clanId);
      const wasLinked = linkedIds.has(m.id);
      logSystemAction(clanId, 'member.left_clan', { id: m.id, name: m.name, source: 'game', linked: wasLinked });
      m.isActive = false;
      result.departed++;
    }
  }

  // Site accounts linked to these players (v127): the role follows the rank
  // (Leader/Superior → admin), and a player gone from the roster loses the
  // clan until they are back. Same short-roster floor as departures.
  try {
    syncLinkedAccounts(clanId, roster.map((rm) => ({ playerId: rm.playerId, role: rm.role, name: byPlayer.get(rm.playerId)?.name })), now);
  } catch (err) {
    log.warn({ noAlert: true }, `Clan #${clanId}: could not sync linked site accounts: ${String(err)}`);
  }
  // A join or leave read just now moves that member's own goal (data/goal-away.ts).
  invalidateGoalAwaySpans(clanId);
  return result;
}

/**
 * Resolve the member a game player's activity belongs to — a gift's sender or a
 * ledger entry's player — including players no longer in the clan. Built once
 * per run (after syncMembersFromGame) so lookups are cheap.
 *
 * By the player's id, never their name (Dec 6 2026), and never reactivates or
 * renames anyone, so a gift from someone who left cannot undo the departure
 * the sync just recorded:
 *   1. current roster → the synced member;
 *   2. a member linked to the player id → that member;
 *   3. else a new member under the game name, linked to the id, not active
 *      (a player on the roster is in step 1, so this one is outside the clan).
 * Only an activity with no player id is resolved by name ("[Unknown]"), and
 * then only to a row no game player owns. Returns null for no id and no name.
 */
export function makeMemberResolver(
  clanId: number,
  rosterMembers: Map<number, number>,
): (playerId: number, name: string) => number | null {
  const cache = new Map<number, number>(rosterMembers);
  const db = getDb();

  return (playerId, name) => {
    if (playerId > 0) {
      const cached = cache.get(playerId);
      if (cached !== undefined) return cached;
      const linkedRow = db.prepare('SELECT id FROM members WHERE clan_id = ? AND game_player_id = ?').get(clanId, playerId) as { id: number } | undefined;
      // No member and no name to give one: the caller files it under "[Unknown]".
      if (!linkedRow && !name) return null;
      const id = linkedRow?.id ?? createMemberForPlayer(name, clanId, playerId, { active: false }).id;
      cache.set(playerId, id);
      return id;
    }
    if (!name) return null;
    const before = db.prepare('SELECT id, is_active, left_at, last_seen FROM members WHERE clan_id = ? AND game_player_id IS NULL')
      .all(clanId) as Array<{ id: number; is_active: number; left_at: string | null; last_seen: string }>;
    const found = upsertMember(name, clanId);
    const prior = before.find((r) => r.id === found.id);
    // upsertMember stamps what it finds seen + active; a name read off a gift is
    // not a roster sighting, so the row keeps the state it had (a new one is
    // not on the roster either).
    db.prepare('UPDATE members SET is_active = ?, left_at = ?, last_seen = ? WHERE id = ?')
      .run(prior?.is_active ?? 0, prior?.left_at ?? null, prior?.last_seen ?? found.lastSeen, found.id);
    return found.id;
  };
}

/**
 * Members are who their game player id says, never their name (user, Dec 6
 * 2026: "always use id going forward, for all things, names was the old way").
 * The two schema/data steps that make the stored data agree, run by
 * migrations v152 and v153 (src/data/database.ts):
 *
 *   v152 dropMemberNameUniqueness — members lose UNIQUE(clan_id,
 *        normalized_name). Two players can carry one name over time (a
 *        newcomer takes the name a departed player gave up), and each needs
 *        their own member; the constraint is what forced the newcomer onto
 *        the departed player's row.
 *   v153 repairNameMatchedMembers — undo what the name match did:
 *        every player on a roster gets their own member, their chests move
 *        onto it, and the departed player's repeated "left the clan" entries
 *        go (clan 2's "GamzeD": one every other scan from Dec 2 2026).
 *
 * Both take the connection as an argument and import nothing from the data
 * layer, so the migration list can call them and tests can run them alone.
 */
import type Database from 'better-sqlite3';

const UNIQUE_NAME = /,\s*UNIQUE\s*\(\s*clan_id\s*,\s*normalized_name\s*\)/i;

/** v152: rebuild members without the name key. No-op once it is gone (replay-safe). */
export function dropMemberNameUniqueness(database: Database.Database): void {
  const table = database.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'members'").get() as { sql: string } | undefined;
  if (!table || !UNIQUE_NAME.test(table.sql)) return;

  // Same columns in the same order, so the copy is SELECT *.
  const create = table.sql.replace(UNIQUE_NAME, '').replace(/^CREATE TABLE\s+"?members"?/i, 'CREATE TABLE members_v152');
  type Obj = { name: string; sql: string };
  const indexes = database.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'members' AND sql IS NOT NULL ORDER BY rowid").all() as Obj[];
  const triggers = database.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'members' ORDER BY rowid").all() as Obj[];
  // A view naming a table that is briefly gone fails the RENAME's schema check,
  // so every view steps aside and comes back as it was.
  const views = database.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'view' AND sql IS NOT NULL ORDER BY rowid").all() as Obj[];
  const seq = database.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'members'").get() as { seq: number } | undefined;
  const count = () => (database.prepare('SELECT COUNT(*) AS n FROM members').get() as { n: number }).n;

  // Children (chest_records, member_snapshots…) point at members(id); the ids
  // are copied as they are, so nothing they reference changes. FK enforcement
  // must be off for the DROP, and can only be switched outside a transaction.
  const fkOn = database.pragma('foreign_keys', { simple: true }) === 1;
  if (fkOn) database.pragma('foreign_keys = OFF');
  try {
    database.transaction(() => {
      const before = count();
      for (const v of views) database.exec(`DROP VIEW IF EXISTS "${v.name}"`);
      database.exec(create);
      database.exec('INSERT INTO members_v152 SELECT * FROM members');
      database.exec('DROP TABLE members');
      database.exec('ALTER TABLE members_v152 RENAME TO members');
      for (const i of indexes) database.exec(i.sql);
      for (const t of triggers) database.exec(t.sql);
      // Name lookups (a typed name, the [Unknown] placeholder) keep an index.
      database.exec('CREATE INDEX IF NOT EXISTS idx_members_clan_normalized ON members (clan_id, normalized_name)');
      // AUTOINCREMENT: never hand out an id a deleted member once had.
      if (seq) database.prepare("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'members'").run(seq.seq);
      for (const v of views) database.exec(v.sql);
      if (count() !== before) throw new Error(`members rebuild copied ${count()} of ${before} rows`);
    })();
  } finally {
    if (fkOn) database.pragma('foreign_keys = ON');
  }
}

export interface NameMatchRepair {
  /** Players on a roster who had no member and got their own. */
  membersCreated: number;
  /** Chest records moved onto their sender's own member. */
  chestsMoved: number;
  /** Repeated member.left_clan entries removed. */
  leavesRemoved: number;
}

const normalizeName = (name: string): string => name.trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * v153: undo the name match's damage. Replay-safe: every step only touches
 * rows still in the broken shape.
 *
 *   1. A player on a roster with no member linked to their id gets one (the
 *      sync's own step 2, done now so step 2 here has somewhere to move to).
 *   2. A chest whose gift came from a player with their own member, filed
 *      under a member of a different player (or of none), moves to the
 *      sender's member. Only chests recorded after the merge rules went
 *      (v137, Nov 25 2026): before that an admin's merge could fold an alt's
 *      chests into a main on purpose ("Endless Sky" → "Endless Sky SS", clan
 *      2), and those stay folded.
 *   3. A player leaves once until they are seen again: of a linked member's
 *      member.left_clan entries after its player's last roster sighting
 *      (game_players.last_seen), the first is the departure and the rest were
 *      the sync re-retiring a row the name match had reactivated. They go, and
 *      a member whose player is out of the clan is put back to how that
 *      departure left it: inactive since then, last seen at the last sighting.
 */
export function repairNameMatchedMembers(database: Database.Database): NameMatchRepair {
  const out: NameMatchRepair = { membersCreated: 0, chestsMoved: 0, leavesRemoved: 0 };
  database.transaction(() => {
    // ── 1. Every player on a roster has their own member ──
    const orphans = database.prepare(`
      SELECT gp.clan_id, gp.player_id, gp.name, gp.role, gp.first_seen, gp.last_seen
        FROM game_players gp
       WHERE gp.in_clan = 1 AND TRIM(gp.name) <> ''
         AND EXISTS (SELECT 1 FROM clans c WHERE c.id = gp.clan_id)
         AND NOT EXISTS (SELECT 1 FROM members m WHERE m.clan_id = gp.clan_id AND m.game_player_id = gp.player_id)
    `).all() as Array<{ clan_id: number; player_id: number; name: string; role: number | null; first_seen: string; last_seen: string }>;
    const insert = database.prepare(`
      INSERT INTO members (clan_id, name, normalized_name, aliases, first_seen, last_seen, is_active, clan_role, game_player_id)
      VALUES (?, ?, ?, '[]', ?, ?, 1, ?, ?)
    `);
    for (const o of orphans) {
      insert.run(o.clan_id, o.name.trim(), normalizeName(o.name), o.first_seen, o.last_seen, o.role === null ? '' : String(o.role), o.player_id);
      out.membersCreated++;
    }

    // ── 2. Chests back to their sender's own member ──
    const v137 = database.prepare('SELECT applied_at FROM schema_version WHERE version = 137').get() as { applied_at: string } | undefined;
    const since = v137 ? Date.parse(v137.applied_at) : NaN;
    if (Number.isFinite(since)) {
      for (const table of ['chest_records', 'triumphal_chest_records']) {
        const res = database.prepare(`
          UPDATE ${table} SET member_id = (
                   SELECT lm.id FROM game_gifts g
                     JOIN members lm ON lm.clan_id = g.clan_id AND lm.game_player_id = g.sender_id
                    WHERE g.clan_id = ${table}.clan_id AND g.gift_id = ${table}.game_gift_id)
           WHERE game_gift_id IS NOT NULL AND captured_at >= ?
             AND EXISTS (
                   SELECT 1 FROM game_gifts g
                     JOIN members lm ON lm.clan_id = g.clan_id AND lm.game_player_id = g.sender_id
                     JOIN members cm ON cm.id = ${table}.member_id
                    WHERE g.clan_id = ${table}.clan_id AND g.gift_id = ${table}.game_gift_id AND g.sender_id > 0
                      AND lm.id <> cm.id AND (cm.game_player_id IS NULL OR cm.game_player_id <> g.sender_id))
        `).run(since);
        out.chestsMoved += res.changes;
      }
    }

    // ── 3. One departure per absence ──
    const leaves = database.prepare(`
      SELECT a.id, a.created_at, m.id AS member_id, gp.last_seen, gp.in_clan
        FROM audit_log a
        JOIN members m ON m.id = CAST(json_extract(a.details, '$.id') AS INTEGER) AND m.clan_id = a.clan_id
        JOIN game_players gp ON gp.clan_id = m.clan_id AND gp.player_id = m.game_player_id
       WHERE a.action = 'member.left_clan' AND a.created_at > gp.last_seen
       ORDER BY m.id, a.created_at, a.id
    `).all() as Array<{ id: number; created_at: string; member_id: number; last_seen: string; in_clan: number }>;
    const drop = database.prepare('DELETE FROM audit_log WHERE id = ?');
    const settle = database.prepare(
      'UPDATE members SET is_active = 0, left_at = ?, last_seen = MIN(last_seen, ?) WHERE id = ?',
    );
    let first: (typeof leaves)[number] | null = null;
    let repeated = false;
    const finish = () => {
      if (first && repeated && !first.in_clan) settle.run(first.created_at, first.last_seen, first.member_id);
    };
    for (const l of leaves) {
      if (!first || first.member_id !== l.member_id) {
        finish();
        first = l;
        repeated = false;
        continue;
      }
      drop.run(l.id);
      out.leavesRemoved++;
      repeated = true;
    }
    finish();
  })();
  return out;
}

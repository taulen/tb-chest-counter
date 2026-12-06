/**
 * Members keyed on the game player id (data/members-by-player-id.ts): the v152
 * rebuild that drops the name key and the v153 repair of what the name match
 * did (clan 2, Dec 2026: the new "GamzeD", "Fibur" → "Cid Campeador").
 */
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '../../src/data/database.js';
import { insertChest } from '../../src/data/repositories/chest-repo.js';
import { chestTypeFor } from '../../src/data/chest-names.js';
import { createSession } from '../../src/data/repositories/session-repo.js';
import { dropMemberNameUniqueness, repairNameMatchedMembers } from '../../src/data/members-by-player-id.js';
import { makeTestDb } from '../helpers/test-db.js';

describe('dropMemberNameUniqueness (v152)', () => {
  // The pre-v152 shape, on its own connection: the key, a child pointing at
  // members(id), a view over it, the partial unique index on the player id.
  function legacyDb(): Database.Database {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    db.exec(`
      CREATE TABLE clans (id INTEGER PRIMARY KEY);
      INSERT INTO clans (id) VALUES (1);
      CREATE TABLE "members" (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        clan_id INTEGER NOT NULL REFERENCES clans(id) DEFAULT 1,
        name TEXT NOT NULL,
        normalized_name TEXT NOT NULL,
        is_active INTEGER DEFAULT 1, left_at TEXT, game_player_id INTEGER,
        UNIQUE(clan_id, normalized_name)
      );
      CREATE UNIQUE INDEX idx_members_game_player ON members (clan_id, game_player_id) WHERE game_player_id IS NOT NULL;
      CREATE TABLE chest_records (id INTEGER PRIMARY KEY, member_id INTEGER NOT NULL REFERENCES members(id));
      CREATE VIEW chest_records_v AS SELECT cr.id, m.name AS player_name FROM chest_records cr JOIN members m ON m.id = cr.member_id;
    `);
    db.prepare("INSERT INTO members (id, clan_id, name, normalized_name, game_player_id) VALUES (5, 1, 'GamzeD', 'gamzed', 10)").run();
    db.prepare("INSERT INTO members (id, clan_id, name, normalized_name) VALUES (9, 1, 'Gone', 'gone')").run();
    db.prepare('DELETE FROM members WHERE id = 9').run();
    db.prepare('INSERT INTO chest_records (id, member_id) VALUES (1, 5)').run();
    return db;
  }

  it('keeps every row, id, child, view and index, and lets a second player carry the name', () => {
    const db = legacyDb();
    dropMemberNameUniqueness(db);

    const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE name = 'members'").get() as { sql: string }).sql;
    expect(sql).not.toMatch(/UNIQUE/i);
    expect(db.prepare('SELECT id, name, game_player_id FROM members').all()).toEqual([{ id: 5, name: 'GamzeD', game_player_id: 10 }]);
    expect(db.prepare('SELECT player_name FROM chest_records_v').all()).toEqual([{ player_name: 'GamzeD' }]);
    db.prepare("INSERT INTO members (clan_id, name, normalized_name, game_player_id) VALUES (1, 'GamzeD', 'gamzed', 11)").run();
    // AUTOINCREMENT carried over: the deleted id 9 is never handed out again.
    expect((db.prepare("SELECT MAX(id) AS id FROM members").get() as { id: number }).id).toBe(10);
    // One member per player still holds, and FK enforcement is back on.
    expect(() => db.prepare("INSERT INTO members (clan_id, name, normalized_name, game_player_id) VALUES (1, 'X', 'x', 11)").run()).toThrow(/UNIQUE/);
    expect(() => db.prepare('INSERT INTO chest_records (id, member_id) VALUES (2, 999)').run()).toThrow(/FOREIGN KEY/);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'members' AND sql IS NOT NULL ORDER BY name").all())
      .toEqual([{ name: 'idx_members_clan_normalized' }, { name: 'idx_members_game_player' }]);

    // Replay-safe: a second run leaves it alone.
    dropMemberNameUniqueness(db);
    expect((db.prepare('SELECT COUNT(*) AS n FROM members').get() as { n: number }).n).toBe(2);
    db.close();
  });

  it('is applied on a fresh install', () => {
    const { cleanup } = makeTestDb();
    try {
      const sql = (getDb().prepare("SELECT sql FROM sqlite_master WHERE name = 'members'").get() as { sql: string }).sql;
      expect(sql).not.toMatch(/UNIQUE\s*\(\s*clan_id\s*,\s*normalized_name/i);
    } finally {
      cleanup();
    }
  });
});

describe('repairNameMatchedMembers (v153)', () => {
  let cleanup: () => void;
  beforeEach(() => {
    ({ cleanup } = makeTestDb());
    getDb().prepare("UPDATE schema_version SET applied_at = '2026-11-25T22:19:31.949Z' WHERE version = 137").run();
  });
  afterEach(() => cleanup());

  const db = () => getDb();
  const member = (name: string, playerId: number | null, active = 1, leftAt: string | null = null, lastSeen = '2026-12-06T10:19:33.202Z') =>
    Number(db().prepare(
      `INSERT INTO members (clan_id, name, normalized_name, first_seen, last_seen, is_active, left_at, game_player_id)
       VALUES (1, ?, ?, '2026-09-27T19:04:36.765Z', ?, ?, ?, ?)`,
    ).run(name, name.toLowerCase(), lastSeen, active, leftAt, playerId).lastInsertRowid);
  const gamePlayer = (playerId: number, name: string, inClan: number, lastSeen: string) =>
    db().prepare(
      `INSERT INTO game_players (clan_id, player_id, name, role, joined_at, in_clan, first_seen, last_seen)
       VALUES (1, ?, ?, 3, 1796237056, ?, '2026-11-17T01:24:05.817Z', ?)`,
    ).run(playerId, name, inClan, lastSeen);
  let giftId = 1000;
  const chest = (memberId: number, senderId: number, senderName: string, capturedAt: string) => {
    const gift = giftId++;
    db().prepare(
      `INSERT INTO game_gifts (clan_id, gift_id, sender_id, sender_name, gift_type, arrived_at, expires_at, first_seen, last_seen)
       VALUES (1, ?, ?, ?, 5212, 1796240000, 1796312000, ?, ?)`,
    ).run(gift, senderId, senderName, capturedAt, capturedAt);
    insertChest({
      sessionId: createSession('manual', 1).id, clanId: 1, playerName: senderName, memberId, chestName: 'Bone Chest',
      chestType: chestTypeFor('Bone Chest'), chestSource: 'Level 10 Crypt', pointValue: 10, capturedAt, earnedAt: Date.parse(capturedAt), gameGiftId: gift,
    });
    return gift;
  };
  const leave = (memberId: number, name: string, at: string) =>
    db().prepare("INSERT INTO audit_log (clan_id, action, details, created_at) VALUES (1, 'member.left_clan', ?, ?)")
      .run(JSON.stringify({ id: memberId, name, source: 'game', linked: true }), at);
  const memberOf = (gift: number) =>
    (db().prepare('SELECT member_id AS id FROM chest_records WHERE game_gift_id = ?').get(gift) as { id: number }).id;

  it('gives the newcomer who took a name their own member, chests and all, and the departed player one leave', () => {
    // The departed GamzeD (player 10), last on the roster Dec 2 18:21, left at the
    // next scan, then re-found by name and re-retired every other scan; currently
    // active (an odd scan).
    gamePlayer(10, 'GamzeD', 0, '2026-12-02T18:21:05.392Z');
    gamePlayer(11, 'GamzeD', 1, '2026-12-06T10:19:33.167Z');
    const old = member('GamzeD', 10, 1, null);
    leave(old, 'GamzeD', '2026-12-02T19:21:55.000Z');
    leave(old, 'GamzeD', '2026-12-02T21:22:30.000Z');
    leave(old, 'GamzeD', '2026-12-06T10:19:33.206Z');
    const before = chest(old, 10, 'GamzeD', '2026-12-01T11:36:10.000Z');
    const after = chest(old, 11, 'GamzeD', '2026-12-03T10:00:00.000Z');

    expect(repairNameMatchedMembers(db())).toEqual({ membersCreated: 1, chestsMoved: 1, leavesRemoved: 2 });

    const mine = db().prepare('SELECT id, name, is_active, clan_role FROM members WHERE game_player_id = 11').get() as
      { id: number; name: string; is_active: number; clan_role: string };
    expect(mine).toMatchObject({ name: 'GamzeD', is_active: 1, clan_role: '3' });
    expect(memberOf(after)).toBe(mine.id);
    expect(memberOf(before)).toBe(old);
    expect(db().prepare('SELECT is_active, left_at, last_seen FROM members WHERE id = ?').get(old))
      .toEqual({ is_active: 0, left_at: '2026-12-02T19:21:55.000Z', last_seen: '2026-12-02T18:21:05.392Z' });
    expect(db().prepare("SELECT created_at FROM audit_log WHERE action = 'member.left_clan'").all())
      .toEqual([{ created_at: '2026-12-02T19:21:55.000Z' }]);

    // Replay-safe.
    expect(repairNameMatchedMembers(db())).toEqual({ membersCreated: 0, chestsMoved: 0, leavesRemoved: 0 });
  });

  it('moves a renamed player’s chests off another player who shares the old name', () => {
    // "Fibur" (player 21, now "Cid Campeador") sent chests that the name match put
    // on the other Fibur (player 20).
    gamePlayer(20, 'Fibur', 1, '2026-12-06T10:19:33.167Z');
    gamePlayer(21, 'Cid Campeador', 1, '2026-12-06T10:19:33.167Z');
    const fibur = member('Fibur', 20);
    const cid = member('Cid Campeador', 21);
    const misfiled = chest(fibur, 21, 'Fibur', '2026-11-28T21:24:33.409Z');
    const own = chest(fibur, 20, 'Fibur', '2026-11-28T21:30:00.000Z');
    expect(repairNameMatchedMembers(db())).toMatchObject({ membersCreated: 0, chestsMoved: 1 });
    expect(memberOf(misfiled)).toBe(cid);
    expect(memberOf(own)).toBe(fibur);
  });

  it('leaves chests an admin’s merge folded before merge rules went (v137) where they are', () => {
    // "Endless Sky" merged into "Endless Sky SS" on Nov 17; its chests up to Nov 24.
    gamePlayer(30, 'Endless Sky SS ツ', 1, '2026-12-06T10:19:33.167Z');
    gamePlayer(31, 'Endless Sky ツ', 0, '2026-12-01T08:00:00.000Z');
    const main = member('Endless Sky SS ツ', 30);
    member('Endless Sky ツ', 31, 0, '2026-12-01T09:00:24.416Z', '2026-12-01T08:00:00.000Z');
    const folded = chest(main, 31, 'Endless Sky ツ', '2026-11-24T23:15:30.507Z');
    expect(repairNameMatchedMembers(db())).toEqual({ membersCreated: 0, chestsMoved: 0, leavesRemoved: 0 });
    expect(memberOf(folded)).toBe(main);
  });

  it('keeps every leave of a player who came back in between', () => {
    gamePlayer(40, 'Rover', 0, '2026-12-04T12:00:00.000Z');
    const rover = member('Rover', 40, 0, '2026-12-04T13:00:00.000Z', '2026-12-04T12:00:00.000Z');
    leave(rover, 'Rover', '2026-12-01T13:00:00.000Z'); // left, came back (seen Dec 4 12:00)…
    leave(rover, 'Rover', '2026-12-04T13:00:00.000Z'); // …and left again
    expect(repairNameMatchedMembers(db()).leavesRemoved).toBe(0);
    expect(db().prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'member.left_clan'").get()).toEqual({ n: 2 });
    expect(db().prepare('SELECT left_at FROM members WHERE id = ?').get(rover)).toEqual({ left_at: '2026-12-04T13:00:00.000Z' });
  });
});

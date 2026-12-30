/**
 * The protocol scan's recording and claiming (scheduler/protocol-scan.ts),
 * against a real test DB and a fake game client.
 *
 * The invariant that matters most: a gift is recorded once, before it is
 * opened, whatever happens to the claim — so a failed claim or a re-run can
 * neither lose a chest nor count it twice.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '../../src/data/database.js';
import { upsertMember } from '../../src/data/repositories/member-repo.js';
import * as sessionRepo from '../../src/data/repositories/session-repo.js';
import { recordAndClaim } from '../../src/scheduler/protocol-scan.js';
import type { CaptureData } from '../../src/scheduler/game-protocol-phase.js';
import type { NamedGift } from '../../src/data/repositories/game-protocol-repo.js';
import type { Frame, Wire } from '../../src/game-protocol/codec.js';
import type { LedgerEntry } from '../../src/game-protocol/messages.js';
import { makeTestDb } from '../helpers/test-db.js';

let cleanup: () => void;
beforeEach(() => { ({ cleanup } = makeTestDb()); });
afterEach(() => cleanup());

const ARRIVED = Date.parse('2026-11-16T12:00:00Z') / 1000;

function gift(giftId: number, senderId: number, senderName: string, over: Partial<NamedGift> = {}): NamedGift {
  return {
    giftId, senderId, senderName, giftType: 5212, chestName: 'Bone Chest', sourceName: 'Level 10 Crypt',
    count: 1, tab: 1, arrivedAt: ARRIVED, expiresAt: ARRIVED + 72000, ...over,
  };
}

function fakeClient(opts: { failIds?: number[] } = {}) {
  const claims: Array<Record<number, number>> = [];
  const client = {
    claims,
    async claim(gifts: Record<number, number>): Promise<Frame> {
      claims.push(gifts);
      if (Object.keys(gifts).some((id) => opts.failIds?.includes(Number(id)))) throw new Error('claim refused');
      const body: Wire[] = [[[{ 2050: 1 }]]];
      return { type: 15013, seq: 1, head: [15013, 1], body, children: [], events: [] };
    },
  };
  return client;
}

function capture(gifts: NamedGift[], memberIds: Map<number, number>, client = fakeClient(), ledger: LedgerEntry[] = []): CaptureData {
  return {
    client: client as unknown as CaptureData['client'],
    names: { version: 't', builtAt: '', gifts: { 2: { chest: 'Silver', source: '' } }, techs: {}, objects: {}, heroes: {} } as unknown as CaptureData['names'],
    record: {
      clanId: 77, tag: 'T', name: 'Test', members: [], gifts: [], objects: [],
      capitalId: null, memberLimit: null, might: null, foundedAt: null, language: '', logo: null, extra: { f9: null, f11: null, f12: null },
    },
    byId: new Map(),
    gifts,
    ledger,
    gameDate: '2026-11-16',
    memberIds,
  };
}

let clock = Date.parse('2026-11-16T20:00:00Z');
const ctx = (sessionId: number) => ({
  clanId: 1,
  sessionId,
  rolloverUtcHour: 17,
  nextCapturedAt: () => new Date(clock++).toISOString(),
  reportProgress: () => {},
  incrementLiveChestCount: () => {},
});

const rows = (table: string) => getDb().prepare(
  `SELECT r.game_gift_id AS gift, m.name AS member, c.name AS chest, s.source, r.point_value AS points, r.earned_at AS earned
     FROM ${table} r JOIN members m ON m.id = r.member_id JOIN chests c ON c.id = r.chest_id
     JOIN chest_sources s ON s.id = r.chest_source_id ORDER BY r.id`,
).all() as Array<{ gift: number; member: string; chest: string; source: string; points: number; earned: number }>;

describe('recordAndClaim', () => {
  it('records every chest once with its game id, then opens it and keeps the rewards', async () => {
    const miana = upsertMember('Miana', 1).id;
    const client = fakeClient();
    const s = sessionRepo.createSession('manual', 1).id;
    const tally = await recordAndClaim(ctx(s), capture([
      gift(10, 501, 'Miana'),
      gift(11, 501, 'Miana', { giftType: 1156, chestName: 'Silver Chest', sourceName: 'Bank', tab: 2, count: 3 }),
    ], new Map([[501, miana]]), client));

    expect(tally).toMatchObject({ alreadyRecorded: 0, claimed: 2, claimFailures: 0, warnings: [] });
    expect(rows('chest_records')).toEqual([
      expect.objectContaining({ gift: 10, member: 'Miana', chest: 'Bone Chest', source: 'Level 10 Crypt', earned: ARRIVED * 1000 }),
    ]);
    // A triumphal bundle of 3 is three bookkeeping rows, never points.
    expect(rows('triumphal_chest_records').map((r) => [r.gift, r.chest, r.points])).toEqual([[11, 'Silver Chest', 0], [11, 'Silver Chest', 0], [11, 'Silver Chest', 0]]);
    // One chest per request, like the game's Open button: the bundle is three.
    expect(client.claims).toEqual([{ 10: 1 }, { 11: 1 }, { 11: 1 }, { 11: 1 }]);
    const claims = getDb().prepare('SELECT gift_id, rewards FROM game_claims ORDER BY id').all();
    expect(claims).toEqual([
      { gift_id: 10, rewards: '{"2050":1}' },
      { gift_id: 11, rewards: '{"2050":1}' }, { gift_id: 11, rewards: '{"2050":1}' }, { gift_id: 11, rewards: '{"2050":1}' },
    ]);
  });

  it('opens single Gifts-tab chests a chest type per request, keeping the summed rewards per request', async () => {
    const miana = upsertMember('Miana', 1).id;
    const client = fakeClient();
    const silver = { giftType: 1156, chestName: 'Silver Chest', sourceName: 'Bank' };
    const tally = await recordAndClaim(ctx(sessionRepo.createSession('manual', 1).id), capture([
      gift(30, 501, 'Miana'), gift(31, 501, 'Miana', silver), gift(32, 501, 'Miana'), gift(33, 501, 'Miana'),
    ], new Map([[501, miana]]), client));

    expect(tally).toMatchObject({ claimed: 4, claimFailures: 0 });
    expect(client.claims).toEqual([{ 30: 1, 32: 1, 33: 1 }, { 31: 1 }]);
    expect(getDb().prepare('SELECT gift_id, gift_type, batch_size, gift_ids FROM game_claims ORDER BY id').all()).toEqual([
      { gift_id: 30, gift_type: 5212, batch_size: 3, gift_ids: '[30,32,33]' },
      { gift_id: 31, gift_type: 1156, batch_size: 1, gift_ids: null },
    ]);
  });

  it('opens Gifts-tab stacks with their chest count, a type per request, at most 100 chests a request', async () => {
    const miana = upsertMember('Miana', 1).id;
    const client = fakeClient();
    const guardian = { giftType: 9001, chestName: 'Golden Guardian Ascendant Chest', sourceName: 'Rise of the Ancients' };
    const ancients = { giftType: 9002, chestName: "Ancients' Chest", sourceName: 'Rise of the Ancients' };
    const tally = await recordAndClaim(ctx(sessionRepo.createSession('manual', 1).id), capture([
      gift(40, 501, 'Miana', { ...guardian, count: 293 }),
      gift(41, 501, 'Miana', { ...ancients, count: 8 }),
      gift(42, 501, 'Miana', { ...ancients, count: 4 }),
    ], new Map([[501, miana]]), client));

    expect(tally).toMatchObject({ claimed: 3, claimFailures: 0 });
    // SIK's 473 chests took 462 requests one by one (Nov 17 2026); now: four.
    expect(client.claims).toEqual([{ 40: 100 }, { 40: 100 }, { 40: 93 }, { 41: 8, 42: 4 }]);
    expect(getDb().prepare('SELECT gift_id, batch_size, gift_ids FROM game_claims ORDER BY id').all()).toEqual([
      { gift_id: 40, batch_size: 100, gift_ids: null },
      { gift_id: 40, batch_size: 100, gift_ids: null },
      { gift_id: 40, batch_size: 93, gift_ids: null },
      { gift_id: 41, batch_size: 12, gift_ids: '[41,42]' },
    ]);
  });

  it('opens a refused stack a chest at a time', async () => {
    const miana = upsertMember('Miana', 1).id;
    let refused = false;
    const client = fakeClient();
    const claim = client.claim.bind(client);
    // The game refuses the stacked ask once; single chests go through.
    client.claim = async (gifts: Record<number, number>) => {
      if (!refused && Object.values(gifts).some((n) => n > 1)) {
        refused = true;
        client.claims.push(gifts);
        throw new Error('claim refused');
      }
      return claim(gifts);
    };
    const tally = await recordAndClaim(ctx(sessionRepo.createSession('manual', 1).id), capture([
      gift(50, 501, 'Miana', { count: 3 }),
    ], new Map([[501, miana]]), client));
    expect(tally).toMatchObject({ claimed: 1, claimFailures: 0 });
    expect(client.claims).toEqual([{ 50: 3 }, { 50: 1 }, { 50: 1 }, { 50: 1 }]);
  });

  it("reads the clan's wealth around the probed requests, back to back, then stops once a type has its samples", async () => {
    const miana = upsertMember('Miana', 1).id;
    // The game's wealth: +100 a Bone Chest, +1,000 a Silver Chest, recounted on every read.
    const per: Record<number, number> = { 30: 100, 32: 100, 31: 1000 };
    let wealth = 300_000_000;
    let reads = 0;
    const client = Object.assign(fakeClient(), {
      async clanStats(): Promise<Frame> {
        reads++;
        return { type: 25, seq: 1, head: [25, 1], body: [[{ 1: 1, 7: wealth }]], children: [], events: [] };
      },
    });
    const claim = client.claim.bind(client);
    client.claim = async (gifts: Record<number, number>) => {
      for (const [id, n] of Object.entries(gifts)) wealth += (per[Number(id)] ?? 0) * n;
      return claim(gifts);
    };
    const silver = { giftType: 1156, chestName: 'Silver Chest', sourceName: 'Bank' };
    await recordAndClaim(ctx(sessionRepo.createSession('manual', 1).id), capture([
      gift(30, 501, 'Miana'), gift(31, 501, 'Miana', silver), gift(32, 501, 'Miana'),
    ], new Map([[501, miana]]), client));

    // Two requests, three reads: the first request's "after" is the second's "before".
    expect(reads).toBe(3);
    expect(getDb().prepare('SELECT gift_type, batch_size, wealth_after - wealth_before AS gained FROM game_claims ORDER BY id').all()).toEqual([
      { gift_type: 5212, batch_size: 2, gained: 200 },
      { gift_type: 1156, batch_size: 1, gained: 1000 },
    ]);

    // A type with its 8 measurements is opened without reads.
    getDb().prepare(`UPDATE game_claims SET wealth_after = 1, wealth_before = 1 WHERE gift_type = 5212`).run();
    for (let i = 0; i < 7; i++) {
      getDb().prepare(
        `INSERT INTO game_claims (clan_id, session_id, gift_id, gift_type, tab, rewards, claimed_at, wealth_before, wealth_after)
         VALUES (1, 1, 1, 5212, 1, '{}', ?, 1, 1)`,
      ).run(new Date().toISOString());
    }
    reads = 0;
    await recordAndClaim(ctx(sessionRepo.createSession('manual', 1).id), capture([gift(33, 501, 'Miana')], new Map([[501, miana]]), client));
    expect(reads).toBe(0);
  });

  it('opens every chest when the wealth read fails, measuring nothing', async () => {
    const miana = upsertMember('Miana', 1).id;
    const client = Object.assign(fakeClient(), {
      async clanStats(): Promise<Frame> { throw new Error('timeout'); },
    });
    const tally = await recordAndClaim(ctx(sessionRepo.createSession('manual', 1).id), capture([
      gift(30, 501, 'Miana'), gift(31, 501, 'Miana', { giftType: 1156, chestName: 'Silver Chest', sourceName: 'Bank' }),
    ], new Map([[501, miana]]), client));
    expect(tally).toMatchObject({ claimed: 2, claimFailures: 0 });
    expect(client.claims).toEqual([{ 30: 1 }, { 31: 1 }]);
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM game_claims WHERE wealth_after IS NOT NULL').get()).toEqual({ n: 0 });
  });

  it('keeps a chest whose claim failed, and a re-run neither loses nor doubles it', async () => {
    const miana = upsertMember('Miana', 1).id;
    const gifts = [gift(20, 501, 'Miana'), gift(21, 501, 'Miana')];
    const first = await recordAndClaim(ctx(sessionRepo.createSession('manual', 1).id), capture(gifts, new Map([[501, miana]]), fakeClient({ failIds: [21] })));
    expect(first).toMatchObject({ claimed: 1, claimFailures: 1 });
    expect(first.warnings[0]).toMatch(/1 of 2 gift entries could not be opened in full/);
    expect(rows('chest_records').map((r) => r.gift)).toEqual([20, 21]);

    // Next cycle: gift 21 is still in the game.
    const again = await recordAndClaim(ctx(sessionRepo.createSession('manual', 1).id), capture([gifts[1]], new Map([[501, miana]])));
    expect(again).toMatchObject({ alreadyRecorded: 1, claimed: 1, gifts: [] });
    expect(rows('chest_records').map((r) => r.gift)).toEqual([20, 21]);
  });

  it('files a chest under the game\'s own source name, not an older stored spelling', async () => {
    const miana = upsertMember('Miana', 1).id;
    getDb().prepare("INSERT INTO chest_sources (source) VALUES ('Lvl 25-29 Vault of the Ancients')").run();
    await recordAndClaim(ctx(sessionRepo.createSession('manual', 1).id), capture([
      gift(30, 501, 'Miana', { chestName: 'Sapphire Chest', sourceName: 'Level 25–29 Vault of the Ancients' }),
    ], new Map([[501, miana]])));
    expect(rows('chest_records')[0].source).toBe('Level 25–29 Vault of the Ancients');
  });

  it('credits a gift from a player who has left to their own member, without bringing them back', async () => {
    const gone = upsertMember('OldTimer', 1).id;
    getDb().prepare("UPDATE members SET is_active = 0, left_at = '2026-11-01T00:00:00.000Z', game_player_id = 900 WHERE id = ?").run(gone);
    await recordAndClaim(ctx(sessionRepo.createSession('manual', 1).id), capture([
      gift(40, 900, 'OldTimer'),
      gift(41, 901, 'Stranger'),
    ], new Map()));

    const m = (name: string) => getDb().prepare('SELECT id, is_active, left_at, game_player_id FROM members WHERE name = ?').get(name) as
      { id: number; is_active: number; left_at: string | null; game_player_id: number | null };
    expect(m('OldTimer')).toMatchObject({ id: gone, is_active: 0, left_at: '2026-11-01T00:00:00.000Z', game_player_id: 900 });
    expect(m('Stranger')).toMatchObject({ is_active: 0, left_at: null, game_player_id: 901 });
    expect(rows('chest_records').map((r) => r.member)).toEqual(['OldTimer', 'Stranger']);
  });

  it('never credits a gift to a member that only shares the sender\'s name — the player id decides', async () => {
    // A departed "GamzeD" (player 700) and a newcomer who took the name (player 701),
    // plus an OCR-era row with no player behind it.
    const departed = upsertMember('GamzeD', 1).id;
    getDb().prepare("UPDATE members SET is_active = 0, left_at = '2026-12-02T19:00:00.000Z', game_player_id = 700 WHERE id = ?").run(departed);
    const ocr = upsertMember('OldTimer', 1).id;
    getDb().prepare("UPDATE members SET is_active = 0, left_at = '2026-10-01T00:00:00.000Z' WHERE id = ?").run(ocr);
    await recordAndClaim(ctx(sessionRepo.createSession('manual', 1).id), capture([
      gift(50, 701, 'GamzeD'),
      gift(51, 902, 'OldTimer'),
    ], new Map()));

    const byPlayer = (p: number) => getDb().prepare('SELECT id, name, is_active FROM members WHERE game_player_id = ?').get(p) as
      { id: number; name: string; is_active: number };
    const records = getDb().prepare('SELECT game_gift_id AS gift, member_id AS member FROM chest_records ORDER BY id').all();
    expect(byPlayer(701)).toMatchObject({ name: 'GamzeD', is_active: 0 });
    expect(byPlayer(701).id).not.toBe(departed);
    expect(byPlayer(902).id).not.toBe(ocr);
    expect(records).toEqual([{ gift: 50, member: byPlayer(701).id }, { gift: 51, member: byPlayer(902).id }]);
    // Neither row that merely had the name was touched.
    expect(getDb().prepare('SELECT is_active, left_at, game_player_id FROM members WHERE id = ?').get(departed))
      .toEqual({ is_active: 0, left_at: '2026-12-02T19:00:00.000Z', game_player_id: 700 });
    expect(getDb().prepare('SELECT is_active, left_at, game_player_id FROM members WHERE id = ?').get(ocr))
      .toEqual({ is_active: 0, left_at: '2026-10-01T00:00:00.000Z', game_player_id: null });
  });

  it('imports ledger entries after the newest OCR day, once', async () => {
    const miana = upsertMember('Miana', 1).id;
    const silver = (getDb().prepare("SELECT id FROM resource_types WHERE slug = 'silver'").get() as { id: number }).id;
    const batch = (getDb().prepare(
      "INSERT INTO resource_upload_batches (clan_id, uploaded_at, upload_date, source) VALUES (1, '2026-11-15', '2026-11-15', 'scan') RETURNING id",
    ).get() as { id: number }).id;
    getDb().prepare(
      `INSERT INTO resource_transactions (clan_id, batch_id, member_id, resource_type_id, direction, amount, transaction_date, created_at)
       VALUES (1, ?, ?, ?, 1, 5, '2026-11-15', '2026-11-16')`,
    ).run(batch, miana, silver);
    const ledger: LedgerEntry[] = [
      { entryId: 1, playerId: 501, kind: 3, resource: 2, occurredAt: Date.parse('2026-11-15T20:00:00Z') / 1000, amounts: { 2: 100 } }, // day 15: OCR has it
      { entryId: 2, playerId: 501, kind: 3, resource: 2, occurredAt: Date.parse('2026-11-16T20:00:00Z') / 1000, amounts: { 2: 200 } }, // day 16: new
    ];
    const first = sessionRepo.createSession('manual', 1).id;
    const run = (sessionId: number) => recordAndClaim(ctx(sessionId), capture([], new Map([[501, miana]]), fakeClient(), ledger));
    expect((await run(first)).resourceRows).toBe(1);
    expect((await run(sessionRepo.createSession('manual', 1).id)).resourceRows).toBe(0);
    const tx = getDb().prepare('SELECT amount, transaction_date, game_entry_id FROM resource_transactions WHERE game_entry_id IS NOT NULL').all();
    expect(tx).toEqual([{ amount: 200, transaction_date: '2026-11-16', game_entry_id: 2 }]);
    // The batch names the scan that read it (v134): Scan History counts it under that scan.
    const scanBatches = getDb().prepare(
      "SELECT session_id, row_count FROM resource_upload_batches WHERE notes = 'Clan Capital ledger (read from the game)'",
    ).all();
    expect(scanBatches).toEqual([{ session_id: first, row_count: 1 }]);
    const listed = sessionRepo.getRecentSessions(10, 1);
    expect(listed.find((s) => s.id === first)?.resourceRows).toBe(1);
  });

  it('follows an entry the game raised since it was read (a later donation added to it): the row\'s amount, no new row', async () => {
    const bostero = upsertMember('bostero 2', 1).id;
    const at = Date.parse('2026-12-09T01:08:22Z') / 1000;
    const read = (amount: number): LedgerEntry[] => [{ entryId: 26154, playerId: 601, kind: 3, resource: 2, occurredAt: at, amounts: { 2: amount } }];
    const run = (amount: number) => recordAndClaim(ctx(sessionRepo.createSession('manual', 1).id), capture([], new Map([[601, bostero]]), fakeClient(), read(amount)));
    expect((await run(55000)).resourceRows).toBe(1);
    expect((await run(455000)).resourceRows).toBe(0); // updated, not a second row
    expect(getDb().prepare('SELECT amount, game_entry_id FROM resource_transactions WHERE game_entry_id = 26154').all())
      .toEqual([{ amount: 455000, game_entry_id: 26154 }]);
  });
});

// /api/tinman and /api/event-scores/<event> with real auth: any member reads a
// run's scores (from the game, or pasted before the game was read); only admins
// set targets — and always in their own clan. Pasting is gone (Nov 25 2026).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

vi.mock('../../../src/config/index.js', () => ({
  loadConfig: () => ({ gameDayRolloverUtcHour: 17 }),
  getConfig: () => ({ gameDayRolloverUtcHour: 17 }),
  resetConfig: vi.fn(),
}));

import { createTinmanRouter } from '../../../src/web/routes/tinman.js';
import { requireAuth, requireClanContext, SESSION_COOKIE_NAME } from '../../../src/web/middleware/auth.js';
import { makeTestDb, seedTwoClans } from '../../helpers/test-db.js';
import * as userRepo from '../../../src/data/repositories/user-repo.js';
import { getDb } from '../../../src/data/database.js';
import { saveEventRead, saveEventRun, saveEventStandings } from '../../../src/data/repositories/game-event-repo.js';
import { saveMapObjects } from '../../../src/data/repositories/game-protocol-repo.js';
import { insertPastedRound } from '../../helpers/pasted-scores.js';
import type { ScoreEventKey } from '../../../src/data/repositories/tinman-repo.js';

const DATE = '2026-10-23';
/** A round as it was pasted before pasting was removed. */
const pasted = (date: string, summon: number, eventKey: ScoreEventKey = 'ancients', clanId = 1) =>
  insertPastedRound({ clanId, date, summon, eventKey, rows: [['Frostbite', 59_878_655], ['Stranger', 10]] });

describe('/api/tinman', () => {
  let app: express.Express;
  let cleanup: () => void;
  let cookies: Record<'admin1' | 'admin2' | 'user1', string>;
  let frost: number;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-24T12:00:00Z')); // game day 2026-10-23
    cleanup = makeTestDb().cleanup;
    seedTwoClans();
    const now = new Date().toISOString();
    frost = (getDb().prepare(
      `INSERT INTO members (clan_id, name, normalized_name, first_seen, last_seen, is_active)
       VALUES (1, 'Frostbite', 'frostbite', ?, ?, 1) RETURNING id`,
    ).get(now, now) as { id: number }).id;

    const su = userRepo.createUser('su', 'Test1234!aA', 'superadmin');
    const mk = (name: string, role: 'admin' | 'user', clanId: number) => {
      const u = userRepo.createUser(name, 'Test1234!aA', role, su.id, clanId);
      return `${SESSION_COOKIE_NAME}=${userRepo.createSession(u.id)}`;
    };
    cookies = { admin1: mk('a1', 'admin', 1), admin2: mk('a2', 'admin', 2), user1: mk('u1', 'user', 1) };

    app = express();
    app.use(express.json());
    app.use('/api/tinman', requireAuth, requireClanContext, createTinmanRouter());
    app.use('/api/event-scores/olympus', requireAuth, requireClanContext, createTinmanRouter('olympus'));
    app.use('/api/event-scores/ragnarok', requireAuth, requireClanContext, createTinmanRouter('ragnarok'));
    app.use('/api/event-scores/dark-omens', requireAuth, requireClanContext, createTinmanRouter('dark-omens'));
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  const send = (method: 'get' | 'put' | 'delete', path: string, who: keyof typeof cookies, body?: object) => {
    let r = request(app)[method](path).set('Accept', 'application/json').set('Cookie', cookies[who]);
    if (body) r = r.send(body);
    return r;
  };

  it('lets any member read a run pasted before the game was read', async () => {
    pasted(DATE, 1);
    const get = await send('get', `/api/tinman?date=${DATE}`, 'user1');
    expect(get.status).toBe(200);
    expect(get.body.isTinmanDay).toBe(true);
    expect(get.body.game).toBeNull();
    expect(get.body.summons).toMatchObject([{ summon: 1, uploadedBy: 'test', rows: 2, unmatched: 1 }]);
    expect(get.body.players[0]).toMatchObject({ memberId: frost, total: 59_878_655 });
    expect(get.body).not.toHaveProperty('review');
  });

  it('has no paste, delete or name-assignment endpoints any more', async () => {
    pasted(DATE, 1);
    expect((await send('put', `/api/tinman/${DATE}/summons/1`, 'admin1', { text: '| 1 | Ace | 5 |' })).status).toBe(404);
    expect((await send('delete', `/api/tinman/${DATE}/summons/1`, 'admin1')).status).toBe(404);
    expect((await send('put', `/api/tinman/${DATE}/assign`, 'admin1', { rawName: 'Stranger', memberId: null })).status).toBe(404);
    expect((await send('put', `/api/event-scores/ragnarok/${DATE}/summons/1`, 'admin1', { text: '| 1 | Ace | 5 |' })).status).toBe(404);
    expect((await send('get', `/api/tinman?date=${DATE}`, 'user1')).body.summons).toHaveLength(1);
  });

  it('defaults to the newest Tinman day', async () => {
    const get = await send('get', '/api/tinman', 'user1');
    expect(get.body.date).toBe(DATE);
  });

  it('reads a run whose day is still ahead as empty, so Events opens it on Participants', async () => {
    // A live Ancients run files its scores under its Tinman day, still ahead.
    const get = await send('get', '/api/tinman?date=2026-10-29', 'user1');
    expect(get.status).toBe(200);
    expect(get.body).toMatchObject({ date: '2026-10-29', summons: [], players: [] });
    expect((await send('get', '/api/tinman?date=2026-13-01', 'user1')).status).toBe(400);
  });

  it('stores per-tier targets for the run, admin-only, and returns them with guards levels', async () => {
    const text = 'For 3 kills, already lowered for a 15% overshoot.\nG9 \t6 members \t61.3M \t368M \t19.2%\nG7 \t59 members \t10.9M \t643M \t33.5%';
    expect((await send('put', `/api/tinman/${DATE}/targets`, 'user1', { text })).status).toBe(403);
    const put = await send('put', `/api/tinman/${DATE}/targets`, 'admin1', { text });
    expect(put.status).toBe(200);
    expect(put.body.targets).toMatchObject({ tiers: { g9: 61_300_000, g7: 10_900_000 }, kills: 3, savedBy: 'a1' });

    pasted(DATE, 1);
    const get = await send('get', `/api/tinman?date=${DATE}`, 'user1');
    expect(get.body.targets.kills).toBe(3);
    // No research read in this test DB, so the tier is unknown.
    expect(get.body.players[0]).toMatchObject({ memberId: frost, tier: null });

    expect((await send('put', `/api/tinman/${DATE}/targets`, 'admin1', { text: 'nothing here' })).status).toBe(400);
    expect((await send('delete', `/api/tinman/${DATE}/targets`, 'admin1')).status).toBe(200);
    expect((await send('get', `/api/tinman?date=${DATE}`, 'user1')).body.targets).toBeNull();
  });

  it('saves targets for a run whose Tinman day is still ahead, up to one cycle out', async () => {
    // The live run is filed under its last day: targets are planned before it.
    const ahead = await send('put', '/api/tinman/2026-10-29/targets', 'admin1', { text: 'g7 1.3m\ng6 600k\ng5 250k' });
    expect(ahead.status).toBe(200);
    expect(ahead.body.targets.tiers).toEqual({ g7: 1_300_000, g6: 600_000, g5: 250_000 });
    expect((await send('get', '/api/tinman?date=2026-10-29', 'user1')).body.targets.tiers.g6).toBe(600_000);
    expect((await send('delete', '/api/tinman/2026-10-29/targets', 'admin1')).status).toBe(200);

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('calendar down'); }));
    const tooFar = await send('put', '/api/tinman/2026-10-30/targets', 'admin1', { text: 'G7 1.3M' });
    expect(tooFar.status).toBe(400);
    expect(tooFar.body.error).toMatch(/live one or the next/);
    vi.unstubAllGlobals();
  });

  describe('vaults raised', () => {
    const FROST_ID = 4599909974049;
    const ROSTER_ONLY = 4599909974050;  // in the clan's roster, no member row linked
    const OUTSIDER = 4599909979999;
    const vault = (objectId: number, ownerId: number, level: number) => ({
      objectId, type: 150300 + level, name: 'Vault of the Ancients', level, realm: 7, x: 544, y: 534, ownerId, expiresAt: 1794936330,
    });

    beforeEach(() => {
      const db = getDb();
      db.prepare('UPDATE members SET game_player_id = ? WHERE id = ?').run(FROST_ID, frost);
      db.prepare(
        `INSERT INTO game_players (clan_id, player_id, name, first_seen, last_seen) VALUES (1, ?, 'Roster Only', '2026-11-01', '2026-11-01')`,
      ).run(ROSTER_ONLY);
      saveMapObjects(1, [vault(1, FROST_ID, 29), vault(2, ROSTER_ONLY, 24), vault(3, OUTSIDER, 34)], '2026-11-16T18:00:00.000Z');
      saveMapObjects(1, [{ ...vault(4, 777, 0), name: 'Mimic Chest', type: 133335 }], '2026-11-16T18:00:00.000Z');
      saveMapObjects(1, [vault(5, FROST_ID, 29)], '2026-11-22T18:00:00.000Z');  // the next run
      saveMapObjects(2, [vault(6, FROST_ID, 39)], '2026-11-16T18:00:00.000Z');  // another clan's map
    });

    it("lists the clan's raisers in the window, counts outsiders, and leaves other objects out", async () => {
      const get = await send('get', '/api/tinman/vaults?from=2026-11-16T17:00:00.000Z&to=2026-11-18T17:00:00.000Z', 'user1');
      expect(get.status).toBe(200);
      expect(get.body.raised).toMatchObject([
        { objectId: 1, level: 29, memberId: frost, ownerName: 'Frostbite' },
        { objectId: 2, level: 24, memberId: null, ownerName: 'Roster Only' },
      ]);
      expect(get.body.outsiders).toBe(1);
      expect(get.body.since).toBe('2026-11-16T18:00:00.000Z');
    });

    it('reads all time without bounds, and refuses a bound that is not a date', async () => {
      const all = await send('get', '/api/tinman/vaults', 'user1');
      expect(all.body.raised.map((v: { objectId: number }) => v.objectId)).toEqual([1, 2, 5]);
      expect((await send('get', '/api/tinman/vaults?from=soon', 'user1')).status).toBe(400);
    });

    it('says what became of each vault by when its event closed', async () => {
      vi.setSystemTime(new Date('2026-11-18T12:00:00Z'));
      const userId = (getDb().prepare("SELECT id FROM users WHERE username = 'u1'").get() as { id: number }).id;
      cookies.user1 = `${SESSION_COOKIE_NAME}=${userRepo.createSession(userId)}`; // the clock passed the old one's end
      // Raised 2026-11-16 17:25 (the expiry − 24 h); the event closed on the 17th at 17:00.
      const at = (iso: string) => Date.parse(iso) / 1000;
      saveEventRun(1, { type: 1023, run: 1, occurrence: 1, state: 1, startsAt: at('2026-11-16T17:00:30Z'), endsAt: at('2026-11-17T17:00:00Z') },
        { code: 'clandoom_preparation', title: "Ancients' Treasure" }, '2026-11-17T16:45:00.000Z');
      getDb().prepare("UPDATE game_map_objects SET gone_at = '2026-11-16T20:00:00.000Z' WHERE object_id = 1").run();
      getDb().prepare("UPDATE game_map_objects SET last_seen = '2026-11-17T16:45:00.000Z' WHERE object_id = 2").run();
      const res = await send('get', '/api/tinman/vaults?from=2026-11-16T17:00:00.000Z&to=2026-11-18T17:00:00.000Z', 'user1');
      expect(res.body.raised.map((v: { objectId: number; outcome: string }) => [v.objectId, v.outcome])).toEqual([[1, 'down'], [2, 'stood']]);
    });

    it('is Ancients only', async () => {
      expect((await send('get', '/api/event-scores/olympus/vaults', 'user1')).status).toBe(404);
    });
  });

  describe('from the game', () => {
    // Rise of the Ancients #242 on the game's side: 2026-10-23 17:00 → 10-24 17:00 UTC (Tinman day 10-23).
    const RUN = { eventType: 1024, run: 1, occurrence: 242 };
    const read = (at: string, left: number, points: Record<number, number>) => {
      const rows = Object.entries(points).sort((a, b) => b[1] - a[1])
        .map(([id, p], i) => ({ playerId: Number(id), points: p, rank: i + 1 }));
      const saved = saveEventStandings(1, RUN, rows, at);
      saveEventRead(1, RUN, {
        readAt: at, source: 'poll', members: rows.length, totalPoints: rows.reduce((s, r) => s + r.points, 0),
        changed: saved.changed, summonsLeft: left, summonsMax: 2, summonsUsed: 2 - left, bossId: 6053,
      });
    };
    beforeEach(() => {
      saveEventRun(1, {
        type: 1024, run: 1, occurrence: 242, state: 1,
        startsAt: Date.parse('2026-10-23T17:00:00Z') / 1000, endsAt: Date.parse('2026-10-24T17:00:00Z') / 1000,
      }, { code: 'clandoom_epic', title: 'Rise of the Ancients' }, '2026-10-23T18:00:00.000Z');
      getDb().prepare('UPDATE members SET game_player_id = 100 WHERE id = ?').run(frost);
    });

    it('splits the run into summons from the game, instead of the paste', async () => {
      pasted(DATE, 1);
      read('2026-10-23T18:00:00.000Z', 2, { 100: 0, 101: 0 });
      read('2026-10-23T18:10:00.000Z', 1, { 100: 400, 101: 100 }); // summon 1 scoring
      read('2026-10-23T18:20:00.000Z', 1, { 100: 400, 101: 100 }); // flat: it ended
      read('2026-10-23T19:00:00.000Z', 0, { 100: 1000, 101: 100 }); // summon 2
      read('2026-10-23T19:10:00.000Z', 0, { 100: 1000, 101: 100 });

      const get = await send('get', `/api/tinman?date=${DATE}`, 'user1');
      expect(get.status).toBe(200);
      expect(get.body.summons).toEqual([]); // the paste is not what shows
      expect(get.body.game).toMatchObject({
        // The run is still on (it ends at 17:00); both summons are over.
        summonsLeft: 0, summonsMax: 2, summonsUsed: 2, reads: 5, live: true,
        columns: [{ first: 1, last: 1, live: false }, { first: 2, last: 2, live: false }],
        boss: null,
      });
      // Who scored when: each read's gains, best first.
      expect(get.body.game.columns[0].timeline).toMatchObject([
        { at: '2026-10-23T18:10:00.000Z', since: '2026-10-23T18:00:00.000Z', scored: [{ memberId: frost, name: 'Frostbite', points: 400 }, { memberId: null, points: 100 }] },
      ]);
      expect(get.body.game.columns[1].timeline).toMatchObject([{ at: '2026-10-23T19:00:00.000Z', scored: [{ memberId: frost, points: 600 }] }]);
      expect(get.body.players[0]).toMatchObject({ memberId: frost, name: 'Frostbite', perSummon: { 1: 400, 2: 600 }, total: 1000, played: 2, rank: 1 });
      expect(get.body.players[1]).toMatchObject({ memberId: null, perSummon: { 1: 100, 2: 0 }, total: 100, played: 1 });
    });

    it('shows back-to-back summons the reads cannot split as one column', async () => {
      read('2026-10-23T18:00:00.000Z', 2, { 100: 0 });
      read('2026-10-23T18:10:00.000Z', 1, { 100: 400 });
      read('2026-10-23T18:20:00.000Z', 0, { 100: 900 }); // summon 2 began while 1 was still scoring
      read('2026-10-23T18:30:00.000Z', 0, { 100: 900 });
      const get = await send('get', `/api/tinman?date=${DATE}`, 'user1');
      expect(get.body.game.columns).toMatchObject([{ first: 1, last: 2, live: false }]);
      expect(get.body.players[0].perSummon).toEqual({ 1: 900 });
    });

    it('keeps a run pasted by hand before reads were kept, and shows game totals when nothing was pasted', async () => {
      // Standings only (read before v123): no reads.
      saveEventStandings(1, RUN, [{ playerId: 100, points: 700, rank: 1 }], '2026-10-23T20:00:00.000Z');
      const bare = await send('get', `/api/tinman?date=${DATE}`, 'user1');
      expect(bare.body.game).toMatchObject({ reads: 0, columns: [] });
      expect(bare.body.players[0]).toMatchObject({ memberId: frost, total: 700 });

      pasted(DATE, 1);
      const hand = await send('get', `/api/tinman?date=${DATE}`, 'user1');
      expect(hand.body.game).toBeNull();
      expect(hand.body.summons).toHaveLength(1);
    });
  });

  describe('the per-day events', () => {
    const DAY = '2026-10-21';

    it('reads each event\'s pasted run apart from the others on the same day, with no targets', async () => {
      pasted(DAY, 5, 'olympus');
      pasted(DAY, 2, 'ragnarok');
      const olympus = await send('get', `/api/event-scores/olympus?date=${DAY}`, 'user1');
      expect(olympus.body).toMatchObject({ maxSummons: 5, targets: null, isTinmanDay: null, dates: [DAY] });
      expect(olympus.body.summons).toMatchObject([{ summon: 5, rows: 2 }]);
      const ragnarok = await send('get', `/api/event-scores/ragnarok?date=${DAY}`, 'user1');
      expect(ragnarok.body).toMatchObject({ maxSummons: 2, dates: [DAY] });
      expect(ragnarok.body.summons).toMatchObject([{ summon: 2 }]);
      expect((await send('get', `/api/event-scores/dark-omens?date=${DAY}`, 'user1')).body.summons).toEqual([]);
      expect((await send('get', `/api/tinman?date=${DAY}`, 'user1')).body.summons).toEqual([]);
      expect((await send('put', `/api/event-scores/olympus/${DAY}/targets`, 'admin1', { text: 'G9 61.3M' })).status).toBe(404);
    });

    it('defaults to the newest run with scores', async () => {
      pasted(DAY, 1, 'olympus');
      expect((await send('get', '/api/event-scores/olympus', 'user1')).body.date).toBe(DAY);
    });

    it('reads a Ragnarök run from the game, split into its days, and lists it among the runs', async () => {
      const RUN = { eventType: 1026, run: 2, occurrence: 108 };
      // 2026-10-21 17:00 → 10-23 17:00 UTC: a two-day run, read on each day.
      saveEventRun(1, {
        type: 1026, run: 2, occurrence: 108, state: 1,
        startsAt: Date.parse('2026-10-21T17:00:40Z') / 1000, endsAt: Date.parse('2026-10-23T17:00:00Z') / 1000,
      }, { code: 'ragnarok', title: 'Ragnarök' }, '2026-10-22T12:00:00.000Z');
      getDb().prepare('UPDATE members SET game_player_id = 100 WHERE id = ?').run(frost);
      saveEventStandings(1, RUN, [{ playerId: 100, points: 5_000, rank: 1 }], '2026-10-22T12:00:00.000Z');
      saveEventStandings(1, RUN, [{ playerId: 100, points: 12_000, rank: 1 }], '2026-10-23T12:00:00.000Z');

      const get = await send('get', '/api/event-scores/ragnarok', 'user1');
      expect(get.body).toMatchObject({ date: DAY, dates: [DAY], summons: [] });
      expect(get.body.game).toMatchObject({ days: [1, 2] });
      expect(get.body.players[0]).toMatchObject({ memberId: frost, perSummon: { 1: 5_000, 2: 7_000 }, cumulative: { 1: 5_000, 2: 12_000 }, total: 12_000 });
    });
  });

  describe('in a Seasonal Kingdom', () => {
    // The SK calendar as fetched in Nov 2026: Tinman on Nov 13, then every 5
    // days. The normal cadence (Oct 23 + 6k) would put it on Nov 16 instead.
    const ev = (summary: string, start: string, end: string) =>
      ['BEGIN:VEVENT', `DTSTART:${start}`, `DTEND:${end}`, `SUMMARY:${summary}`, 'END:VEVENT'].join('\r\n');
    const SK_FEED = [
      'BEGIN:VCALENDAR',
      ev("💎 Ancients' Treasure", '20261112T170000Z', '20261113T170000Z'),
      ev('🛕 Rise of the Ancients', '20261113T170000Z', '20261114T170000Z'),
      ev("💎 Ancients' Treasure", '20261116T170000Z', '20261117T170000Z'),
      ev('🛕 Rise of the Ancients', '20261117T170000Z', '20261118T170000Z'),
      'END:VCALENDAR',
    ].join('\r\n');

    beforeEach(() => {
      vi.setSystemTime(new Date('2026-11-18T12:00:00Z')); // game day 2026-11-17, an SK Tinman day
      // The sessions above were issued on Oct 24 and have lapsed by now.
      const session = (name: string) => {
        const { id } = getDb().prepare('SELECT id FROM users WHERE username = ?').get(name) as { id: number };
        return `${SESSION_COOKIE_NAME}=${userRepo.createSession(id)}`;
      };
      cookies = { admin1: session('a1'), admin2: session('a2'), user1: session('u1') };
      getDb().prepare('UPDATE clans SET seasonal_kingdom = 1 WHERE id = 1').run();
      vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
        ok: true,
        status: 200,
        statusText: 'OK',
        text: async () => (String(url).includes('realm=season') ? SK_FEED : 'BEGIN:VCALENDAR\r\nEND:VCALENDAR'),
      })));
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('defaults to the newest Tinman day on its own calendar, not the 6-day cadence', async () => {
      const get = await send('get', '/api/tinman', 'user1');
      expect(get.body.date).toBe('2026-11-17');
      expect(get.body.isTinmanDay).toBe(true);
      expect((await send('get', '/api/tinman?date=2026-11-16', 'user1')).body.isTinmanDay).toBe(false);
    });

    it("saves targets for the calendar's next run, even further out than one cycle", async () => {
      vi.setSystemTime(new Date('2026-11-10T12:00:00Z')); // game day Nov 9; the next Tinman day is Nov 13
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, statusText: 'OK', text: async () => SK_FEED })));
      expect((await send('put', '/api/tinman/2026-11-13/targets', 'admin1', { text: 'G7 1.3M' })).status).toBe(200);
      vi.setSystemTime(new Date('2026-11-05T12:00:00Z')); // game day Nov 4: nine days ahead
      expect((await send('put', '/api/tinman/2026-11-13/targets', 'admin1', { text: 'G7 1.4M' })).status).toBe(200);
      expect((await send('put', '/api/tinman/2026-11-12/targets', 'admin1', { text: 'G7 1.4M' })).status).toBe(400);
      expect((await send('put', '/api/tinman/2026-11-17/targets', 'admin1', { text: 'G7 1.4M' })).status).toBe(400);
    });

    it('leaves a normal-kingdom clan on the 6-day cadence', async () => {
      const get = await send('get', '/api/tinman?date=2026-11-16', 'admin2');
      expect(get.body.isTinmanDay).toBe(true); // Nov 16 is a Tinman day on Oct 23 + 6k
      expect(get.body.seasonalKingdom).toBe(false);
    });
  });
});

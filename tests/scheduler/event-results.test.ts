/**
 * Tournament results from the scanner account's journal (v160,
 * game-protocol/tournament-results.ts, scheduler/event-results.ts): the epic
 * events answer their Clan members tab with every member at 0, and the
 * journal's `global_tournament_user_result` entry holds the whole ranking —
 * every division, every player who scored. Shapes as recorded on Dec 19 2026
 * (SK7's Hellforge [1007, 19]: DragonFly #31 of 384 with 24,763,113,
 * RAINKILLER #40 with 19,475,177); ids and the other rows are made up.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { getDb } from '../../src/data/database.js';
import {
  CHECK_EVERY_MS, RESULT_LOOKBACK_DAYS, RESULT_LOOKBACK_EVERY_MS, readJournalAnnouncements, resetAnnouncementReaderForTests,
} from '../../src/scheduler/clan-announcements.js';
import { readEventResult } from '../../src/scheduler/event-results.js';
import { getEventResults } from '../../src/data/repositories/event-result-repo.js';
import { getEventStandings } from '../../src/data/repositories/game-event-repo.js';
import { JOURNAL_METHOD, type JournalReply } from '../../src/game-protocol/journal.js';
import { parseResultEntry, parseResultItem, resultsFor } from '../../src/game-protocol/tournament-results.js';
import { playerIdOf } from '../../src/game-protocol/battle-report.js';
import { encodeValues, type Wire } from '../../src/game-protocol/codec.js';
import { createGameRouter } from '../../src/web/routes/game.js';
import { requireAuth, requireClanContext, SESSION_COOKIE_NAME } from '../../src/web/middleware/auth.js';
import * as userRepo from '../../src/data/repositories/user-repo.js';
import { makeTestDb, seedTwoClans } from '../helpers/test-db.js';

let cleanup: () => void;
beforeEach(() => { ({ cleanup } = makeTestDb()); seedTwoClans(); resetAnnouncementReaderForTests(); });
afterEach(() => cleanup());

const NOW = 1_797_700_000_000;
const NOW_S = NOW / 1000;
const END = NOW_S - 3_600; // the Hellforge run ended an hour ago
const SCANNER = playerIdOf(1071, 28794);
const DRAGONFLY = playerIdOf(1071, 9975545);
const RAINKILLER = playerIdOf(1071, 9974634);
const IDLE = playerIdOf(1071, 9970001);
const STRANGER = playerIdOf(1071, 9970002); // ranked in the division, never in the clan
const token = (exp: number) =>
  `eyJ0eXAiOiJKV1QifQ%3D%3D.${encodeURIComponent(Buffer.from(JSON.stringify({ aud: 'Journal', exp, name: String(SCANNER) })).toString('base64'))}.c2ln`;
const GOOD = token(NOW_S + 86_400);
const bin = (b: Buffer) => ({ $bin: b.length, hex: b.toString('hex') });
const id = (n: number) => `eeeeeeee-0000-4000-8000-${String(n).padStart(12, '0')}`;
const item = (n: number) => `ffffffff-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A journal row as the service sends it: [entryId, unix s, cursor, type, [bin], read, …, itemId]. */
function resultEntry(n: number, at: number, type: number, run: number): Wire[] {
  const payload = encodeValues([['global_tournament_user_result', null, [type, run], 0]]);
  return [id(n), at, 1_885_000_000_000_000 + n, 'global_tournament_user_result', [bin(payload)], true, false, false, item(n)];
}

/** Players best first; `pad` strangers ahead of them make the places. */
function division(division: number, rows: Array<[number, number]>): Wire[] {
  return [division, 1, rows.map(([p, pts]) => [[p], pts]), [1, [600810, 52248], false]];
}

/** SK7's division: 30 players above DragonFly (#31), 8 between, RAINKILLER (#40), a stranger and 343 below — 384 in all. */
function sk7Rows(): Array<[number, number]> {
  const rows: Array<[number, number]> = [];
  for (let i = 0; i < 30; i++) rows.push([playerIdOf(1071, 9_000_000 + i), 300_000_000 - i]);
  rows.push([DRAGONFLY, 24_763_113]);
  for (let i = 0; i < 8; i++) rows.push([playerIdOf(1071, 9_100_000 + i), 20_000_000 - i]);
  rows.push([RAINKILLER, 19_475_177]);
  rows.push([STRANGER, 19_000_000]);
  for (let i = 0; i < 343; i++) rows.push([playerIdOf(1071, 9_200_000 + i), 1_000_000 - i]);
  return rows;
}

function hellforgeItem(): Buffer {
  return encodeValues([['global_tournament_user_result', [1007, 19], 0, [
    division(17, [[playerIdOf(1070, 1), 873_153_809], [playerIdOf(1070, 2), 4]]),
    division(18, sk7Rows()),
  ]]]);
}

/** A fake journal: pages over `entries` (newest first), and items by id. */
function fakeJournal(entries: () => Wire[][], items: Record<string, Buffer>, calls: Array<[number, Wire[]]>) {
  return async () => ({
    async call(method: number, args: Wire[]): Promise<JournalReply> {
      calls.push([method, args]);
      if (method === JOURNAL_METHOD.items) {
        const itemId = String((args[1] as Wire[])[0]);
        const b = items[itemId];
        return { seq: 1, status: 0, error: '', body: [b ? { [itemId]: [bin(b)] } : {}] };
      }
      expect(method).toBe(JOURNAL_METHOD.page);
      const [, cursor, , , limit] = args;
      const all = entries();
      const from = cursor === null ? 0 : all.findIndex((e) => e[2] === cursor) + 1;
      return { seq: 1, status: 0, error: '', body: [all.slice(from, from + Number(limit)), 0] };
    },
    close() {},
  });
}

function seedRun(type: number, run: number, occurrence: number, startsAt: number, endsAt: number, title: string, code: string): void {
  getDb().prepare(
    `INSERT INTO game_event_runs (clan_id, event_type, run, occurrence, code, title, starts_at, ends_at, first_seen, last_read)
     VALUES (1, ?, ?, ?, ?, ?, ?, ?, '2026-12-17T17:01:01Z', '2026-12-18T16:44:38Z')`,
  ).run(type, run, occurrence, code, title, startsAt, endsAt);
}

/** The Clan members tab as the epic events answer it: everyone at 0, ranked in list order. */
function seedStandings(type: number, run: number, occurrence: number, rows: Array<[number, number]>): void {
  const ins = getDb().prepare(
    `INSERT INTO game_event_standings (clan_id, event_type, run, occurrence, player_id, points, rank, first_seen, updated_at)
     VALUES (1, ?, ?, ?, ?, ?, ?, '2026-12-17T17:01:01Z', '2026-12-17T17:01:01Z')`,
  );
  rows.forEach(([p, pts], i) => ins.run(type, run, occurrence, p, pts, i + 1));
}

describe('the journal entry and item', () => {
  it('reads which tournament a result entry is, and nothing else', () => {
    expect(parseResultEntry(encodeValues([['global_tournament_user_result', null, [1007, 19], 0]]))).toEqual({ eventType: 1007, run: 19 });
    expect(parseResultEntry(encodeValues([['global_tournament_clan_result', null, [1007, 19], 0]]))).toBeNull();
    expect(parseResultEntry(encodeValues([['clan_announcement', [302, 20046], 'hi']]))).toBeNull();
    expect(parseResultEntry(Buffer.from([0xc1]))).toBeNull();
  });

  it('reads the whole ranking: a place is the row in its division, out of the division’s players', () => {
    const result = parseResultItem(hellforgeItem());
    expect(result?.eventType).toBe(1007);
    expect(result?.divisions.map((d) => [d.division, d.rows.length])).toEqual([[17, 2], [18, 384]]);
    expect(resultsFor(result!, new Set([DRAGONFLY, RAINKILLER, IDLE]))).toEqual([
      { playerId: DRAGONFLY, points: 24_763_113, place: 31, division: 18, divisionSize: 384 },
      { playerId: RAINKILLER, points: 19_475_177, place: 40, division: 18, divisionSize: 384 },
    ]);
    expect(parseResultItem(encodeValues([['battle', 'false', 6]]))).toBeNull();
  });
});

describe('reading results in the journal sweep', () => {
  beforeEach(() => {
    // Hellforge, its Clan members tab all zeros; a rotating tournament whose tab had points.
    seedRun(1007, 19, 99, END - 86_400, END, 'Hellforge', 'hellforge');
    seedStandings(1007, 19, 99, [[DRAGONFLY, 0], [IDLE, 0], [RAINKILLER, 0]]);
    seedRun(1015, 67, 611, END - 7_200, END - 3_600, 'War Tools', 'resource_collection_tournament');
    seedStandings(1015, 67, 611, [[DRAGONFLY, 5_200]]);
  });

  it('reads the result of a run whose standings were all zeros — once — and nothing else', async () => {
    const journal = [
      resultEntry(4, END + 53, 1007, 19),
      resultEntry(3, END - 3_600 + 3, 1015, 67), // its Clan members tab had the points
      resultEntry(2, END + 50, 1007, 15), // a run the scans never saw
    ];
    const calls: Array<[number, Wire[]]> = [];
    const r = await readJournalAnnouncements(1, GOOD, {
      now: NOW, open: fakeJournal(() => journal, { [item(4)]: hellforgeItem() }, calls),
    });
    expect(r.note).toBe('tournament results: 1 read, 1 of runs the scans never saw (1007/15)');
    expect(calls.filter(([m]) => m === JOURNAL_METHOD.items)).toEqual([[JOURNAL_METHOD.items, [id(4), [item(4)]]]]);

    // The standings: the result's points, ranked among the clan; who didn't play has no rank.
    expect(getEventStandings(1, { eventType: 1007, run: 19, occurrence: 99 }).map((s) => [s.playerId, s.points, s.rank])).toEqual([
      [DRAGONFLY, 24_763_113, 1],
      [RAINKILLER, 19_475_177, 2],
      [IDLE, 0, 0],
    ]);
    const results = getEventResults(1, { eventType: 1007, run: 19, occurrence: 99 });
    expect(results?.lines.get(DRAGONFLY)).toEqual({ points: 24_763_113, place: 31, division: 18, divisionSize: 384 });
    expect(results?.lines.has(STRANGER)).toBe(false); // in the division, never in the clan
    // The rotating tournament keeps its own points.
    expect(getEventStandings(1, { eventType: 1015, run: 67, occurrence: 611 }).map((s) => s.points)).toEqual([5_200]);
    // Our division is archived raw, not every kingdom's.
    const raw = getDb().prepare("SELECT COUNT(*) AS n FROM game_raw_snapshots WHERE clan_id = 1 AND kind = 'event_result'").get() as { n: number };
    expect(raw.n).toBe(1);

    // Seen again (a re-sweep): not fetched again.
    const again: Array<[number, Wire[]]> = [];
    const session = await fakeJournal(() => journal, { [item(4)]: hellforgeItem() }, again)();
    const entry = { entryId: id(4), at: END + 53, cursor: 1, type: 'global_tournament_user_result', payload: encodeValues([['global_tournament_user_result', null, [1007, 19], 0]]), itemId: item(4) };
    expect(await readEventResult(1, session, entry, NOW)).toBe('not-needed');
    expect(again).toEqual([]);
  });

  it('counts an item it can’t read, keeps the zeros, and tries again on the next sweep', async () => {
    const journal = [resultEntry(4, END + 53, 1007, 19)];
    const items: Record<string, Buffer> = {};
    const r = await readJournalAnnouncements(1, GOOD, { now: NOW, open: fakeJournal(() => journal, items, []) });
    expect(r.note).toBe('tournament results: 1 unreadable (1007/19)');
    expect(getEventResults(1, { eventType: 1007, run: 19, occurrence: 99 })).toBeNull();
    expect(getEventStandings(1, { eventType: 1007, run: 19, occurrence: 99 }).every((s) => s.points === 0)).toBe(true);

    // The item is there now. The stop cursor sits on the entry, but the run
    // still has no result: the next sweep pages back to its end and reads it
    // (until Dec 21 2026 the cursor alone had passed it for good).
    items[item(4)] = hellforgeItem();
    const again = await readJournalAnnouncements(1, GOOD, { now: NOW + CHECK_EVERY_MS, open: fakeJournal(() => journal, items, []) });
    expect(again.note).toBe('tournament results: 1 read');
    expect(getEventResults(1, { eventType: 1007, run: 19, occurrence: 99 })?.lines.get(DRAGONFLY)?.place).toBe(31);
  });

  it('pages back for a missing result at most every half hour, and only for a few days after its run', async () => {
    const LONG = token(NOW_S + 10 * 86_400);
    const journal = [resultEntry(4, END + 53, 1007, 19)];
    const fetches = async (now: number): Promise<number> => {
      const calls: Array<[number, Wire[]]> = [];
      await readJournalAnnouncements(1, LONG, { now, open: fakeJournal(() => journal, {}, calls) });
      return calls.filter(([m]) => m === JOURNAL_METHOD.items).length;
    };
    expect(await fetches(NOW)).toBe(1); // the first sweep: no item
    expect(await fetches(NOW + CHECK_EVERY_MS)).toBe(1); // paged back: still none
    expect(await fetches(NOW + 2 * CHECK_EVERY_MS)).toBe(0); // within the half hour: stops at the cursor
    expect(await fetches(NOW + CHECK_EVERY_MS + RESULT_LOOKBACK_EVERY_MS)).toBe(1);
    expect(await fetches((END + RESULT_LOOKBACK_DAYS * 86_400 + 60) * 1000)).toBe(0); // given up
  });

  it('never pages back for a run whose Clan members tab had points, or one still running', async () => {
    getDb().prepare('UPDATE game_event_runs SET ends_at = ? WHERE event_type = 1007').run(NOW_S + 3_600);
    const journal = [resultEntry(3, END - 3_600 + 3, 1015, 67)];
    await readJournalAnnouncements(1, GOOD, { now: NOW, open: fakeJournal(() => journal, {}, []) });
    const calls: Array<[number, Wire[]]> = [];
    await readJournalAnnouncements(1, GOOD, { now: NOW + CHECK_EVERY_MS, open: fakeJournal(() => journal, {}, calls) });
    // One page, stopped at the cursor: War Tools had points, Hellforge hasn't ended.
    expect(calls.map(([m]) => m)).toEqual([JOURNAL_METHOD.page]);
  });
});

describe('/api/game/events/standings for a run read from the journal', () => {
  let app: express.Express;
  let cookie: string;

  beforeEach(async () => {
    // The run before (Dec 13): DragonFly had 27.5M, RAINKILLER didn't play.
    seedRun(1007, 19, 98, END - 6 * 86_400, END - 5 * 86_400, 'Hellforge', 'hellforge');
    seedStandings(1007, 19, 98, [[DRAGONFLY, 27_514_570], [RAINKILLER, 0]]);
    seedRun(1007, 19, 99, END - 86_400, END, 'Hellforge', 'hellforge');
    seedStandings(1007, 19, 99, [[DRAGONFLY, 0], [IDLE, 0], [RAINKILLER, 0]]);
    await readJournalAnnouncements(1, GOOD, {
      now: NOW, open: fakeJournal(() => [resultEntry(4, END + 53, 1007, 19)], { [item(4)]: hellforgeItem() }, []),
    });
    const su = userRepo.createUser('su', 'Test1234!aA', 'superadmin');
    cookie = `${SESSION_COOKIE_NAME}=${userRepo.createSession(userRepo.createUser('u1', 'Test1234!aA', 'user', su.id, 1).id)}`;
    app = express();
    app.use(express.json());
    app.use('/api/game', requireAuth, requireClanContext, createGameRouter());
  });

  it('gives each member’s place of the division and the change against the run before', async () => {
    const r = await request(app).get('/api/game/events/standings?type=1007&run=19&occurrence=99')
      .set('Accept', 'application/json').set('Cookie', cookie);
    expect(r.status).toBe(200);
    expect(r.body.run).toMatchObject({
      fromJournal: true, rankedAtEnd: true, previousRun: { startsAt: new Date((END - 6 * 86_400) * 1000).toISOString() },
    });
    expect(r.body.standings.map((s: Record<string, unknown>) => [s.rank, s.points, s.place, s.of, s.previousRunPoints, s.previousPoints])).toEqual([
      [1, 24_763_113, 31, 384, 27_514_570, null],
      [2, 19_475_177, 40, 384, null, null], // not in the run before
      [null, 0, null, null, null, null], // didn't play
    ]);
  });

  it('says when the game cut the list at its top 1,000 (a normal kingdom), and not otherwise', async () => {
    const full = await request(app).get('/api/game/events/standings?type=1007&run=19&occurrence=99')
      .set('Accept', 'application/json').set('Cookie', cookie);
    expect(full.body.run.partial).toBe(false); // SK7's division: 384, whole
    getDb().prepare("UPDATE game_event_results SET division_size = 1000 WHERE clan_id = 1 AND player_id = ?").run(RAINKILLER);
    const cut = await request(app).get('/api/game/events/standings?type=1007&run=19&occurrence=99')
      .set('Accept', 'application/json').set('Cookie', cookie);
    expect(cut.body.run.partial).toBe(true);
  });

  it('leaves a run without a journal result as it was', async () => {
    const r = await request(app).get('/api/game/events/standings?type=1007&run=19&occurrence=98')
      .set('Accept', 'application/json').set('Cookie', cookie);
    expect(r.body.run.fromJournal).toBe(false);
    expect(r.body.standings[0]).not.toHaveProperty('place');
  });
});

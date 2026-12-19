import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Two Olympus runs and two Doomsday runs from the "feed"; every other event
// has no schedule and falls back to game weeks, which keeps the test offline.
vi.mock('../../src/external/event-calendar.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/external/event-calendar.js')>()),
  getEventOccurrences: vi.fn(async (key: string) => (key === 'doomsday'
    ? [
      {
        from: '2026-12-17T17:00:00Z', to: '2026-12-18T17:00:00Z', resetAt: '2026-12-18T17:00:00Z',
        label: 'Dec 17', isCurrent: false, estimated: false,
      },
      {
        from: '2026-12-11T17:00:00Z', to: '2026-12-12T17:00:00Z', resetAt: '2026-12-12T17:00:00Z',
        label: 'Dec 11', isCurrent: false, estimated: false,
      },
    ]
    : key === 'olympus'
    ? [
      {
        from: '2026-11-01T17:00:00Z', to: '2026-11-06T17:00:00Z', resetAt: '2026-11-06T17:00:00Z',
        label: 'Nov 1–5', isCurrent: false, estimated: false,
      },
      {
        from: '2026-10-04T17:00:00Z', to: '2026-10-09T17:00:00Z', resetAt: '2026-10-09T17:00:00Z',
        label: 'Oct 4–8', isCurrent: false, estimated: false,
      },
    ]
    : [])),
}));

import { getDb } from '../../src/data/database.js';
import { eventRunRanking, getMemberEventsOverview } from '../../src/data/member-events.js';
import { makeTestDb } from '../helpers/test-db.js';
import { insertPastedRound } from '../helpers/pasted-scores.js';

const CLAN = 1;
const ROLLOVER = 17;

let cleanup: () => void;

function member(name: string, gamePlayerId: number | null = null): number {
  const now = new Date().toISOString();
  return (getDb().prepare(
    `INSERT INTO members (clan_id, name, normalized_name, first_seen, last_seen, is_active, game_player_id)
     VALUES (?, ?, ?, ?, ?, 1, ?) RETURNING id`,
  ).get(CLAN, name, name.toLowerCase(), now, now, gamePlayerId) as { id: number }).id;
}

/**
 * The Dec 17 Doomsday run as the game left it: the Clan members tab at 0 for
 * everyone, then the points from its journal result (event-result-repo.ts).
 */
function seedDoomsday(rows: Array<[number, number]>): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO game_event_runs (clan_id, event_type, run, occurrence, code, title, starts_at, ends_at, first_seen, last_read)
     VALUES (?, 1007, 15, 187, 'doomsday', 'Doomsday', ?, ?, '2026-12-17T17:01:00Z', '2026-12-18T16:44:38Z')`,
  ).run(CLAN, Date.parse('2026-12-17T17:01:00Z') / 1000, Date.parse('2026-12-18T17:00:00Z') / 1000);
  const ins = db.prepare(
    `INSERT INTO game_event_standings (clan_id, event_type, run, occurrence, player_id, points, rank, first_seen, updated_at)
     VALUES (?, 1007, 15, 187, ?, ?, ?, '2026-12-18T17:03:00Z', '2026-12-18T17:03:00Z')`,
  );
  rows.forEach(([player, points], i) => ins.run(CLAN, player, points, points > 0 ? i + 1 : 0));
}

async function doomsdayRuns(memberId: number) {
  const overview = await getMemberEventsOverview(CLAN, memberId, ROLLOVER);
  return overview.events.find((e) => e.key === 'doomsday')!.runs;
}

/** An Olympus day as it was pasted before the game was read. */
function pasteOlympusDay(day: number, rows: Array<[string, number]>): void {
  insertPastedRound({ clanId: CLAN, date: '2026-11-01', summon: day, eventKey: 'olympus', rows });
}

async function olympusRuns(memberId: number) {
  const overview = await getMemberEventsOverview(CLAN, memberId, ROLLOVER);
  return overview.events.find((e) => e.key === 'olympus')!.runs;
}

beforeEach(() => {
  cleanup = makeTestDb().cleanup;
});
afterEach(() => cleanup());

describe('member events overview', () => {
  it('ranks an Olympus run with pasted scores by them, and an unpasted one by chests', async () => {
    const ace = member('Ace');
    const bolt = member('Bolt');
    pasteOlympusDay(1, [['Bolt', 40_000], ['Ace', 30_000], ['Stranger', 10_000]]);
    pasteOlympusDay(2, [['Ace', 120_000], ['Bolt', 90_000], ['Stranger', 15_000]]);

    const [latest, older] = await olympusRuns(ace);
    expect(latest).toMatchObject({
      runDay: '2026-11-01', source: 'scores', points: 120_000, rank: 1, participants: 3, chestPoints: 0,
    });
    // The October run was never pasted: chests decide it, and Ace had none.
    expect(older).toMatchObject({ runDay: '2026-10-04', source: 'chests', points: 0, rank: null });

    const [boltLatest] = await olympusRuns(bolt);
    expect(boltLatest).toMatchObject({ source: 'scores', points: 90_000, rank: 2, participants: 3 });
  });

  it('leaves a member off the pasted ranking unranked in that run', async () => {
    const absent = member('Absent');
    member('Ace');
    pasteOlympusDay(1, [['Ace', 30_000]]);

    const [latest] = await olympusRuns(absent);
    expect(latest).toMatchObject({ source: 'scores', points: 0, rank: null, participants: 1 });
  });
});

describe('a run the game ranked (Dec 2026)', () => {
  it('ranks it by the game’s points; a run the game has no points for stays on chests', async () => {
    const dragonfly = member('DragonFly K260 SK7', 4599909975545);
    const idle = member('Idle', 4599909970001);
    // A player the clan never had ranks in the run too: places count everyone the game ranked.
    seedDoomsday([[4599909975545, 13_134_975], [4599909974000, 7_227_370], [4599909970001, 0]]);

    const [dec17, dec11] = await doomsdayRuns(dragonfly);
    expect(dec17).toMatchObject({ runDay: '2026-12-17', source: 'scores', points: 13_134_975, rank: 1, participants: 2, chests: 0 });
    expect(dec11).toMatchObject({ runDay: '2026-12-11', source: 'chests', points: 0, rank: null });

    const [idleRun] = await doomsdayRuns(idle);
    expect(idleRun).toMatchObject({ source: 'scores', points: 0, rank: null, participants: 2 });
  });

  it('gives the Performance page the same ranking', () => {
    const dragonfly = member('DragonFly K260 SK7', 4599909975545);
    seedDoomsday([[4599909975545, 13_134_975], [4599909974000, 7_227_370]]);
    const r = eventRunRanking('doomsday', CLAN, { from: '2026-12-17T17:00:00Z', to: '2026-12-18T17:00:00Z', runDay: '2026-12-17' });
    expect(r.source).toBe('scores');
    expect(r.byMember.get(dragonfly)).toEqual({ rank: 1, points: 13_134_975 });
  });

  it('ranks an Ancients run by its Tin Man scores, filed under its second day (Ancients\' Treasure comes first)', () => {
    const ace = member('Ace');
    insertPastedRound({ clanId: CLAN, date: '2026-12-01', summon: 1, eventKey: 'ancients', rows: [['Bolt', 900_000], ['Ace', 1_200_000]] });
    const window = { from: '2026-11-30T17:00:00Z', to: '2026-12-02T17:00:00Z', runDay: '2026-11-30' };
    const r = eventRunRanking('ancients', CLAN, window);
    expect(r.source).toBe('scores');
    expect(r.byMember.get(ace)).toEqual({ rank: 1, points: 1_200_000 });
    // A window holding no scored day stays on chests.
    expect(eventRunRanking('ancients', CLAN, { from: '2026-12-05T17:00:00Z', to: '2026-12-07T17:00:00Z', runDay: '2026-12-05' }).source).toBe('chests');
  });

  it('keeps chests for a run whose game list was cut at its top 1,000 (a normal kingdom): a missing member may have played', () => {
    const listed = member('Listed', 1297080000001);
    seedDoomsday([[1297080000001, 450_252]]);
    const db = getDb();
    db.prepare(
      `INSERT INTO game_event_result_reads (clan_id, event_type, run, occurrence, entry_id, entry_at, players, read_at)
       VALUES (?, 1007, 15, 187, 'e1', 1797613253, 1, '2026-12-18T17:03:00Z')`,
    ).run(CLAN);
    db.prepare(
      `INSERT INTO game_event_results (clan_id, event_type, run, occurrence, player_id, points, place, division, division_size)
       VALUES (?, 1007, 15, 187, 1297080000001, 450252, 691, 10, 1000)`,
    ).run(CLAN);
    const r = eventRunRanking('doomsday', CLAN, { from: '2026-12-17T17:00:00Z', to: '2026-12-18T17:00:00Z', runDay: '2026-12-17' });
    expect(r.source).toBe('chests');
    expect(r.byMember.has(listed)).toBe(false); // no chests either
  });
});

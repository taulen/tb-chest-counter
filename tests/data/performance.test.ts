import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The event calendar reads a live feed; no event runs here keeps the test
// offline and leaves the events signal out of the scores below.
vi.mock('../../src/external/event-calendar.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/external/event-calendar.js')>()),
  getEventOccurrences: vi.fn(async () => []),
}));

// Guards levels come from research reads; a test sets them here.
const { guardsMap } = vi.hoisted(() => ({ guardsMap: new Map<number, unknown>() }));
vi.mock('../../src/data/repositories/guards-repo.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/data/repositories/guards-repo.js')>()),
  getGuardsLevels: vi.fn(() => guardsMap),
}));

import { getDb } from '../../src/data/database.js';
import { getPerformanceReport, memberTenureStart } from '../../src/data/performance.js';
import { writeGoalStep } from '../../src/data/goal-history.js';
import { saveEventRead, saveEventRun, saveEventStandings } from '../../src/data/repositories/game-event-repo.js';
import { makeTestDb } from '../helpers/test-db.js';

const CLAN = 1;
const ROLLOVER = 17;
// Thursday 2026-11-05, after the rollover: today's game day is the 5th. The
// clan's Sunday weeks that closed in the last 30 days are Oct 4–10, 11–17,
// 18–24 and 25–31.
const NOW = Date.parse('2026-11-05T18:00:00Z');
const WEEK_MONDAYS = ['2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26'];

let cleanup: () => void;
let sessionId: number;
let chestId: number;

function member(name: string, firstSeen: string): number {
  return (getDb().prepare(
    `INSERT INTO members (clan_id, name, normalized_name, first_seen, last_seen, is_active)
     VALUES (?, ?, ?, ?, ?, 1) RETURNING id`,
  ).get(CLAN, name, name.toLowerCase(), firstSeen, firstSeen) as { id: number }).id;
}

let tick = 0;
function chest(memberId: number, day: string, points: number): void {
  // 18:00 UTC is after the rollover, so the chest lands on `day`'s game day.
  getDb().prepare(
    `INSERT INTO chest_records (clan_id, session_id, member_id, chest_id, point_value, captured_at, confidence)
     VALUES (?, ?, ?, ?, ?, ?, 1)`,
  ).run(CLAN, sessionId, memberId, chestId, points, Date.parse(`${day}T18:00:00Z`) + tick++);
}

function report(timeframe = 'month', seasonalKingdom = false) {
  return getPerformanceReport({
    clanId: CLAN, timeframe, weeklyGoal: 12_000, weekStart: 'sunday', seasonalKingdom, rolloverUtcHour: ROLLOVER, nowMs: NOW,
  });
}

/** One finished Tin Man run, pasted: member id → points. */
function tinmanRun(date: string, points: Array<[number, number]>): void {
  const db = getDb();
  const upload = (db.prepare(
    `INSERT INTO tinman_uploads (clan_id, event_key, tinman_date, summon, uploaded_by, uploaded_at)
     VALUES (?, 'ancients', ?, 1, 'admin', ?) RETURNING id`,
  ).get(CLAN, date, `${date}T20:00:00Z`) as { id: number }).id;
  const score = db.prepare(
    `INSERT INTO tinman_scores (upload_id, clan_id, rank, raw_name, member_id, match_kind, points)
     VALUES (?, ?, ?, ?, ?, 'exact', ?)`,
  );
  points.forEach(([memberId, p], i) => score.run(upload, CLAN, i + 1, `M${memberId}`, memberId, p));
}

beforeEach(() => {
  cleanup = makeTestDb().cleanup;
  const db = getDb();
  sessionId = (db.prepare(
    `INSERT INTO scan_sessions (clan_id, started_at, completed_at, status, trigger_source)
     VALUES (?, '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z', 'completed', 'manual') RETURNING id`,
  ).get(CLAN) as { id: number }).id;
  chestId = (db.prepare(
    `INSERT INTO chests (name, chest_type) VALUES ('Common Chest', 'common') RETURNING id`,
  ).get() as { id: number }).id;
});

afterEach(() => {
  cleanup();
  guardsMap.clear();
});

describe('performance report', () => {
  it('scores closed weeks against the goal and names the over- and underachievers', async () => {
    const steady = member('Steady', '2026-09-01T18:00:00Z');
    const slacker = member('Slacker', '2026-09-01T18:00:00Z');
    chest(steady, '2026-09-02', 100); // the clan's data starts here
    for (const day of WEEK_MONDAYS) {
      chest(steady, day, 30_000);
      chest(slacker, day, 2_000);
    }

    const r = await report();
    expect(r.windowFrom).toBe('2026-10-06');
    expect(r.units.weeks).toBe(4);
    const s = r.members.find((m) => m.memberId === steady)!;
    expect(s.signals.goalHits).toMatchObject({ units: 4, hits: 4, value: 1 });
    // 250% of the goal every week: shown as 250%, scored 1 + 0.5 × log2(2.5).
    expect(s.signals.goalPoints.share).toBeCloseTo(2.5);
    const scored = 1 + 0.5 * Math.log2(2.5);
    expect(s.signals.goalPoints.value).toBeCloseTo(scored);
    expect(s.score).toBeCloseTo((0.2 * 1 + 0.3 * scored) / 0.5);
    expect(s.status).toBe('over');
    const l = r.members.find((m) => m.memberId === slacker)!;
    expect(l.signals.goalHits.hits).toBe(0);
    expect(l.status).toBe('under');
  });

  it('counts a week close to the goal as half a hit', async () => {
    const close = member('Close', '2026-09-01T18:00:00Z');
    chest(close, '2026-09-02', 1);
    // 95%, 95%, 50% (too far off), 100% of the 12,000 goal.
    [11_400, 11_400, 6_000, 12_000].forEach((pts, i) => chest(close, WEEK_MONDAYS[i], pts));

    const r = await report();
    const g = r.members.find((m) => m.memberId === close)!.signals.goalHits;
    expect(g).toMatchObject({ units: 4, hits: 1, near: 2 });
    expect(g.value).toBeCloseTo((0.5 + 0.5 + 0 + 1) / 4);
  });

  it('dates tenure from the earliest evidence, so a renamed player keeps their history', async () => {
    member('Anchor', '2026-09-01T18:00:00Z');
    // The surviving row of a rename: first_seen is the NEW nick's day, but the
    // merge repointed the old nick's chests, which go back to September.
    const renamed = member('Renamed', '2026-10-28T18:00:00Z');
    chest(renamed, '2026-09-02', 12_000);
    for (const day of WEEK_MONDAYS) chest(renamed, day, 12_000);
    const newbie = member('Newbie', '2026-10-30T18:00:00Z');
    chest(newbie, '2026-11-02', 50_000);

    const r = await report();
    const row = r.members.find((m) => m.memberId === renamed);
    expect(row?.tenureStart).toBe('2026-09-02');
    expect(row?.signals.goalHits).toMatchObject({ units: 4, hits: 4 });
    expect(r.tooNew.map((m) => m.memberId)).toContain(newbie);
    expect(r.members.some((m) => m.memberId === newbie)).toBe(false);

    // The profile's Consistency card starts at the same day for one member.
    expect(memberTenureStart(CLAN, renamed, ROLLOVER)).toBe('2026-09-02');
    // First seen before the 17:00 rollover is the game day before.
    const early = member('Early', '2026-10-30T09:00:00Z');
    expect(memberTenureStart(CLAN, early, ROLLOVER)).toBe('2026-10-29');
    expect(memberTenureStart(CLAN, newbie, ROLLOVER)).toBe('2026-10-30');
    expect(memberTenureStart(CLAN, 99_999, ROLLOVER)).toBeNull();
  });

  it('never holds a member to a week they joined part-way through', async () => {
    const early = member('Early', '2026-09-01T18:00:00Z');
    chest(early, '2026-09-02', 1);
    // Joined on the Wednesday of the Oct 11–17 week: only the last two weeks count.
    const midweek = member('Midweek', '2026-10-14T18:00:00Z');
    for (const day of WEEK_MONDAYS.slice(2)) chest(midweek, day, 12_000);

    const r = await report('all');
    const row = r.members.find((m) => m.memberId === midweek)!;
    expect(row.signals.goalHits).toMatchObject({ units: 2, hits: 2 });
  });

  it('measures finished Tin Man runs against the target for the guards tier', async () => {
    const steady = member('Steady', '2026-09-01T18:00:00Z');
    const slacker = member('Slacker', '2026-09-01T18:00:00Z');
    const absent = member('Absent', '2026-09-01T18:00:00Z');
    chest(steady, '2026-09-02', 1);
    const db = getDb();
    const upload = (db.prepare(
      `INSERT INTO tinman_uploads (clan_id, event_key, tinman_date, summon, uploaded_by, uploaded_at)
       VALUES (?, 'ancients', '2026-10-29', 1, 'admin', '2026-10-29T20:00:00Z') RETURNING id`,
    ).get(CLAN) as { id: number }).id;
    const score = db.prepare(
      `INSERT INTO tinman_scores (upload_id, clan_id, rank, raw_name, member_id, match_kind, points)
       VALUES (?, ?, ?, ?, ?, 'exact', ?)`,
    );
    score.run(upload, CLAN, 1, 'Steady', steady, 5_000);
    score.run(upload, CLAN, 2, 'Slacker', slacker, 100);
    // Nobody's guards level is known, so everyone is held to the G7 target.
    db.prepare(
      `INSERT INTO tinman_targets (clan_id, tinman_date, tiers, saved_by, saved_at)
       VALUES (?, '2026-10-29', '{"g7":4000,"g8":8000}', 'admin', '2026-10-29T20:00:00Z')`,
    ).run(CLAN);

    // A run with no targets pasted doesn't count (no median fallback).
    const untargeted = (db.prepare(
      `INSERT INTO tinman_uploads (clan_id, event_key, tinman_date, summon, uploaded_by, uploaded_at)
       VALUES (?, 'ancients', '2026-10-23', 1, 'admin', '2026-10-23T20:00:00Z') RETURNING id`,
    ).get(CLAN) as { id: number }).id;
    score.run(untargeted, CLAN, 1, 'Steady', steady, 9_000);

    const r = await report();
    expect(r.units).toMatchObject({ tinmanRuns: 1, tinmanRunsWithTargets: 1 });
    const by = (id: number) => r.members.find((m) => m.memberId === id)!.signals.tinman;
    expect(by(steady)).toMatchObject({ units: 1, hits: 1, share: 1.25 });
    expect(by(steady).value).toBeCloseTo(1 + 0.5 * Math.log2(1.25));
    expect(by(slacker).value).toBeCloseTo(0.025);
    expect(by(absent)).toMatchObject({ units: 1, hits: 0, value: 0 });
    // One run is shown but doesn't count yet: a month needs two.
    expect(r.scoring.minUnits.tinman).toBe(2);
    expect(by(steady).counted).toBe(false);
  });

  it('measures a Seasonal Kingdom’s Tin Man against the run’s median player, never its placeholder targets', async () => {
    const top = member('Top', '2026-09-01T18:00:00Z');
    const mid = member('Mid', '2026-09-01T18:00:00Z');
    const low = member('Low', '2026-09-01T18:00:00Z');
    const absent = member('Absent', '2026-09-01T18:00:00Z');
    chest(top, '2026-09-02', 1);
    // Medians of the scorers: 4,000 and 1,000.
    tinmanRun('2026-10-23', [[top, 16_000], [mid, 4_000], [low, 1_000]]);
    tinmanRun('2026-10-29', [[top, 4_000], [mid, 1_000], [low, 500]]);
    // A flat 100k for every tier, as the SK clan pasted for want of real ones:
    // against it Top would read 16% and 4%, and an SK run is never judged by it.
    getDb().prepare(
      `INSERT INTO tinman_targets (clan_id, tinman_date, tiers, saved_by, saved_at)
       VALUES (?, '2026-10-29', '{"g7":100000,"g8":100000}', 'admin', '2026-10-29T20:00:00Z')`,
    ).run(CLAN);

    const sk = await report('month', true);
    expect(sk.scoring.tinmanBenchmark).toBe('median');
    expect(sk.timeframes.map((t) => t.key)).toEqual(['fortnight', 'month', 'season']);
    expect(sk.units).toMatchObject({ tinmanRuns: 2, tinmanRunsWithTargets: 0 });
    const by = (id: number) => sk.members.find((m) => m.memberId === id)!;
    // 400% and 400% of the median.
    expect(by(top).signals.tinman).toMatchObject({ units: 2, hits: 2, share: 4 });
    expect(by(mid).signals.tinman).toMatchObject({ units: 2, hits: 2, share: 1 });
    expect(by(low).signals.tinman.share).toBeCloseTo((0.25 + 0.5) / 2);
    expect(by(low).signals.tinman.hits).toBe(0);
    expect(by(absent).signals.tinman).toMatchObject({ units: 2, value: 0 });
    // Every SK run is a median run; that's no exception to point out per member.
    expect(by(top).tinmanMedianRuns).toBe(0);
    // Ancients would score the same median twice, so SK events leave it out.
    expect(sk.events.map((e) => e.key)).not.toContain('ancients');

    // The same clan in a normal kingdom judges the targeted run only, against 100k.
    const normal = await report('month', false);
    expect(normal.units).toMatchObject({ tinmanRuns: 1, tinmanRunsWithTargets: 1 });
    expect(normal.members.find((m) => m.memberId === top)!.signals.tinman.share).toBeCloseTo(0.04);
  });

  it('counts a Seasonal Kingdom’s own events, only runs read in their last minutes, each event the same', async () => {
    const top = member('Top', '2026-09-01T18:00:00Z');
    const mid = member('Mid', '2026-09-01T18:00:00Z');
    const low = member('Low', '2026-09-01T18:00:00Z');
    const away = member('Away', '2026-09-01T18:00:00Z');
    chest(top, '2026-09-02', 1);
    const linkPlayer = getDb().prepare('UPDATE members SET game_player_id = ? WHERE id = ?');
    [top, mid, low, away].forEach((id) => linkPlayer.run(9000 + id, id));
    const s = (iso: string) => Date.parse(iso) / 1000;
    /** One game run of a season event: its standings (member → points) as read at `readAt`. */
    const gameRun = (code: string, title: string, occurrence: number, endsAt: string, readAt: string, points: Array<[number, number]>) => {
      const key = { eventType: 1025, run: 5, occurrence };
      saveEventRun(CLAN, { type: 1025, run: 5, occurrence, state: 1, startsAt: s(endsAt) - 7200, endsAt: s(endsAt) }, { code, title }, readAt);
      const rows = [top, mid, low, away].map((id) => ({ playerId: 9000 + id, points: points.find(([m]) => m === id)?.[1] ?? 0, rank: 0 }));
      saveEventStandings(CLAN, key, rows, readAt);
      saveEventRead(CLAN, key, {
        readAt, source: 'poll', members: rows.length, totalPoints: rows.reduce((a, r) => a + r.points, 0), changed: 0,
        summonsLeft: null, summonsMax: null, summonsUsed: null, bossId: null,
      });
    };
    // Forest Fury: three final runs (read 2 minutes before the end); the median is Mid's 1,000.
    for (const [i, day] of ['2026-10-20', '2026-10-21', '2026-10-22'].entries()) {
      gameRun('forest_raid_tournament', 'Forest Fury', 300 + i, `${day}T04:00:00Z`, `${day}T03:58:00Z`, [[top, 2000], [mid, 1000], [low, 500]]);
    }
    // Read 40 minutes before its end: its points are partway, so it counts for no one.
    gameRun('forest_raid_tournament', 'Forest Fury', 303, '2026-10-23T04:00:00Z', '2026-10-23T03:20:00Z', [[mid, 1000]]);
    // Doomtree Invasion: one final run, only Mid played.
    gameRun('sk3_raid_epic', 'Doomtree Invasion', 400, '2026-10-24T12:00:00Z', '2026-10-24T11:57:30Z', [[mid, 500]]);
    // Still on today: not finished, not counted.
    gameRun('sk3_raid_epic', 'Doomtree Invasion', 401, '2026-11-05T20:00:00Z', '2026-11-05T17:58:00Z', [[top, 9000]]);

    const sk = await report('month', true);
    expect(sk.scoring.eventAveraging).toBe('event');
    const game = sk.events.filter((e) => e.game);
    expect(game.find((e) => e.key === 'forest_raid_tournament')).toEqual({ key: 'forest_raid_tournament', name: 'Forest Fury', runs: 3, game: true });
    expect(game.find((e) => e.key === 'sk3_raid_epic')).toMatchObject({ name: 'Doomtree Invasion', runs: 1 });
    expect(sk.units.eventRuns).toBe(4);
    const by = (id: number) => sk.members.find((m) => m.memberId === id)!.signals.events;
    // Each event counts the same: Forest Fury's three runs are one half, Doomtree's one run the other.
    // Taking part earns half a run, how much the other half (everyone is the
    // assumed G7, whose typical share is the run median here: no rescaling).
    // Top: Forest Fury 200% → 0.5 + 0.5 × 150% = 125%; Doomtree sat out 0.
    expect(by(top)).toMatchObject({ units: 4, hits: 3 });
    expect(by(top).share).toBeCloseTo(1);
    expect(by(top).value).toBeCloseTo((1.25 + 0) / 2);
    expect(by(top).shareWhenHit).toBeCloseTo(2);
    expect(sk.scoring.eventParticipationCredit).toBe(0.5);
    expect(sk.guardsFactors?.events.map((f) => [f.level, f.factor])).toEqual([[7, 1]]);
    // Mid: 100% of the median in both.
    expect(by(mid)).toMatchObject({ units: 4, hits: 4, share: 1, value: 1 });
    // Low: half the median in Forest Fury's three runs, Doomtree sat out.
    expect(by(low).share).toBeCloseTo(0.25);
    expect(by(low).value).toBeCloseTo((0.5 + 0.5 * 0.5 + 0) / 2);
    expect(by(away)).toMatchObject({ units: 4, hits: 0, value: 0 });

    // A normal kingdom has no season events, and its runs count one by one.
    const normal = await report('month', false);
    expect(normal.events.some((e) => e.game)).toBe(false);
    expect(normal.scoring.eventAveraging).toBe('run');
  });

  it('holds each guards level to what that level typically scores', async () => {
    const atLevel = (name: string, level: number) => {
      const id = member(name, '2026-09-01T18:00:00Z');
      getDb().prepare('UPDATE members SET game_player_id = ? WHERE id = ?').run(9000 + id, id);
      guardsMap.set(id, { level, asOf: '2026-11-01', firstSeen: '2026-09-01', levelUps: [], t9: false, t9By: null });
      return id;
    };
    const g7 = [atLevel('Seven A', 7), atLevel('Seven B', 7), atLevel('Seven C', 7)];
    const g8 = [atLevel('Eight A', 8), atLevel('Eight B', 8)];
    const weakEight = atLevel('Eight C', 8);
    const nine = atLevel('Nine', 9);
    chest(g7[0], '2026-09-02', 1);
    const s = (iso: string) => Date.parse(iso) / 1000;
    for (const [i, day] of ['2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23'].entries()) {
      const key = { eventType: 1022, run: 41, occurrence: 500 + i };
      const at = `${day}T03:58:00Z`;
      saveEventRun(CLAN, { type: 1022, run: 41, occurrence: 500 + i, state: 1, startsAt: s(`${day}T02:00:00Z`), endsAt: s(`${day}T04:00:00Z`) },
        { code: 'forest_raid_tournament', title: 'Forest Fury' }, at);
      const points = new Map<number, number>([...g7.map((id) => [id, 1000] as [number, number]), ...g8.map((id) => [id, 3000] as [number, number]), [weakEight, 1500], [nine, 10_000]]);
      saveEventStandings(CLAN, key, [...points].map(([id, p]) => ({ playerId: 9000 + id, points: p, rank: 0 })), at);
      saveEventRead(CLAN, key, { readAt: at, source: 'poll', members: points.size, totalPoints: 0, changed: 0, summonsLeft: null, summonsMax: null, summonsUsed: null, bossId: null });
    }
    // Each run's median is 1,500: a G7's 1,000 is 0.67 of it, a G8's 3,000 is 2.
    const r = await report('month', true);
    const f = new Map(r.guardsFactors!.events.map((x) => [x.level, x]));
    expect(f.get(7)!.factor).toBeCloseTo(2 / 3);
    expect(f.get(8)).toMatchObject({ factor: 2, players: 3, runs: 12, borrowed: false });
    // One G9 alone can't say what a G9 scores: it borrows the nearest level's.
    expect(f.get(9)).toMatchObject({ factor: 2, players: 1, borrowed: true });
    const by = (id: number) => r.members.find((m) => m.memberId === id)!.signals.events;
    // A G7 at their level's typical scores 100%; the G8 with half a G8's points
    // scores less, though they have more points than the G7.
    expect(by(g7[0]).shareWhenHit).toBeCloseTo(1);
    expect(by(g7[0]).value).toBeCloseTo(1);
    expect(by(weakEight).shareWhenHit).toBeCloseTo(0.5);
    expect(by(weakEight).value).toBeCloseTo(0.5 + 0.5 * 0.5);
    // A normal kingdom holds guards levels to their own too, but has no
    // season events, and its Tin Man is measured against tier targets.
    const normal = await report('month', false);
    expect(normal.guardsFactors).toEqual({ tinman: [], events: [] });
    expect(normal.members.find((m) => m.memberId === g7[0])!.signals.events.units).toBe(0); // no season events there
  });

  it('gives a Seasonal Kingdom season-sized timeframes, falling back to its month', async () => {
    member('Steady', '2026-09-01T18:00:00Z');
    expect((await report('fortnight', true)).timeframe).toBe('fortnight');
    expect((await report('season', true)).timeframe).toBe('season');
    // A normal kingdom's key isn't one of the SK's.
    expect((await report('year', true)).timeframe).toBe('month');
    expect((await report('season', false)).timeframe).toBe('month');
  });

  it('asks a longer timeframe for more Tin Man runs', async () => {
    member('Steady', '2026-09-01T18:00:00Z');
    const quarter = await report('quarter');
    const all = await report('all');
    expect(quarter.scoring.minUnits.tinman).toBeGreaterThan(2);
    expect(all.scoring.minUnits.tinman).toBeGreaterThanOrEqual(quarter.scoring.minUnits.tinman);
    // The other signals keep the config-wide minimums.
    expect(quarter.scoring.minUnits.goalHits).toBe(2);
  });

  it('judges each week by the goal it was played under, not today’s', async () => {
    // 10,000 until the clan raised it to 12,000 for the week of Oct 18.
    writeGoalStep(getDb(), CLAN, '2026-09-27', 10_000, '2026-09-27T18:00:00Z');
    writeGoalStep(getDb(), CLAN, '2026-10-18', 12_000, '2026-10-18T18:00:00Z');
    const steady = member('Steady', '2026-09-01T18:00:00Z');
    chest(steady, '2026-09-02', 1);
    // 10,500 every week: cleared the old goal, short of the new one (88%, a near miss).
    for (const day of WEEK_MONDAYS) chest(steady, day, 10_500);

    const r = await report();
    const g = r.members.find((m) => m.memberId === steady)!.signals.goalHits;
    expect(g).toMatchObject({ units: 4, hits: 2, near: 2 });
    expect(r.goalSteps).toEqual([
      { from: '2026-10-04', weeklyPoints: 10_000 },
      { from: '2026-10-18', weeklyPoints: 12_000 },
    ]);
  });

  it('counts a near miss from the page’s own line (goalNearMiss.from), whatever amber once was', async () => {
    // A retired amber percent on the history (v94) no longer moves the line.
    writeGoalStep(getDb(), CLAN, '2026-09-27', 12_000, '2026-09-27T18:00:00Z');
    getDb().prepare('UPDATE clan_goal_history SET amber_pct = 90 WHERE clan_id = ?').run(CLAN);
    const steady = member('Steady', '2026-09-01T18:00:00Z');
    chest(steady, '2026-09-02', 1);
    // 80% of the goal every week: past the 66% near-miss line, short of the goal.
    for (const day of WEEK_MONDAYS) chest(steady, day, 9_600);
    // 50% every week: short of the line.
    const short = member('Short', '2026-09-01T18:00:00Z');
    chest(short, '2026-09-02', 1);
    for (const day of WEEK_MONDAYS) chest(short, day, 6_000);

    const r = await report();
    expect(r.members.find((m) => m.memberId === steady)!.signals.goalHits).toMatchObject({ units: 4, hits: 0, near: 4 });
    expect(r.members.find((m) => m.memberId === short)!.signals.goalHits).toMatchObject({ units: 4, hits: 0, near: 0 });
  });
});


/**
 * Rise of the Ancients between scans (scheduler/event-poller.ts): reads are
 * never further apart than 10 minutes while the event runs (5 while a summon
 * scores), each is two requests on the session the last scan left, and the
 * poller never reads while the clan's lane is busy or scanning is paused; an
 * unanswered or empty read makes only that reader wait its interval, the
 * session staying for the epic watch (Dec 22 2026). A season
 * event (config/season-events.ts) is read once more in its last minutes, and
 * a running Trial of Tartaros every ~10 minutes (the Sigil planner).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Frame, Wire } from '../../src/game-protocol/codec.js';
import { SessionExpiredError, type GameClient } from '../../src/game-protocol/client.js';

// The poller's warnings, as they would reach the System page.
const warned = vi.hoisted(() => [] as string[]);
vi.mock('../../src/utils/logger.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/utils/logger.js')>();
  return {
    ...real,
    childLogger: (module: string) => module !== 'event-poll' ? real.childLogger(module) : {
      warn: (...args: unknown[]) => { warned.push(String(args[args.length - 1])); },
      info: () => {},
      debug: () => {},
      error: () => {},
    },
  };
});
import {
  POLL_ACTIVE_MS, POLL_IDLE_MS, POLL_TARTAROS_MS, POLL_TICK_MS, closingReadDue, dropAllGameSessions, keepGameSession, keptSessionClans,
  pollDue, pollTick, setPollGateForTest, withKeptGameSession, type PollGate,
} from '../../src/scheduler/event-poller.js';
import { CLOSING_READ_LEAD_S, FINAL_CLOSING_LEAD_S, FINAL_READ_WITHIN_S } from '../../src/config/season-events.js';
import { getDb } from '../../src/data/database.js';
import { listBossReads, listEventReads, saveEventRun } from '../../src/data/repositories/game-event-repo.js';
import { makeTestDb } from '../helpers/test-db.js';

describe('poll scheduling', () => {
  it('is due at once with no read, then at the interval (shorter while a summon scores)', () => {
    const t = Date.parse('2026-11-22T18:00:00Z');
    expect(pollDue(t, null, POLL_IDLE_MS)).toBe(true);
    expect(pollDue(t, t - 60_000, POLL_IDLE_MS)).toBe(false);
    expect(pollDue(t, t - 100_000, POLL_IDLE_MS)).toBe(true); // the last tick before 2 min
    expect(pollDue(t, t - 8 * 60_000, POLL_TARTAROS_MS)).toBe(false);
    expect(pollDue(t, t - POLL_TICK_MS, POLL_ACTIVE_MS)).toBe(true);
  });

  it('never leaves more than 2 minutes between reads while the event runs, 30 seconds while a summon scores', () => {
    // A day of ticks; summons score 60–110 and 300–312 minutes in.
    const start = Date.parse('2026-11-22T17:00:00Z');
    const live = (t: number) => {
      const m = (t - start) / 60_000;
      return (m >= 60 && m < 110) || (m >= 300 && m < 312);
    };
    let last: number | null = null;
    const gaps: Array<{ gap: number; live: boolean }> = [];
    for (let t = start; t <= start + 24 * 60 * 60_000; t += POLL_TICK_MS) {
      if (pollDue(t, last, live(t) ? POLL_ACTIVE_MS : POLL_IDLE_MS)) {
        if (last !== null) gaps.push({ gap: t - last, live: live(t) && live(last) });
        last = t;
      }
    }
    expect(Math.max(...gaps.map((g) => g.gap))).toBeLessThanOrEqual(POLL_IDLE_MS);
    expect(Math.max(...gaps.filter((g) => g.live).map((g) => g.gap))).toBeLessThanOrEqual(POLL_ACTIVE_MS);
    // About 30 reads an hour outside summons, 120 inside (62 minutes of them).
    expect(gaps.length).toBeLessThan(24 * 41 + 130);
  });
});

const frame = (type: number, body: Wire[]): Frame => ({ type, seq: 1, head: [type, 1], body, children: [], events: [] });

/** A stand-in for the game client: the window header and the standings, from `state`. */
function fakeClient(state: { left: number; points: number[]; fail?: boolean; empty?: boolean; expired?: boolean; boss?: number }) {
  const calls: number[] = [];
  const expired = (type: number) => new SessionExpiredError(
    `no ${type} reply (message types 4294767294; it said "Session is expired: You: guid: \`4599900000001\` session key hash: \`123456\`")`,
  );
  const client = {
    async eventProgress(): Promise<Frame> {
      calls.push(38000);
      if (state.expired) throw expired(38000);
      if (state.fail) throw new Error('no 38000 reply');
      return frame(38000, [[[242, 6053, state.left, state.boss ? Math.floor(Date.now() / 1000) + 900 : 0, [state.boss ?? 0], [0, 0, 0]], { 1: [17, 80015], 2: [2, 6156], 3: [12, 40235] }]]);
    },
    async eventStandings(): Promise<Frame> {
      calls.push(38003);
      if (state.expired) throw expired(38003);
      if (state.fail) throw new Error('no 38003 reply');
      return frame(38003, [[state.empty ? [] : state.points.map((p, i) => [[100 + i], p, i + 1])]]);
    },
  } as unknown as GameClient;
  return { client, calls };
}

describe('pollTick', () => {
  let cleanup: () => void;
  const CLAN = 1;
  let paused = false;
  let busy = false;
  const gate: PollGate = {
    paused: () => paused,
    laneBusy: () => busy,
    runOnLane: (_clanId, job) => job(),
    rolloverUtcHour: () => 17,
  };
  const nowSec = () => Math.floor(Date.now() / 1000);
  const RUN = { eventType: 1024, run: 1, occurrence: 242 };
  const liveRun = (endsInSec = 5 * 3600) => saveEventRun(CLAN, {
    type: 1024, run: 1, occurrence: 242, state: 1, startsAt: nowSec() - 3600, endsAt: nowSec() + endsInSec,
  }, { code: 'clandoom_epic', title: 'Rise of the Ancients' });

  beforeEach(() => {
    ({ cleanup } = makeTestDb());
    paused = false;
    busy = false;
    dropAllGameSessions();
    setPollGateForTest(gate);
  });
  afterEach(() => {
    setPollGateForTest(null);
    dropAllGameSessions();
    cleanup();
  });

  it('reads a running Rise of the Ancients with two requests and tags the read with its summon', async () => {
    liveRun();
    const state = { left: 1, points: [5000, 3000], boss: 77 };
    const { client, calls } = fakeClient(state);
    keepGameSession(CLAN, client);
    expect(await pollTick()).toBe(1);
    expect(calls).toEqual([38000, 38003]);
    const reads = listEventReads(CLAN, RUN);
    expect(reads.map((r) => [r.source, r.summonsLeft, r.summonsMax, r.summonsUsed, r.members, r.totalPoints])).toEqual([
      ['poll', 1, 2, 1, 2, 8000],
    ]);
    // The Tin Man stands: due again on the next tick. That read finds him gone — back to the slow interval.
    state.boss = 0;
    expect(await pollTick(Date.now() + POLL_TICK_MS)).toBe(1);
    expect(listEventReads(CLAN, RUN).map((r) => r.bossObject)).toEqual([77, 0]);
    calls.splice(2);
    expect(await pollTick(Date.now() + POLL_TICK_MS)).toBe(0);
    expect(calls).toHaveLength(2);
    expect(await pollTick(Date.now() + POLL_IDLE_MS)).toBe(1);
    expect(calls).toHaveLength(4);
  });

  it('leaves a clan alone while its lane is busy, and when no Rise of the Ancients runs', async () => {
    const { client, calls } = fakeClient({ left: 2, points: [0] });
    keepGameSession(CLAN, client);
    expect(await pollTick()).toBe(0); // no run on record
    liveRun(-60); // ended a minute ago
    expect(await pollTick()).toBe(0);
    liveRun();
    busy = true;
    expect(await pollTick()).toBe(0);
    expect(calls).toEqual([]);
    expect(keptSessionClans()).toEqual([CLAN]); // still kept for later
  });

  // The pause itself drops the sessions the bridge's login supersedes (loop.ts
  // dropBridgeSessions); one on another account is read again after the resume.
  it('reads nothing while scanning is paused (the login bridge), and keeps the session for after', async () => {
    liveRun();
    const { client, calls } = fakeClient({ left: 2, points: [0] });
    keepGameSession(CLAN, client);
    paused = true;
    expect(await pollTick()).toBe(0);
    expect(calls).toEqual([]);
    expect(keptSessionClans()).toEqual([CLAN]);
    paused = false;
    expect(await pollTick()).toBe(1);
    expect(calls).toEqual([38000, 38003]);
  });

  // SK7, Dec 22 2026: the Tin Man's 38003 went unanswered between scans while
  // the epic watch read the kingdom's epics on the same session 30 s before;
  // dropping the session for it left the epics unread until the next scan.
  it('keeps the session when a read goes unanswered or comes back empty, and asks again after the interval', async () => {
    liveRun();
    const state = { left: 2, points: [0], fail: true };
    const failing = fakeClient(state);
    keepGameSession(CLAN, failing.client);
    const t0 = Date.now();
    expect(await pollTick(t0)).toBe(0);
    expect(keptSessionClans()).toEqual([CLAN]);
    // The other readers still get the session (the epic watch's map read).
    expect(await withKeptGameSession(CLAN, async () => 'read')).toBe('read');
    // Not asked again on every tick: the interval counts from the unanswered ask.
    expect(await pollTick(t0 + POLL_TICK_MS)).toBe(0);
    expect(await pollTick(t0 + 2 * POLL_TICK_MS)).toBe(0);
    expect(failing.calls).toEqual([38000, 38003]);
    // Answered again: read, on the same session.
    state.fail = false;
    expect(await pollTick(t0 + POLL_IDLE_MS)).toBe(1);
    expect(failing.calls).toEqual([38000, 38003, 38000, 38003]);
    expect(listEventReads(CLAN, RUN)).toHaveLength(1);

    const empty = fakeClient({ left: 2, points: [], empty: true });
    keepGameSession(CLAN, empty.client);
    expect(await pollTick(t0 + 2 * POLL_IDLE_MS)).toBe(0);
    expect(empty.calls).toEqual([38000, 38003]);
    expect(keptSessionClans()).toEqual([CLAN]);
    expect(await pollTick(t0 + 2 * POLL_IDLE_MS + POLL_TICK_MS)).toBe(0);
    expect(empty.calls).toEqual([38000, 38003]);
    expect(listEventReads(CLAN, RUN)).toHaveLength(1);
  });

  it('a new scan session is asked at once, whatever the last one left unanswered', async () => {
    liveRun();
    const failing = fakeClient({ left: 2, points: [0], fail: true });
    keepGameSession(CLAN, failing.client);
    const t0 = Date.now();
    expect(await pollTick(t0)).toBe(0);
    const fresh = fakeClient({ left: 2, points: [700] });
    keepGameSession(CLAN, fresh.client);
    expect(await pollTick(t0 + POLL_TICK_MS)).toBe(1);
    expect(fresh.calls).toEqual([38000, 38003]);
  });

  // SK7, Dec 27 2026: its owner also plays the scanner account on their own
  // device, and their login ends the scan's session for the event service for
  // good ("Session is expired") while the map's 601 keeps answering on it.
  it('asks the event service nothing more on a session the game says has expired, and keeps it for the epic watch', async () => {
    liveRun();
    const dead = fakeClient({ left: 2, points: [0], expired: true });
    keepGameSession(CLAN, dead.client);
    const t0 = Date.now();
    const before = warned.length;
    expect(await pollTick(t0)).toBe(0);
    expect(dead.calls).toEqual([38000, 38003]);
    expect(warned.slice(before).filter((w) => w.startsWith(`Clan #${CLAN}: the game ended this session's event reads`))).toHaveLength(1);
    expect(keptSessionClans()).toEqual([CLAN]);
    expect(await withKeptGameSession(CLAN, async () => 'read')).toBe('read');
    // Never asked again on it, however long it is kept.
    for (let i = 1; i <= 6; i++) expect(await pollTick(t0 + i * POLL_IDLE_MS)).toBe(0);
    expect(dead.calls).toEqual([38000, 38003]);
    // The next scan's session is read at once.
    const fresh = fakeClient({ left: 2, points: [700] });
    keepGameSession(CLAN, fresh.client);
    expect(await pollTick(t0 + 7 * POLL_IDLE_MS)).toBe(1);
    expect(fresh.calls).toEqual([38000, 38003]);
  });

  // Every account of a competitive clan is played, so the sign-in that ends
  // the event reads is ordinary: the map still shows the Tin Man.
  it('follows the Tin Man on the map once the event reads expired, and never counts that as a points read', async () => {
    liveRun();
    const state = { left: 2, points: [700], boss: 77, expired: false };
    const c = fakeClient(state);
    const map = { up: [[7540, 10], [7541, 5]] as Array<[number, number]> | null, clan: 9001, asked: 0 };
    Object.assign(c.client, {
      clanId: 9001,
      async cities(ids: number[]): Promise<Frame> {
        map.asked++;
        if (!map.up) throw new Error('no 601 reply');
        const rec: Wire[] = Array.from({ length: 31 }, () => null);
        rec[0] = [ids[0]];
        rec[1] = [[1], [0], 6053, 1, nowSec() + 800, 0, 0, 0, 0, 0, 0, 0, 0, [1071, 573, 505]];
        rec[28] = [map.clan];
        rec[30] = map.up.map(([u, n]) => [u, n, 0]);
        return frame(601, [[[rec], []]]);
      },
      async mapTiles(): Promise<Frame> { return frame(312, []); },
    });
    getDb().prepare(`INSERT INTO game_clan_info (clan_id, game_clan_id, tag, name, capital_x, capital_y, realm, updated_at) VALUES (?, 9001, 'T', 'T', 554, 526, 1071, 'x')`).run(CLAN);
    keepGameSession(CLAN, c.client);
    const t0 = Date.now();
    await pollTick(t0);
    expect(listBossReads(CLAN, RUN)).toEqual([]); // the event reads still answer
    state.expired = true;
    await pollTick(t0 + POLL_TICK_MS);
    await pollTick(t0 + 2 * POLL_TICK_MS);
    expect(listBossReads(CLAN, RUN).map((r) => [r.objectId, r.bossId, r.stacks])).toEqual([[77, 6053, 2], [77, 6053, 2]]);
    map.up = null; // gone from his tile before his time: killed
    await pollTick(t0 + 3 * POLL_TICK_MS);
    expect(listBossReads(CLAN, RUN).at(-1)).toMatchObject({ objectId: 0, bossId: 6054 });
    expect(listEventReads(CLAN, RUN)).toHaveLength(1);
    expect(c.calls.filter((x) => x === 38003)).toHaveLength(2); // never asked again on it
  });

  it('a job that fails on the session (the epic watch, a chat token) still drops it', async () => {
    const { client } = fakeClient({ left: 2, points: [0] });
    keepGameSession(CLAN, client);
    await expect(withKeptGameSession(CLAN, async () => { throw new Error('no 312 reply (an empty reply)'); })).rejects.toThrow('no 312 reply');
    expect(keptSessionClans()).toEqual([]);
  });

  describe('a running Trial of Tartaros', () => {
    const TARTAROS = { eventType: 1022, run: 45, occurrence: 24 };
    const stage = (key = TARTAROS, title = 'Trial of Tartaros', endsInSec = 17 * 3600) => saveEventRun(CLAN, {
      type: key.eventType, run: key.run, occurrence: key.occurrence, state: 1, startsAt: nowSec() + endsInSec - 86_340, endsAt: nowSec() + endsInSec,
    }, { code: 'multistage', title });

    it('is read every ~10 minutes with one request, for the Sigil planner', async () => {
      stage();
      const { client, calls } = fakeClient({ left: 0, points: [185_640, 166_364] });
      keepGameSession(CLAN, client);
      expect(await pollTick()).toBe(1);
      expect(calls).toEqual([38003]);
      expect(listEventReads(CLAN, TARTAROS).map((r) => [r.source, r.members, r.totalPoints])).toEqual([['poll', 2, 352_004]]);
      expect(await pollTick(Date.now() + 60_000)).toBe(0);
      expect(await pollTick(Date.now() + POLL_TARTAROS_MS)).toBe(1);
      expect(calls).toEqual([38003, 38003]);
    });

    it('leaves the other days of Olympus, a stage that has ended, and a busy lane alone', async () => {
      const { client, calls } = fakeClient({ left: 0, points: [5000] });
      keepGameSession(CLAN, client);
      stage({ eventType: 1022, run: 43, occurrence: 24 }, 'Lava Fountain Trial');
      expect(await pollTick()).toBe(0);
      stage(TARTAROS, 'Trial of Tartaros', -60);
      expect(await pollTick()).toBe(0);
      stage();
      busy = true;
      expect(await pollTick()).toBe(0);
      expect(calls).toEqual([]);
      busy = false;
      expect(await pollTick()).toBe(1);
    });

    it('keeps the session when the reply is empty or missing, and asks again after the interval', async () => {
      stage();
      const state = { left: 0, points: [5000], empty: true, fail: false };
      const c = fakeClient(state);
      keepGameSession(CLAN, c.client);
      const t0 = Date.now();
      expect(await pollTick(t0)).toBe(0);
      expect(keptSessionClans()).toEqual([CLAN]);
      expect(await pollTick(t0 + POLL_TICK_MS)).toBe(0);
      expect(c.calls).toEqual([38003]);
      state.empty = false;
      state.fail = true;
      expect(await pollTick(t0 + POLL_TARTAROS_MS)).toBe(0);
      expect(c.calls).toEqual([38003, 38003]);
      expect(keptSessionClans()).toEqual([CLAN]);
      expect(listEventReads(CLAN, TARTAROS)).toEqual([]);
      state.fail = false;
      expect(await pollTick(t0 + 2 * POLL_TARTAROS_MS)).toBe(1);
    });
  });

  describe('closing reads of the season events', () => {
    const FURY = { eventType: 1022, run: 41, occurrence: 363 };
    const endingRun = (endsInSec: number, code = 'forest_raid_tournament', title = 'Forest Fury', key = FURY) => saveEventRun(CLAN, {
      type: key.eventType, run: key.run, occurrence: key.occurrence, state: 1, startsAt: nowSec() - 7200 + endsInSec, endsAt: nowSec() + endsInSec,
    }, { code, title });

    it('reads a season event once in its last minutes, with one request', async () => {
      endingRun(150);
      const { client, calls } = fakeClient({ left: 0, points: [4000, 2500, 0] });
      keepGameSession(CLAN, client);
      expect(await pollTick()).toBe(1);
      expect(calls).toEqual([38003]);
      expect(listEventReads(CLAN, FURY).map((r) => [r.source, r.members, r.totalPoints])).toEqual([['poll', 3, 6500]]);
      // Once is enough: the next tick, still before the end, leaves it.
      expect(await pollTick(Date.now() + POLL_TICK_MS)).toBe(0);
      expect(calls).toEqual([38003]);
    });

    it('leaves a run that ends later, one the closing read is not for, and one whose lane is busy', async () => {
      const { client, calls } = fakeClient({ left: 0, points: [4000] });
      keepGameSession(CLAN, client);
      endingRun(10 * 60); // ten minutes left
      expect(await pollTick()).toBe(0);
      endingRun(150, 'monster_kill_tournament', 'Beastslayer', { eventType: 1015, run: 6, occurrence: 90 });
      expect(await pollTick()).toBe(0);
      endingRun(150);
      busy = true;
      expect(await pollTick()).toBe(0);
      expect(calls).toEqual([]);
      busy = false;
      expect(await pollTick()).toBe(1); // the next tick, still before the end
    });

    it('keeps the session when the reply is empty or missing, and asks again on the next tick before the end', async () => {
      endingRun(150);
      const state = { left: 0, points: [4000], empty: true, fail: false };
      const c = fakeClient(state);
      keepGameSession(CLAN, c.client);
      const t0 = Date.now();
      expect(await pollTick(t0)).toBe(0);
      expect(keptSessionClans()).toEqual([CLAN]);
      state.empty = false;
      state.fail = true;
      expect(await pollTick(t0 + POLL_TICK_MS)).toBe(0);
      expect(keptSessionClans()).toEqual([CLAN]);
      state.fail = false;
      expect(await pollTick(t0 + 2 * POLL_TICK_MS)).toBe(1);
      expect(c.calls).toEqual([38003, 38003, 38003]);
      expect(listEventReads(CLAN, FURY).map((r) => r.totalPoints)).toEqual([4000]);
      // Past its end nothing more is asked.
      expect(await pollTick(t0 + 3 * POLL_TICK_MS)).toBe(0);
      expect(c.calls).toHaveLength(3);
    });

    it('on a session the game says has expired, names each run left without its closing read once and asks nothing more', async () => {
      endingRun(150);
      endingRun(160, 'forest_mine_tournament', 'Verdant Rebirth', { eventType: 1031, run: 1, occurrence: 361 });
      const c = fakeClient({ left: 0, points: [4000], expired: true });
      keepGameSession(CLAN, c.client);
      const t0 = Date.now();
      const before = warned.length;
      expect(await pollTick(t0)).toBe(0);
      expect(await pollTick(t0 + POLL_TICK_MS)).toBe(0);
      expect(c.calls).toEqual([38003]); // the first ask said so; the second run is never asked
      const lost = warned.slice(before).filter((w) => w.includes('ends without its closing read')).sort();
      expect(lost).toHaveLength(2);
      expect(lost[0]).toMatch(/^Clan #1: Forest Fury ends without its closing read — .*; it has no read$/);
      expect(lost[1]).toMatch(/^Clan #1: Verdant Rebirth ends without its closing read/);
      expect(listEventReads(CLAN, FURY)).toEqual([]);
    });

    it('one run left unanswered does not keep the next one ending from being read', async () => {
      endingRun(150);
      endingRun(160, 'forest_mine_tournament', 'Verdant Rebirth', { eventType: 1031, run: 1, occurrence: 361 });
      let n = 0;
      const client = {
        async eventStandings(): Promise<Frame> {
          if (n++ === 0) throw new Error('no 38003 reply (an empty reply)');
          return frame(38003, [[[[[100], 900, 1]]]]);
        },
      } as unknown as GameClient;
      keepGameSession(CLAN, client);
      expect(await pollTick()).toBe(1);
      expect(n).toBe(2);
    });
  });
});

describe('closingReadDue', () => {
  const END = Date.parse('2026-12-19T04:00:00Z') / 1000;
  const at = (minutesBefore: number) => END * 1000 - minutesBefore * 60_000;

  it('is due once the end is within the lead, unless read since then', () => {
    expect(closingReadDue(at(CLOSING_READ_LEAD_S / 60 + 1), END, null)).toBe(false);
    expect(closingReadDue(at(CLOSING_READ_LEAD_S / 60), END, null)).toBe(true);
    expect(closingReadDue(at(1), END, at(40))).toBe(true); // a scan's read 40 minutes out doesn't do
    expect(closingReadDue(at(3), END, at(3))).toBe(false); // just read as the window opened
  });

  it('is due again in the final seconds, to catch points scored after the first read', () => {
    // Read 2.5 min out (the first closing read), then the end nears.
    const firstRead = at(2.5);
    expect(closingReadDue(at(1), END, firstRead)).toBe(false); // still before the final window
    expect(closingReadDue(at(FINAL_CLOSING_LEAD_S / 60), END, firstRead)).toBe(true); // final window opens
    expect(closingReadDue(at(0.2), END, at(0.3))).toBe(false); // already read inside the final window
  });

  it('reads twice over a run of 30 s ticks: ~3 min out and within the final window', () => {
    for (let offset = 0; offset < 30; offset += 7) {
      const reads: number[] = [];
      let last: number | null = at(40); // a scan 40 min before
      for (let t = END * 1000 - CLOSING_READ_LEAD_S * 1000 - offset * 1000; t < END * 1000; t += 30_000) {
        if (closingReadDue(t, END, last)) { reads.push(t); last = t; }
      }
      expect(reads.length).toBe(2);
      expect(END * 1000 - reads[reads.length - 1]).toBeLessThanOrEqual(FINAL_CLOSING_LEAD_S * 1000);
    }
  });

  it('is never due at or after the end', () => {
    expect(closingReadDue(at(0), END, null)).toBe(false);
    expect(closingReadDue(at(-1), END, null)).toBe(false);
  });

  it('lands every tick schedule inside the window the Performance page counts as final', () => {
    // Ticks a minute apart, starting at any second: the first due tick is within the final window.
    for (let offset = 0; offset < 60; offset += 7) {
      let read: number | null = null;
      for (let t = at(30) + offset * 1000; t < END * 1000; t += POLL_TICK_MS) {
        if (closingReadDue(t, END, read)) read = t;
      }
      expect(read).not.toBeNull();
      expect(END * 1000 - read!).toBeLessThanOrEqual(FINAL_READ_WITHIN_S * 1000);
    }
  });
});

/**
 * Rise of the Ancients between scans (scheduler/event-poller.ts): reads are
 * never further apart than 10 minutes while the event runs (5 while a summon
 * scores), each is two requests on the session the last scan left, and the
 * poller never reads while the clan's lane is busy or scanning is paused; a
 * failing or empty read drops the session until the next scan. A season
 * event (config/season-events.ts) is read once more in its last minutes, and
 * a running Trial of Tartaros every ~10 minutes (the Sigil planner).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Frame, Wire } from '../../src/game-protocol/codec.js';
import type { GameClient } from '../../src/game-protocol/client.js';
import {
  POLL_ACTIVE_MS, POLL_IDLE_MS, POLL_TICK_MS, closingReadDue, dropAllGameSessions, keepGameSession, keptSessionClans,
  pollDue, pollTick, setPollGateForTest, type PollGate,
} from '../../src/scheduler/event-poller.js';
import { CLOSING_READ_LEAD_S, FINAL_READ_WITHIN_S } from '../../src/config/season-events.js';
import { listEventReads, saveEventRun } from '../../src/data/repositories/game-event-repo.js';
import { makeTestDb } from '../helpers/test-db.js';

describe('poll scheduling', () => {
  it('is due at once with no read, then at the interval (shorter while a summon scores)', () => {
    const t = Date.parse('2026-11-22T18:00:00Z');
    expect(pollDue(t, null, false)).toBe(true);
    expect(pollDue(t, t - 8 * 60_000, false)).toBe(false);
    expect(pollDue(t, t - 9.5 * 60_000, false)).toBe(true); // the last tick before 10 min
    expect(pollDue(t, t - 3 * 60_000, true)).toBe(false);
    expect(pollDue(t, t - 4.5 * 60_000, true)).toBe(true);
  });

  it('never leaves more than 10 minutes between reads while the event runs, 5 while a summon scores', () => {
    // A day of ticks once a minute; summons score 60–110 and 300–312 minutes in.
    const start = Date.parse('2026-11-22T17:00:00Z');
    const live = (t: number) => {
      const m = (t - start) / 60_000;
      return (m >= 60 && m < 110) || (m >= 300 && m < 312);
    };
    let last: number | null = null;
    const gaps: Array<{ gap: number; live: boolean }> = [];
    for (let t = start; t <= start + 24 * 60 * 60_000; t += POLL_TICK_MS) {
      if (pollDue(t, last, live(t))) {
        if (last !== null) gaps.push({ gap: t - last, live: live(t) && live(last) });
        last = t;
      }
    }
    expect(Math.max(...gaps.map((g) => g.gap))).toBeLessThanOrEqual(POLL_IDLE_MS);
    expect(Math.max(...gaps.filter((g) => g.live).map((g) => g.gap))).toBeLessThanOrEqual(POLL_ACTIVE_MS);
    // Cheap: about six reads an hour outside summons.
    expect(gaps.length).toBeLessThan(24 * 7 + 20);
  });
});

const frame = (type: number, body: Wire[]): Frame => ({ type, seq: 1, head: [type, 1], body, children: [], events: [] });

/** A stand-in for the game client: the window header and the standings, from `state`. */
function fakeClient(state: { left: number; points: number[]; fail?: boolean; empty?: boolean }) {
  const calls: number[] = [];
  const client = {
    async eventProgress(): Promise<Frame> {
      calls.push(38000);
      if (state.fail) throw new Error('no 38000 reply');
      return frame(38000, [[[242, 6053, state.left, 0, [0], [0, 0, 0]], { 1: [17, 80015], 2: [2, 6156], 3: [12, 40235] }]]);
    },
    async eventStandings(): Promise<Frame> {
      calls.push(38003);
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
    const { client, calls } = fakeClient({ left: 1, points: [5000, 3000] });
    keepGameSession(CLAN, client);
    expect(await pollTick()).toBe(1);
    expect(calls).toEqual([38000, 38003]);
    const reads = listEventReads(CLAN, RUN);
    expect(reads.map((r) => [r.source, r.summonsLeft, r.summonsMax, r.summonsUsed, r.members, r.totalPoints])).toEqual([
      ['poll', 1, 2, 1, 2, 8000],
    ]);
    // Not due again a minute later; due once the interval has passed.
    expect(await pollTick(Date.now() + 60_000)).toBe(0);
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

  it('reads nothing and forgets every session while scanning is paused (the login bridge)', async () => {
    liveRun();
    const { client, calls } = fakeClient({ left: 2, points: [0] });
    keepGameSession(CLAN, client);
    paused = true;
    expect(await pollTick()).toBe(0);
    expect(calls).toEqual([]);
    expect(keptSessionClans()).toEqual([]);
  });

  it('drops the session when a read fails or comes back empty, until the next scan keeps a new one', async () => {
    liveRun();
    const failing = fakeClient({ left: 2, points: [0], fail: true });
    keepGameSession(CLAN, failing.client);
    expect(await pollTick()).toBe(0);
    expect(keptSessionClans()).toEqual([]);

    const empty = fakeClient({ left: 2, points: [], empty: true });
    keepGameSession(CLAN, empty.client);
    expect(await pollTick()).toBe(0);
    expect(empty.calls).toEqual([38000, 38003]);
    expect(keptSessionClans()).toEqual([]);
    expect(listEventReads(CLAN, RUN)).toEqual([]);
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
      expect(await pollTick(Date.now() + POLL_IDLE_MS)).toBe(1);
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

    it('drops the session when the reply is empty', async () => {
      stage();
      const empty = fakeClient({ left: 0, points: [], empty: true });
      keepGameSession(CLAN, empty.client);
      expect(await pollTick()).toBe(0);
      expect(keptSessionClans()).toEqual([]);
      expect(listEventReads(CLAN, TARTAROS)).toEqual([]);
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

    it('drops the session when the reply is empty', async () => {
      endingRun(150);
      const empty = fakeClient({ left: 0, points: [], empty: true });
      keepGameSession(CLAN, empty.client);
      expect(await pollTick()).toBe(0);
      expect(keptSessionClans()).toEqual([]);
      expect(listEventReads(CLAN, FURY)).toEqual([]);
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
    expect(closingReadDue(at(1), END, at(2))).toBe(false);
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

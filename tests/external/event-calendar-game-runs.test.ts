import { afterEach, describe, expect, it, vi } from 'vitest';

// Gifts of the Forest (Seasonal Kingdoms) is timed by the game, not the feed:
// its weekly runs touch (Day 7/7 ends on the instant Day 1/7 begins), so the
// feed's rows would fuse into one season-long run. Its windows are the clan's
// own stored runs (game_event_runs, code battle_pass_forest), as the game
// timed them — the start taken back to the reset the game opened it a few
// seconds after.

vi.mock('../../src/data/repositories/session-repo.js', () => ({
  getFirstCompletedAtOrAfter: vi.fn(() => '2030-01-01T00:00:00.000Z'),
}));
vi.mock('../../src/data/repositories/event-repo.js', () => ({
  getEventDataStart: vi.fn(() => null),
}));
vi.mock('../../src/data/repositories/event-schedule-repo.js', () => ({
  listArchivedRuns: vi.fn(() => []),
  listCorrections: vi.fn(() => []),
  setCorrection: vi.fn(),
  syncArchivedRuns: vi.fn(),
}));
vi.mock('../../src/data/repositories/clan-repo.js', () => ({
  clanCalendarRealm: vi.fn((id: number) => (id === 5 ? 'season' : 'default')),
  listClans: vi.fn(() => []),
}));
vi.mock('../../src/data/repositories/game-event-repo.js', () => ({
  listRunSpansByCode: vi.fn(() => []),
  listRunsByCode: vi.fn(() => []),
}));
// The newest event list a scan stored (24001): `[[[[type, run], occurrence, state, endsAt, …, startsAt]]]`.
vi.mock('../../src/data/repositories/game-protocol-repo.js', () => ({
  latestRawSnapshot: vi.fn(() => null),
}));

const sec = (iso: string) => Date.parse(iso) / 1000;
// SK7's runs as stored on prod (Dec 2026): each opened seconds after 17:00.
const RUNS = [
  { startsAt: sec('2026-12-01T17:01:09Z'), endsAt: sec('2026-12-08T17:00:00Z') },
  { startsAt: sec('2026-12-08T17:01:04Z'), endsAt: sec('2026-12-15T17:00:00Z') },
  { startsAt: sec('2026-12-15T17:00:44Z'), endsAt: sec('2026-12-22T17:00:00Z') },
];

// Doomtree Invasion's 2-hour runs (SK7, Dec 2026), two of them on one game day.
const DOOMTREE = [
  { startsAt: sec('2026-12-17T10:00:02Z'), endsAt: sec('2026-12-17T12:00:00Z') },
  { startsAt: sec('2026-12-18T02:00:03Z'), endsAt: sec('2026-12-18T04:00:00Z') },
  { startsAt: sec('2026-12-18T14:00:02Z'), endsAt: sec('2026-12-18T16:00:00Z') },
  { startsAt: sec('2026-12-19T10:00:02Z'), endsAt: sec('2026-12-19T12:00:00Z') },
];

// SK7's stored list after the Dec 19 10:00 run: Doomtree waits (state 2) from
// that run's end until the next opens, Dec 20 14:00; Forest Blade (1025, 13) is on.
const EVENT_LIST = [[[
  [[1025, 5], 362, 2, sec('2026-12-20T14:00:00Z'), 0, 0, 0, sec('2026-12-19T12:00:00Z')],
  [[1025, 13], 221, 1, sec('2026-12-19T16:00:00Z'), 0, 0, 0, sec('2026-12-19T14:00:04Z')],
  [[1016, 6], 0, 2, 4294967295, 0, 0, 0, sec('2024-11-13T10:11:13Z')],
]]];

async function load(now: string) {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse(now));
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no feed for a game-timed event'); }));
  const runs = await import('../../src/data/repositories/game-event-repo.js');
  vi.mocked(runs.listRunSpansByCode).mockImplementation((clanId: number, code: string) =>
    (clanId !== 5 ? [] : code === 'battle_pass_forest' ? RUNS : code === 'sk3_raid_epic' ? DOOMTREE : []));
  vi.mocked(runs.listRunsByCode).mockImplementation((clanId: number, code: string) =>
    (clanId === 5 && code === 'sk3_raid_epic'
      ? [...DOOMTREE].reverse().map((r, i) => ({ eventType: 1025, run: 5, occurrence: 362 - i, code, title: 'Doomtree Invasion', ...r, firstSeen: '', lastRead: '' }))
      : []));
  const raw = await import('../../src/data/repositories/game-protocol-repo.js');
  vi.mocked(raw.latestRawSnapshot).mockImplementation((clanId: number) => (clanId === 5 ? { capturedAt: now, body: EVENT_LIST } : null));
  return import('../../src/external/event-calendar.js');
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Gifts of the Forest windows', () => {
  it('are the clan\'s own runs, newest first, each from its reset to the next', async () => {
    const cal = await load('2026-12-19T12:00:00Z');
    const occ = await cal.getEventOccurrences('gifts-of-the-forest', 5);
    expect(occ.map((o) => [o.from, o.to, o.isCurrent, o.estimated])).toEqual([
      ['2026-12-15T17:00:00.000Z', '2026-12-22T17:00:00.000Z', true, false],
      ['2026-12-08T17:00:00.000Z', '2026-12-15T17:00:00.000Z', false, false],
      ['2026-12-01T17:00:00.000Z', '2026-12-08T17:00:00.000Z', false, false],
    ]);
    // Back to back, so never stretched to the scan after the reset (the mock
    // would answer with a scan in 2030): that would take the next week's chests.
    expect(occ[1].to).toBe(occ[0].from);
    expect(occ[2].label).toBe('Dec 1–7');
  });

  it('count down to the reset of the run on now, and are never "live"', async () => {
    const cal = await load('2026-12-19T12:00:00Z');
    const s = await cal.getEventSchedule('gifts-of-the-forest', 5);
    expect(s).toEqual({ next: null, live: false, cycleEndsAt: '2026-12-22T17:00:00.000Z' });
  });

  it('are none for a clan the game never showed the event (a normal kingdom)', async () => {
    const cal = await load('2026-12-19T12:00:00Z');
    expect(await cal.getEventOccurrences('gifts-of-the-forest', 2)).toEqual([]);
    expect(await cal.getEventSchedule('gifts-of-the-forest', 2)).toEqual({ next: null, live: false, cycleEndsAt: null });
    // No clan, no runs: nothing to read them from.
    expect(await cal.getEventOccurrences('gifts-of-the-forest')).toEqual([]);
  });

  it('have no run on in the gap between two seasons', async () => {
    const cal = await load('2026-12-23T12:00:00Z');
    const s = await cal.getEventSchedule('gifts-of-the-forest', 5);
    expect(s.cycleEndsAt).toBeNull();
    const occ = await cal.getEventOccurrences('gifts-of-the-forest', 5);
    expect(occ.every((o) => !o.isCurrent)).toBe(true);
  });
});

describe("a Seasonal Kingdom's 2-hour events (Doomtree Invasion)", () => {
  it('are the clan\'s own runs, each labelled by its start, live while one is on', async () => {
    const cal = await load('2026-12-19T11:00:00Z');
    const occ = await cal.getEventOccurrences('doomtree-invasion', 5);
    expect(occ.map((o) => [o.from, o.resetAt, o.isCurrent, o.label])).toEqual([
      ['2026-12-19T10:00:00.000Z', '2026-12-19T12:00:00.000Z', true, 'Dec 19 10:00 UTC'],
      ['2026-12-18T14:00:00.000Z', '2026-12-18T16:00:00.000Z', false, 'Dec 18 14:00 UTC'],
      ['2026-12-18T02:00:00.000Z', '2026-12-18T04:00:00.000Z', false, 'Dec 18 02:00 UTC'],
      ['2026-12-17T10:00:00.000Z', '2026-12-17T12:00:00.000Z', false, 'Dec 17 10:00 UTC'],
    ]);
    // Not back to back: a finished run takes in the scan after its end (the
    // mock's is in 2030), never past the next run's start.
    expect(occ[2].to).toBe(occ[1].from);
    expect(await cal.getEventSchedule('doomtree-invasion', 5)).toEqual({ next: null, live: true, cycleEndsAt: null });
  });

  it('between runs, say when the next opens: the game lists the event as waiting until then', async () => {
    const cal = await load('2026-12-19T13:00:00Z');
    expect(await cal.getEventSchedule('doomtree-invasion', 5)).toEqual({
      next: {
        from: '2026-12-20T14:00:00.000Z', to: '2026-12-20T16:00:00.000Z', resetAt: '2026-12-20T16:00:00.000Z',
        label: 'Dec 20 14:00 UTC', isCurrent: false, estimated: false,
      },
      live: false,
      cycleEndsAt: null,
    });
    expect((await cal.getEventOccurrences('doomtree-invasion', 5)).every((o) => !o.isCurrent)).toBe(true);
  });

  it('know no next run once the listed start has passed, nor for a clan with no list', async () => {
    const cal = await load('2026-12-20T15:00:00Z');
    expect((await cal.getEventSchedule('doomtree-invasion', 5)).next).toBeNull();
    expect((await cal.getEventSchedule('doomtree-invasion', 2)).next).toBeNull();
  });
});

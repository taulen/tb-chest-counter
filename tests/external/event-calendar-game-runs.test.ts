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
}));

const sec = (iso: string) => Date.parse(iso) / 1000;
// SK7's runs as stored on prod (Dec 2026): each opened seconds after 17:00.
const RUNS = [
  { startsAt: sec('2026-12-01T17:01:09Z'), endsAt: sec('2026-12-08T17:00:00Z') },
  { startsAt: sec('2026-12-08T17:01:04Z'), endsAt: sec('2026-12-15T17:00:00Z') },
  { startsAt: sec('2026-12-15T17:00:44Z'), endsAt: sec('2026-12-22T17:00:00Z') },
];

async function load(now: string) {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse(now));
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no feed for a game-timed event'); }));
  const runs = await import('../../src/data/repositories/game-event-repo.js');
  vi.mocked(runs.listRunSpansByCode).mockImplementation((clanId: number, code: string) =>
    (clanId === 5 && code === 'battle_pass_forest' ? RUNS : []));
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

/**
 * The weekly goal over time must read the same on the server and in the
 * browser.
 *
 * utils/weekly-goal.ts (Performance page, Discord /me) and
 * web/public/lib/weekly-goal.js (Leaderboard, share page, Analytics, profile)
 * both decide which goal a past window was played under. If they drifted, the
 * Performance page could call a week a miss that the Leaderboard showed green.
 *
 * Pure — reads no database and starts no server — so it runs in npm run guards.
 */
import { describe, it, expect } from 'vitest';
import * as server from '../../src/utils/weekly-goal.js';
// Plain ESM; its only import (lib/period.js) touches no DOM at import time.
import * as client from '../../src/web/public/lib/weekly-goal.js';

const HISTORY: server.WeeklyGoalStep[] = [
  { from: '2026-08-16', weeklyPoints: 25_000 },
  { from: '2026-09-13', weeklyPoints: 30_000 },
  { from: '2026-10-04', weeklyPoints: null },
  { from: '2026-10-11', weeklyPoints: 35_000 },
];

const DAYS = ['2026-01-01', '2026-08-15', '2026-08-16', '2026-09-12', '2026-09-13', '2026-10-04', '2026-10-10', '2026-10-11', '2027-01-01'];
const RANGES: Array<[string, string]> = [
  ['2026-08-16', '2026-08-22'],
  ['2026-09-01', '2026-09-30'],
  ['2026-10-01', '2026-10-31'],
  ['2026-10-04', '2026-10-10'],
  ['2026-01-01', '2026-12-31'],
];

describe('weekly goal history: server and client agree', () => {
  it('on the goal in force on any day', () => {
    for (const day of DAYS) {
      expect(client.weeklyGoalOn(HISTORY, day), day).toBe(server.weeklyGoalOn(HISTORY, day));
    }
  });

  it('on the blended goal of any window', () => {
    for (const [from, to] of RANGES) {
      expect(client.meanWeeklyGoal(HISTORY, from, to), `${from}..${to}`)
        .toBe(server.meanWeeklyGoal(HISTORY, from, to));
      for (const current of [null, 35_000]) {
        expect(client.weeklyGoalForDays(current, HISTORY, from, to))
          .toBe(server.weeklyGoalForDays(current, HISTORY, from, to));
      }
    }
  });
});

describe('weekly goal history', () => {
  it('keeps a finished week on the goal it was played under', () => {
    expect(server.weeklyGoalOn(HISTORY, '2026-09-12')).toBe(25_000);
    expect(server.weeklyGoalOn(HISTORY, '2026-09-13')).toBe(30_000);
    expect(server.weeklyGoalOn(HISTORY, '2026-10-12')).toBe(35_000);
  });

  it('holds weeks before the first recorded change to the first goal', () => {
    expect(server.weeklyGoalOn(HISTORY, '2026-01-01')).toBe(25_000);
  });

  it('has no goal for a week the goal was cleared', () => {
    expect(server.meanWeeklyGoal(HISTORY, '2026-10-04', '2026-10-10')).toBeNull();
  });

  it('blends a window that straddles a raise by its days', () => {
    // Sep 1–12 at 25,000 (12 days), Sep 13–30 at 30,000 (18 days).
    expect(server.meanWeeklyGoal(HISTORY, '2026-09-01', '2026-09-30'))
      .toBe(Math.round((12 * 25_000 + 18 * 30_000) / 30));
  });


  it('is off entirely when the clan has no goal now, and is today’s number without history', () => {
    expect(server.weeklyGoalForDays(null, HISTORY, '2026-09-13', '2026-09-19')).toBeNull();
    expect(server.weeklyGoalForDays(35_000, [], '2026-09-13', '2026-09-19')).toBe(35_000);
  });
});

// ─── One member's goal: only the time they were in the clan ───

const DAY = 86_400_000;
const FROM = Date.parse('2026-11-22T17:00:00Z');
const TO = FROM + 7 * DAY;
const AWAYS: Array<server.AwaySpan | null> = [
  null,
  { from: null, to: FROM - DAY }, // joined before the week
  { from: null, to: FROM + 3 * DAY }, // first join on day 4
  { from: null, to: FROM + 3.5 * DAY + 3_600_000 },
  { from: FROM + DAY, to: FROM + 4 * DAY }, // left on day 2, back on day 5
  { from: FROM - 10 * DAY, to: FROM + 2 * DAY }, // away since before the week
  { from: null, to: TO }, // joined as the week ended
  { from: null, to: TO + DAY },
];
const NOWS = [null, FROM - DAY, FROM, FROM + DAY, FROM + 3.25 * DAY, FROM + 5 * DAY, TO - 1, TO, TO + DAY];

describe('a member’s own goal: server and client agree', () => {
  it('on every goal, time away and moment', () => {
    for (const goal of [null, 35_000, 5_000, 1]) {
      for (const away of AWAYS) {
        for (const now of NOWS) {
          expect(client.memberGoalFor(goal, FROM, TO, away, now), JSON.stringify({ goal, away, now }))
            .toEqual(server.memberGoalFor(goal, FROM, TO, away, now));
        }
      }
    }
  });
});

describe('a member’s own goal', () => {
  it('is the window’s goal and pace mark, to the point, for a member there all along', () => {
    for (const away of [null, { from: null, to: FROM - DAY }]) {
      const own = server.memberGoalFor(35_000, FROM, TO, away, FROM + 2 * DAY);
      expect(own).toEqual({ goal: 35_000, pace: Math.round(35_000 * (2 / 7)), inClan: true, partial: false });
    }
  });

  it('counts only from a first join partway through, with the pace mark from the join', () => {
    // Joined at the start of day 4: 4 of 7 days left.
    const own = server.memberGoalFor(35_000, FROM, TO, { from: null, to: FROM + 3 * DAY }, FROM + 5 * DAY);
    expect(own.goal).toBe(20_000);
    expect(own.pace).toBe(10_000); // two days in, at 5,000 a day
    expect(own.partial).toBe(true);
    expect(server.memberGoalFor(35_000, FROM, TO, { from: null, to: FROM + 3 * DAY }, FROM + 3 * DAY).pace).toBe(0);
  });

  it('leaves out the time a returning member was away, and nothing before it', () => {
    // Away day 2 → day 5: 3 of the 7 days.
    expect(server.memberGoalFor(35_000, FROM, TO, { from: FROM + DAY, to: FROM + 4 * DAY }, null).goal).toBe(20_000);
  });

  it('has no goal in a window the member was not in at all', () => {
    for (const away of [{ from: null, to: TO }, { from: null, to: TO + DAY }]) {
      expect(server.memberGoalFor(35_000, FROM, TO, away, null)).toEqual({ goal: null, pace: null, inClan: false, partial: false });
    }
  });

  it('has no pace once the window has ended, or when the caller says so', () => {
    expect(server.memberGoalFor(35_000, FROM, TO, { from: null, to: FROM + 3 * DAY }, TO).pace).toBeNull();
    expect(server.memberGoalFor(35_000, FROM, TO, null, null).pace).toBeNull();
  });
});

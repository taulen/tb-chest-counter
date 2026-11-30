/**
 * The clan's weekly points goal over time, for the pages that colour a past
 * window against it (Leaderboard, share page, Analytics, member profile).
 *
 * Mirrors src/utils/weekly-goal.ts — read the rationale there. In short: each
 * step is "from this game day on, the weekly goal is N", a change covers the
 * whole week it was made in, and a finished week keeps the goal it was played
 * under. tests/config/weekly-goal-parity.test.ts runs both on the same cases.
 *
 * `goal` everywhere below is the /api/leaderboard/goal shape:
 * `{ weeklyPoints, history: [{ from, weeklyPoints }] }`.
 * The share page builds the same shape from its /clan response.
 *
 * Amber has no setting: it is "on pace" against the clock (pacePointsFor in
 * lib/leaderboard-render.js), so nothing here deals with it.
 */
import { computeGameWindowDates } from './period.js';

const DAY_MS = 86_400_000;

function usable(n) {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null;
}

function stepOn(history, day) {
  if (!Array.isArray(history) || history.length === 0) return null;
  let found = history[0];
  for (const step of history) {
    if (step.from > day) break;
    found = step;
  }
  return found;
}

/** The weekly goal in force on a game day (YYYY-MM-DD), or null. */
export function weeklyGoalOn(history, day) {
  return usable(stepOn(history, day)?.weeklyPoints);
}

/** The day-weighted mean weekly goal across [fromDay, toDay], or null. */
export function meanWeeklyGoal(history, fromDay, toDay) {
  const start = Date.parse(`${fromDay}T00:00:00Z`);
  const end = Date.parse(`${toDay}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end) || !Array.isArray(history) || history.length === 0) return null;
  let sum = 0;
  let days = 0;
  for (let ms = start; ms <= end; ms += DAY_MS) {
    const goal = weeklyGoalOn(history, new Date(ms).toISOString().slice(0, 10));
    if (goal !== null) {
      sum += goal;
      days += 1;
    }
  }
  return days ? Math.round(sum / days) : null;
}

/** The weekly goal to judge [fromDay, toDay] by; null when the clan has none. */
export function weeklyGoalForDays(current, history, fromDay, toDay) {
  if (usable(current) === null) return null;
  if (!Array.isArray(history) || history.length === 0) return current;
  return meanWeeklyGoal(history, fromDay, toDay);
}

/**
 * The WEEKLY goal a (period, offset) window is judged against — feed it to
 * scaleGoalForPeriod() for the window's own target. Last week at offset 1 gets
 * last week's goal, not this one's. 'all' returns the current goal, which
 * scaleGoalForPeriod then drops (All Time has no length to price a goal for).
 */
export function weeklyGoalForWindow(goal, period, offset, rolloverHr, weekStart) {
  const current = usable(goal?.weeklyPoints);
  if (current === null) return null;
  const dates = computeGameWindowDates(period, offset || 0, rolloverHr, weekStart);
  if (!dates) return current;
  return weeklyGoalForDays(current, goal.history, dates.from, dates.to);
}

// ─── One member's goal: only the time they were in the clan ───
// Mirrors memberGoalFor in src/utils/weekly-goal.ts (rationale there). `away`
// is a leaderboard row's (or a profile's) `away`: `{ from, to }` in epoch ms,
// `from` null for a first join; null when never away.

/** Ms of [fromMs, toMs) the member spent out of the clan. */
export function awayMsIn(fromMs, toMs, away) {
  if (!away) return 0;
  const start = Math.max(fromMs, away.from ?? -Infinity);
  return Math.max(0, Math.min(toMs, away.to) - start);
}

/**
 * One member's `{ goal, pace, inClan, partial }` for the window [fromMs, toMs):
 * the window's goal (`goalPts`) priced for the time they were in the clan, and
 * a pace mark that runs from their join. Whole-window members get `goalPts`
 * and the window's own pace mark unchanged. `nowMs` null: no pace (the caller
 * knows the window has ended).
 */
export function memberGoalFor(goalPts, fromMs, toMs, away, nowMs) {
  const goal = usable(goalPts);
  const len = toMs - fromMs;
  if (!(len > 0)) return { goal, pace: null, inClan: true, partial: false };
  const awayMs = awayMsIn(fromMs, toMs, away);
  const inClan = awayMs < len;
  if (goal === null || !inClan) return { goal: null, pace: null, inClan, partial: false };
  const partial = awayMs > 0;
  const own = partial ? Math.max(1, Math.round(goal * ((len - awayMs) / len))) : goal;
  let pace = null;
  if (nowMs !== null && nowMs !== undefined && nowMs >= fromMs && nowMs < toMs) {
    // goal × share, as pacePointsFor (lib/leaderboard-render.js) rounds it.
    const inSoFar = Math.max(0, nowMs - fromMs - awayMsIn(fromMs, nowMs, away));
    pace = Math.round(goal * (inSoFar / len));
  }
  return { goal: own, pace, inClan, partial };
}

/**
 * memberGoalFor for a window as the pages hold it (`{ from, to }` ISO, or null
 * for All Time, which has no goal): a row's own goal and pace.
 */
export function memberGoalForWindow(goalPts, win, away, nowMs = Date.now()) {
  if (!win) return { goal: null, pace: null, inClan: true, partial: false };
  return memberGoalFor(goalPts, Date.parse(win.from), Date.parse(win.to), away, nowMs);
}

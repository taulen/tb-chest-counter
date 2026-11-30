/**
 * A clan's weekly points goal over time.
 *
 * Admins raise the goal every so often — 30,000 one week, 35,000 the next — and
 * a finished week has to be judged against the goal it was played under, not
 * today's. Until v93 the clan held one number, so raising it quietly turned
 * every earlier week a member had cleared at 30,000 into a miss.
 *
 * Each step reads "from this game day on, the weekly goal is N" (null: no
 * goal). `from` is the first game day of the week the change was made in
 * (data/goal-history.ts), so a change covers the whole week it was made in —
 * the week the Leaderboard was already colouring with it — and every week
 * after, never a week before. Before the first recorded step the first step's
 * value applies: that is the oldest goal anyone set, and the closest thing
 * there is to what those weeks were played under.
 *
 * Pure, and mirrored in web/public/lib/weekly-goal.js;
 * tests/config/weekly-goal-parity.test.ts runs both on the same cases.
 */

export interface WeeklyGoalStep {
  /** First game day (YYYY-MM-DD) the value applies to. */
  from: string;
  weeklyPoints: number | null;
}

// No amber percent any more (Nov 20 2026): amber is "on pace", judged against
// the clock, not a share of the goal. The v94 amber_pct columns stay on disk,
// unread — docs/performance-page.md#weekly-goal-history.

const DAY_MS = 86_400_000;

function usable(n: number | null | undefined): number | null {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null;
}

/** The step in force on a game day; the first step before it begins. */
function stepOn(history: readonly WeeklyGoalStep[], day: string): WeeklyGoalStep | null {
  if (history.length === 0) return null;
  let found = history[0];
  for (const step of history) {
    if (step.from > day) break;
    found = step;
  }
  return found;
}

/** The weekly goal in force on a game day, or null when there was none. */
export function weeklyGoalOn(history: readonly WeeklyGoalStep[], day: string): number | null {
  return usable(stepOn(history, day)?.weeklyPoints);
}


/**
 * The mean weekly goal across the game days [fromDay, toDay], rounded, or null
 * when none of them had a goal. A week is a single value (steps start on a week
 * boundary); a month or a year that straddles a raise gets the day-weighted
 * blend, so two weeks at 30,000 and two at 35,000 price the month at 32,500 a
 * week rather than pretending the whole month was played under either.
 */
export function meanWeeklyGoal(history: readonly WeeklyGoalStep[], fromDay: string, toDay: string): number | null {
  const start = Date.parse(`${fromDay}T00:00:00Z`);
  const end = Date.parse(`${toDay}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end) || history.length === 0) return null;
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

/**
 * The weekly goal to judge [fromDay, toDay] by. `current` is the clan's goal as
 * resolveWeeklyGoalPoints() reads it — null switches the whole feature off, past
 * windows included, exactly as before. A clan with no recorded steps keeps the
 * one number it has.
 */
export function weeklyGoalForDays(
  current: number | null,
  history: readonly WeeklyGoalStep[],
  fromDay: string,
  toDay: string,
): number | null {
  if (usable(current) === null) return null;
  if (history.length === 0) return current;
  return meanWeeklyGoal(history, fromDay, toDay);
}

// ─── One member's goal: only the time they were in the clan ───
//
// A member who joins on Wednesday is not held to the whole week (Nov 30 2026,
// at the clan's request): their goal for any window is the window's goal priced
// for the part of it they were in the clan, and their pace mark runs from their
// join. A returning member's time away (their recorded leave → their rejoin)
// is left out the same way. Everyone in the clan for the whole window gets
// exactly the clan's goal and pace, to the point.

/**
 * The time before a member's current stint when they were out of the clan
 * (epoch ms): `from` null for a first join (never in the clan before), else the
 * leave the return follows; `to` is the join. Null when they were never away as
 * far as the site knows. data/goal-stints.ts reads it from the Joins & leaves.
 */
export interface AwaySpan {
  from: number | null;
  to: number;
}

/** Ms of [fromMs, toMs) the member spent out of the clan. */
export function awayMsIn(fromMs: number, toMs: number, away: AwaySpan | null | undefined): number {
  if (!away) return 0;
  const start = Math.max(fromMs, away.from ?? -Infinity);
  return Math.max(0, Math.min(toMs, away.to) - start);
}

export interface MemberGoal {
  /** Their goal for the window; null when it has none, or they weren't in the clan for any of it. */
  goal: number | null;
  /** Their pace mark now; null unless the window is running (and has a goal). */
  pace: number | null;
  /** False when they were not in the clan at any point of the window. */
  inClan: boolean;
  /** True when their goal is cut for time out of the clan. */
  partial: boolean;
}

/**
 * One member's goal and pace for the window [fromMs, toMs), given the window's
 * goal (`goalPts`, already scaled to the period) and their time away.
 *
 * The cut is by exact time, not whole days: the goal is a flat rate over the
 * window, so joining at 16:00 on the window's fourth day leaves a goal for the
 * hours that remained. The pace mark is the same rate over the time they have
 * been in the clan so far, so a member who joined an hour ago is on pace with
 * an hour's worth of points. `nowMs` null: no pace (the window has ended).
 */
export function memberGoalFor(
  goalPts: number | null,
  fromMs: number,
  toMs: number,
  away: AwaySpan | null | undefined,
  nowMs: number | null,
): MemberGoal {
  const goal = usable(goalPts);
  const len = toMs - fromMs;
  if (!(len > 0)) return { goal, pace: null, inClan: true, partial: false };
  const awayMs = awayMsIn(fromMs, toMs, away);
  const inClan = awayMs < len;
  if (goal === null || !inClan) return { goal: null, pace: null, inClan, partial: false };
  const partial = awayMs > 0;
  const own = partial ? Math.max(1, Math.round(goal * ((len - awayMs) / len))) : goal;
  let pace: number | null = null;
  if (nowMs !== null && nowMs >= fromMs && nowMs < toMs) {
    // goal × share, as pacePointsFor (lib/leaderboard-render.js) rounds it.
    const inSoFar = Math.max(0, nowMs - fromMs - awayMsIn(fromMs, nowMs, away));
    pace = Math.round(goal * (inSoFar / len));
  }
  return { goal: own, pace, inClan, partial };
}

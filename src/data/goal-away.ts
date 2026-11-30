/**
 * Each member's time out of the clan before their current stint, so a member
 * who joined partway through a window is judged on their own goal for it — the
 * window's goal priced for the time they were in the clan (memberGoalFor in
 * utils/weekly-goal.ts; docs/performance-page.md#joined-partway).
 *
 * Read off the Joins & leaves (data/roster-changes.ts), so the goal and My Clan
 * → Joins & leaves can never disagree about when someone joined:
 *
 *   joined     a first join (the site never had them on the roster before the
 *              game's join time): away for all time before it.
 *   returned   back after a recorded leave: away from that leave to the join.
 *              A return the site has no leave for (seen on the roster before,
 *              the departure never recorded) counts as never away — it can't
 *              say for how long, so it judges them as before.
 *
 * A member with no game join time (no game link, or the game never gave one)
 * is never away either: the whole window's goal, as before.
 */
import { buildRosterChanges, type RosterChange } from './roster-changes.js';
import { loadRosterSources } from './repositories/roster-changes-repo.js';
import { loadConfig } from '../config/index.js';
import { cached, invalidate } from '../utils/ttl-cache.js';
import type { AwaySpan } from '../utils/weekly-goal.js';

/** A join shows within a scan; the member sync drops the entry as soon as it runs. */
const CACHE_TTL_MS = 60_000;
const cacheKey = (clanId: number) => `goalAway:${clanId}`;

/** memberId → their time away before the current stint; absent when never away. */
export function awaySpansFrom(changes: readonly RosterChange[]): Map<number, AwaySpan> {
  const out = new Map<number, AwaySpan>();
  const done = new Set<number>();
  // Newest first: a member's first game join here is their current stint.
  for (const c of changes) {
    if (c.memberId === null || c.source !== 'game' || done.has(c.memberId)) continue;
    if (c.kind !== 'joined' && c.kind !== 'returned') continue;
    done.add(c.memberId);
    const to = Date.parse(c.at);
    if (!Number.isFinite(to)) continue;
    if (c.kind === 'joined') {
      out.set(c.memberId, { from: null, to });
      continue;
    }
    const from = c.prevLeftAt ? Date.parse(c.prevLeftAt) : NaN;
    if (Number.isFinite(from) && from < to) out.set(c.memberId, { from, to });
  }
  return out;
}

/** The clan's members' time away, cached briefly (a few hundred rows a read). */
export function getGoalAwaySpans(clanId: number): Map<number, AwaySpan> {
  return cached(cacheKey(clanId), CACHE_TTL_MS, () =>
    awaySpansFrom(buildRosterChanges(loadRosterSources(clanId), loadConfig().gameDayRolloverUtcHour)));
}

/** One member's time away, or null when never away. */
export function getGoalAwaySpan(clanId: number, memberId: number): AwaySpan | null {
  return getGoalAwaySpans(clanId).get(memberId) ?? null;
}

/** The member sync calls this: a join or a leave it just read shows at once. */
export function invalidateGoalAwaySpans(clanId: number): void {
  invalidate(cacheKey(clanId));
}

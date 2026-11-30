// Shared leaderboard query logic. Used by both the authenticated
// /api/leaderboard and the public-share /api/public/:token/leaderboard
// route — keeping the query/filter/re-rank semantics in one place so
// the two endpoints can never disagree about what the leaderboard
// looks like for a given window.

import type { Request } from 'express';
import { getLeaderboard } from '../../data/repositories/chest-repo.js';
import { getLatestMightByMember } from '../../data/repositories/might-repo.js';
import { getGuardsSummaries } from '../../data/repositories/guards-repo.js';
import { getGoldPassStatuses } from '../../data/repositories/gold-pass-repo.js';
import { listSiteContacts, type SiteContacts } from '../../data/repositories/user-repo.js';
import { buildPointsGuide, type PointsGuide } from '../../data/points-guide.js';
import { getClanById, listGoalHistory, type Clan } from '../../data/repositories/clan-repo.js';
import { getInviteSettings } from '../../data/repositories/account-invite-repo.js';
import { getChatCommandSettings } from '../../data/repositories/chat-command-repo.js';
import { chatPausedUntil } from '../../data/repositories/chat-send-state-repo.js';
import { getClanScannerPlayerName } from '../../data/repositories/scan-account-repo.js';
import { chatSendingDisabled } from '../../game-protocol/chat-send.js';
import type { LeaderboardEntry } from '../../models/types.js';
import { loadConfig } from '../../config/index.js';
import { currentGameDate, gameDateFor, gameWindow, type WeekStart } from '../../utils/game-day.js';
import { weeklyGoalForDays, type WeeklyGoalStep } from '../../utils/weekly-goal.js';
import { getGoalAwaySpans } from '../../data/goal-away.js';

function isValidIso(s: string | undefined): s is string {
  return !!s && !Number.isNaN(new Date(s).getTime());
}

/**
 * Parse the standard leaderboard query params out of a Request:
 *  - includeAll=1|true  → return one row per active member (otherwise
 *    only those with chests, capped at 25)
 *  - from=ISO, to=ISO   → half-open [from, to) UTC window
 *
 * Anything else is ignored. Invalid ISO strings fall back to the
 * unfiltered view so a typo in a shared link still loads.
 */
export function parseLeaderboardQuery(req: Request): {
  from: string | undefined;
  to: string | undefined;
  includeAllMembers: boolean;
} {
  const includeAllMembers = req.query.includeAll === '1' || req.query.includeAll === 'true';
  const fromParam = typeof req.query.from === 'string' ? req.query.from : undefined;
  const toParam = typeof req.query.to === 'string' ? req.query.to : undefined;
  return {
    from: isValidIso(fromParam) ? fromParam : undefined,
    to: isValidIso(toParam) ? toParam : undefined,
    includeAllMembers,
  };
}

/**
 * Run the leaderboard query for `clanId` with the parsed params.
 * Always includes all active members (zero-point members appear at the
 * bottom) and re-ranks 1..N so displayed ranks are gap-free.
 *
 * Each row is then decorated with the member's latest might + hero level. That
 * happens HERE rather than inside getLeaderboard() on purpose: the chest query is
 * about chests, its result is cached under a chest-shaped key, and might data
 * changes on a completely different schedule (per scan, from the game's player records).
 * Joining them in SQL would tie one cache's lifetime to the other's and put a
 * might read on the Discord digest and CSV export paths that never asked for it.
 *
 * The guards level (Guardsmen tier from research) and Gold Pass status ride
 * along the same way and for the same reasons — both come from the game on
 * their own schedule. They describe the member NOW, whatever window the board
 * shows.
 *
 * getLatestMightByMember returns a SHARED, cached Map — never mutate it here.
 * Rows are rebuilt rather than assigned into, because getLeaderboard's own array
 * is cached too and writing to those objects would poison every later reader.
 */
export function queryLeaderboard(
  clanId: number,
  params: { from: string | undefined; to: string | undefined; includeAllMembers: boolean },
): LeaderboardEntry[] {
  const { from, to } = params;
  const rows = getLeaderboard(clanId, from, to, {
    includeAllMembers: true,
  });
  const rolloverHr = loadConfig().gameDayRolloverUtcHour;
  const might = getLatestMightByMember(clanId);
  const guards = getGuardsSummaries(clanId, currentGameDate(rolloverHr));
  const goldPass = getGoldPassStatuses(clanId, Date.now(), rolloverHr);
  // Time out of the clan before the current stint: a member who joined partway
  // through a window is judged on the part they were in (data/goal-away.ts).
  const away = getGoalAwaySpans(clanId);
  if (might.size === 0 && guards.size === 0 && goldPass.size === 0 && away.size === 0) return rows;
  return rows.map((row) => {
    const hit = might.get(row.memberId);
    const g = guards.get(row.memberId);
    return {
      ...row,
      might: hit ? hit.might : null,
      heroLevel: hit ? hit.heroLevel : null,
      guardsLevel: g ? g.level : null,
      guardsAsOf: g ? g.asOf : null,
      guardsStale: g ? g.stale : false,
      goldPass: goldPass.get(row.memberId) ?? null,
      away: away.get(row.memberId) ?? null,
    };
  });
}

/**
 * What this clan's leaderboard shows beyond rank / chests / points — the
 * columns and colouring the FAQ has answers for.
 */
export interface LeaderboardFeatures {
  goalWeeklyPoints: number | null;
  guards: boolean;
  might: boolean;
  goldPass: boolean;
  /**
   * How this clan cuts its week — Sunday, or Tinman to Tinman ('ancients',
   * 'ancients-sk' in a Seasonal Kingdom) — for the "when does a week start?"
   * answer. From the clan, like the rest of this, never from the opening page.
   */
  weekStart: WeekStart;
}

/**
 * How a member gets an account here, for the FAQ's "Get full access" tab: the
 * clan's scanner account hands out sign-in codes in the game chat
 * (docs/account-invites.md) and answers chat commands (docs/chat-commands.md).
 * The admins are the last resort, not the first stop.
 */
export interface FaqAccess {
  /** The scanner account answers `code` with a sign-in code in a private chat. */
  codeByChat: boolean;
  /** It answers chat commands (`help`, `me`, `top`…) in that private chat. */
  commands: boolean;
  /**
   * The scanner player's in-game name — who to message. Null when neither of
   * the two is on, or no scan has noted the player yet (then both are false:
   * a visitor can't message an account the page can't name).
   */
  bot: string | null;
  /**
   * While the game has the scanner account's chat muted: when it can reply
   * again (epoch ms). It is OUR account that is muted, never the visitor.
   */
  botPausedUntil: number | null;
}

export interface LeaderboardFaq {
  pointsGuide: PointsGuide;
  contacts: SiteContacts;
  board: LeaderboardFeatures;
  access: FaqAccess;
}

function faqAccess(clanId: number): FaqAccess {
  const off: FaqAccess = { codeByChat: false, commands: false, bot: null, botPausedUntil: null };
  if (chatSendingDisabled()) return off;
  const codeByChat = getInviteSettings(clanId).enabled;
  const commands = getChatCommandSettings(clanId).enabled;
  if (!codeByChat && !commands) return off;
  const bot = getClanScannerPlayerName(clanId);
  if (!bot) return off;
  return { codeByChat, commands, bot, botPausedUntil: chatPausedUntil(clanId) };
}

/**
 * Decided here, from the same rows the board renders, rather than handed over
 * by whichever page opened the FAQ. It used to be the latter, which tied the
 * FAQ's text to render timing: the share page's top-nav link and #faq / #join
 * deep links could open the FAQ before the board had loaded, and the Guards,
 * GP and Might answers silently went missing.
 *
 * The all-time query is enough because these columns don't depend on the
 * window: every window lists every active member, decorated with their latest
 * might / guards / pass whatever period is on screen. It is the cached query
 * the All tab already runs.
 */
function leaderboardFeatures(clan: Clan | null, clanId: number): LeaderboardFeatures {
  const rows = queryLeaderboard(clanId, { from: undefined, to: undefined, includeAllMembers: true });
  return {
    goalWeeklyPoints: resolveWeeklyGoalPoints(clan),
    // Same predicates the two pages use to decide their columns.
    guards: rows.some((e) => e.guardsLevel != null),
    might: rows.some((e) => e.might != null || e.heroLevel != null),
    goldPass: rows.some((e) => e.goldPass === 'current' || e.goldPass === 'previous'),
    weekStart: clan?.weekStart ?? 'sunday',
  };
}

/**
 * Everything the leaderboard FAQ modal needs from the server: the points-per-
 * chest table (this clan's — each clan has its own values), who to contact (this
 * clan's admins plus the site's superadmins), which of the board's extras
 * to explain, and how to get an account. Shared by /api/leaderboard/faq and the
 * public /api/public/:token/faq so the two modals can't disagree.
 */
export function buildLeaderboardFaq(clanId: number): LeaderboardFaq {
  return {
    pointsGuide: buildPointsGuide(clanId),
    contacts: listSiteContacts(clanId),
    board: leaderboardFeatures(getClanById(clanId), clanId),
    access: faqAccess(clanId),
  };
}

/**
 * The clan's WEEKLY points goal, or null when there isn't one.
 *
 * A goal exists only when the admin both switched the colouring on and left a
 * positive number in the field — the two are stored separately so toggling the
 * feature off for a week doesn't discard the target, and a blank number with the
 * flag on is "not configured yet", not "goal of zero" (which would paint the
 * whole board green).
 *
 * Every other timeframe is derived from this one number on the client, by
 * scaleGoalForPeriod() in lib/leaderboard-render.js — shared by the authenticated
 * page and the public share page so the two can't disagree about what a daily
 * goal is.
 */
export function resolveWeeklyGoalPoints(clan: Pick<Clan, 'leaderboardGoalEnabled' | 'leaderboardWeeklyGoalPoints'> | null | undefined): number | null {
  if (!clan || !clan.leaderboardGoalEnabled) return null;
  const n = clan.leaderboardWeeklyGoalPoints;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * The clan's goal as the pages need it to colour a PAST window: today's number
 * plus every step it has taken (utils/weekly-goal.ts), so last week is judged by
 * last week's goal. `history` is empty when there is no goal at all. Served by
 * /api/leaderboard/goal and folded into the share page's /clan response.
 */
export function resolveWeeklyGoal(clan: Clan | null | undefined): {
  weeklyPoints: number | null;
  history: WeeklyGoalStep[];
} {
  const weeklyPoints = resolveWeeklyGoalPoints(clan);
  if (!clan || weeklyPoints === null) return { weeklyPoints, history: [] };
  return {
    weeklyPoints,
    history: listGoalHistory(clan.id).map((s) => ({ from: s.from, weeklyPoints: s.weeklyPoints })),
  };
}

/**
 * The WEEKLY goal to judge one (period, offset) window by on the server, the
 * twin of weeklyGoalForWindow() in lib/weekly-goal.js. Null for no goal; the
 * current number for 'all', which has no length to price a goal for anyway.
 */
export function resolveWeeklyGoalForWindow(
  clan: Clan | null | undefined,
  period: string,
  offset: number,
  rolloverUtcHour: number,
): number | null {
  const { weeklyPoints, history } = resolveWeeklyGoal(clan);
  const win = gameWindow(period, offset, rolloverUtcHour, clan?.weekStart ?? 'sunday');
  if (weeklyPoints === null || !win) return weeklyPoints;
  return weeklyGoalForDays(
    weeklyPoints,
    history,
    gameDateFor(Date.parse(win.from), rolloverUtcHour),
    gameDateFor(Date.parse(win.to) - 1, rolloverUtcHour),
  );
}

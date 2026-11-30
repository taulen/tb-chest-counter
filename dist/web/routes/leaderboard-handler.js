"use strict";
// Shared leaderboard query logic. Used by both the authenticated
// /api/leaderboard and the public-share /api/public/:token/leaderboard
// route — keeping the query/filter/re-rank semantics in one place so
// the two endpoints can never disagree about what the leaderboard
// looks like for a given window.
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseLeaderboardQuery = parseLeaderboardQuery;
exports.queryLeaderboard = queryLeaderboard;
exports.buildLeaderboardFaq = buildLeaderboardFaq;
exports.resolveWeeklyGoalPoints = resolveWeeklyGoalPoints;
exports.resolveWeeklyGoal = resolveWeeklyGoal;
exports.resolveWeeklyGoalForWindow = resolveWeeklyGoalForWindow;
const chest_repo_js_1 = require("../../data/repositories/chest-repo.js");
const might_repo_js_1 = require("../../data/repositories/might-repo.js");
const guards_repo_js_1 = require("../../data/repositories/guards-repo.js");
const gold_pass_repo_js_1 = require("../../data/repositories/gold-pass-repo.js");
const user_repo_js_1 = require("../../data/repositories/user-repo.js");
const points_guide_js_1 = require("../../data/points-guide.js");
const clan_repo_js_1 = require("../../data/repositories/clan-repo.js");
const account_invite_repo_js_1 = require("../../data/repositories/account-invite-repo.js");
const chat_command_repo_js_1 = require("../../data/repositories/chat-command-repo.js");
const chat_send_state_repo_js_1 = require("../../data/repositories/chat-send-state-repo.js");
const scan_account_repo_js_1 = require("../../data/repositories/scan-account-repo.js");
const chat_send_js_1 = require("../../game-protocol/chat-send.js");
const index_js_1 = require("../../config/index.js");
const game_day_js_1 = require("../../utils/game-day.js");
const weekly_goal_js_1 = require("../../utils/weekly-goal.js");
const goal_away_js_1 = require("../../data/goal-away.js");
function isValidIso(s) {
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
function parseLeaderboardQuery(req) {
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
function queryLeaderboard(clanId, params) {
    const { from, to } = params;
    const rows = (0, chest_repo_js_1.getLeaderboard)(clanId, from, to, {
        includeAllMembers: true,
    });
    const rolloverHr = (0, index_js_1.loadConfig)().gameDayRolloverUtcHour;
    const might = (0, might_repo_js_1.getLatestMightByMember)(clanId);
    const guards = (0, guards_repo_js_1.getGuardsSummaries)(clanId, (0, game_day_js_1.currentGameDate)(rolloverHr));
    const goldPass = (0, gold_pass_repo_js_1.getGoldPassStatuses)(clanId, Date.now(), rolloverHr);
    // Time out of the clan before the current stint: a member who joined partway
    // through a window is judged on the part they were in (data/goal-away.ts).
    const away = (0, goal_away_js_1.getGoalAwaySpans)(clanId);
    if (might.size === 0 && guards.size === 0 && goldPass.size === 0 && away.size === 0)
        return rows;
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
function faqAccess(clanId) {
    const off = { codeByChat: false, commands: false, bot: null, botPausedUntil: null };
    if ((0, chat_send_js_1.chatSendingDisabled)())
        return off;
    const codeByChat = (0, account_invite_repo_js_1.getInviteSettings)(clanId).enabled;
    const commands = (0, chat_command_repo_js_1.getChatCommandSettings)(clanId).enabled;
    if (!codeByChat && !commands)
        return off;
    const bot = (0, scan_account_repo_js_1.getClanScannerPlayerName)(clanId);
    if (!bot)
        return off;
    return { codeByChat, commands, bot, botPausedUntil: (0, chat_send_state_repo_js_1.chatPausedUntil)(clanId) };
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
function leaderboardFeatures(clan, clanId) {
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
function buildLeaderboardFaq(clanId) {
    return {
        pointsGuide: (0, points_guide_js_1.buildPointsGuide)(clanId),
        contacts: (0, user_repo_js_1.listSiteContacts)(clanId),
        board: leaderboardFeatures((0, clan_repo_js_1.getClanById)(clanId), clanId),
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
function resolveWeeklyGoalPoints(clan) {
    if (!clan || !clan.leaderboardGoalEnabled)
        return null;
    const n = clan.leaderboardWeeklyGoalPoints;
    return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null;
}
/**
 * The clan's goal as the pages need it to colour a PAST window: today's number
 * plus every step it has taken (utils/weekly-goal.ts), so last week is judged by
 * last week's goal. `history` is empty when there is no goal at all. Served by
 * /api/leaderboard/goal and folded into the share page's /clan response.
 */
function resolveWeeklyGoal(clan) {
    const weeklyPoints = resolveWeeklyGoalPoints(clan);
    if (!clan || weeklyPoints === null)
        return { weeklyPoints, history: [] };
    return {
        weeklyPoints,
        history: (0, clan_repo_js_1.listGoalHistory)(clan.id).map((s) => ({ from: s.from, weeklyPoints: s.weeklyPoints })),
    };
}
/**
 * The WEEKLY goal to judge one (period, offset) window by on the server, the
 * twin of weeklyGoalForWindow() in lib/weekly-goal.js. Null for no goal; the
 * current number for 'all', which has no length to price a goal for anyway.
 */
function resolveWeeklyGoalForWindow(clan, period, offset, rolloverUtcHour) {
    const { weeklyPoints, history } = resolveWeeklyGoal(clan);
    const win = (0, game_day_js_1.gameWindow)(period, offset, rolloverUtcHour, clan?.weekStart ?? 'sunday');
    if (weeklyPoints === null || !win)
        return weeklyPoints;
    return (0, weekly_goal_js_1.weeklyGoalForDays)(weeklyPoints, history, (0, game_day_js_1.gameDateFor)(Date.parse(win.from), rolloverUtcHour), (0, game_day_js_1.gameDateFor)(Date.parse(win.to) - 1, rolloverUtcHour));
}
//# sourceMappingURL=leaderboard-handler.js.map
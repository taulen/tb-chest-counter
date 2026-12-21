"use strict";
/**
 * chest_daily_summary — a derived rollup of chest_records holding one row per
 * (clan, member, game-day) with that day's chest count and point total.
 *
 * Why: single-day-records and top-contributors previously scanned the whole
 * chest_records history on every (uncached) read, and single-day additionally
 * ran SQLite's rollover-shifted DATE() per row — cost that no index removes and
 * that grows linearly with retained history. Pre-bucketing collapses a member's
 * many chests on a day into one row (~20x fewer rows) and precomputes the
 * game-day, so those reads scale with active-members-per-day, not total history.
 *
 * Freshness model: tracked in-memory per clan via a generation counter.
 * notifyChestDataChanged() bumps it from every chest_records mutation path;
 * ensureFresh() rebuilds the clan's rows from raw when the built generation
 * lags. The counters reset on boot, so the first read after any (re)deploy
 * rebuilds from scratch — a deliberate self-heal that corrects any drift from a
 * mutation path that forgot to notify during the previous run. Every rebuild
 * derives entirely from chest_records, so the rollup can never silently diverge
 * from the source of truth for longer than one deploy cycle.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.notifyChestDataChanged = notifyChestDataChanged;
exports.getSingleDayRecords = getSingleDayRecords;
exports.getTopContributors = getTopContributors;
exports.getWindowContributors = getWindowContributors;
exports.getWindowTotals = getWindowTotals;
exports.getInstantWindowTotals = getInstantWindowTotals;
exports.getMemberEarnedInInstantRange = getMemberEarnedInInstantRange;
exports.getWindowDailySeries = getWindowDailySeries;
exports.getMemberWindowComparison = getMemberWindowComparison;
exports.getConcentration = getConcentration;
exports.getMemberDailySeries = getMemberDailySeries;
exports.getClanDataStartDay = getClanDataStartDay;
exports.getMemberFirstChestDays = getMemberFirstChestDays;
exports.getMemberFirstChestDay = getMemberFirstChestDay;
exports.getClanDailyEarnedPoints = getClanDailyEarnedPoints;
exports.resetSummaryStateForTests = resetSummaryStateForTests;
exports.verifyClanSummary = verifyClanSummary;
const database_js_1 = require("../database.js");
const clan_reward_chests_js_1 = require("../clan-reward-chests.js");
const index_js_1 = require("../../config/index.js");
const ttl_cache_js_1 = require("../../utils/ttl-cache.js");
const logger_js_1 = require("../../utils/logger.js");
const game_day_js_1 = require("../../utils/game-day.js");
const log = (0, logger_js_1.childLogger)('chest-summary');
// Per-clan freshness counters. In-memory by design (see file header): reset on
// boot so a redeploy always rebuilds, self-healing any missed notification.
const generation = new Map();
const builtGeneration = new Map();
/**
 * Announce that a clan's chest_records changed (insert, delete, point recalc,
 * or member reassignment). Marks the rollup stale so the next read rebuilds it
 * and drops the analytics/leaderboard TTL caches so they recompute against the
 * fresh data. Call from every chest_records mutation path.
 */
function notifyChestDataChanged(clanId) {
    generation.set(clanId, (generation.get(clanId) ?? 0) + 1);
    (0, ttl_cache_js_1.invalidate)(`leaderboard:${clanId}`);
    (0, ttl_cache_js_1.invalidate)(`singleDay:${clanId}`);
    (0, ttl_cache_js_1.invalidate)(`analyticsSummary:${clanId}`);
    (0, ttl_cache_js_1.invalidate)(`analyticsDaily:${clanId}`);
    (0, ttl_cache_js_1.invalidate)(`topContributors:${clanId}`);
    // Prefix match: one entry per (window, compare, limit) the page has asked
    // for, so this clears every window at once rather than the current one only.
    (0, ttl_cache_js_1.invalidate)(`analyticsWindow:${clanId}:`);
    // Per-run event rankings behind the profile's Events card (data/member-events.ts).
    (0, ttl_cache_js_1.invalidate)(`memberEvents:${clanId}:`);
    // The Performance page's report, per timeframe (data/performance.ts).
    (0, ttl_cache_js_1.invalidate)(`performance:${clanId}:`);
}
/**
 * Rebuild the clan's rollup rows from raw chest_records if stale. Cheap when
 * fresh (a Map compare, no DB access). A rebuild is one aggregate pass — the
 * same cost as a single uncached analytics query — and happens at most once per
 * data change (≈ once per scan) plus once on the first read after a boot.
 */
function ensureFresh(clanId) {
    const gen = generation.get(clanId) ?? 0;
    if (builtGeneration.get(clanId) === gen)
        return;
    rebuild(clanId);
    builtGeneration.set(clanId, gen);
}
function rebuild(clanId) {
    const db = (0, database_js_1.getDb)();
    const rolloverModifier = `-${(0, index_js_1.loadConfig)().gameDayRolloverUtcHour} hours`;
    // Resolved here rather than at module load, and from the same connection, so
    // the id set can never lag the rows it is bucketing: a scan mints a new
    // `chests` row for a chest the game just added and then triggers this rebuild.
    const rewardIds = (0, clan_reward_chests_js_1.clanRewardChestIds)().filter((id) => Number.isInteger(id));
    // '1' — not '1=1' — is the no-rewards-resolved case: every row counts as
    // earned, which is exactly the pre-v70 behaviour.
    const isEarned = rewardIds.length ? `chest_id NOT IN (${rewardIds.join(',')})` : '1';
    const tx = db.transaction(() => {
        db.prepare('DELETE FROM chest_daily_summary WHERE clan_id = ?').run(clanId);
        db.prepare(`
      INSERT INTO chest_daily_summary
        (clan_id, member_id, game_day, chests, points, earned_chests, earned_points)
      SELECT clan_id,
             member_id,
             DATE(effective_at / 1000, 'unixepoch', ?) AS game_day,
             COUNT(*),
             COALESCE(SUM(point_value), 0),
             COALESCE(SUM(CASE WHEN ${isEarned} THEN 1 ELSE 0 END), 0),
             COALESCE(SUM(CASE WHEN ${isEarned} THEN point_value ELSE 0 END), 0)
      FROM chest_records
      WHERE clan_id = ? AND member_id IS NOT NULL
      GROUP BY member_id, game_day
    `).run(rolloverModifier, clanId);
    });
    tx();
}
/**
 * The clan's top 3 single-day performances by chest count and by points, one
 * entry per member (their personal-best day only, so three different members
 * fill the podium). Reads pre-bucketed rows — no per-row DATE(), no history
 * scan. Ties on the best value resolve to the most recent day.
 *
 * Reads the earned_* columns, i.e. with end-of-event clan rewards removed. A
 * podium is a MAX() over a member's days, so a single 1006-chest placement drop
 * would sit at the top of it forever — see src/data/clan-reward-chests.ts. The
 * unfiltered chests/points columns stay for verifyClanSummary.
 */
function getSingleDayRecords(clanId) {
    ensureFresh(clanId);
    const db = (0, database_js_1.getDb)();
    const query = (metric) => db.prepare(`
    WITH best AS (
      SELECT member_id, MAX(${metric}) AS value
      FROM chest_daily_summary
      WHERE clan_id = ?
      GROUP BY member_id
    )
    SELECT b.member_id AS memberId,
           m.name AS memberName,
           b.value AS value,
           (SELECT s.game_day FROM chest_daily_summary s
              WHERE s.clan_id = ? AND s.member_id = b.member_id AND s.${metric} = b.value
              ORDER BY s.game_day DESC LIMIT 1) AS date
    FROM best b
    JOIN members m ON m.id = b.member_id
    WHERE b.value > 0
    ORDER BY b.value DESC, LOWER(m.name) ASC
    LIMIT 3
  `).all(clanId, clanId);
    return { byChests: query('earned_chests'), byPoints: query('earned_points') };
}
/**
 * All-time top contributors by chest count and by points, top `limit` each.
 * Aggregates the rollup rather than the full chest_records history.
 *
 * Also on the earned_* columns: this is a ranking, and clan placement rewards
 * put ~3600 chests nobody farmed onto one member's all-time total.
 */
function getTopContributors(clanId, limit, fromDay, toDay) {
    ensureFresh(clanId);
    const db = (0, database_js_1.getDb)();
    const windowed = !!(fromDay && toDay);
    const range = windowed ? ' AND s.game_day >= ? AND s.game_day <= ?' : '';
    const args = (last) => (windowed ? [clanId, fromDay, toDay, last] : [clanId, last]);
    const topChests = db.prepare(`
    SELECT m.id AS memberId, m.name, SUM(s.earned_chests) AS chests
    FROM chest_daily_summary s JOIN members m ON m.id = s.member_id
    WHERE s.clan_id = ?${range}
    GROUP BY s.member_id HAVING chests > 0 ORDER BY chests DESC LIMIT ?
  `).all(...args(limit));
    const topPoints = db.prepare(`
    SELECT m.id AS memberId, m.name, SUM(s.earned_points) AS points
    FROM chest_daily_summary s JOIN members m ON m.id = s.member_id
    WHERE s.clan_id = ?${range}
    GROUP BY s.member_id HAVING points > 0 ORDER BY points DESC LIMIT ?
  `).all(...args(limit));
    return { topChests, topPoints };
}
/**
 * Top contributors for a window as ONE ranked list carrying both figures.
 *
 * getTopContributors returns two independent top-N lists, which is the right
 * shape for two podiums and the wrong one for a single table: a member can
 * place in the points list and not the chest list, so merging the two on the
 * client leaves rows whose chest count is simply unknown. Ranked by points,
 * with chests as the tiebreak and name last so the order is total.
 *
 * earned_* throughout — this ranks members against each other, and an
 * end-of-event placement drop belongs to the clan, not to whoever the game
 * handed it to. See src/data/clan-reward-chests.ts.
 */
function getWindowContributors(clanId, limit, fromDay, toDay) {
    ensureFresh(clanId);
    const windowed = !!(fromDay && toDay);
    const range = windowed ? ' AND s.game_day >= ? AND s.game_day <= ?' : '';
    const params = windowed ? [clanId, fromDay, toDay, limit] : [clanId, limit];
    return (0, database_js_1.getDb)().prepare(`
    SELECT m.id   AS memberId,
           m.name AS name,
           SUM(s.earned_chests) AS chests,
           SUM(s.earned_points) AS points,
           -- Consistency, from the same GROUP BY rather than a second pass.
           -- activeDays is what separates someone who turned up all week from
           -- someone who had one enormous evening; bestDayPoints is what says
           -- WHICH of the two a big total actually was.
           COUNT(DISTINCT s.game_day) AS activeDays,
           MAX(s.earned_points)       AS bestDayPoints
    FROM chest_daily_summary s JOIN members m ON m.id = s.member_id
    WHERE s.clan_id = ?${range}
    GROUP BY s.member_id
    HAVING chests > 0 OR points > 0
    ORDER BY points DESC, chests DESC, LOWER(m.name) ASC
    LIMIT ?
  `).all(...params);
}
/**
 * Clan totals for a game-day window (inclusive on both ends), or all time when
 * the bounds are omitted.
 *
 * Both column pairs come back. The caller picks, and has to: a clan total is
 * *holdings* and an end-of-event placement drop is genuinely part of it, while
 * anything that ranks members against each other has to use the earned_* pair
 * or one account wears the whole clan's prize. See src/data/clan-reward-chests.ts.
 *
 * Bounds are game days (YYYY-MM-DD), not timestamps, because that is the
 * rollup's own key — `game_day` was computed once at rebuild with the rollover
 * modifier applied, so a BETWEEN here is exactly the window a
 * `effective_at >= from AND effective_at < to` scan of chest_records would
 * select, without re-deriving the date per row.
 */
function getWindowTotals(clanId, fromDay, toDay) {
    ensureFresh(clanId);
    const windowed = !!(fromDay && toDay);
    const sql = `
    SELECT COALESCE(SUM(chests), 0)        AS chests,
           COALESCE(SUM(points), 0)        AS points,
           COALESCE(SUM(earned_chests), 0) AS earnedChests,
           COALESCE(SUM(earned_points), 0) AS earnedPoints,
           COUNT(DISTINCT member_id)       AS activeMembers
    FROM chest_daily_summary
    WHERE clan_id = ?${windowed ? ' AND game_day >= ? AND game_day <= ?' : ''}
  `;
    const params = windowed ? [clanId, fromDay, toDay] : [clanId];
    const totals = (0, database_js_1.getDb)().prepare(sql).get(...params);
    return { ...totals, rosterMembers: getWindowRosterSize(clanId, fromDay, toDay) };
}
/**
 * Clan totals over an exact [fromMs, toMs) instant range, read from chest_records
 * rather than the rollup.
 *
 * For "this period so far vs the previous period at the same point". The rollup's
 * unit is a whole game day, so it can only stop a comparison at a day boundary,
 * and a period in progress is part-way through one — 14:00 on the 3rd compared
 * against all of the 3rd last month still flatters the past by most of a day,
 * which on a daily view is the entire comparison. Same buckets as the rollup
 * (effective_at, rows with a member, the same clan-reward split), so the two read
 * as one source. One clan's slice of a single period is a bounded scan.
 */
function getInstantWindowTotals(clanId, fromMs, toMs) {
    const rewardIds = (0, clan_reward_chests_js_1.clanRewardChestIds)().filter((id) => Number.isInteger(id));
    const isEarned = rewardIds.length ? `chest_id NOT IN (${rewardIds.join(',')})` : '1';
    return (0, database_js_1.getDb)().prepare(`
    SELECT COUNT(*)                                                   AS chests,
           COALESCE(SUM(point_value), 0)                              AS points,
           COALESCE(SUM(CASE WHEN ${isEarned} THEN 1 ELSE 0 END), 0)  AS earnedChests,
           COALESCE(SUM(CASE WHEN ${isEarned} THEN point_value ELSE 0 END), 0) AS earnedPoints,
           COUNT(DISTINCT member_id)                                  AS activeMembers
    FROM chest_records
    WHERE clan_id = ? AND member_id IS NOT NULL AND effective_at >= ? AND effective_at < ?
  `).get(clanId, fromMs, toMs);
}
/**
 * Each member's earned chests and points over an exact instant range — the
 * per-member twin of getInstantWindowTotals, for the Movers comparison.
 */
function getMemberEarnedInInstantRange(clanId, fromMs, toMs) {
    const rows = (0, database_js_1.getDb)().prepare(`
    SELECT member_id AS memberId, COUNT(*) AS chests, COALESCE(SUM(point_value), 0) AS points
    FROM chest_records
    WHERE clan_id = ? AND member_id IS NOT NULL AND effective_at >= ? AND effective_at < ?
      ${(0, clan_reward_chests_js_1.clanRewardExclusionSql)()}
    GROUP BY member_id
  `).all(clanId, fromMs, toMs);
    return new Map(rows.map((r) => [r.memberId, { chests: r.chests, points: r.points }]));
}
/**
 * How many members the clan had over a game-day window — the denominator for
 * `activeMembers`.
 *
 * "Had" means overlapped the window: joined on or before its last day, and
 * either still on the roster or last seen on or after its first day. `left_at`
 * is only populated for departures the scanner actually witnessed, so
 * `last_seen` is the fallback for the majority of inactive rows.
 *
 * `members.first_seen` / `last_seen` are wall-clock instants while the window
 * is in game days, so both are shifted by the rollover before comparing —
 * otherwise a member first seen between midnight and 17:00 UTC looks a day
 * younger than the game day their first chest landed on.
 *
 * All time is every member the clan has ever had, matching a `COUNT(DISTINCT
 * member_id)` with no bounds.
 */
function getWindowRosterSize(clanId, fromDay, toDay) {
    if (!fromDay || !toDay) {
        return (0, database_js_1.getDb)().prepare('SELECT COUNT(*) AS n FROM members WHERE clan_id = ?').get(clanId).n;
    }
    const shift = `-${(0, index_js_1.loadConfig)().gameDayRolloverUtcHour} hours`;
    return (0, database_js_1.getDb)().prepare(`
    SELECT COUNT(*) AS n
    FROM members
    WHERE clan_id = ?
      AND DATE(first_seen, ?) <= ?
      AND (is_active = 1 OR DATE(COALESCE(left_at, last_seen), ?) >= ?)
  `).get(clanId, shift, toDay, shift, fromDay).n;
}
/**
 * One row per game day that had any activity, for the window (or all time).
 *
 * Days with no chests are ABSENT, not zero — the rollup only holds
 * (member, day) pairs that earned something. Callers that draw a chart must
 * expand this against the window into a dense skeleton themselves; treating a
 * missing row as "the scanner was down" is wrong, and treating it as a gap in
 * the x-axis silently compresses quiet days out of the picture.
 */
function getWindowDailySeries(clanId, fromDay, toDay) {
    ensureFresh(clanId);
    const windowed = !!(fromDay && toDay);
    const sql = `
    SELECT game_day                        AS day,
           COALESCE(SUM(chests), 0)        AS chests,
           COALESCE(SUM(points), 0)        AS points,
           COALESCE(SUM(earned_chests), 0) AS earnedChests,
           COALESCE(SUM(earned_points), 0) AS earnedPoints,
           COUNT(DISTINCT member_id)       AS activeMembers
    FROM chest_daily_summary
    WHERE clan_id = ?${windowed ? ' AND game_day >= ? AND game_day <= ?' : ''}
    GROUP BY game_day
    ORDER BY game_day
  `;
    const params = windowed ? [clanId, fromDay, toDay] : [clanId];
    return (0, database_js_1.getDb)().prepare(sql).all(...params);
}
/**
 * Every member who contributed in EITHER of two adjacent windows, with both
 * sets of figures on one row.
 *
 * getWindowContributors answers "who is on top"; this answers "who moved",
 * which needs the whole roster rather than a top-N — the member who mattered
 * last week and is missing this week is precisely the one a top-N of THIS week
 * cannot contain.
 *
 * Two things it does that the leaderboard deliberately does not:
 *
 * - It ignores is_active. A member who faded and then left the clan (marked
 *   left by the game member sync) is absent from getLeaderboard entirely (includeAllMembers
 *   still filters is_active = 1), and they are the single largest drop on the
 *   board. Their row comes back with is_active so the caller can badge it.
 * - It returns first_seen, so a caller can exclude someone who JOINED inside
 *   the window. Their previous window is empty for a reason that is not a
 *   drop, and reporting them as "down 100%" is how a watchlist teaches people
 *   to ignore it.
 *
 * The two windows must be adjacent and previous-then-current; the outer range
 * scan covers prevFrom..curTo in one pass and the CASE arms split it.
 * earned_* throughout — this compares members against each other over time,
 * and a placement drop is the clan's, not the recipient's.
 */
function getMemberWindowComparison(clanId, prevFromDay, prevToDay, curFromDay, curToDay) {
    ensureFresh(clanId);
    return (0, database_js_1.getDb)().prepare(`
    SELECT m.id         AS memberId,
           m.name       AS name,
           m.first_seen AS firstSeen,
           m.is_active  AS isActive,
           COALESCE(SUM(CASE WHEN s.game_day >= ? AND s.game_day <= ? THEN s.earned_chests END), 0) AS chests,
           COALESCE(SUM(CASE WHEN s.game_day >= ? AND s.game_day <= ? THEN s.earned_points END), 0) AS points,
           COALESCE(SUM(CASE WHEN s.game_day >= ? AND s.game_day <= ? THEN s.earned_chests END), 0) AS prevChests,
           COALESCE(SUM(CASE WHEN s.game_day >= ? AND s.game_day <= ? THEN s.earned_points END), 0) AS prevPoints
    FROM chest_daily_summary s
    JOIN members m ON m.id = s.member_id
    WHERE s.clan_id = ? AND s.game_day >= ? AND s.game_day <= ?
    GROUP BY s.member_id
    HAVING points > 0 OR prevPoints > 0
    ORDER BY points DESC, prevPoints DESC, LOWER(m.name) ASC
  `).all(curFromDay, curToDay, curFromDay, curToDay, prevFromDay, prevToDay, prevFromDay, prevToDay, clanId, prevFromDay, curToDay);
}
/**
 * How much of the clan's output comes from how few people.
 *
 * A leader can read a leaderboard for months without noticing that four of
 * fifty members produce half of everything — until two of them go quiet and the
 * clan misses a target it has always hit. The level is context; the TREND is
 * the signal, which is why the weekly series matters more than the headline.
 *
 * earned_points throughout, and this is the surface where that matters most: a
 * single end-of-event placement drop lands ~3,600 chests on ONE account, so on
 * the raw column the card would report near-total dependency on one member in
 * exactly the weeks a clan did best together. It would lie precisely when
 * someone was most likely to read it.
 *
 * `weeks` buckets on the clan's game week, matching every other weekly window
 * on the site. game_day is already rollover-shifted, so the week's first day is
 * a plain date offset: the day count since a day some week starts on, modulo
 * the week's length (weekCadence — Sunday, Tinman or the clan's own).
 */
function getConcentration(clanId, fromDay, toDay, weekStart = 'sunday', weeks = 8) {
    ensureFresh(clanId);
    const db = (0, database_js_1.getDb)();
    const windowed = !!(fromDay && toDay);
    const range = windowed ? ' AND game_day >= ? AND game_day <= ?' : '';
    const params = windowed ? [clanId, fromDay, toDay] : [clanId];
    const ranked = db.prepare(`
    SELECT SUM(earned_points) AS points
    FROM chest_daily_summary
    WHERE clan_id = ?${range}
    GROUP BY member_id
    HAVING points > 0
    ORDER BY points DESC
  `).all(...params);
    const totalPoints = ranked.reduce((sum, r) => sum + r.points, 0);
    let running = 0;
    let membersForHalf = null;
    for (let i = 0; i < ranked.length; i += 1) {
        running += ranked[i].points;
        if (membersForHalf === null && running >= totalPoints / 2)
            membersForHalf = i + 1;
    }
    const topFive = ranked.slice(0, 5).reduce((sum, r) => sum + r.points, 0);
    // Trend, always over recent game weeks regardless of the selected window —
    // a concentration figure for one week is a fact, and only the run of them
    // says whether the clan is becoming more or less dependent.
    // A custom week's cadence is the clan's own setting, so it is bound, never
    // inlined.
    const cadence = (0, game_day_js_1.weekCadence)(weekStart);
    const weeklyRows = db.prepare(`
    SELECT DATE(game_day, '-' || ((((CAST(julianday(game_day) - julianday(@anchor) AS INTEGER)) % @days) + @days) % @days) || ' days') AS weekStart,
           member_id AS memberId,
           SUM(earned_points) AS points
    FROM chest_daily_summary
    WHERE clan_id = @clanId
    GROUP BY weekStart, member_id
    HAVING points > 0
    ORDER BY weekStart DESC
  `).all({ anchor: cadence.anchor, days: cadence.days, clanId });
    const byWeek = new Map();
    for (const row of weeklyRows) {
        const hit = byWeek.get(row.weekStart);
        if (hit)
            hit.push(row.points);
        else
            byWeek.set(row.weekStart, [row.points]);
    }
    const weekly = [...byWeek.entries()]
        .sort((a, b) => (a[0] < b[0] ? 1 : -1))
        .slice(0, weeks)
        .map(([weekStart, points]) => {
        const sorted = [...points].sort((a, b) => b - a);
        const total = sorted.reduce((s, p) => s + p, 0);
        const top = sorted.slice(0, 5).reduce((s, p) => s + p, 0);
        return { weekStart, share: total > 0 ? top / total : 0 };
    })
        .reverse();
    return {
        totalPoints,
        contributors: ranked.length,
        // Under six contributors "the top five" is very nearly everyone, and the
        // share is arithmetic rather than information.
        topFiveShare: ranked.length >= 6 && totalPoints > 0 ? topFive / totalPoints : null,
        membersForHalf,
        weekly,
    };
}
/**
 * One member's day-by-day figures, sparse (only days they earned something).
 *
 * The caller expands this against the window into a dense skeleton. A missing
 * day here means "no chests", NOT "the scanner was down" — the two are
 * different questions and only getScanCoverage answers the second one.
 */
function getMemberDailySeries(clanId, memberId, fromDay, toDay) {
    ensureFresh(clanId);
    return (0, database_js_1.getDb)().prepare(`
    SELECT game_day AS day, earned_chests AS chests, earned_points AS points
    FROM chest_daily_summary
    WHERE clan_id = ? AND member_id = ? AND game_day >= ? AND game_day <= ?
    ORDER BY game_day
  `).all(clanId, memberId, fromDay, toDay);
}
/** The clan's first game day with any chest, or null for a clan with none. */
function getClanDataStartDay(clanId) {
    ensureFresh(clanId);
    const row = (0, database_js_1.getDb)().prepare('SELECT MIN(game_day) AS d FROM chest_daily_summary WHERE clan_id = ?').get(clanId);
    return row?.d ?? null;
}
/**
 * memberId → the first game day they have a chest on. A player merge repoints
 * the merged-away spelling's chests, so this reaches back past a rename where
 * `members.first_seen` (the surviving row's own) does not.
 */
function getMemberFirstChestDays(clanId) {
    ensureFresh(clanId);
    const rows = (0, database_js_1.getDb)().prepare('SELECT member_id AS memberId, MIN(game_day) AS d FROM chest_daily_summary WHERE clan_id = ? GROUP BY member_id').all(clanId);
    return new Map(rows.map((r) => [r.memberId, r.d]));
}
/** One member's first game day with a chest, or null when they have none. */
function getMemberFirstChestDay(clanId, memberId) {
    ensureFresh(clanId);
    const row = (0, database_js_1.getDb)().prepare('SELECT MIN(game_day) AS d FROM chest_daily_summary WHERE clan_id = ? AND member_id = ?').get(clanId, memberId);
    return row?.d ?? null;
}
/**
 * Every member's earned points per game day in [fromDay, toDay] — clan rewards
 * left out, as on the Leaderboard. Days with no chests have no row.
 */
function getClanDailyEarnedPoints(clanId, fromDay, toDay) {
    ensureFresh(clanId);
    return (0, database_js_1.getDb)().prepare(`
    SELECT member_id AS memberId, game_day AS day, earned_points AS points
    FROM chest_daily_summary
    WHERE clan_id = ? AND game_day >= ? AND game_day <= ?
  `).all(clanId, fromDay, toDay);
}
/**
 * Test-only: clear the in-memory freshness counters so a fresh test database
 * rebuilds the rollup from scratch rather than trusting a prior test's state
 * (the counters are module singletons that outlive a per-test DB swap).
 */
function resetSummaryStateForTests() {
    generation.clear();
    builtGeneration.clear();
}
/**
 * Cross-check the rollup against raw chest_records (member-scoped totals).
 * Not on any hot path — call from a test or an admin diagnostic. Logs a warning
 * on any mismatch so drift is caught rather than silently served.
 *
 * Both column pairs are checked against their own raw recomputation. That the
 * unfiltered pair still equals a plain COUNT(*)/SUM() is the whole reason v70
 * ADDED earned_* columns instead of filtering the rollup in place: had the
 * exclusion been folded into `chests`, this check would have had to learn about
 * it and would have stopped being an independent cross-check.
 */
function verifyClanSummary(clanId) {
    ensureFresh(clanId);
    const db = (0, database_js_1.getDb)();
    const raw = db.prepare('SELECT COUNT(*) AS chests, COALESCE(SUM(point_value), 0) AS points FROM chest_records WHERE clan_id = ? AND member_id IS NOT NULL').get(clanId);
    const summary = db.prepare('SELECT COALESCE(SUM(chests), 0) AS chests, COALESCE(SUM(points), 0) AS points FROM chest_daily_summary WHERE clan_id = ?').get(clanId);
    const rawEarned = db.prepare('SELECT COUNT(*) AS chests, COALESCE(SUM(point_value), 0) AS points FROM chest_records'
        + ` WHERE clan_id = ? AND member_id IS NOT NULL${(0, clan_reward_chests_js_1.clanRewardExclusionSql)()}`).get(clanId);
    const summaryEarned = db.prepare('SELECT COALESCE(SUM(earned_chests), 0) AS chests, COALESCE(SUM(earned_points), 0) AS points FROM chest_daily_summary WHERE clan_id = ?').get(clanId);
    const ok = raw.chests === summary.chests
        && raw.points === summary.points
        && rawEarned.chests === summaryEarned.chests
        && rawEarned.points === summaryEarned.points;
    if (!ok) {
        log.warn(`chest_daily_summary drift for clan ${clanId}: raw={${raw.chests},${raw.points}} summary={${summary.chests},${summary.points}}`
            + ` rawEarned={${rawEarned.chests},${rawEarned.points}} summaryEarned={${summaryEarned.chests},${summaryEarned.points}}`);
    }
    return { ok, raw, summary, rawEarned, summaryEarned };
}
//# sourceMappingURL=chest-summary-repo.js.map
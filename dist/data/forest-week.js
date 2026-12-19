"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MAGIC_SEEDS_SLUG = void 0;
exports.forestWeek = forestWeek;
/**
 * Gifts of the Forest, week by week (Seasonal Kingdoms; Events → Gifts of the
 * Forest, docs/seasonal-kingdoms.md#gifts-of-the-forest): each member's Magic
 * Seeds for the window, beside the Forest Chests the tab already counts.
 *
 * The seeds come from the clan's ledger as every scan imports it
 * (resource_transactions, type `magic-seeds`, dated by game day). A member's
 * full week is what the pass's free column gives at their guards level then
 * (config/forest-pass.ts): judged only for one whole run on screen, and only
 * for a member whose research has been read.
 *
 * The level is the one held BEFORE the week's first game day. A level-up is
 * dated by the read that first saw it, up to a day after it happened, and the
 * game sizes each chest at the level its member had when opening it: SK7's
 * Mozuru opened the Dec 1 week's first chest at G6 (6,200) and the next two
 * at G7 (17,200), and their first G7 read is dated Dec 1. Judged at the
 * week's first day, that read 23,400 of 25,800; at the day before, it is all
 * of G6's 18,600. So nobody is held to a level-up's amounts the game hadn't
 * given yet.
 */
const database_js_1 = require("./database.js");
const guards_repo_js_1 = require("./repositories/guards-repo.js");
const performance_score_js_1 = require("./performance-score.js");
const forest_pass_js_1 = require("../config/forest-pass.js");
const game_day_js_1 = require("../utils/game-day.js");
exports.MAGIC_SEEDS_SLUG = 'magic-seeds';
/**
 * One window's Magic Seeds. `from`/`to` are ISO bounds on resets (`to`
 * exclusive); without them, all time. `isRun`: the window is one of the
 * game's runs of the event — only then is a full week judged.
 */
function forestWeek(clanId, rollover, window) {
    const { from, to } = window;
    const fromDay = from ? (0, game_day_js_1.gameDateFor)(Date.parse(from), rollover) : null;
    const toDay = to ? (0, game_day_js_1.gameDateFor)(Date.parse(to), rollover) : null;
    const conditions = ['rt.clan_id = ?', 'rt.direction = 1', 'ty.slug = ?'];
    const params = [clanId, exports.MAGIC_SEEDS_SLUG];
    if (fromDay) {
        conditions.push('rt.transaction_date >= ?');
        params.push(fromDay);
    }
    // `to` is the closing reset: its game day is the next run's first.
    if (toDay) {
        conditions.push('rt.transaction_date < ?');
        params.push(toDay);
    }
    const sentRows = (0, database_js_1.getDb)().prepare(`
    SELECT rt.member_id AS memberId, SUM(rt.amount) AS sent
      FROM resource_transactions rt
      JOIN resource_types ty ON ty.id = rt.resource_type_id
     WHERE ${conditions.join(' AND ')}
     GROUP BY rt.member_id
  `).all(...params);
    const sent = new Map(sentRows.map((r) => [r.memberId, r.sent]));
    const members = (0, database_js_1.getDb)().prepare('SELECT id, name, is_active AS active FROM members WHERE clan_id = ?')
        .all(clanId);
    const nameOf = new Map(members.map((m) => [m.id, m.name]));
    const ids = new Set([...members.filter((m) => m.active === 1).map((m) => m.id), ...sent.keys()]);
    const judged = window.isRun && from !== undefined && toDay !== null;
    const levels = judged ? (0, guards_repo_js_1.getGuardsLevels)(clanId) : null;
    // The game day before the run's first: the level going into the week.
    const dayBefore = from ? (0, game_day_js_1.gameDateFor)(Date.parse(from) - 1, rollover) : null;
    const seeds = [...ids].map((memberId) => {
        const g = levels?.get(memberId);
        const full = g && dayBefore ? (0, forest_pass_js_1.magicSeedsForWeek)((0, performance_score_js_1.guardsLevelOn)(dayBefore, g.level, g.levelUps)) : null;
        return { memberId, name: nameOf.get(memberId) ?? '', sent: sent.get(memberId) ?? 0, full };
    });
    return { chestLimit: forest_pass_js_1.FOREST_CHEST_WEEKLY_LIMIT, judged, seeds };
}
//# sourceMappingURL=forest-week.js.map
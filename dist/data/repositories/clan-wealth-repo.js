"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.wealthClaims = wealthClaims;
exports.wealthReadings = wealthReadings;
exports.chestKindCounts = chestKindCounts;
/**
 * What My Clan → Wealth reads (clan-wealth-view.ts): the measured claims
 * (game_claims v166 — the clan's wealth right before and after one claim
 * request), the clan's wealth readings (game_clan_stats, every scan) and the
 * chests it recorded in a window, by kind.
 */
const database_js_1 = require("../database.js");
/**
 * Every measured claim since `sinceIso`, of every clan: a chest's wealth is
 * the game's, the same in every clan, so all of them count. The chest kind is
 * its first gift's record (one request opens one kind).
 *
 * CROSS JOIN keeps game_claims the outer loop: with a plain JOIN SQLite walked
 * every chest record and searched game_claims (no gift_id index) for each —
 * minutes on prod (Dec 30 2026).
 */
function wealthClaims(sinceIso) {
    return (0, database_js_1.getDb)().prepare(`
    SELECT ch.name AS chest, s.source AS source, c.batch_size AS batch,
           c.wealth_before AS before, c.wealth_after AS after
      FROM game_claims c
      CROSS JOIN chest_records r ON r.clan_id = c.clan_id AND r.game_gift_id = c.gift_id
      JOIN chests ch ON ch.id = r.chest_id
      JOIN chest_sources s ON s.id = r.chest_source_id
     WHERE c.wealth_after IS NOT NULL AND c.wealth_before IS NOT NULL AND c.claimed_at >= ?
  `).all(sinceIso);
}
/** The clan's wealth readings since `sinceIso`, oldest first. */
function wealthReadings(clanId, sinceIso) {
    const rows = (0, database_js_1.getDb)().prepare(`
    SELECT captured_at AS capturedAt, wealth FROM game_clan_stats
     WHERE clan_id = ? AND captured_at >= ? AND wealth IS NOT NULL
     ORDER BY captured_at
  `).all(clanId, sinceIso);
    return rows.map((r) => ({ at: Date.parse(r.capturedAt), wealth: r.wealth }));
}
/** The chests the clan recorded in [fromMs, toMs), by kind, with their points. */
function chestKindCounts(clanId, fromMs, toMs) {
    return (0, database_js_1.getDb)().prepare(`
    SELECT ch.name AS chest, s.source AS source, COUNT(*) AS count, COALESCE(SUM(r.point_value), 0) AS points
      FROM chest_records r
      JOIN chests ch ON ch.id = r.chest_id
      JOIN chest_sources s ON s.id = r.chest_source_id
     WHERE r.clan_id = ? AND r.captured_at >= ? AND r.captured_at < ?
     GROUP BY r.chest_id, r.chest_source_id
  `).all(clanId, fromMs, toMs);
}
//# sourceMappingURL=clan-wealth-repo.js.map
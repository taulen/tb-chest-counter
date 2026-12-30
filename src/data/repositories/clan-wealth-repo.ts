/**
 * What My Clan → Wealth reads (clan-wealth-view.ts): the measured claims
 * (game_claims v166 — the clan's wealth right before and after one claim
 * request), the clan's wealth readings (game_clan_stats, every scan) and the
 * chests it recorded in a window, by kind.
 */
import { getDb } from '../database.js';
import type { WealthReading } from '../../game-protocol/clan-wealth.js';

export interface WealthClaimRow {
  chest: string;
  source: string;
  batch: number;
  before: number;
  after: number;
}

/**
 * Every measured claim since `sinceIso`, of every clan: a chest's wealth is
 * the game's, the same in every clan, so all of them count. The chest kind is
 * its first gift's record (one request opens one kind).
 *
 * CROSS JOIN keeps game_claims the outer loop: with a plain JOIN SQLite walked
 * every chest record and searched game_claims (no gift_id index) for each —
 * minutes on prod (Dec 30 2026).
 */
export function wealthClaims(sinceIso: string): WealthClaimRow[] {
  return getDb().prepare(`
    SELECT ch.name AS chest, s.source AS source, c.batch_size AS batch,
           c.wealth_before AS before, c.wealth_after AS after
      FROM game_claims c
      CROSS JOIN chest_records r ON r.clan_id = c.clan_id AND r.game_gift_id = c.gift_id
      JOIN chests ch ON ch.id = r.chest_id
      JOIN chest_sources s ON s.id = r.chest_source_id
     WHERE c.wealth_after IS NOT NULL AND c.wealth_before IS NOT NULL AND c.claimed_at >= ?
  `).all(sinceIso) as WealthClaimRow[];
}

/** The clan's wealth readings since `sinceIso`, oldest first. */
export function wealthReadings(clanId: number, sinceIso: string): WealthReading[] {
  const rows = getDb().prepare(`
    SELECT captured_at AS capturedAt, wealth FROM game_clan_stats
     WHERE clan_id = ? AND captured_at >= ? AND wealth IS NOT NULL
     ORDER BY captured_at
  `).all(clanId, sinceIso) as Array<{ capturedAt: string; wealth: number }>;
  return rows.map((r) => ({ at: Date.parse(r.capturedAt), wealth: r.wealth }));
}

export interface ChestKindCount {
  chest: string;
  source: string;
  count: number;
  points: number;
}

/** The chests the clan recorded in [fromMs, toMs), by kind, with their points. */
export function chestKindCounts(clanId: number, fromMs: number, toMs: number): ChestKindCount[] {
  return getDb().prepare(`
    SELECT ch.name AS chest, s.source AS source, COUNT(*) AS count, COALESCE(SUM(r.point_value), 0) AS points
      FROM chest_records r
      JOIN chests ch ON ch.id = r.chest_id
      JOIN chest_sources s ON s.id = r.chest_source_id
     WHERE r.clan_id = ? AND r.captured_at >= ? AND r.captured_at < ?
     GROUP BY r.chest_id, r.chest_source_id
  `).all(clanId, fromMs, toMs) as ChestKindCount[];
}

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
import { getDb } from './database.js';
import { getGuardsLevels } from './repositories/guards-repo.js';
import { guardsLevelOn } from './performance-score.js';
import { FOREST_CHEST_WEEKLY_LIMIT, magicSeedsForWeek } from '../config/forest-pass.js';
import { gameDateFor } from '../utils/game-day.js';

export const MAGIC_SEEDS_SLUG = 'magic-seeds';

export interface ForestSeedsRow {
  memberId: number;
  /** The member's name (the tab lists a member with seeds and no chest too, departed or not). */
  name: string;
  /** Magic Seeds the member sent the clan in the window. */
  sent: number;
  /** The week's full amount at their guards level; null when not judged. */
  full: number | null;
}

export interface ForestWeek {
  /** Forest Chests a member can buy in one week. */
  chestLimit: number;
  /** Whether `full` is judged: one run on screen, not All time. */
  judged: boolean;
  /** Every active member, and anyone else who sent Magic Seeds in the window. */
  seeds: ForestSeedsRow[];
}

/**
 * One window's Magic Seeds. `from`/`to` are ISO bounds on resets (`to`
 * exclusive); without them, all time. `isRun`: the window is one of the
 * game's runs of the event — only then is a full week judged.
 */
export function forestWeek(
  clanId: number,
  rollover: number,
  window: { from?: string; to?: string; isRun: boolean },
): ForestWeek {
  const { from, to } = window;
  const fromDay = from ? gameDateFor(Date.parse(from), rollover) : null;
  const toDay = to ? gameDateFor(Date.parse(to), rollover) : null;
  const conditions = ['rt.clan_id = ?', 'rt.direction = 1', 'ty.slug = ?'];
  const params: unknown[] = [clanId, MAGIC_SEEDS_SLUG];
  if (fromDay) { conditions.push('rt.transaction_date >= ?'); params.push(fromDay); }
  // `to` is the closing reset: its game day is the next run's first.
  if (toDay) { conditions.push('rt.transaction_date < ?'); params.push(toDay); }
  const sentRows = getDb().prepare(`
    SELECT rt.member_id AS memberId, SUM(rt.amount) AS sent
      FROM resource_transactions rt
      JOIN resource_types ty ON ty.id = rt.resource_type_id
     WHERE ${conditions.join(' AND ')}
     GROUP BY rt.member_id
  `).all(...params) as Array<{ memberId: number; sent: number }>;
  const sent = new Map(sentRows.map((r) => [r.memberId, r.sent]));

  const members = getDb().prepare('SELECT id, name, is_active AS active FROM members WHERE clan_id = ?')
    .all(clanId) as Array<{ id: number; name: string; active: number }>;
  const nameOf = new Map(members.map((m) => [m.id, m.name]));
  const ids = new Set([...members.filter((m) => m.active === 1).map((m) => m.id), ...sent.keys()]);

  const judged = window.isRun && from !== undefined && toDay !== null;
  const levels = judged ? getGuardsLevels(clanId) : null;
  // The game day before the run's first: the level going into the week.
  const dayBefore = from ? gameDateFor(Date.parse(from) - 1, rollover) : null;
  const seeds = [...ids].map((memberId): ForestSeedsRow => {
    const g = levels?.get(memberId);
    const full = g && dayBefore ? magicSeedsForWeek(guardsLevelOn(dayBefore, g.level, g.levelUps)) : null;
    return { memberId, name: nameOf.get(memberId) ?? '', sent: sent.get(memberId) ?? 0, full };
  });
  return { chestLimit: FOREST_CHEST_WEEKLY_LIMIT, judged, seeds };
}

/**
 * My Clan → Wealth (/api/game/clan/wealth): where the clan's wealth stands
 * against the game's levels (names.json clanWealth, T37), its pace over the
 * last week, what climbing away from its milestone takes, and what each
 * source's chests add — measured by the scanner's own claims (v166) and
 * multiplied by the members who open them. Pure maths in
 * game-protocol/clan-wealth.ts; this only reads and assembles, with the art
 * the page draws: each source's most-found chest (its picture, by name) and
 * the levels' Chests of Wealth (by item id).
 */
import type { GameNames } from '../game-protocol/static-data.js';
import { chestWealthValues, wealthGauge, type WealthGauge, type WealthLevel } from '../game-protocol/clan-wealth.js';
import { itemIconUrls } from '../game-art/item-icons.js';
import { chestKindCounts, wealthClaims, wealthReadings } from './repositories/clan-wealth-repo.js';
import { getDailyClanStats, getLatestClanStats } from './repositories/game-clan-repo.js';

/** The pace is the last week's: a clan's chests swing by weekday and event. */
export const WEALTH_PACE_DAYS = 7;
/** Days of wealth the chart shows. */
const HISTORY_DAYS = 30;
/** Measured claims older than this are not used (a patch may change a chest's value). */
const SAMPLE_DAYS = 60;
const DAY_MS = 86_400_000;

export interface WealthSourceRow {
  source: string;
  /** The chest of it found most often: the picture the page shows for the source. */
  topChest: string;
  /** That chest's own icon (by its item id) and quality grade — each crypt level's chests have their own colour. */
  topChestIcon: string | null;
  topChestQuality: number;
  /** Wealth one opening adds: the measured chests' mean, weighted by how many were found. Null until one is measured. */
  value: number | null;
  /** Chests of the source found in the window. */
  count: number;
  /** Chest kinds of it found, and how many of them are measured. */
  kinds: number;
  measuredKinds: number;
  /** Its part of the window's measured wealth. */
  share: number | null;
  /** More of it a day, each opened by every member, to climb away. */
  extraPerDay: number | null;
}

export interface RewardChest {
  id: number;
  name: string;
  iconUrl: string | null;
  quality: number;
}

export interface ClanWealthView {
  levels: WealthLevel[];
  /** The levels' Chests of Wealth by item id. */
  rewardChests: RewardChest[];
  gauge: WealthGauge | null;
  days: number;
  sources: WealthSourceRow[];
  /** The window's chests whose wealth is measured, as a share of all of them. */
  measuredShare: number | null;
  /** The clan's wealth, the last read of each game day. */
  history: Array<{ gameDate: string; wealth: number }>;
}

export async function clanWealthView(clanId: number, names: GameNames | null, weeklyGoal: number | null, now = Date.now()): Promise<ClanWealthView> {
  const levels = names?.clanWealth ?? [];
  const days = WEALTH_PACE_DAYS;
  const from = now - days * DAY_MS;
  const values = chestWealthValues(
    wealthClaims(new Date(now - SAMPLE_DAYS * DAY_MS).toISOString()).map((c) => ({
      key: `${c.chest}\u0000${c.source}`, group: c.source, batch: c.batch, before: c.before, after: c.after,
    })),
    levels,
  );

  const bySource = new Map<string, { count: number; kinds: number; measuredKinds: number; measured: number; wealth: number; top: { chest: string; count: number } }>();
  let chestsFound = 0;
  let measuredChests = 0;
  let points = 0;
  const kinds = chestKindCounts(clanId, from, now).map((k) => ({ ...k, v: values.get(`${k.chest}\u0000${k.source}`) }));
  // The Chests of Wealth (the level's reward) add nothing and are no chests
  // members found: a source whose measured chests all add 0 is left out
  // whole, its kinds not measured yet too.
  const noWealth = new Set(kinds.filter((k) => k.v).map((k) => k.source));
  for (const k of kinds) if (k.v && k.v.value > 0) noWealth.delete(k.source);
  for (const k of kinds) {
    const v = k.v;
    if (noWealth.has(k.source) || (v && v.value === 0)) continue;
    chestsFound += k.count;
    points += k.points;
    const s = bySource.get(k.source) ?? { count: 0, kinds: 0, measuredKinds: 0, measured: 0, wealth: 0, top: { chest: k.chest, count: 0 } };
    s.count += k.count;
    s.kinds++;
    if (k.count > s.top.count) s.top = { chest: k.chest, count: k.count };
    if (v) {
      s.measuredKinds++;
      s.measured += k.count;
      s.wealth += v.value * k.count;
      measuredChests += k.count;
    }
    bySource.set(k.source, s);
  }
  // Each source's wealth: all its chests at its measured chests' mean; a
  // source with none measured yet at every measured chest's mean.
  const measuredWealth = [...bySource.values()].reduce((n, s) => n + s.wealth, 0);
  const meanValue = measuredChests ? measuredWealth / measuredChests : 0;
  const wealthOf = (s: { count: number; measured: number; wealth: number }): number => (s.measured ? (s.wealth / s.measured) * s.count : 0);
  const totalWealth = [...bySource.values()].reduce((n, s) => n + wealthOf(s), 0);
  const openingWealth = [...bySource.values()].reduce((n, s) => n + (s.measured ? wealthOf(s) : meanValue * s.count), 0);
  // Each day of the window on its own, valued the same way.
  const openingWealthByDay = Array.from({ length: days }, (_, i) => chestKindCounts(clanId, from + i * DAY_MS, from + (i + 1) * DAY_MS)
    .reduce((n, k) => {
      const s = bySource.get(k.source);
      if (!s || values.get(`${k.chest}\u0000${k.source}`)?.value === 0) return n;
      return n + k.count * (s.measured ? s.wealth / s.measured : meanValue);
    }, 0));
  const rows = [...bySource].map(([source, s]) => ({
    source,
    topChest: s.top.chest,
    value: s.measured ? Math.round(s.wealth / s.measured) : null,
    count: s.count,
    kinds: s.kinds,
    measuredKinds: s.measuredKinds,
    share: s.measured && totalWealth ? wealthOf(s) / totalWealth : null,
  }));

  const stats = getLatestClanStats(clanId);
  const gauge = wealthGauge({
    levels,
    // The window's: where the clan is, its change over the last day, and how much of the time it was at its level.
    readings: wealthReadings(clanId, new Date(from).toISOString()),
    now,
    days,
    members: stats?.members ?? null,
    chestsFound,
    openingWealth,
    openingWealthByDay,
    points,
    weeklyGoal,
    kinds: rows.filter((r) => r.value !== null).map((r) => ({ source: r.source, value: r.value!, count: r.count })),
  });
  const extra = new Map((gauge?.kinds ?? []).map((k) => [k.source, k.extraPerDay]));
  const sources: WealthSourceRow[] = rows
    .map((r) => ({ ...r, topChestIcon: null, topChestQuality: 0, extraPerDay: extra.get(r.source) ?? null }))
    .sort((a, b) => (b.share ?? -1) - (a.share ?? -1) || b.count - a.count || a.source.localeCompare(b.source));

  // Each source's chest as the game's item (names.gifts: id → chest + source),
  // for its own icon and quality grade: a Level 25 Crypt chest is grade 6, a
  // Level 20 one 5 — the colour the game draws its tile in.
  const itemOf = new Map<string, number>();
  for (const [id, gift] of Object.entries(names?.gifts ?? {})) {
    const key = `${gift.chest}\u0000${gift.source}`;
    if (!itemOf.has(key)) itemOf.set(key, Number(id));
  }
  const chestItem = (s: WealthSourceRow): number | null => itemOf.get(`${s.topChest}\u0000${s.source}`) ?? null;
  const rewardIds = [...new Set(levels.flatMap((l) => l.items ?? []))];
  const sourceIds = sources.map(chestItem).filter((id): id is number => id !== null);
  const icons = await itemIconUrls([...rewardIds, ...sourceIds]).catch(() => new Map<number, string>());
  for (const s of sources) {
    const id = chestItem(s);
    s.topChestIcon = id !== null ? icons.get(id) ?? null : null;
    s.topChestQuality = id !== null ? names?.items?.[String(id)]?.quality ?? 0 : 0;
  }
  const history = getDailyClanStats(clanId, new Date(now - HISTORY_DAYS * DAY_MS).toISOString().slice(0, 10))
    .filter((d) => d.wealth !== null)
    .map((d) => ({ gameDate: d.gameDate, wealth: d.wealth as number }));
  return {
    levels,
    rewardChests: rewardIds.map((id) => ({
      id,
      name: names?.gifts?.[String(id)]?.chest ?? '',
      iconUrl: icons.get(id) ?? null,
      quality: names?.items?.[String(id)]?.quality ?? 0,
    })),
    gauge,
    days,
    sources,
    measuredShare: chestsFound ? measuredChests / chestsFound : null,
    history,
  };
}

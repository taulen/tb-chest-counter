/**
 * What a city is doing at the read — the research in progress, the troops in
 * training, the forge, the buildings being upgraded — and the speed boosts
 * running in it, for ANY member's city (decoded Dec 27 2026 from the raw city
 * archive; docs/game-protocol.md#what-a-city-is-doing-city-fields-11-12-16).
 *
 *   field 11  the queue: a T12 Factory row per entry — a research level, a
 *             troop × count, a forge item (names.json `factory`)
 *   field 12  a building row with a start and an end is being upgraded to the
 *             level after the one it has
 *   field 16  timed effects (T20): boost items, the kingdom's boosts and VIP's
 *             own level effect — none of them in field 14
 *
 * The end times are the game's estimate at the read: a speed-up or a boost
 * moves them (one research went from 18 Feb to 26 Jan within an hour). An end
 * at or before the read is finished and waiting to be collected.
 *
 * Boosts keep only what adds to the three speeds (names.json `speeds`), and
 * never VIP's level effects (4000–4024): VIP is added by level
 * (city-speeds.ts, city-stats.ts, crypts.ts), and counting the timed copy
 * would add it twice.
 *
 * VIP itself (activeVipLevel): the player record keeps a VIP LEVEL after the
 * status runs out, but the game gives VIP's bonuses only while it runs — and
 * then VIP's own level effect is in field 16. Checked Dec 27 2026 on 192
 * members' cities: 137 had it running at exactly their record's level, 55 had
 * a level and no effect (lapsed). Until then the site added VIP to all of them.
 *
 * Stored per city read in game_city_snapshots.activity (v164). Pure;
 * tests/game-protocol/city-activity.test.ts.
 */
import type { CityRecord } from './messages.js';
import { VIP_TECH_ID } from './city-speeds.js';
import { cityStats, type CityStats, type GameCityStats } from './city-stats.js';
import type { GameFactory, GameSpeeds, SpeedTriple } from './static-data.js';

/** Unix seconds throughout. */
export interface CityActivity {
  /** The one research in progress: the level it goes to. */
  research: { techId: number; level: number; startedAt: number; endsAt: number } | null;
  training: Array<{ unitId: number; count: number; startedAt: number; endsAt: number }>;
  forge: Array<{ equipmentId: number; startedAt: number; endsAt: number }>;
  /** `level` is the one being built: the building's level + 1. */
  buildings: Array<{ type: number; level: number; startedAt: number; endsAt: number }>;
  /** Queue entries names.json can't name yet (a new kind of production): counted, not shown. */
  unknown: number;
  /** Speed boosts running at the read: [construction, training, research] percent each. */
  boosts: Array<{ effectId: number; endsAt: number; speeds: SpeedTriple }>;
  /**
   * Every boost running at the read with its lines named as "Every bonus"
   * names a city's lasting ones (city-stats.ts) — production, army, points,
   * the speeds too. A boost the table can't name (shields, flags, clan-monster
   * rewards: kinds no lasting bonus has either) is left out, as there.
   */
  bonusBoosts?: Array<{ effectId: number; endsAt: number; stats: CityStats }>;
  /** The VIP level running at the read (activeVipLevel); null: not running. Absent: the reply had no field 16. */
  vip?: number | null;
}

/** VIP's level effects (T21 tech 1000's levels) → the level. */
function vipLevels(speeds: GameSpeeds): Map<number, number> {
  return new Map(Object.entries(speeds.techs[String(VIP_TECH_ID)] ?? {}).map(([level, effect]) => [effect, Number(level)]));
}

/**
 * The VIP level whose bonuses a city has at `readAt` (unix seconds): the level
 * of VIP's own effect running in field 16, null when none runs (the status
 * ran out). Without field 16 or the speeds table nothing can be told: the
 * player record's level, as before.
 */
export function activeVipLevel(
  timedEffects: CityRecord['timedEffects'],
  speeds: GameSpeeds | undefined,
  readAt: number,
  recordVip: number | null,
): number | null {
  if (timedEffects === null || !speeds) return recordVip;
  const levels = vipLevels(speeds);
  let level: number | null = null;
  for (const e of timedEffects) {
    const lv = levels.get(e.id);
    if (lv !== undefined && e.endsAt > readAt && (level === null || lv > level)) level = lv;
  }
  return level;
}

/**
 * The activity of one city read at `readAt` (unix seconds). Null when names.json
 * has no factory table yet (an older build): nothing can be named then.
 */
export function cityActivity(
  city: Pick<CityRecord, 'queue' | 'upgrades' | 'timedEffects'>,
  names: { factory?: GameFactory; speeds?: GameSpeeds; cityStats?: GameCityStats },
  readAt: number,
): CityActivity | null {
  const factory = names.factory;
  if (!factory) return null;
  const out: CityActivity = { research: null, training: [], forge: [], buildings: [], unknown: 0, boosts: [] };
  for (const q of city.queue) {
    const key = String(q.factoryPosId);
    const research = factory.research[key];
    if (research) {
      // One research at a time; were there ever two, the one ending first is shown.
      if (!out.research || q.endsAt < out.research.endsAt) {
        out.research = { techId: research[0], level: research[1], startedAt: q.startedAt, endsAt: q.endsAt };
      }
    } else if (factory.units[key] !== undefined) {
      out.training.push({ unitId: factory.units[key], count: q.count, startedAt: q.startedAt, endsAt: q.endsAt });
    } else if (factory.forge[key] !== undefined) {
      out.forge.push({ equipmentId: factory.forge[key], startedAt: q.startedAt, endsAt: q.endsAt });
    } else {
      out.unknown++;
    }
  }
  for (const u of city.upgrades) {
    out.buildings.push({ type: u.type, level: u.level + 1, startedAt: u.startedAt, endsAt: u.endsAt });
  }
  const vip = names.speeds ? vipLevels(names.speeds) : new Map<number, number>();
  for (const e of city.timedEffects ?? []) {
    const speeds = names.speeds?.effects[String(e.id)];
    if (!speeds || vip.has(e.id) || e.endsAt <= readAt) continue;
    out.boosts.push({ effectId: e.id, endsAt: e.endsAt, speeds: [...speeds] as SpeedTriple });
  }
  if (names.cityStats) {
    out.bonusBoosts = [];
    for (const e of city.timedEffects ?? []) {
      if (vip.has(e.id) || e.endsAt <= readAt) continue;
      const stats = cityStats([{ id: e.id, count: 1 }], names.cityStats);
      if (stats && Object.keys(stats).length) out.bonusBoosts.push({ effectId: e.id, endsAt: e.endsAt, stats });
    }
    out.bonusBoosts.sort((a, b) => a.endsAt - b.endsAt);
  }
  if (city.timedEffects !== null && names.speeds) out.vip = activeVipLevel(city.timedEffects, names.speeds, readAt, null);
  const byEnd = <T extends { endsAt: number }>(a: T, b: T): number => a.endsAt - b.endsAt;
  out.training.sort(byEnd);
  out.forge.sort(byEnd);
  out.buildings.sort(byEnd);
  out.boosts.sort(byEnd);
  return out;
}

/**
 * The research levels a player has PAID for: their levels with the one in
 * progress counted — the game takes a level's cost when it starts. Tools →
 * Costs takes these off what is left; their tier still goes by what they have.
 */
export function paidLevels(levels: Record<string, number>, research: CityActivity['research']): Record<string, number> {
  if (!research) return levels;
  const key = String(research.techId);
  return (levels[key] ?? 0) >= research.level ? levels : { ...levels, [key]: research.level };
}

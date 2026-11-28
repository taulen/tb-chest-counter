/**
 * What a player's losses cost them, from their city as the last scan read it
 * (game_city_snapshots: `stats` from city-stats.ts, `buildings` `{slot: {type,
 * level}}`) — for Tools → Citadel and → Monsters, which plan for one of the
 * viewer's own linked players:
 *
 *  - training discounts per troop kind (the game's "Guardsmen's training
 *    cost" −78 % …): a guardsman, specialist or siege engine lost is trained
 *    again with Silver (the user, Nov 28 2026), and the discounts differ per
 *    kind, so they change which loss is cheaper. Checked in the game: Heavy
 *    Halberdier VII 1,500 × (1 − 0.78) = 330 Silver, the training window's price.
 *  - the Temple's level: a mercenary or monster lost is revived with Gold,
 *    divided by the Temple's factor (battle-data.json `temple`, 5.91 at 45).
 *  - the strength bonus against epic monsters, which the page names when a
 *    battle against an epic is the source of a plan against something else.
 *  - what a march can hold (the user, Nov 28 2026: "a captain can only lead so
 *    much"): the Hero's and each captain's Leadership / Dominance / Authority
 *    at their level (the Heroes table, hero-levels.ts) and the city's bonus to
 *    each — research, VIP, the dragon (its level and stage: taulen's +24.5 %
 *    of +49.5 % Leadership). A march holds its leaders' sum × (1 + bonus):
 *    every one of taulen's 21 shared battles fits inside it with that march's
 *    own bonus, up to 98.6 % full (docs/monster-simulator.md, "March limits").
 *
 * Pure; tests/data/player-economy.test.ts.
 */
import { splitStatKey, type CityStats } from '../game-protocol/city-stats.js';
import { heroLevelView } from '../game-protocol/hero-levels.js';
import type { GameNames } from '../game-protocol/static-data.js';
import { HERO_ENTRY_ID } from '../game-protocol/equipment.js';

/** The game's own labels (English) of the lines read, by what they are. */
export const TRAINING_COST_LABELS = {
  guardsmen: "Guardsmen's training cost",
  specialists: "Specialists' training cost",
  siege: "Siege engines' training cost",
} as const;
export const EPIC_STRENGTH_LABEL = 'Strength of your entire army against epic monsters';

export type TrainingKind = keyof typeof TRAINING_COST_LABELS;

/** The march's three capacities, by the city stat that raises each (the game's English labels). */
export const MARCH_LABELS = { leadership: 'Leadership', dominance: 'Dominance', authority: 'Authority' } as const;
export type MarchPool = keyof typeof MARCH_LABELS;

/** One leader: its field-9 id (1 = the Hero, else the T75 captain id), level, and what it leads at that level. */
export interface MarchLeader extends Record<MarchPool, number> {
  id: number;
  level: number;
  /** A captain's name as the game writes it (T75); null for the Hero. */
  name: string | null;
}

export interface PlayerMarch {
  /** The city's percent to each capacity (0 when it shows none). */
  bonus: Record<MarchPool, number>;
  hero: MarchLeader | null;
  /** Strongest first (highest Leadership; the same curve for every captain, so highest level). */
  captains: MarchLeader[];
}

export interface PlayerEconomy {
  /** Percent per kind (−78 = 78 % cheaper); null when the city shows no such line. */
  training: Record<TrainingKind, number | null>;
  /** The Temple's level, or null when the city record has no Temple. */
  templeLevel: number | null;
  /** Percent; 0 when the city shows none. */
  epicStrength: number;
}

/** A label's percent among a city's stats (any effect kind), or null. */
function statPercent(stats: CityStats, label: string): number | null {
  let found: number | null = null;
  for (const [key, v] of Object.entries(stats)) {
    if (splitStatKey(key).label !== label || !Array.isArray(v)) continue;
    const pct = Number(v[0]);
    if (Number.isFinite(pct)) found = (found ?? 0) + pct;
  }
  return found;
}

/**
 * Who can lead the player's marches and the city's bonus to what they hold.
 * `leaders` from game_player_captains (latestLeaders); a leader the Heroes
 * table has no level for is left out. Null without any leader.
 */
export function playerMarch(
  stats: CityStats | null,
  leaders: ReadonlyArray<{ id: number; level: number; stars: number }> | null | undefined,
  names: Pick<GameNames, 'heroLevels' | 'captains'> | null | undefined,
): PlayerMarch | null {
  const out: MarchLeader[] = [];
  for (const l of leaders ?? []) {
    const view = heroLevelView(names, l.id, l.level, l.stars);
    if (!view?.stats) continue;
    out.push({
      id: l.id, level: l.level, name: l.id === HERO_ENTRY_ID ? null : names?.captains?.[String(l.id)]?.name ?? null,
      leadership: view.stats.leadership, dominance: view.stats.dominance, authority: view.stats.authority,
    });
  }
  if (!out.length) return null;
  const s = stats ?? {};
  const bonus = Object.fromEntries(
    (Object.keys(MARCH_LABELS) as MarchPool[]).map((k) => [k, statPercent(s, MARCH_LABELS[k]) ?? 0]),
  ) as Record<MarchPool, number>;
  return {
    bonus,
    hero: out.find((l) => l.id === HERO_ENTRY_ID) ?? null,
    captains: out.filter((l) => l.id !== HERO_ENTRY_ID).sort((a, b) => b.leadership - a.leadership || b.level - a.level || a.id - b.id),
  };
}

export function playerEconomy(stats: CityStats | null, buildings: unknown, templeType: number | null): PlayerEconomy {
  const s = stats ?? {};
  const training = Object.fromEntries(
    (Object.keys(TRAINING_COST_LABELS) as TrainingKind[]).map((k) => [k, statPercent(s, TRAINING_COST_LABELS[k])]),
  ) as Record<TrainingKind, number | null>;
  let templeLevel: number | null = null;
  if (templeType !== null && buildings && typeof buildings === 'object') {
    for (const b of Object.values(buildings as Record<string, { type?: unknown; level?: unknown }>)) {
      if (b && Number(b.type) === templeType && Number.isFinite(Number(b.level))) templeLevel = Math.max(templeLevel ?? 0, Number(b.level));
    }
  }
  return { training, templeLevel, epicStrength: statPercent(s, EPIC_STRENGTH_LABEL) ?? 0 };
}

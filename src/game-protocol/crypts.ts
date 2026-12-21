/**
 * Crypts: what a full exploration costs and the efficiency behind it — the
 * game's own numbers, for Tools → Crypts (docs/crypts.md).
 *
 * A Crypt is a T7 map object with health (T7 f6[0], item 69 "Crypt health")
 * and a T22 row (CryptStatic in the client's metadata): `[atomId, critAmount,
 * critProbability, healthItem, strike, step, tarItem, tarPerStrike,
 * shieldStart, rewardFinish, rewardStep, clientConfig {maxOilCount, order},
 * condition, …, cryptType]`. Tar 13 explores Common Crypts, Rare Tar 34 Rare
 * ones, Epic Tar 32 Epic ones, Lava Oil 702021 the Trials of Olympus' Tartaros
 * Crypts. lib/crypt-tar.js turns a Crypt and an efficiency into Tar.
 *
 * Tartaros Crypts are reached only by the lines for every Crypt: no Common,
 * Rare or Epic line — efficiency or cost — is aimed at them (Dec 2026), which
 * is why they cost more.
 *
 * Efficiency (effect kind 11) and the exploration cost (kind 10) come in lines
 * aimed at every Crypt (an empty target, or every Crypt listed) or at one kind
 * of Crypt; the lines that reach a Crypt ADD — checked on real explorations,
 * Dec 3 2026. A march counts the city's lines (research, titles, VIP, the
 * clan's research) and the exploring captain's own: Carter's level and stars,
 * the gear, gems and enchantments he wears, and his artifact. Field 14 lists
 * the line-up captains' gear and artifacts as well, which don't go with
 * another captain's march, so the city part leaves those sources out.
 *
 * Pure; tests/game-protocol/crypts.test.ts.
 */
import type { Wire } from './codec.js';

export type CryptFamily = 'common' | 'rare' | 'epic' | 'tartaros';
export const CRYPT_FAMILIES: readonly CryptFamily[] = ['common', 'rare', 'epic', 'tartaros'];
/** The Tar item each kind of Crypt is explored with (Lava Oil for Tartaros). */
export const CRYPT_TAR: Readonly<Record<CryptFamily, number>> = { common: 13, rare: 34, epic: 32, tartaros: 702021 };

/** [health, strike, step, tarPerStrike, maxTar] — lib/crypt-tar.js's input. */
export type CryptSpec = [number, number, number, number, number];
/** 0 = every Crypt, 1 Common, 2 Rare, 3 Epic, 4 Tartaros. */
export type CryptScope = 0 | 1 | 2 | 3 | 4;
/** [scope, 0 efficiency | 1 cost, percent]. */
export type CryptLine = [CryptScope, 0 | 1, number];

export interface GameCrypts {
  /** Each family's regular map Crypt per level. */
  families: Record<CryptFamily, Record<string, CryptSpec>>;
  /** T20 effect id → its Crypt lines (only effects that have some). */
  effects: Record<string, CryptLine[]>;
  /** Captains whose level adds Crypt lines (Carter): id → scope → [level, percent] corners, linear between. */
  captainLevels: Record<string, Partial<Record<CryptScope, Array<[number, number]>>>>;
  /** Captain id → star → effect id (only stars with Crypt lines). */
  captainStars: Record<string, Record<string, number>>;
  /**
   * Olympian Sigils (item 702044, what the Trial of Tartaros ranks by) per
   * step of a Tartaros Crypt's health explored, by level: T22 rewardStep.
   * Rewards go by the health explored, so a full Crypt pays health ÷ step of
   * them whatever the Lava Oil (docs/crypts.md).
   */
  sigils: Record<string, number>;
  /**
   * The game's pictures (sprite names, `icon` so the art build takes them):
   * each family's Crypt on the map (T7 f5), its Tar (T8 f6), the Sigil.
   */
  art: {
    crypts: Partial<Record<CryptFamily, { icon: string }>>;
    tar: Partial<Record<CryptFamily, { icon: string }>>;
    sigil?: { icon: string };
  };
  /** Equipment type (T11) → effect id. */
  items: Record<string, number>;
  /** Gem or enchantment (T8 id, T28 row) → effect id. */
  inserts: Record<string, number>;
  /**
   * The research each regular Crypt level needs before a player can explore
   * it: level → [techId, minimum level] from its T22 condition (f12,
   * "HasTech(1043,1,1)" = Crypts VII for every kind's Level 35). A level the
   * game opens to everyone ("Enabled()") has none. Missing in a names.json
   * from before format 29.
   */
  unlocks?: Record<CryptFamily, Record<string, Array<[number, number]>>>;
}

const TABLE_MAP_OBJECTS = 7;
const TABLE_GIFT_TYPES = 8;
const TABLE_HERO_LEVELS = 10;
const TABLE_EQUIPMENT = 11;
const TABLE_EFFECTS = 20;
export const TABLE_CRYPTS = 22;
export const TABLE_INSERT_EFFECTS = 28;
/** Olympian Sigil: the Trial of Tartaros' tracker item. */
export const OLYMPIAN_SIGIL = 702044;
const TABLE_CAPTAINS = 75;
const HEALTH_ITEM = 69;

const isObj = (v: Wire | undefined): v is Record<string, Wire> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && !('$bin' in v) && !('$pairs' in v);
const num = (v: Wire | undefined): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const pctOf = (v: number): number => Math.round((v - 10000)) / 100;

/** Build names.json `crypts` from the static tables. Pure. */
export function buildCrypts(
  tables: Map<number, Record<string, Wire>>,
  str: (ref: Wire) => string | undefined,
  vec: (ref: Wire) => Wire[] | undefined,
): GameCrypts | undefined {
  const crypts = tables.get(TABLE_CRYPTS);
  const atoms = tables.get(TABLE_MAP_OBJECTS);
  if (!crypts || !atoms) return undefined;

  // Every Crypt per family and level, then the regular one: the numbers most
  // of that level's Crypts share (event and treasure-hunt Crypts differ).
  const byLevel: Record<CryptFamily, Map<number, Map<string, number[]>>> = { common: new Map(), rare: new Map(), epic: new Map(), tartaros: new Map() };
  for (const [id, row] of Object.entries(crypts)) {
    if (!Array.isArray(row)) continue;
    const family = CRYPT_FAMILIES.find((f) => CRYPT_TAR[f] === row[6]);
    const atom = atoms[id];
    if (!family || !Array.isArray(atom)) continue;
    const level = num(atom[15]);
    const healthBundle = Array.isArray(atom[6]) ? atom[6][0] : undefined;
    const hp = isObj(healthBundle) ? num(healthBundle[String(num(row[3]) ?? HEALTH_ITEM)]) : null;
    const strike = num(row[4]); const step = num(row[5]); const perStrike = num(row[7]);
    let max = 0;
    try { max = Number((JSON.parse(str(row[11]) ?? '{}') as { maxOilCount?: unknown }).maxOilCount) || 0; } catch { /* no config */ }
    // No march load (maxOilCount): not a Crypt players explore with Tar (9001–9003 carry a prize config).
    if (!level || !hp || !strike || !step || !perStrike || !max) continue;
    const spec: CryptSpec = [hp, strike, step, perStrike, max];
    const key = JSON.stringify(spec);
    const levels = byLevel[family];
    if (!levels.has(level)) levels.set(level, new Map());
    const ids = levels.get(level)!;
    if (!ids.has(key)) ids.set(key, []);
    ids.get(key)!.push(Number(id));
  }
  const families = { common: {}, rare: {}, epic: {}, tartaros: {} } as GameCrypts['families'];
  const regular: Record<CryptFamily, Set<number>> = { common: new Set(), rare: new Set(), epic: new Set(), tartaros: new Set() };
  const unlocks = { common: {}, rare: {}, epic: {}, tartaros: {} } as NonNullable<GameCrypts['unlocks']>;
  const sigils: GameCrypts['sigils'] = {};
  const art: GameCrypts['art'] = { crypts: {}, tar: {} };
  // A visual's icon: a string, or one per look ({"1": "…"}) — the first.
  const iconOf = (ref: Wire | undefined): string | null => {
    try {
      const v = (JSON.parse(str(ref as Wire) ?? '{}') as { icon?: unknown }).icon;
      const name = typeof v === 'string' ? v : v && typeof v === 'object' ? Object.values(v as Record<string, unknown>)[0] : null;
      return typeof name === 'string' && name ? name : null;
    } catch {
      return null;
    }
  };
  const items = tables.get(TABLE_GIFT_TYPES) ?? {};
  const itemIcon = (id: number): string | null => {
    const row = items[String(id)];
    return Array.isArray(row) ? iconOf(row[6]) : null;
  };
  for (const family of CRYPT_FAMILIES) {
    for (const [level, specs] of [...byLevel[family]].sort((a, b) => a[0] - b[0])) {
      const [key, ids] = [...specs].sort((a, b) => b[1].length - a[1].length || a[1][0] - b[1][0])[0];
      families[family][String(level)] = JSON.parse(key) as CryptSpec;
      for (const id of ids) regular[family].add(id);
      const step = crypts[String(ids[0])];
      const reward = Array.isArray(step) && Array.isArray(step[10]) ? step[10][0] : undefined;
      const n = isObj(reward) ? num(reward[String(OLYMPIAN_SIGIL)]) : null;
      if (family === 'tartaros' && n) sigils[String(level)] = n;
      const needs = Array.isArray(step) ? researchNeeded(step[12], str) : [];
      if (needs.length) unlocks[family][String(level)] = needs;
      // The family's picture: its highest regular Crypt's (they share one).
      const atom = atoms[String(ids[0])];
      const pic = Array.isArray(atom) ? iconOf(atom[5]) : null;
      if (pic) art.crypts[family] = { icon: pic };
    }
    const tarIcon = itemIcon(CRYPT_TAR[family]);
    if (tarIcon) art.tar[family] = { icon: tarIcon };
  }
  const sigilIcon = itemIcon(OLYMPIAN_SIGIL);
  if (sigilIcon) art.sigil = { icon: sigilIcon };

  // Which Crypts a line reaches: every one (no target, or every family's
  // listed) or each family it lists. A line aimed at a handful of event Crypts
  // is left out.
  const scopesOf = (targetRef: Wire): CryptScope[] => {
    const target = vec(targetRef);
    if (!target?.length) return [0];
    const ids = new Set(target.filter((x): x is number => typeof x === 'number'));
    const present = CRYPT_FAMILIES.filter((f) => regular[f].size);
    const covered = present.filter((f) => {
      const reg = regular[f];
      let n = 0;
      for (const id of reg) if (ids.has(id)) n++;
      return n * 2 >= reg.size;
    });
    if (covered.length === present.length) return [0];
    return covered.map((f) => (CRYPT_FAMILIES.indexOf(f) + 1) as CryptScope);
  };
  const effects: GameCrypts['effects'] = {};
  for (const [id, row] of Object.entries(tables.get(TABLE_EFFECTS) ?? {})) {
    if (!Array.isArray(row) || !Array.isArray(row[3])) continue;
    const lines: CryptLine[] = [];
    for (const l of row[3]) {
      if (!Array.isArray(l) || (l[0] !== 10 && l[0] !== 11) || typeof l[5] !== 'number' || !l[5]) continue;
      const pct = pctOf(l[5]);
      if (!pct) continue;
      for (const scope of scopesOf(l[1])) lines.push([scope, l[0] === 11 ? 0 : 1, pct]);
    }
    if (lines.length) effects[id] = lines;
  }
  const hasLines = (eid: Wire | undefined): eid is number => typeof eid === 'number' && !!effects[String(eid)];

  // Captain levels (T10 f7 rows [level, …, [6] effect]) as corners of a line.
  const captainLevels: GameCrypts['captainLevels'] = {};
  for (const [id, row] of Object.entries(tables.get(TABLE_HERO_LEVELS) ?? {})) {
    if (!Array.isArray(row) || !Array.isArray(row[7])) continue;
    const series: Partial<Record<CryptScope, Array<[number, number]>>> = {};
    for (const lv of row[7]) {
      if (!Array.isArray(lv) || typeof lv[0] !== 'number' || !hasLines(lv[6])) continue;
      const sums = new Map<CryptScope, number>();
      for (const [scope, what, pct] of effects[String(lv[6])]) if (what === 0) sums.set(scope, (sums.get(scope) ?? 0) + pct);
      for (const [scope, pct] of sums) (series[scope] ??= []).push([lv[0], Math.round(pct * 100) / 100]);
    }
    const corners: Partial<Record<CryptScope, Array<[number, number]>>> = {};
    for (const [scope, pts] of Object.entries(series) as Array<[string, Array<[number, number]>]>) {
      pts.sort((a, b) => a[0] - b[0]);
      corners[Number(scope) as CryptScope] = pts.filter((p, i) => {
        if (i === 0 || i === pts.length - 1) return true;
        const [a, b] = [pts[i - 1], pts[i + 1]];
        // Keep a point only where the line bends.
        return Math.abs((p[1] - a[1]) * (b[0] - p[0]) - (b[1] - p[1]) * (p[0] - a[0])) > 1e-6;
      });
    }
    if (Object.keys(corners).length) captainLevels[id] = corners;
  }
  // Captain star levels (T75 f12 {star: [star, …, [6] effect]}).
  const captainStars: GameCrypts['captainStars'] = {};
  for (const [id, row] of Object.entries(tables.get(TABLE_CAPTAINS) ?? {})) {
    if (!Array.isArray(row) || !isObj(row[12])) continue;
    for (const [star, sr] of Object.entries(row[12])) {
      if (Array.isArray(sr) && hasLines(sr[6])) (captainStars[id] ??= {})[star] = sr[6];
    }
  }
  const gear: GameCrypts['items'] = {};
  for (const [id, row] of Object.entries(tables.get(TABLE_EQUIPMENT) ?? {})) if (Array.isArray(row) && hasLines(row[6])) gear[id] = row[6];
  const inserts: GameCrypts['inserts'] = {};
  for (const [id, row] of Object.entries(tables.get(TABLE_INSERT_EFFECTS) ?? {})) if (Array.isArray(row) && hasLines(row[4])) inserts[id] = row[4];

  if (!CRYPT_FAMILIES.some((f) => Object.keys(families[f]).length)) return undefined;
  return { families, effects, captainLevels, captainStars, sigils, art, items: gear, inserts, unlocks };
}

/**
 * The research a Crypt's condition (T22 f12: string refs, each a condition
 * like "HasTech(1043,1,1)") requires: every HasTech(id, level, …) term of an
 * all-"&&" condition, each one needed on its own. A condition with "||" (or
 * nothing to check, "Enabled()") locks nothing — the page then shows the
 * level as open, never a level closed that the game opens. Other terms it
 * can't check are skipped the same way.
 */
function researchNeeded(cond: Wire | undefined, str: (ref: Wire) => string | undefined): Array<[number, number]> {
  const refs = Array.isArray(cond) ? cond : cond === undefined ? [] : [cond];
  const texts = refs.map((r) => str(r) ?? '');
  if (texts.some((s) => s.includes('||'))) return [];
  const out = new Map<number, number>();
  for (const s of texts) {
    for (const term of s.split('&&')) {
      const m = /^HasTech\((\d+),(\d+)(?:,\d+)?\)$/.exec(term.trim());
      if (m) out.set(Number(m[1]), Math.max(out.get(Number(m[1])) ?? 0, Number(m[2])));
    }
  }
  return [...out];
}

/**
 * The Crypt levels a player's research doesn't open yet, per kind, lowest
 * first: each level whose required research (GameCrypts.unlocks) isn't at its
 * level in `techs` (techId → level, game_player_techs).
 */
export function lockedCryptLevels(
  unlocks: GameCrypts['unlocks'],
  techs: Readonly<Record<string, number>>,
): Record<CryptFamily, number[]> {
  const out = { common: [], rare: [], epic: [], tartaros: [] } as Record<CryptFamily, number[]>;
  for (const family of CRYPT_FAMILIES) {
    for (const [level, needs] of Object.entries(unlocks?.[family] ?? {})) {
      if (needs.some(([tech, min]) => (techs[String(tech)] ?? 0) < min)) out[family].push(Number(level));
    }
    out[family].sort((a, b) => a - b);
  }
  return out;
}

/** Efficiency and cost by scope [every Crypt, Common, Rare, Epic, Tartaros], in percent. */
export interface CryptBonus {
  eff: [number, number, number, number, number];
  cost: [number, number, number, number, number];
}

export const emptyBonus = (): CryptBonus => ({ eff: [0, 0, 0, 0, 0], cost: [0, 0, 0, 0, 0] });

function addLines(b: CryptBonus, lines: readonly CryptLine[] | undefined, count = 1, onlyKnown = false): void {
  for (const [scope, what, pct] of lines ?? []) {
    const arr = what === 0 ? b.eff : b.cost;
    if (onlyKnown && !arr[scope]) continue;
    arr[scope] += pct * count;
  }
}

const round2 = (v: number): number => Math.round(v * 100) / 100;
function rounded(b: CryptBonus): CryptBonus {
  return { eff: b.eff.map(round2) as CryptBonus['eff'], cost: b.cost.map(round2) as CryptBonus['cost'] };
}

/**
 * Field 14 sources that belong to one captain, not the city: gear (16), the
 * gems and enchantments set into it (32 — T28 effects; the Barracks and walls
 * share the bit but carry no Crypt line), captain levels and stars (128), an
 * artifact's rolls, star level and level (1, 8192, 16384). Kept out of the
 * city part — they go with that captain's march only. Missing 32 counted a
 * line-up Carter's inserts twice (an SK account, Dec 3 2026: +168 %, Epic 25
 * shown at 11 strikes, 13 in the game).
 */
export const CAPTAIN_SOURCE_BITS = 1 | 16 | 32 | 128 | 8192 | 16384;

/**
 * The city's part of every Crypt march: field 14's effects (minus the
 * captains' own), VIP and the clan's research by level — `techs` is
 * names.json cityStats.techs (tech id → level → effect id). The clan's
 * research only adds to a line the city already has, as on the Statistics
 * page (city-stats.ts). Null for a reply without effects.
 */
export function cryptCity(
  effects: ReadonlyArray<{ id: number; source: number; count: number }>,
  table: GameCrypts,
  techs: Record<string, Record<string, number>> | undefined,
  extra: { vip?: number | null; clanLevels?: Record<string, number> } = {},
): CryptBonus | null {
  if (!effects.length) return null;
  const b = emptyBonus();
  for (const e of effects) {
    if ((e.source & CAPTAIN_SOURCE_BITS) !== 0) continue;
    addLines(b, table.effects[String(e.id)], e.count || 1);
  }
  if (extra.vip) addLines(b, table.effects[String(techs?.['1000']?.[String(extra.vip)])]);
  for (const [tech, level] of Object.entries(extra.clanLevels ?? {})) {
    addLines(b, table.effects[String(techs?.[tech]?.[String(level)])], 1, true);
  }
  return rounded(b);
}

/** A level's value on a captain's corners (linear between, flat past the ends). */
function onLine(corners: Array<[number, number]>, level: number): number {
  if (!corners.length) return 0;
  if (level <= corners[0][0]) return level < corners[0][0] ? 0 : corners[0][1];
  for (let i = 1; i < corners.length; i++) {
    const [l1, v1] = corners[i];
    if (level <= l1) {
      const [l0, v0] = corners[i - 1];
      return v0 + ((v1 - v0) * (level - l0)) / (l1 - l0);
    }
  }
  return corners[corners.length - 1][1];
}

export interface CaptainCryptParts {
  level: CryptBonus;
  stars: CryptBonus;
  gear: CryptBonus;
  inserts: CryptBonus;
}

/** One captain's own Crypt bonuses: level, stars, and what he wears with its gems and enchantments. */
export function captainCrypt(
  captain: { id: number; level: number; stars: number },
  worn: ReadonlyArray<{ type: number; enchantment: number; gems: readonly number[] }>,
  table: GameCrypts,
): CaptainCryptParts {
  const level = emptyBonus();
  for (const [scope, corners] of Object.entries(table.captainLevels[String(captain.id)] ?? {}) as Array<[string, Array<[number, number]>]>) {
    level.eff[Number(scope)] += onLine(corners, captain.level);
  }
  const stars = emptyBonus();
  if (captain.stars > 0) addLines(stars, table.effects[String(table.captainStars[String(captain.id)]?.[String(captain.stars)])]);
  const gear = emptyBonus();
  const inserts = emptyBonus();
  for (const item of worn) {
    if (!item.type) continue;
    addLines(gear, table.effects[String(table.items[String(item.type)])]);
    for (const insert of [item.enchantment, ...item.gems]) {
      if (insert) addLines(inserts, table.effects[String(table.inserts[String(insert)])]);
    }
  }
  return { level: rounded(level), stars: rounded(stars), gear: rounded(gear), inserts: rounded(inserts) };
}

/**
 * An artifact's Crypt bonuses at a level and star level with its rolls.
 * `levels` / `stars` are names.json artifacts[type].levels / .stars (effect id
 * → [level | star, lines]); the rolls are effect ids themselves.
 */
export function artifactCrypt(
  artifact: { level: number; star: number; bonuses: readonly number[] },
  type: { levels: Record<string, [number, unknown]>; stars: Record<string, [number, unknown]> } | undefined,
  table: GameCrypts,
): CryptBonus {
  const b = emptyBonus();
  const effectAt = (rows: Record<string, [number, unknown]> | undefined, n: number): string | undefined =>
    Object.entries(rows ?? {}).find(([, [m]]) => m === n)?.[0];
  addLines(b, table.effects[effectAt(type?.levels, artifact.level) ?? '']);
  if (artifact.star > 0) addLines(b, table.effects[effectAt(type?.stars, artifact.star) ?? '']);
  for (const roll of artifact.bonuses) addLines(b, table.effects[String(roll)]);
  return rounded(b);
}

/** Add bonuses together. */
export function sumBonus(...parts: ReadonlyArray<CryptBonus | null | undefined>): CryptBonus {
  const b = emptyBonus();
  for (const p of parts) {
    if (!p) continue;
    for (let i = 0; i < b.eff.length; i++) { b.eff[i] += Number(p.eff[i]) || 0; b.cost[i] += Number(p.cost[i]) || 0; }
  }
  return rounded(b);
}

/** A family's total: the lines for every Crypt plus its own. */
export function familyTotal(b: CryptBonus, family: CryptFamily): { eff: number; cost: number } {
  const i = CRYPT_FAMILIES.indexOf(family) + 1;
  return { eff: round2(b.eff[0] + (b.eff[i] ?? 0)), cost: round2(b.cost[0] + (b.cost[i] ?? 0)) };
}

/** How much a bonus is worth for picking a captain or artifact: the Common total, then Epic. */
export function cryptWeight(b: CryptBonus): number {
  return familyTotal(b, 'common').eff * 1000 + familyTotal(b, 'epic').eff;
}

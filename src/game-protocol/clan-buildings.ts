/**
 * The clan's buildings on the World Map — Clan Capital, Forts, the five
 * production buildings (University, Timber Harvesting, Foundry, Masons,
 * Temple) and, in a Seasonal Kingdom, the Clan Altar — read from the game
 * every scan (docs/game-protocol.md "Clan buildings"). Pure: the scan, the
 * repo and the API share these.
 *
 * Every clan-owned object (clan record f5) reads through 601 like a city. The
 * game client's own metadata names the record (AtomClientDyn) and its header
 * (AtomInfoDyn), so every field here is the game's:
 *
 *   [1]  Info: [2] StaticId (T7 type), [3] CreatedTs, [13] SourceCoord
 *        [realm, x, y], [17] ShieldStartTs, [18] ShieldTs (its end),
 *        [19] ConflagrationTs (a Fort's Conflagration end — it stays set
 *        after), [20] Flags (1 HAS_FIRE, 2 HAS_GUEST, 4 IS_MARCH_IN_POST),
 *        [23] PlacementTs
 *   [4]  Guests — marches stationed in it (reinforcements)
 *   [5]  Items `{id: [id, amount]}` — the Capital's is the treasury
 *   [12] Buildings `{slot: [slot, type, level, …]}` — the object's level
 *   [16] BuffEffects `[[effectId, 0, startTs, endTs]]` — on the Capital,
 *        the Altar's bonus schedule among them
 *   [20] ClanMines (Capital only) `$pairs` [objectId] → AtomClanMineDyn
 *        [[id], StaticAtomId, StaticClanMineId, ItemsLeft, RecountTs,
 *        FractionPlus, FractionMinus, Terreff, ProductionStopTs]
 *   [30] the garrison `[[unitId, count, 0]]` (Capital, Forts)
 *   [32] ShieldActive
 *
 * Static data (names.json `clanBuildings`, built here from T7/T9/T32/T127/T128):
 *   T32 ClanMines   [id, itemPlus, itemMinus, {ItemMinOn: [ItemMinOn,
 *                   SpeedPlus, SpeedMinus, OptionId]}] — id = kind × 100 +
 *                   building level (University 0, Timber 1, Foundry 2,
 *                   Masons 3, Temple 4); speeds are items per second × 10⁶,
 *                   so ÷ 10⁶ × 3600 is the game's "per hour" (150,000 /
 *                   300,000 for a level 25 University's top mode)
 *   T127 ClanAltarByBuildingLevel  [buildingType, {level: altarId}]
 *   T128 ClanAltar  [id, itemMinus, effectType, {LevelStorage: [storage,
 *                   speed, effectId, levelId]}]
 *
 * ItemsLeft is whole items ("In the Warehouse"): members' resource donations
 * (ledger kind 3) land in it to the item, and it drains at SpeedMinus.
 */
import type { Wire } from './codec.js';

// ─── Static data ──────────────────────────────────────────────────────────

/** T7 ids of the clan's own object types (Atoms; names.objects names them). */
export const CLAN_OBJECT_TYPES = {
  altar: 10000,
  capital: 10001,
  fort: 10002,
  university: 10003,
  timber: 10004,
  foundry: 10005,
  masons: 10006,
  temple: 10007,
} as const;

export const TABLE_CLAN_MINES = 32;
export const TABLE_CLAN_ALTAR_BY_LEVEL = 127;
export const TABLE_CLAN_ALTARS = 128;

/** The production modes' speeds are items per second × this. */
export const SPEED_SCALE = 1_000_000;

export interface GameClanBuildings {
  /** Clan object types by T7 id: the game's name and its icon per level band (first level of the band → sprite). */
  types: Record<string, { name: string; icons: Array<{ from: number; icon: string }> }>;
  /** T32 by mine id: the item made, the item used, and the production modes [warehouse from, produce, consume] (per s × 10⁶). */
  mines: Record<string, { produces: number; consumes: number; modes: Array<[number, number, number]> }>;
  /** T127: building type → building level → altar id. */
  altarByLevel: Record<string, Record<string, number>>;
  /** T128 by altar id: the item it burns and its bonus tiers [warehouse from, consume per s × 10⁶, effect id]. */
  altars: Record<string, { consumes: number; tiers: Array<[number, number, number]> }>;
  /** Garrison units (T9 "unit.name.*clanwall*"): name and icon. */
  units: Record<string, { name: string; icon: string }>;
}

type Rows = Record<string, Wire> | undefined;

const isMap = (v: Wire | undefined): v is Record<string, Wire> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && !('$pairs' in v) && !('$bin' in v);

/** A game number: number, bigint (past 2^53) or the decimal string an archive kept it as. */
export function gameNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'string' && /^-?\d+n?$/.test(v)) return Number(v.replace(/n$/, ''));
  return null;
}

/** Rows sorted by their numeric key (a mode table keyed by its warehouse threshold). */
function byKey(m: Record<string, Wire>): Wire[][] {
  return Object.entries(m)
    .filter((e): e is [string, Wire[]] => Array.isArray(e[1]))
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map((e) => e[1]);
}

/**
 * The clan building tables for names.json. `name` turns a T7/T9 name vector
 * into English (the names build's vecText), `str` a string-pool ref.
 */
export function buildClanBuildings(
  tables: Map<number, Record<string, Wire>>,
  str: (ref: Wire) => string | undefined,
  name: (vref: Wire) => string | undefined,
  nameKey: (vref: Wire) => string | undefined,
): GameClanBuildings {
  const types: GameClanBuildings['types'] = {};
  const atoms: Rows = tables.get(7);
  for (const id of Object.values(CLAN_OBJECT_TYPES)) {
    const row = atoms?.[String(id)];
    if (!Array.isArray(row)) continue;
    const n = name(row[3]);
    if (!n) continue;
    const icons: Array<{ from: number; icon: string }> = [];
    try {
      const visual = JSON.parse(str(row[5]) ?? '{}') as { icon?: Record<string, unknown> };
      for (const [from, icon] of Object.entries(visual.icon ?? {})) {
        if (typeof icon === 'string' && /^\d+$/.test(from)) icons.push({ from: Number(from), icon });
      }
    } catch { /* no visual */ }
    icons.sort((a, b) => a.from - b.from);
    types[String(id)] = { name: n, icons };
  }

  const mines: GameClanBuildings['mines'] = {};
  for (const [id, row] of Object.entries(tables.get(TABLE_CLAN_MINES) ?? {})) {
    if (!Array.isArray(row) || !isMap(row[3])) continue;
    const produces = gameNumber(row[1]);
    const consumes = gameNumber(row[2]);
    if (produces === null || consumes === null) continue;
    const modes = byKey(row[3])
      .map((m): [number, number, number] => [gameNumber(m[0]) ?? 0, gameNumber(m[1]) ?? 0, gameNumber(m[2]) ?? 0]);
    if (modes.length) mines[id] = { produces, consumes, modes };
  }

  const altarByLevel: GameClanBuildings['altarByLevel'] = {};
  for (const [id, row] of Object.entries(tables.get(TABLE_CLAN_ALTAR_BY_LEVEL) ?? {})) {
    if (!Array.isArray(row) || !isMap(row[1])) continue;
    const levels: Record<string, number> = {};
    for (const [lv, altar] of Object.entries(row[1])) {
      const a = gameNumber(altar);
      if (a !== null) levels[lv] = a;
    }
    altarByLevel[id] = levels;
  }

  const altars: GameClanBuildings['altars'] = {};
  for (const [id, row] of Object.entries(tables.get(TABLE_CLAN_ALTARS) ?? {})) {
    if (!Array.isArray(row) || !isMap(row[3])) continue;
    const consumes = gameNumber(row[1]);
    if (consumes === null) continue;
    const tiers = byKey(row[3])
      .map((t): [number, number, number] => [gameNumber(t[0]) ?? 0, gameNumber(t[1]) ?? 0, gameNumber(t[2]) ?? 0]);
    if (tiers.length) altars[id] = { consumes, tiers };
  }

  const units: GameClanBuildings['units'] = {};
  for (const [id, row] of Object.entries(tables.get(9) ?? {})) {
    if (!Array.isArray(row) || !/^unit\.name\.(?:new_)?clanwall/.test(nameKey(row[1]) ?? '')) continue;
    const n = name(row[1]);
    if (n) units[id] = { name: n, icon: str(row[4]) ?? '' };
  }

  return { types, mines, altarByLevel, altars, units };
}

// ─── Reading the game ─────────────────────────────────────────────────────

export interface ClanObject {
  objectId: number;
  /** T7 type (CLAN_OBJECT_TYPES). */
  type: number;
  level: number | null;
  realm: number | null;
  x: number | null;
  y: number | null;
  /** Unix s. */
  createdAt: number | null;
  placedAt: number | null;
  flags: number;
  /** Flags HAS_FIRE: on fire right now. */
  onFire: boolean;
  /** ConflagrationTs: when a Fort's Conflagration ends (stays set after it). Unix s, null when never. */
  conflagrationUntil: number | null;
  shieldActive: boolean;
  shieldStart: number | null;
  shieldEnd: number | null;
  /** Marches stationed in it. */
  guests: number;
  garrison: Array<{ unitId: number; count: number }>;
  items: Record<string, number>;
  /** BuffEffects [effectId, startTs, endTs] (the Capital's carry the Altar's schedule). */
  buffs: Array<[number, number, number]>;
}

export interface ClanMineReading {
  /** The building it belongs to. */
  objectId: number;
  type: number;
  /** T32 id (kind × 100 + level). */
  mineId: number;
  /** Items in the warehouse at `recountAt`. */
  itemsLeft: number;
  recountAt: number | null;
  terreff: number | null;
  productionStop: number | null;
}

const arr = (v: Wire | undefined): Wire[] => (Array.isArray(v) ? v : []);
const ts = (v: Wire | undefined): number | null => {
  const n = gameNumber(v);
  return n && n > 0 ? n : null;
};

/** The record inside a single-object 601 body (`[[[record], []]]`, splitCityReply's shape). */
function recordOf(body: Wire): Wire[] {
  let root: Wire = body;
  while (Array.isArray(root) && root.length === 1) root = root[0];
  return arr(arr(arr(root)[0])[0]);
}

/** One clan object's 601 body → what it is, where, and its state. Null when it isn't one. */
export function parseClanObject(body: Wire): ClanObject | null {
  const r = recordOf(body);
  const objectId = gameNumber(arr(r[0])[0]);
  const info = arr(r[1]);
  const type = gameNumber(info[2]);
  if (objectId === null || type === null) return null;
  const pos = arr(info[13]);
  const flags = gameNumber(info[20]) ?? 0;
  let level: number | null = null;
  if (isMap(r[12])) {
    for (const v of Object.values(r[12])) {
      const row = arr(v);
      if (gameNumber(row[1]) === type) level = gameNumber(row[2]);
    }
  }
  const items: Record<string, number> = {};
  if (isMap(r[5])) {
    for (const [k, v] of Object.entries(r[5])) {
      const amount = gameNumber(arr(v)[1]);
      if (amount !== null) items[k] = amount;
    }
  }
  return {
    objectId,
    type,
    level,
    realm: gameNumber(pos[0]),
    x: gameNumber(pos[1]),
    y: gameNumber(pos[2]),
    createdAt: ts(info[3]),
    placedAt: ts(info[23]),
    flags,
    onFire: (flags & 1) !== 0,
    conflagrationUntil: ts(info[19]),
    shieldActive: r[32] === true,
    shieldStart: ts(info[17]),
    shieldEnd: ts(info[18]),
    guests: arr(r[4]).length,
    garrison: arr(r[30])
      .map((e) => arr(e))
      .map((e) => ({ unitId: gameNumber(e[0]) ?? 0, count: gameNumber(e[1]) ?? 0 }))
      .filter((u) => u.unitId > 0 && u.count > 0),
    items,
    buffs: arr(r[16])
      .map((e) => arr(e))
      .map((e): [number, number, number] => [gameNumber(e[0]) ?? 0, gameNumber(e[2]) ?? 0, gameNumber(e[3]) ?? 0])
      .filter((b) => b[0] > 0),
  };
}

/** The Capital's ClanMines (field 20): every production building's warehouse. */
export function parseClanMines(capitalBody: Wire): ClanMineReading[] {
  const m = recordOf(capitalBody)[20];
  const pairs = m && typeof m === 'object' && '$pairs' in m ? (m as { $pairs: Array<[Wire, Wire]> }).$pairs : [];
  const out: ClanMineReading[] = [];
  for (const [, v] of pairs) {
    const d = arr(v);
    const objectId = gameNumber(arr(d[0])[0]);
    const type = gameNumber(d[1]);
    const mineId = gameNumber(d[2]);
    const itemsLeft = gameNumber(d[3]);
    if (objectId === null || type === null || mineId === null || itemsLeft === null) continue;
    out.push({
      objectId, type, mineId, itemsLeft,
      recountAt: ts(d[4]),
      terreff: gameNumber(d[7]),
      productionStop: ts(d[8]),
    });
  }
  return out;
}

// ─── What it means ────────────────────────────────────────────────────────

/** The icon for a level: the band whose first level is the highest at or below it. */
export function iconForLevel(icons: ReadonlyArray<{ from: number; icon: string }>, level: number | null): string {
  let pick = icons[0]?.icon ?? '';
  for (const b of icons) if (level !== null && b.from <= level) pick = b.icon;
  return pick;
}

export interface MineView {
  produces: number;
  consumes: number;
  /** 1-based production mode in effect (the highest whose warehouse threshold the stock reaches). */
  mode: number;
  modes: number;
  producePerHour: number;
  consumePerHour: number;
  /** Days the warehouse lasts at this consumption; null when nothing is used. */
  daysLeft: number | null;
  /** The game's "Production modes" table, per hour. */
  table: Array<{ from: number; producePerHour: number; consumePerHour: number }>;
}

const perHour = (speed: number): number => Math.round((speed / SPEED_SCALE) * 3600);

/** A production building's warehouse against its T32 row. */
export function mineView(mine: GameClanBuildings['mines'][string], itemsLeft: number): MineView {
  let at = 0;
  mine.modes.forEach((m, i) => { if (itemsLeft >= m[0]) at = i; });
  const cur = mine.modes[at];
  const consumePerHour = perHour(cur[2]);
  return {
    produces: mine.produces,
    consumes: mine.consumes,
    mode: at + 1,
    modes: mine.modes.length,
    producePerHour: perHour(cur[1]),
    consumePerHour,
    daysLeft: consumePerHour > 0 ? itemsLeft / (consumePerHour * 24) : null,
    table: mine.modes.map((m) => ({ from: m[0], producePerHour: perHour(m[1]), consumePerHour: perHour(m[2]) })),
  };
}

export interface AltarView {
  altarId: number;
  consumes: number;
  /** Items in the altar at `at`, from its bonus schedule; null without one. */
  itemsLeft: number | null;
  /** 1-based bonus tier now (0 = none running). */
  tier: number;
  tiers: number;
  /** The tier's effect (T20; names.cityStats lines). */
  effectId: number | null;
  /** When the last tier ends — the altar runs dry. Unix s. */
  dryAt: number | null;
  table: Array<{ from: number; consumePerHour: number; effectId: number }>;
}

/**
 * The Clan Altar from the Capital's BuffEffects: the game schedules one buff
 * per tier the warehouse will pass through as it drains (tier 3 lasted
 * 54,376 s at 1,594,444 ⇒ exactly its 86,700 band), so what is left at `at`
 * is each remaining window's length × its tier's speed.
 */
export function altarView(
  cb: GameClanBuildings,
  level: number | null,
  buffs: ReadonlyArray<[number, number, number]>,
  at: number,
): AltarView | null {
  const altarId = level === null ? undefined : cb.altarByLevel[String(CLAN_OBJECT_TYPES.altar)]?.[String(level)];
  const altar = altarId === undefined ? undefined : cb.altars[String(altarId)];
  if (altarId === undefined || !altar) return null;
  const tierOf = new Map(altar.tiers.map((t, i) => [t[2], i]));
  const windows = buffs.filter((b) => tierOf.has(b[0]) && b[2] > at);
  let left = 0;
  let dryAt: number | null = null;
  let tier = 0;
  let effectId: number | null = null;
  for (const [effect, start, end] of windows) {
    const i = tierOf.get(effect) as number;
    left += (altar.tiers[i][1] / SPEED_SCALE) * (end - Math.max(start, at));
    if (dryAt === null || end > dryAt) dryAt = end;
    if (start <= at) { tier = i + 1; effectId = effect; }
  }
  return {
    altarId,
    consumes: altar.consumes,
    itemsLeft: windows.length ? Math.round(left) : null,
    tier,
    tiers: altar.tiers.length,
    effectId,
    dryAt,
    table: altar.tiers.map((t) => ({ from: t[0], consumePerHour: perHour(t[1]), effectId: t[2] })),
  };
}

/** A Fort's Conflagration is on while its end is still ahead. */
export const inConflagration = (o: { conflagrationUntil: number | null }, at: number): boolean =>
  o.conflagrationUntil !== null && o.conflagrationUntil > at;

/** A shield is up when the game says so, or its window holds `at`. */
export const isShielded = (o: { shieldActive: boolean; shieldStart: number | null; shieldEnd: number | null }, at: number): boolean =>
  o.shieldActive || (o.shieldEnd !== null && o.shieldEnd > at && (o.shieldStart === null || o.shieldStart <= at));

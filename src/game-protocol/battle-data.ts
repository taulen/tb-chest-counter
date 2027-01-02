/**
 * What a battle needs from the game's own files: every unit's numbers (T9) and
 * every monster target's army (T7), built beside names.json as battle-data.json
 * once per game patch (static-data.ts) for Tools → Monsters, the shared battle
 * engine (lib/battle-sim.js) and docs/monster-simulator.md.
 *
 *   T9 units   f1 name vector, f2 tier, f4 icon, f6 price (empty for map
 *              monsters), f10 strength, f12 health, f16 leadership ×100,
 *              f17 authority ×100, f18 dominance ×100, f23 tags (string refs:
 *              MELEE, MOUNTED, BEAST, CITYWALLS…), f38 "vs" features
 *              `[[tagRefs], percent, multiplier ×100]` — the multiplier is 100,
 *              or 2000 on a siege engine's feature against walls: the ×20 the
 *              citadel reports showed.
 *   T7 objects f1 type (6 = a monster or NPC army on the map; 22 Exiles' Grove,
 *              2 a player's city), f3 name vector, f6[1] the army
 *              `{unitId: count}` (walls are a unit too: 51 for citadels),
 *              f10 whether the Hero may lead the attack, f11 how many captains
 *              may (0, 1 or 3: Rare squads are the Hero's alone, Common
 *              squads one captain's, Heroic squads and citadels the Hero's
 *              with up to three captains — every shared report agrees),
 *              f15 level, f18 class (1 Common, 2 Rare, 3 Heroic, 4 citadel or
 *              enemy city, 5 Epic, 7 a group raid, 8 Vault of the Ancients,
 *              9 Abyss; 0 an older version kept beside the current one).
 *
 * Measured against 374,502 strikes of shared reports (Nov 28 2026): monsters
 * fight at exactly these numbers with no bonus, and an army is exactly T7's
 * when nobody hit it before.
 *
 * Pure.
 */
import type { Wire } from './codec.js';

export const BATTLE_DATA_FILE = 'battle-data.json';
/** Bump when the file's shape changes (2: who may lead a target; 3: revival gold; 4: training silver; 5: the Temple; 6: epics' rewards; 7: points for every epic — event rewards and own items too; 8: the Tin Man's chests). */
export const BATTLE_DATA_FORMAT = 8;

/** The building level line "Troop revival cost is decreased by" (the Temple's), in a level's props. */
const REVIVAL_PROP = 'building_level.client_info.n0006';

/** T12 (the game's buy table) item id of Silver in a price. */
const SILVER = '2';

/** T7 f1 of an army on the map (monster squads, citadels, enemy cities, vaults). */
const MAP_ARMY = 6;
/** T7 f18 of a citadel (and an enemy city). */
const CLASS_CITADEL = 4;

/** What a player fields a unit as; null for the monsters of the map. */
export type UnitKind = 'guardsmen' | 'specialists' | 'monsters' | 'mercenaries' | 'siege';

export interface BattleUnit {
  name: string;
  /** T9 f2: 1–9 for trained troops (Corax II = 9), the frame colour for icons. */
  tier: number;
  str: number;
  hp: number;
  /** Lower-case tags ("mounted", "beast", "citywalls", "epicmonster"…). */
  tags: string[];
  /** "vs" features: [tags any of which a target must carry, percent, damage multiplier (1, or 20 for siege on walls)]. */
  vs: Array<[string[], number, number]>;
  icon: string;
  /** Set for units a player can send; absent for the map's monsters. */
  kind?: UnitKind;
  /** March costs per unit (only the one that applies is set). */
  lead?: number;
  dom?: number;
  auth?: number;
  /** Gold to revive one lost in an attack (T9 f6, item 1 = Gold; equals Kaiculator's revival gold for all 53 mercenaries it lists). */
  revive?: number;
  /**
   * Silver to train a new one (T12, the row selling one of it; the Food beside
   * it, ~1/60 of the Silver, is left out). What a lost guardsman, specialist
   * or siege engine costs — players train those again rather than revive them;
   * monsters and mercenaries are revived (the user, Nov 28 2026). Absent for
   * mercenaries: the game sells none.
   */
  train?: number;
}

export interface BattleTarget {
  /** Every T7 id with this name, level and army (reports name one of them). */
  ids: number[];
  name: string;
  level: number;
  /** T7 f18 (see above). */
  cls: number;
  /** Whether the Hero may lead the attack (T7 f10). */
  hero: boolean;
  /** How many captains may join it (T7 f11): 0 = the Hero's alone. */
  captains: number;
  /** [unitId, count], strongest stack first. */
  army: Array<[number, number]>;
  /** An Epic's or a group raid's whole reward (class 5 and 7 only; epicReward). */
  reward?: EpicReward;
}

/**
 * What a whole epic hands out, from its T7 f7[0] reward `{itemId: amount}`
 * (docs/kingdom-epics.md): every hit earns its share of both, by the damage it
 * does — a chest each time the epic's health crosses another 1/chests of it.
 *
 *   chests  the reward's chest (the T8 row of kind 10: "Armageddon Chest" ×35)
 *   points  what a hit earns, counting down to the next chest (tbclanportal's
 *           HP; the user, Dec 19 2026: points for every epic, never health):
 *           1. the reward's item an event scores by (a `scoreItemId` in the
 *              game's event configs: "Armageddon Points" 750M). Two epics also
 *              give an event-wide rating trophy (Fenrir, Jörmungandr:
 *              ragnarok_rating_trophy); the item fewer epic kinds give is the
 *              epic's own;
 *           2. else one from its event-conditional rewards (T7 f19, given
 *              while that event runs) that only a few kinds give (≤ 3) —
 *              Hellforge's "Hellforge points" 150M, the game's "You may find"
 *              89,616,805 at 59.7 % health (the user's screenshot);
 *           3. else the reward's largest item of its own (kind 1, given by at
 *              most a quarter of the epic kinds): the Arcanomancer's Omen
 *              Sigils 800M.
 *           Absent only when none fits (one Summer Doom variant).
 *
 * The Tin Man's chests are in T7 f27 `{0: [{item: amount}]}` instead (only his
 * 750 rows use it): given to the clan when he dies, none before. Checked on
 * SK7's gifts, Jan 1-2 2027: levels 107-112 gave 400, 416, 433 + 450, 468, 487.
 */
export interface EpicReward {
  chestItem?: number;
  chests?: number;
  pointsItem?: number;
  points?: number;
}

/** T8 f1 of a chest (a reward's chest item). */
const ITEM_KIND_CHEST = 10;
/** T7 f18 classes whose reward the epic watch reads: Epic, group raid. */
const EPIC_CLASSES: ReadonlySet<number> = new Set([5, 7]);

/** What epicReward needs from the game's files: T8 (items) and the items events score by. */
export interface EpicRewardInput {
  t8: Record<string, Wire> | undefined;
  /** Every `scoreItemId` the event configs name (scoreItemIds). */
  scoreItems: ReadonlySet<number>;
}

/** How many epic kinds (names) give each item: in their reward (f7) and in their event rewards (f19). */
export interface EpicGivers {
  reward: ReadonlyMap<number, number>;
  events: ReadonlyMap<number, number>;
  /** Epic kinds counted. */
  kinds: number;
}

/** An f19 event reward counts as an epic's points only when this few kinds give it. */
const EVENT_POINTS_MAX_GIVERS = 3;
/** T8 f1 of a plain item (points, coins). */
const ITEM_KIND_PLAIN = 1;

/** The `{itemId: amount}` maps of an f19 value (`{key: [reward, …]}`). */
export function eventRewards(f19: Wire | undefined): Array<Record<string, Wire>> {
  if (!f19 || typeof f19 !== 'object' || Array.isArray(f19)) return [];
  return Object.values(f19 as Record<string, Wire>)
    .map((v) => (Array.isArray(v) ? v[0] : undefined))
    .filter((r): r is Record<string, Wire> => !!r && typeof r === 'object' && !Array.isArray(r));
}

/** Every `"scoreItemId": n` in the string pool (event configs are JSON strings in it). */
export function scoreItemIds(strings: Iterable<Wire>): Set<number> {
  const out = new Set<number>();
  for (const s of strings) {
    if (typeof s !== 'string' || !s.includes('scoreItemId')) continue;
    for (const m of s.matchAll(/"scoreItemId"\s*:\s*(\d+)/g)) out.add(Number(m[1]));
  }
  return out;
}

/**
 * An epic's chests and points from its T7 reward (f7[0]) and event rewards
 * (f19) — the rule in EpicReward's doc. `givers` counts how many epic kinds
 * give each item.
 */
export function epicReward(
  reward: Wire | undefined,
  input: EpicRewardInput,
  givers: EpicGivers,
  events: Array<Record<string, Wire>> = [],
  /** T7 f27: what the clan gets for the kill (the Tin Man). */
  killReward?: Wire,
): EpicReward | undefined {
  if (!reward || typeof reward !== 'object' || Array.isArray(reward)) return undefined;
  const out: EpicReward = {};
  const kindOf = (item: string): Wire | undefined => (Array.isArray(input.t8?.[item]) ? (input.t8![item] as Wire[])[1] : undefined);
  const scored: Array<[number, number]> = [];
  const own: Array<[number, number]> = [];
  for (const [k, v] of Object.entries(reward as Record<string, Wire>)) {
    const item = Number(k);
    const amount = num(v);
    if (!(amount > 0)) continue;
    if (kindOf(k) === ITEM_KIND_CHEST) {
      if (out.chestItem === undefined) {
        out.chestItem = item;
        out.chests = amount;
      }
    } else if (input.scoreItems.has(item)) {
      scored.push([item, amount]);
    } else if (kindOf(k) === ITEM_KIND_PLAIN && (givers.reward.get(item) ?? 0) <= givers.kinds / 4) {
      own.push([item, amount]);
    }
  }
  if (out.chestItem === undefined) {
    for (const r of eventRewards(killReward)) {
      for (const [k, v] of Object.entries(r)) {
        if (out.chestItem !== undefined || kindOf(k) !== ITEM_KIND_CHEST || !(num(v) > 0)) continue;
        out.chestItem = Number(k);
        out.chests = num(v);
      }
    }
  }
  const byFewestGivers = (m: ReadonlyMap<number, number>) => (a: [number, number], b: [number, number]) =>
    (m.get(a[0]) ?? 0) - (m.get(b[0]) ?? 0) || a[0] - b[0];
  if (scored.length) {
    [out.pointsItem, out.points] = scored.sort(byFewestGivers(givers.reward))[0];
  } else {
    const fromEvents = new Map<number, number>();
    for (const r of events) {
      for (const [k, v] of Object.entries(r)) {
        const item = Number(k);
        const amount = num(v);
        if (amount > 0 && input.scoreItems.has(item) && (givers.events.get(item) ?? 0) <= EVENT_POINTS_MAX_GIVERS) {
          fromEvents.set(item, Math.max(fromEvents.get(item) ?? 0, amount));
        }
      }
    }
    if (fromEvents.size) {
      [out.pointsItem, out.points] = [...fromEvents].sort(byFewestGivers(givers.events))[0];
    } else if (own.length) {
      [out.pointsItem, out.points] = own.sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
    }
  }
  return out.chests !== undefined || out.points !== undefined ? out : undefined;
}

/**
 * The Temple, where troops lost in an attack are revived: its building type (a
 * city's `buildings` carry `{type, level}`) and, per level, how many times
 * cheaper it makes a revival — the game's own "Troop revival cost is decreased
 * by 5.91 times" (level 45). Checked against the game's level table, Nov 28 2026.
 */
export interface TempleRevival {
  type: number;
  /** Level → divisor of the revival price (1.04 at level 1 … 5.91 at 45). */
  times: Record<string, number>;
}

export interface BattleData {
  format: number;
  /** names.json's version key: the static data it was built from. */
  version: string;
  units: Record<string, BattleUnit>;
  targets: BattleTarget[];
  /** Absent when the game's files have no building with the revival line. */
  temple?: TempleRevival;
}

export interface BattleLookups {
  /** A string-pool entry. */
  str: (ref: Wire | undefined) => string | undefined;
  /** A name vector's text, or undefined when its key has no text in the game's files (test or unused objects). */
  name: (vref: Wire | undefined) => string | undefined;
  /** A name vector's translation key ("atom.name.elven_stronghold"), for telling citadels by the game's own key. */
  key?: (vref: Wire | undefined) => string | undefined;
}

/** A citadel's name key: `atom.name.<kind>_stronghold` (the citadels the names build keeps, static-data.ts). */
const CITADEL_KEY = /^atom\.name\.[a-z]+_stronghold$/;

const num = (v: Wire | undefined): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const isRow = (r: Wire): r is Wire[] => Array.isArray(r);
const nonEmpty = (v: Wire | undefined): boolean => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0;

function rowsOf(t: Record<string, Wire> | undefined): Array<[number, Wire[]]> {
  return Object.entries(t ?? {})
    .filter((e): e is [string, Wire[]] => isRow(e[1]))
    .map(([id, row]) => [Number(id), row] as [number, Wire[]])
    .sort((a, b) => a[0] - b[0]);
}

/** How a player fields a priced unit: its march cost decides, then its tags. */
function kindOf(tags: Set<string>, lead: number, dom: number, auth: number): UnitKind | null {
  if (auth > 0) return 'mercenaries';
  if (dom > 0) return 'monsters';
  if (lead <= 0) return null;
  if (tags.has('engine') || tags.has('siege')) return 'siege';
  if (tags.has('guardsmen')) return 'guardsmen';
  if (tags.has('specialist')) return 'specialists';
  return null;
}

/**
 * Silver to train one of each unit, from T12 — the game's buy table: f2[0] the
 * price `{itemId: amount}`, f4[1] the product `{unitId: count}` (a row's own id
 * is NOT the unit's). The lowest-id row selling exactly one unit for Silver.
 */
export function trainingSilver(t12: Record<string, Wire> | undefined): Map<number, number> {
  const out = new Map<number, number>();
  for (const [, row] of rowsOf(t12)) {
    const price = Array.isArray(row[2]) ? row[2][0] : undefined;
    const product = Array.isArray(row[4]) ? row[4][1] : undefined;
    if (!nonEmpty(price) || !nonEmpty(product)) continue;
    const silver = num((price as Record<string, Wire>)[SILVER]);
    const items = Object.entries(product as Record<string, Wire>);
    if (!(silver > 0) || items.length !== 1 || num(items[0][1]) !== 1) continue;
    const unitId = Number(items[0][0]);
    if (!out.has(unitId)) out.set(unitId, silver);
  }
  return out;
}

/**
 * The Temple's revival discount per level, from T14 (buildings: f6 `{level:
 * [level, …]}`). A level points at its window text — a JSON string with
 * `props: [{propText, propValue}]` — and the Temple is the building whose
 * levels carry the revival line (`times(value=5.91)`), found by that text key
 * rather than by its type id.
 */
export function templeRevival(t14: Record<string, Wire> | undefined, str: BattleLookups['str']): TempleRevival | undefined {
  for (const [type, row] of rowsOf(t14)) {
    const levels = row[6];
    if (!levels || typeof levels !== 'object' || Array.isArray(levels)) continue;
    const times: Record<string, number> = {};
    for (const [level, entry] of Object.entries(levels as Record<string, Wire>)) {
      if (!Array.isArray(entry)) continue;
      for (const ref of entry) {
        const text = typeof ref === 'number' ? str(ref) : undefined;
        if (!text || !text.includes(REVIVAL_PROP)) continue;
        try {
          const props = (JSON.parse(text) as { props?: Array<{ propText?: string; propValue?: string }> }).props ?? [];
          const value = Number(/value=([\d.]+)/.exec(props.find((p) => p.propText === REVIVAL_PROP)?.propValue ?? '')?.[1]);
          if (value > 0) times[level] = value;
        } catch { /* not a props text */ }
      }
    }
    if (Object.keys(times).length) return { type, times };
  }
  return undefined;
}

export function buildBattleData(
  t7: Record<string, Wire> | undefined,
  t9: Record<string, Wire> | undefined,
  look: BattleLookups,
  version: string,
  t12?: Record<string, Wire>,
  t14?: Record<string, Wire>,
  epics?: EpicRewardInput,
): BattleData {
  const tagList = (v: Wire | undefined): string[] =>
    (Array.isArray(v) ? v : []).map((r) => look.str(r)?.toLowerCase()).filter((s): s is string => !!s);
  const trainPrice = trainingSilver(t12);

  // Every unit that can fight, by id.
  const all = new Map<number, BattleUnit & { priced: boolean }>();
  for (const [id, row] of rowsOf(t9)) {
    const str = num(row[10]);
    const hp = num(row[12]);
    const name = look.name(row[1]);
    if (!(str > 0) || !(hp > 0) || !name) continue;
    const tags = tagList(row[23]);
    const vs: BattleUnit['vs'] = [];
    for (const f of Array.isArray(row[38]) ? row[38] : []) {
      if (!Array.isArray(f) || !Array.isArray(f[0])) continue;
      const on = tagList(f[0]);
      const pct = num(f[1]);
      const mult = num(f[2]) > 0 ? num(f[2]) / 100 : 1;
      if (on.length && (pct || mult !== 1)) vs.push([on, pct, mult]);
    }
    const lead = num(row[16]) / 100;
    const auth = num(row[17]) / 100;
    const dom = num(row[18]) / 100;
    const priced = Array.isArray(row[6]) && nonEmpty(row[6][0]);
    const unit: BattleUnit & { priced: boolean } = { name, tier: num(row[2]), str, hp, tags, vs, icon: look.str(row[4]) ?? '', priced };
    const kind = priced ? kindOf(new Set(tags), lead, dom, auth) : null;
    if (kind) {
      unit.kind = kind;
      const gold = num((row[6] as Wire[])[0] && typeof (row[6] as Wire[])[0] === 'object' ? ((row[6] as Wire[])[0] as Record<string, Wire>)['1'] : undefined);
      if (gold > 0) unit.revive = gold;
      const silver = trainPrice.get(id);
      if (silver && kind !== 'mercenaries') unit.train = silver;
      if (kind === 'mercenaries') unit.auth = auth;
      else if (kind === 'monsters') unit.dom = dom;
      else unit.lead = lead;
    }
    all.set(id, unit);
  }

  // A trained troop or mercenary appears again under a higher id with the same
  // numbers and no march cost (75xxx): the lowest id is the one armies carry.
  const seen = new Map<string, BattleUnit>();
  const fieldable = new Set<number>();
  for (const [id, u] of all) {
    if (!u.kind) continue;
    const key = `${u.name}|${u.str}|${u.hp}|${u.kind}`;
    const kept = seen.get(key);
    if (kept) {
      // Should the shop sell the copy, the one armies carry takes its price.
      if (u.train && !kept.train) kept.train = u.train;
      delete u.kind;
      delete u.train;
      continue;
    }
    seen.set(key, u);
    fieldable.add(id);
  }

  // Monster targets: one per name, level and army, of the family's live class (below).
  type Cand = { id: number; name: string; level: number; cls: number; hero: boolean; captains: number; army: Array<[number, number]>; key: string; reward?: Wire; events: Array<Record<string, Wire>>; killReward?: Wire };
  const groups = new Map<string, Cand[]>();
  const citadelNames = new Set<string>();
  // Per item, the epic kinds (names) that give it — in their reward and in
  // their event rewards: an event-wide trophy or rating is given by many, an
  // epic's own points by its kind alone (epicReward).
  const rewardGivers = new Map<number, Set<string>>();
  const eventGivers = new Map<number, Set<string>>();
  const epicKinds = new Set<string>();
  const count = (m: Map<number, Set<string>>, item: number, kind: string): void => {
    const set = m.get(item) ?? new Set<string>();
    set.add(kind);
    m.set(item, set);
  };
  for (const [id, row] of rowsOf(t7)) {
    if (row[1] !== MAP_ARMY) continue;
    const name = look.name(row[3]);
    const raw = Array.isArray(row[6]) ? row[6][1] : undefined;
    if (!name || !nonEmpty(raw)) continue;
    if (CITADEL_KEY.test(look.key?.(row[3]) ?? '')) citadelNames.add(name);
    const army: Array<[number, number]> = Object.entries(raw as Record<string, Wire>)
      .map(([u, n]) => [Number(u), num(n)] as [number, number])
      .filter(([, n]) => n > 0);
    if (!army.length || army.some(([u]) => !all.has(u))) continue;
    army.sort((a, b) => all.get(b[0])!.str * b[1] - all.get(a[0])!.str * a[1] || a[0] - b[0]);
    const level = num(row[15]);
    const g = `${name}|${level}`;
    if (!groups.has(g)) groups.set(g, []);
    const hero = row[10] === 1;
    const captains = num(row[11]);
    const cls = num(row[18]);
    const reward = EPIC_CLASSES.has(cls) && Array.isArray(row[7]) ? row[7][0] : undefined;
    const events = EPIC_CLASSES.has(cls) ? eventRewards(row[19]) : [];
    if (epics && reward && typeof reward === 'object' && !Array.isArray(reward)) {
      epicKinds.add(name);
      for (const k of Object.keys(reward)) count(rewardGivers, Number(k), name);
      for (const r of events) for (const k of Object.keys(r)) count(eventGivers, Number(k), name);
    }
    // Who may lead is part of a target's identity: one version can be the Hero's, another a captain's.
    groups.get(g)!.push({ id, name, level, cls, hero, captains, army, reward, events, killReward: EPIC_CLASSES.has(cls) ? row[27] : undefined, key: JSON.stringify([hero, captains, [...army].sort((a, b) => a[0] - b[0])]) });
  }
  const sizes = (m: Map<number, Set<string>>) => new Map([...m].map(([item, kinds]) => [item, kinds.size]));
  const givers: EpicGivers = { reward: sizes(rewardGivers), events: sizes(eventGivers), kinds: epicKinds.size };
  // Which class of a family is the live one. Class 0 never is (older versions:
  // a "Common Elf squad" of legacy Inferno units, the old Legendary and Epic
  // Elf/Barbarian/Cursed squads — no shared report ever hit one, Nov 28 2026).
  // A citadel family keeps its citadels (class 4; its class-2 objects are the
  // old citadels, 0 of 29 hits); any other its main class (Common Elf squad:
  // 30 of class 1, 5 stray class-2 objects).
  const liveClass = new Map<string, number>();
  {
    const counts = new Map<string, Map<number, number>>();
    for (const list of groups.values()) {
      for (const c of list) {
        if (c.cls === 0) continue;
        const m = counts.get(c.name) ?? new Map<number, number>();
        m.set(c.cls, (m.get(c.cls) ?? 0) + 1);
        counts.set(c.name, m);
      }
    }
    for (const [name, m] of counts) {
      // A citadel is live only as class 4: Barbarian 25 and Inferno 15 exist only as
      // class 2 and are not in the game (the user, Nov 28 2026: Elven and Cursed only).
      if (citadelNames.has(name) || m.has(CLASS_CITADEL)) {
        if (m.has(CLASS_CITADEL)) liveClass.set(name, CLASS_CITADEL);
        continue;
      }
      liveClass.set(name, [...m].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0]);
    }
  }
  const targets: BattleTarget[] = [];
  const used = new Set<number>(fieldable);
  for (const list of groups.values()) {
    const pick = list.filter((c) => c.cls !== 0 && c.cls === liveClass.get(c.name));
    const byArmy = new Map<string, BattleTarget>();
    for (const c of pick) {
      const t = byArmy.get(c.key);
      if (t) {
        t.ids.push(c.id);
        continue;
      }
      // An epic's versions share their army and their amounts (Hellforge's
      // chest item differs between versions, never its count): the first one's.
      const reward = epics && c.reward !== undefined ? epicReward(c.reward, epics, givers, c.events, c.killReward) : undefined;
      byArmy.set(c.key, { ids: [c.id], name: c.name, level: c.level, cls: c.cls, hero: c.hero, captains: c.captains, army: c.army, ...(reward ? { reward } : {}) });
    }
    for (const t of byArmy.values()) {
      targets.push(t);
      for (const [u] of t.army) used.add(u);
    }
  }
  targets.sort((a, b) => a.name.localeCompare(b.name) || a.level - b.level || a.ids[0] - b.ids[0]);

  const units: BattleData['units'] = {};
  for (const id of [...used].sort((a, b) => a - b)) {
    const { priced: _p, ...u } = all.get(id)!;
    units[String(id)] = u;
  }
  const temple = templeRevival(t14, look.str);
  return { format: BATTLE_DATA_FORMAT, version, units, targets, ...(temple ? { temple } : {}) };
}

/** The English names of the units battle data carries, for names.json (and so the game's own text in every site language). */
export function battleUnitNames(data: BattleData): Record<string, string> {
  return Object.fromEntries(Object.entries(data.units).map(([id, u]) => [id, u.name]));
}

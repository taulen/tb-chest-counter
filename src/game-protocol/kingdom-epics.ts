/**
 * The epic watch's reading of the game (docs/kingdom-epics.md). Pure.
 *
 *   - The kingdom chat (`triumph_realm_channel_<realm>`, custom_type
 *     realmGroup) gets a game post for every epic the moment it appears: a
 *     `service` message whose one sub is `{type: "coord", entryType: "spawn",
 *     realmId, x, y, staticId, name: ""}` — staticId the epic's T7 type
 *     (recorded Dec 19 2026: Argrimor 8890000 at 1071:629:633 posted 10:41:59,
 *     Fire Hydra 4102 at 1071:495:519 posted 11:00:56, each the second the
 *     map object was created).
 *   - Message 601 — the request that reads a city — reads an epic by its map
 *     object id (the client sends it when the epic is opened). The record:
 *       [0] [objectId]
 *       [1] [[owner], [clan], type, createdAt, expiresAt, ?, ?, ?, realm, realm,
 *            …, [realm, x, y]@13, …]            (unix seconds; lives 26 h)
 *       [30] the army as it stands: [[unitId, count, 0], …]
 *     The army's health against the full army (T7 f6, battle-data.json) is
 *     the epic's health; its stacks are the units it still has.
 */
import type { Wire } from './codec.js';
import type { BattleData, BattleTarget } from './battle-data.js';
import { parseChatSubs } from './chat-text.js';

/** The kingdom chat's channel: one per kingdom, every player of it a member. */
export const KINGDOM_CHANNEL_PREFIX = 'triumph_realm_channel_';

export function kingdomChannelUrl(realm: number): string {
  return `${KINGDOM_CHANNEL_PREFIX}${realm}`;
}

/** The kingdom a kingdom-chat channel belongs to, or null for any other channel. */
export function realmOfKingdomChannel(url: string): number | null {
  if (!url.startsWith(KINGDOM_CHANNEL_PREFIX)) return null;
  const n = Number(url.slice(KINGDOM_CHANNEL_PREFIX.length));
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** An epic as the kingdom chat announced it. */
export interface EpicSpawnPost {
  messageId: number;
  /** The post's time, epoch ms — the epic's creation, to the second. */
  postedAt: number;
  realm: number;
  x: number;
  y: number;
  /** The epic's T7 map-object type (battle-data.json target id). */
  staticId: number;
}

/** The kingdom chat message, as far as the spawn post needs it. */
export interface KingdomChatLine {
  messageId: number;
  createdAt: number;
  customType: string;
  data: string;
}

/**
 * The epic a kingdom-chat line announces, or null. Only the game's own posts
 * count (`service`): a player sharing an epic's location sends entryType
 * `poi`, never `spawn`.
 */
export function epicSpawnOf(m: KingdomChatLine): EpicSpawnPost | null {
  if (m.customType !== 'service') return null;
  for (const sub of Object.values(parseChatSubs(m.data))) {
    if (sub.type !== 'coord' || sub.entryType !== 'spawn') continue;
    const realm = Number(sub.realmId);
    const x = Number(sub.x);
    const y = Number(sub.y);
    const staticId = Number(sub.staticId);
    if (![realm, x, y, staticId].every(Number.isInteger) || realm <= 0 || staticId <= 0) continue;
    return { messageId: m.messageId, postedAt: m.createdAt, realm, x, y, staticId };
  }
  return null;
}

/** An epic as message 601 reads it. */
export interface EpicRecord {
  objectId: number;
  type: number;
  realm: number;
  x: number;
  y: number;
  /** Unix seconds. */
  createdAt: number | null;
  expiresAt: number | null;
  /** The clan it was summoned by (a Tin Man's; field 28), null for the kingdom's own. */
  clanId: number | null;
  /** [unitId, count] as it stands. */
  army: Array<[number, number]>;
}

const arr = (v: Wire | undefined): Wire[] => (Array.isArray(v) ? v : []);
const num = (v: Wire | undefined): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The record inside one 601 reply body (splitCityReply's `[[[record], []]]`, or the reply's own body). */
export function epicRecordOf(body: Wire): Wire[] | null {
  let root: Wire = body;
  while (Array.isArray(root) && root.length === 1) root = root[0];
  const rec = arr(arr(root)[0])[0];
  return Array.isArray(rec) && Array.isArray(rec[0]) && Array.isArray(rec[1]) ? rec : null;
}

/** An epic's record (one 601 reply body), or null when it isn't one with an army. */
export function parseEpicRecord(body: Wire): EpicRecord | null {
  const rec = epicRecordOf(body);
  if (!rec) return null;
  const objectId = num(arr(rec[0])[0]);
  const head = arr(rec[1]);
  const type = num(head[2]);
  const pos = arr(head[13]);
  const army = arr(rec[30]);
  if (objectId === null || type === null || pos.length !== 3 || !Array.isArray(rec[30])) return null;
  const [realm, x, y] = pos.map((p) => num(p));
  if (realm === null || x === null || y === null) return null;
  const stacks: Array<[number, number]> = [];
  for (const s of army) {
    const unit = num(arr(s)[0]);
    const count = num(arr(s)[1]);
    if (unit !== null && count !== null) stacks.push([unit, count]);
  }
  return {
    objectId, type, realm, x, y,
    createdAt: num(head[3]) || null,
    expiresAt: num(head[4]) || null,
    clanId: num(arr(rec[28])[0]) || null,
    army: stacks,
  };
}

/** What an epic has left. */
export interface EpicState {
  /** Health left, 0–1 of its full army's. */
  health: number;
  stacksAlive: number;
  stacksTotal: number;
  /**
   * The share (0–1) of its units the weakest stack still standing has left —
   * the next stack to go. Stacks run down unevenly (Argrimor at 67 %: one
   * stack at 61 %, another at 82 %), so this is how near the next one is.
   * Absent when no stack stands.
   */
  weakestStack?: number;
  /** Its whole reward (battle-data's `reward`), when the game's files give one. */
  chests?: number;
  chestsLeft?: number;
  /** Health (0–1) at which the next chest drops; absent once none are left. */
  nextChestAt?: number;
  points?: number;
  pointsLeft?: number;
}

/**
 * The epic's state from the army it stands with and its full army (the T7
 * target). Health is the army's health — units × each unit's health — over
 * the full army's; a chest drops each time it crosses another 1/chests, so
 * the chests left are the steps above zero still to cross, and the points
 * left (what a hit can still earn) follow the health. Null when a unit's
 * health is unknown (a game patch's new unit before the next static build).
 */
export function epicState(army: Array<[number, number]>, target: BattleTarget, units: BattleData['units']): EpicState | null {
  let full = 0;
  const started = new Map<number, number>();
  for (const [u, n] of target.army) {
    const hp = units[String(u)]?.hp;
    if (!hp) return null;
    full += hp * n;
    started.set(u, (started.get(u) ?? 0) + n);
  }
  let now = 0;
  let alive = 0;
  let weakest: number | undefined;
  for (const [u, n] of army) {
    if (n <= 0) continue;
    const hp = units[String(u)]?.hp;
    if (!hp) return null;
    now += hp * n;
    alive++;
    const from = started.get(u);
    if (from) weakest = Math.min(weakest ?? 1, Math.min(1, n / from));
  }
  if (!(full > 0)) return null;
  const health = Math.min(1, Math.max(0, now / full));
  const out: EpicState = { health, stacksAlive: alive, stacksTotal: target.army.length };
  if (weakest !== undefined) out.weakestStack = weakest;
  const r = target.reward;
  if (r?.chests) {
    // ceil, with a hair of slack: 5/7 exactly left means the 6th already dropped.
    out.chests = r.chests;
    out.chestsLeft = Math.min(r.chests, Math.max(0, Math.ceil(health * r.chests - 1e-9)));
    if (out.chestsLeft > 0) out.nextChestAt = (out.chestsLeft - 1) / r.chests;
  }
  if (r?.points) {
    out.points = r.points;
    out.pointsLeft = Math.round(r.points * health);
  }
  return out;
}

/**
 * When an epic leaves the map (epoch ms): the game's expiry (unix s), unless
 * its kind usually goes early — an event's epics leave when the event ends
 * (Doomtree after 2 hours, long before the 26 h the game gives each) — then
 * its creation + that usual lifetime (`usualLife`, seconds), `endsEstimated`.
 */
export function epicEnds(
  e: { createdAt: number | null; postedAt: number; expiresAt: number | null },
  usualLife: number | undefined,
): { endsAt: number | null; endsEstimated: boolean } {
  const expires = e.expiresAt !== null ? e.expiresAt * 1000 : null;
  if (!usualLife) return { endsAt: expires, endsEstimated: false };
  const usual = (e.createdAt !== null ? e.createdAt * 1000 : e.postedAt) + usualLife * 1000;
  return expires !== null && expires <= usual ? { endsAt: expires, endsEstimated: false } : { endsAt: usual, endsEstimated: true };
}

const targetsByType = new WeakMap<BattleData, Map<number, BattleTarget>>();

/** The battle-data target an epic's T7 type belongs to (any of its versions' ids). */
export function epicTarget(data: BattleData, type: number): BattleTarget | null {
  let m = targetsByType.get(data);
  if (!m) {
    m = new Map();
    for (const t of data.targets) for (const id of t.ids) m.set(id, t);
    targetsByType.set(data, m);
  }
  return m.get(type) ?? null;
}

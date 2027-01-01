/**
 * Clan wealth — the game's ClanChestRating — and how far a clan is from
 * climbing away from the milestone it sits at (My Clan → Wealth). Pure: the
 * static-data build, the repo and the API share these. Background:
 * docs/game-protocol.md "Clan wealth".
 *
 * T37 ClanChestRatingConfig, one row per level:
 *   [levelStorage, speed, storageToSlowdown, storageToSpeedup, rewardForRating]
 * levelStorage is the level's threshold (0, 300k, 3M … 30B), speed its decay
 * in millionths of a point per second (55,556 = −200 an hour, the game
 * window's "points decrease per hour"), storageToSpeedup the point that decay
 * starts at (threshold + 10,000), and rewardForRating the Chests of Wealth
 * (LegacyReward items) the level gives.
 *
 * Each level's decay is 10× the one below, so a clan that gets past a
 * threshold is pulled back to it unless it gains more a day than 24 hours of
 * the higher decay: clans stick at 300M and 3B. Every member gets their own
 * copy of every chest a clanmate finds, and each copy opened adds the chest's
 * wealth — the scanner's openings are one member's share (v166 measures them).
 */
import type { Wire } from './codec.js';

export const TABLE_CLAN_WEALTH = 37;

export interface WealthLevel {
  /** The level's threshold ("> 300M"). */
  from: number;
  /** Where this level's decay starts: the threshold + 10,000 (0 for the first level). */
  fasterFrom: number;
  /** Points the clan loses an hour while at this level. */
  decayPerHour: number;
  /** Chests of Wealth the level's reward holds. */
  chests: number;
  /** Their item ids (T8), lowest first: each level adds the next (200300 Common … 200305). */
  items: number[];
}

const num = (v: Wire | undefined): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** T37's rows → the levels, lowest first. Rows that don't read are skipped. */
export function buildClanWealthLevels(table: Record<string, Wire> | undefined): WealthLevel[] {
  const out: WealthLevel[] = [];
  for (const row of Object.values(table ?? {})) {
    if (!Array.isArray(row)) continue;
    const from = num(row[0]);
    const speed = num(row[1]);
    if (from === null || speed === null) continue;
    const reward = Array.isArray(row[4]) ? row[4] : [];
    const items = reward[0] && typeof reward[0] === 'object' && !Array.isArray(reward[0]) ? (reward[0] as Record<string, Wire>) : {};
    out.push({
      from,
      fasterFrom: num(row[3]) ?? from,
      decayPerHour: Math.round((speed * 3600) / 1e6),
      chests: Object.values(items).reduce<number>((n, c) => n + (num(c) ?? 0), 0),
      items: Object.keys(items).map(Number).filter(Number.isInteger).sort((a, b) => a - b),
    });
  }
  return out.sort((a, b) => a.from - b.from);
}

/** The level whose decay applies at `wealth` (its index in `levels`). */
export function levelAt(levels: readonly WealthLevel[], wealth: number): number {
  let at = 0;
  for (let i = 1; i < levels.length; i++) if (wealth >= levels[i].fasterFrom) at = i;
  return at;
}

// ─── What one chest adds ──────────────────────────────────────────────────

/**
 * One measured claim (game_claims v166): the clan's wealth read right before
 * and right after one claim request of `batch` chests of one kind.
 */
export interface WealthSample {
  /** The chest kind (chest + source). */
  key: string;
  /** Kinds that usually share a value (the source: "Level 25 Crypt"). */
  group: string;
  batch: number;
  before: number;
  after: number;
}

export interface ChestWealth {
  /** Wealth one opening of the chest adds. */
  value: number;
  samples: number;
  /** Samples that agree with `value`. */
  agreeing: number;
  /** Taken from its source's other chests: its own one reading disagreed with them. */
  fromGroup: boolean;
}

/** How much more a likely reading counts than a less likely one, by decay seconds crossed. */
const SECOND_WEIGHTS = [1, 0.9, 0.4];

/**
 * A reading's possible per-chest values. The game takes its decay a whole
 * second at a time, so a window that crossed a second lost one second's decay
 * (556 at 300M, 5,556 at 3B): the value is the change plus 0, 1 or 2 seconds
 * of decay, over the batch.
 */
function candidates(s: WealthSample, levels: readonly WealthLevel[]): Array<{ value: number; weight: number }> {
  const perSecond = (levels[levelAt(levels, s.before)]?.decayPerHour ?? 0) / 3600;
  const out: Array<{ value: number; weight: number }> = [];
  for (let k = 0; k < SECOND_WEIGHTS.length; k++) {
    const v = (s.after - s.before + k * perSecond) / Math.max(1, s.batch);
    if (v < -0.5) continue;
    out.push({ value: Math.max(0, Math.round(v)), weight: SECOND_WEIGHTS[k] });
    if (perSecond === 0) break;
  }
  return out;
}

/** The value most readings agree on (±1), with how many agree. */
function vote(readings: Array<Array<{ value: number; weight: number }>>): { value: number; agreeing: number } | null {
  let best: { value: number; score: number; agreeing: number } | null = null;
  for (const r of readings) {
    for (const c of r) {
      let score = 0;
      let agreeing = 0;
      for (const other of readings) {
        const w = Math.max(0, ...other.filter((o) => Math.abs(o.value - c.value) <= 1).map((o) => o.weight));
        if (w > 0) { score += w; agreeing++; }
      }
      if (!best || score > best.score + 1e-9) best = { value: c.value, score, agreeing };
    }
  }
  return best && { value: best.value, agreeing: best.agreeing };
}

/**
 * What one opening of each chest kind adds to the clan's wealth, from the
 * measured claims. A reading can be off two ways: a decay second (above), or
 * another member opening their own copies inside the window (+28, +72,728).
 * So each kind takes the value most of its readings agree on, and a kind no
 * two readings agree on yet takes its source's agreed value (the source's
 * chests share one: every Level 25 Crypt chest adds 428) until a second
 * reading confirms its own — `fromGroup` when its own reading said otherwise.
 */
export function chestWealthValues(samples: readonly WealthSample[], levels: readonly WealthLevel[]): Map<string, ChestWealth> {
  const byKey = new Map<string, Array<Array<{ value: number; weight: number }>>>();
  const byGroup = new Map<string, Array<Array<{ value: number; weight: number }>>>();
  const groupOf = new Map<string, string>();
  for (const s of samples) {
    const c = candidates(s, levels);
    if (!c.length) continue;
    (byKey.get(s.key) ?? byKey.set(s.key, []).get(s.key)!).push(c);
    (byGroup.get(s.group) ?? byGroup.set(s.group, []).get(s.group)!).push(c);
    groupOf.set(s.key, s.group);
  }
  const groupValue = new Map<string, { value: number; agreeing: number }>();
  for (const [g, readings] of byGroup) {
    const v = vote(readings);
    if (v && v.agreeing >= 2) groupValue.set(g, v);
  }
  const out = new Map<string, ChestWealth>();
  for (const [key, readings] of byKey) {
    const own = vote(readings);
    if (!own) continue;
    const group = groupValue.get(groupOf.get(key)!);
    let value = own.value;
    let agreeing = own.agreeing;
    let fromGroup = false;
    if (own.agreeing < 2 && group) {
      // A reading that crossed a decay second can be the source's value too.
      const explains = readings.some((r) => r.some((c) => Math.abs(c.value - group.value) <= 1));
      value = group.value;
      if (!explains) {
        agreeing = 0;
        fromGroup = true;
      }
    }
    out.set(key, { value, samples: readings.length, agreeing, fromGroup });
  }
  return out;
}

/// ─── The milestone gauge ──────────────────────────────────────────────────

export interface WealthReading {
  /** Unix ms. */
  at: number;
  wealth: number;
}

/**
 * How close to a milestone counts as "at" it. A clan held at one sits on it:
 * every push past it burns back within seconds at the faster decay, so its
 * wealth reads the same whatever it gains — a held clan's pace is in its
 * chests, not in its wealth readings.
 */
const AT_MILESTONE = 0.02;

/** The wealth's change a day over the last day of readings (at least 12 hours of them), or null. */
export function netPerDay(readings: readonly WealthReading[], now: number): number | null {
  const day = readings.filter((r) => r.at >= now - 86_400_000 && r.at <= now);
  if (day.length < 2) return null;
  const a = day[0];
  const b = day[day.length - 1];
  const hours = (b.at - a.at) / 3_600_000;
  return hours >= 12 ? ((b.wealth - a.wealth) / hours) * 24 : null;
}

/** Readings further apart than this say nothing about the time between them. */
const MAX_READING_GAP_MS = 6 * 3_600_000;

/**
 * The part of the time since `from` the clan's wealth read at or above
 * `milestone` (0–1), each reading standing for half the time to its
 * neighbours — so a burst of manual scans doesn't outweigh a quiet night.
 * Null with less than 12 hours covered.
 */
export function shareAtLevel(readings: readonly WealthReading[], milestone: number, from: number, now: number): number | null {
  const window = readings.filter((r) => r.at >= from && r.at <= now);
  let covered = 0;
  let at = 0;
  for (let i = 1; i < window.length; i++) {
    const a = window[i - 1];
    const b = window[i];
    const ms = b.at - a.at;
    if (ms > MAX_READING_GAP_MS) continue;
    covered += ms;
    at += (ms / 2) * (Number(a.wealth >= milestone) + Number(b.wealth >= milestone));
  }
  return covered >= 12 * 3_600_000 ? at / covered : null;
}

/** The middle value (the mean of the middle two), or null for none. */
export function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export interface ChestKindMix {
  /** The source's name ("Level 25 Crypt"). */
  source: string;
  /** Wealth one opening adds (measured). */
  value: number;
  /** Chests of it found in the window. */
  count: number;
}

export interface WealthGaugeInput {
  levels: readonly WealthLevel[];
  readings: readonly WealthReading[];
  now: number;
  /** Days the pace is measured over. */
  days: number;
  members: number | null;
  /** Chests members found in the window (wealth-bearing ones). */
  chestsFound: number;
  /**
   * What one member opening all of them adds: each kind's measured value ×
   * its count, a kind not measured yet at its source's mean (or every
   * measured chest's mean, for a source with none measured).
   */
  openingWealth: number;
  /** The same for each day of the window on its own: the typical day is their median. */
  openingWealthByDay?: readonly number[];
  /** Chest points the clan earned in the window. */
  points: number;
  /** The clan's weekly points goal per member, if it has one. */
  weeklyGoal: number | null;
  /** The window's chests by source, with their measured values. */
  kinds: readonly ChestKindMix[];
}

export type WealthState = 'climbing' | 'held' | 'sliding';

export interface WealthGauge {
  wealth: number;
  readAt: string;
  /** The game's wealth level (0 = the first) and its decay now. */
  level: number;
  decayPerHour: number;
  /** The milestone the clan is at or above, and the one after it. */
  milestone: number;
  next: number | null;
  /** 24 hours of the decay above the milestone: the daily gain it takes to climb away. */
  needPerDay: number;
  /**
   * What staying at the milestone takes: 24 hours of the decay just below it
   * (4.8M a day at 300M), in wealth, chests at the window's mix and points.
   * It has to come in evenly, `perHour` every hour: the faster decay starts
   * only 10,000 above the milestone, so a busy evening's surplus burns off
   * and can't pay for the night. So whether a clan holds is read off
   * `shareAt`, never off the average pace.
   * Null below the first milestone, where there is nothing to hold.
   */
  hold: {
    perDay: number;
    perHour: number;
    /** The part of the window the clan was at or above the milestone (0–1). */
    shareAt: number | null;
    chestsPerDay: number | null;
    pointsPerMemberWeek: number | null;
  } | null;
  /** What the window's chests add a day, every member opening each one. */
  gainPerDay: number | null;
  /** The same on the window's median day: one big event day doesn't move it. */
  typicalPerDay: number | null;
  /** The wealth's own change a day over the last day (a held clan's is about 0). */
  netPerDay: number | null;
  days: number;
  state: WealthState | null;
  /** Climbing: days to the next milestone at this pace. Sliding: days back to the milestone. */
  daysTo: number | null;
  /** How much more a day it takes to climb (0 when the chests already do). */
  gapPerDay: number | null;
  members: number | null;
  chestsPerDay: number;
  /** Wealth each chest found brings, every member's copy opened. */
  perChestFound: number | null;
  extraChestsPerDay: number | null;
  points: {
    perDay: number;
    neededPerDay: number | null;
    perMemberWeek: number | null;
    neededPerMemberWeek: number | null;
    weeklyGoal: number | null;
  } | null;
  /** The same gap in chests of one kind, each opened by every member. */
  kinds: Array<{ source: string; value: number; perChest: number; count: number; extraPerDay: number | null }>;
}

/**
 * The milestone gauge: where the clan is, what its chests add a day against
 * what climbing away takes, and the gap in chests and points. Every member
 * gets a copy of each chest a clanmate finds, and each copy opened adds the
 * chest's wealth: the chests' pace is their value × the members. A clan away
 * from its milestone climbs or slides by its readings (the decay there is
 * known); at it, it is held until the chests' pace beats the decay above.
 * Null without levels or a reading.
 */
export function wealthGauge(input: WealthGaugeInput): WealthGauge | null {
  const { levels, readings, now, days, members } = input;
  const last = readings[readings.length - 1];
  if (!levels.length || !last) return null;
  const level = levelAt(levels, last.wealth);
  // The milestone: the highest threshold at or (just) under the clan's wealth.
  let m = 0;
  for (let i = 1; i < levels.length; i++) if (last.wealth >= levels[i].from * (1 - AT_MILESTONE)) m = i;
  const milestone = levels[m].from;
  const next = levels[m + 1]?.from ?? null;
  const needPerDay = levels[m].decayPerHour * 24;
  const gain = members && input.openingWealth > 0 ? (input.openingWealth * members) / days : null;
  const typicalOpening = median(input.openingWealthByDay ?? []);
  const net = netPerDay(readings, now);
  const atMilestone = last.wealth <= levels[m].fasterFrom + milestone * AT_MILESTONE;
  let state: WealthState | null = null;
  let daysTo: number | null = null;
  if (!atMilestone && net !== null) {
    state = net >= 0 ? 'climbing' : 'sliding';
    if (net > 0 && next !== null) daysTo = (next - last.wealth) / net;
    if (net < 0) daysTo = (last.wealth - milestone) / -net;
  } else if (atMilestone && gain !== null) {
    state = gain > needPerDay ? 'climbing' : 'held';
    if (state === 'climbing' && next !== null) daysTo = (next - last.wealth) / (gain - needPerDay);
  }
  const gapPerDay = gain === null ? null : Math.max(0, needPerDay - gain);
  const chestsPerDay = input.chestsFound / days;
  const perChestFound = gain !== null && chestsPerDay > 0 ? gain / chestsPerDay : null;
  const pointsPerDay = input.points / days;
  const perPoint = gain !== null && pointsPerDay > 0 ? gain / pointsPerDay : null;
  const neededPointsPerDay = perPoint ? needPerDay / perPoint : null;
  const holdPerDay = m > 0 ? levels[m - 1].decayPerHour * 24 : null;
  const perWeek = (perDay: number | null): number | null => (perDay !== null && members ? (perDay * 7) / members : null);
  return {
    wealth: last.wealth,
    readAt: new Date(last.at).toISOString(),
    level,
    decayPerHour: levels[level].decayPerHour,
    milestone,
    next,
    needPerDay,
    hold: holdPerDay !== null ? {
      perDay: holdPerDay,
      perHour: levels[m - 1].decayPerHour,
      shareAt: shareAtLevel(readings, milestone, now - days * 86_400_000, now),
      chestsPerDay: perChestFound ? holdPerDay / perChestFound : null,
      pointsPerMemberWeek: perWeek(perPoint ? holdPerDay / perPoint : null),
    } : null,
    gainPerDay: gain,
    typicalPerDay: gain !== null && members && typicalOpening !== null ? typicalOpening * members : null,
    netPerDay: net,
    days,
    state,
    daysTo,
    gapPerDay,
    members,
    chestsPerDay,
    perChestFound,
    extraChestsPerDay: gapPerDay !== null && perChestFound ? gapPerDay / perChestFound : null,
    points: input.points > 0 ? {
      perDay: pointsPerDay,
      neededPerDay: neededPointsPerDay,
      perMemberWeek: perWeek(pointsPerDay),
      neededPerMemberWeek: perWeek(neededPointsPerDay),
      weeklyGoal: input.weeklyGoal,
    } : null,
    kinds: input.kinds.filter((k) => k.value > 0).map((k) => {
      const perChest = k.value * (members ?? 1);
      return { source: k.source, value: k.value, perChest, count: k.count, extraPerDay: gapPerDay !== null ? gapPerDay / perChest : null };
    }),
  };
}

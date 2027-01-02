/**
 * The Tin Man per-summon table built from the game (Events → Ancients): the
 * same rows the hand-pasted view shows (routes/tinman.ts, v80) — points per
 * summon, total, rank — from every read of the run's standings.
 *
 * Summons are windows found by data/summon-windows.ts; a member's points in a
 * summon (or in a "Summons 2–3" group the reads can't split) = their points at
 * its end read − at its start read, each the member's newest standing-history
 * row at or before that read. Total and rank are the game's own.
 */
import { gameDateFor } from '../utils/game-day.js';
import { ANCIENTS_EVENT_TYPE, tinmanLevel } from '../game-protocol/ancients.js';
import type { BattleData } from '../game-protocol/battle-data.js';
import { epicTarget } from '../game-protocol/kingdom-epics.js';
import { loadBattleData } from './battle-data.js';
import {
  getEventStandings, listBossReads, listEventReads, listRunsOfType, listStandingHistory,
  type BossRead, type EventRead, type EventRunKey, type StoredEventRun,
} from './repositories/game-event-repo.js';
import { pointsPerGroup, splitSummons, type SummonGroup, type SummonRead } from './summon-windows.js';
import { gamePlayerNames } from './game-player-names.js';

/** The read rows a split works on. */
export function toSummonReads(reads: readonly EventRead[]): SummonRead[] {
  return reads.map((r) => ({
    at: Date.parse(r.readAt), left: r.summonsLeft, max: r.summonsMax, changed: r.changed, total: r.totalPoints, boss: r.bossObject ?? null, bossId: r.bossId,
  }));
}

/** A game run's Tinman day: the game day holding its last moment, as the site keys its runs (api.ts `tinmanDate`). */
export function tinmanDayOfRun(run: Pick<StoredEventRun, 'startsAt' | 'endsAt'>, rolloverUtcHour: number): string | null {
  if (run.endsAt !== null) return gameDateFor(run.endsAt * 1000 - 1, rolloverUtcHour);
  if (run.startsAt !== null) return gameDateFor(run.startsAt * 1000, rolloverUtcHour);
  return null;
}

/** The clan's Rise of the Ancients run of one Tinman day, or null. */
export function ancientsRunForDay(clanId: number, date: string, rolloverUtcHour: number): StoredEventRun | null {
  return listRunsOfType(clanId, ANCIENTS_EVENT_TYPE).find((r) => tinmanDayOfRun(r, rolloverUtcHour) === date) ?? null;
}

export interface GameSummonColumn {
  /** Summon numbers in the column: equal unless back-to-back summons couldn't be split. */
  first: number;
  last: number;
  /** Still scoring (or about to): the newest read can't call it over yet. */
  live: boolean;
  /** The Tin Man's level (the first summon's, for a group); null when no read before the summon says. */
  level: number | null;
  /** How many of its summons ended in a kill — he goes up a level with each; null when unknown. */
  kills: number | null;
  /** The chests those kills gave the clan, from the game's files. */
  chests: number | null;
  /** Who scored when: every read of the summon in which his health or anyone's points moved, oldest first. */
  timeline: SummonMoment[];
}

/** What one read found new: each player's points since the read before. */
export interface SummonMoment {
  at: string;
  /** The read before: the points were scored between the two. */
  since: string | null;
  /** 0–1 and stacks as read then; null when not read, 0 once he is gone by a kill. */
  health: number | null;
  stacks: number | null;
  scored: Array<{ memberId: number | null; name: string; points: number }>;
}

/** The Tin Man standing now, as last read. */
export interface StandingTinman {
  level: number | null;
  health: number | null;
  stacks: number | null;
  stacksTotal: number | null;
  /** ISO. */
  endsAt: string;
  /** What the clan gets for killing him. */
  chests: number | null;
  /** His points at the Tome's first level, and the Tome's level (its bonus scales them). */
  points: number | null;
  tomeLevel: number | null;
}

export interface GameTinmanPlayer {
  memberId: number | null;
  name: string;
  rawName: string;
  matchKind: 'game';
  cumulative: Record<number, number>;
  /** Points per column, keyed by the column's first summon. */
  perSummon: Record<number, number>;
  total: number;
  /** Columns with points in them. */
  played: number;
  rank: number;
}

export interface GameTinman {
  run: EventRunKey & { title: string };
  /** The run is on now. */
  live: boolean;
  startsAt: string | null;
  endsAt: string | null;
  /** The newest read (or the standings' last update, for a run read before reads were kept). */
  readAt: string;
  /** Reads with a summon tag; 0 = a run read before v123 (totals only). */
  reads: number;
  summonsLeft: number | null;
  summonsMax: number | null;
  summonsUsed: number;
  columns: GameSummonColumn[];
  /** The Tin Man standing now, or null. */
  boss: StandingTinman | null;
  /** He was last read on the map, after the newest points read: points wait for the next scan. */
  pointsWait: boolean;
  players: GameTinmanPlayer[];
}

const iso = (sec: number | null): string | null => (sec === null ? null : new Date(sec * 1000).toISOString());

/**
 * What a summon was: the header names the Ancient next in line before it, and
 * the next level's once he is dead — so the step between the read before the
 * summon and its last read is its kills.
 */
export function summonOutcome(
  g: Pick<SummonGroup, 'first' | 'last' | 'from' | 'to'>, reads: readonly EventRead[], data: BattleData | null,
  /** The Ancient next in line by a later map read: a kill the event reads haven't seen yet. */
  laterBossId: number | null = null,
): Pick<GameSummonColumn, 'level' | 'kills' | 'chests'> {
  const start = g.from === null ? null : reads[g.from].bossId;
  const level = tinmanLevel(start);
  const read = reads[g.to].bossId;
  // A later read may be of a later summon: this one's kills stop at its own count.
  const end = start !== null && laterBossId !== null ? Math.max(read ?? 0, Math.min(laterBossId, start + g.last - g.first + 1)) : read;
  if (start === null || level === null || end === null) return { level, kills: null, chests: null };
  const kills = end - start;
  if (kills < 0 || kills > g.last - g.first + 1) return { level, kills: null, chests: null };
  let chests: number | null = 0;
  for (let id = start; id < end && chests !== null; id++) {
    const n: number | undefined = data ? epicTarget(data, id)?.reward?.chests : undefined;
    chests = n === undefined ? null : chests + n;
  }
  return { level, kills, chests };
}

/** The Tin Man standing at the newest read — `map`, when a map read came after it — while his time lasts. */
export function standingTinman(
  reads: readonly EventRead[], data: BattleData | null, nowMs: number, map: BossRead | null = null,
): StandingTinman | null {
  const last = reads[reads.length - 1];
  const r = last && map
    ? { ...last, bossId: map.bossId, bossObject: map.objectId, bossHealth: map.health, bossStacks: map.stacks, bossEndsAt: map.endsAt }
    : last;
  if (!r?.bossObject || !r.bossEndsAt || r.bossEndsAt * 1000 <= nowMs) return null;
  const target = data && r.bossId ? epicTarget(data, r.bossId) : null;
  return {
    level: tinmanLevel(r.bossId),
    health: r.bossHealth ?? null,
    stacks: r.bossStacks ?? null,
    stacksTotal: target?.army.length ?? null,
    endsAt: new Date(r.bossEndsAt * 1000).toISOString(),
    chests: target?.reward?.chests ?? null,
    points: target?.reward?.points ?? null,
    tomeLevel: r.tomeLevel ?? null,
  };
}

export function buildGameTinman(clanId: number, run: StoredEventRun, nowMs = Date.now()): GameTinman | null {
  const key: EventRunKey = { eventType: run.eventType, run: run.run, occurrence: run.occurrence };
  const standings = getEventStandings(clanId, key);
  if (!standings.length) return null;
  const reads = listEventReads(clanId, key);
  const nowSec = nowMs / 1000;
  const live = (run.startsAt ?? 0) <= nowSec && (run.endsAt === null || run.endsAt > nowSec);
  const split = splitSummons(toSummonReads(reads), { now: nowMs, running: live });
  const history = listStandingHistory(clanId, key);
  const readTimes = reads.map((r) => r.readAt);
  const names = gamePlayerNames(clanId, standings.map((s) => s.playerId));

  /** Points scored by read time: what each read found new. */
  const scoredAt = new Map<string, SummonMoment['scored']>();
  const players: GameTinmanPlayer[] = standings.map((s) => {
    const h = history.get(s.playerId) ?? [];
    const pointsAt = (i: number): number => {
      let v = 0;
      for (const x of h) {
        if (x.at > readTimes[i]) break;
        v = x.points;
      }
      return v;
    };
    const per = pointsPerGroup(split.groups, pointsAt);
    const perSummon: Record<number, number> = {};
    let played = 0;
    split.groups.forEach((g, i) => {
      perSummon[g.first] = per[i];
      if (per[i] > 0) played++;
    });
    const n = names.get(s.playerId);
    const name = n?.name || `#${s.playerId}`;
    let before = 0;
    for (const x of h) {
      if (x.points > before) scoredAt.set(x.at, [...(scoredAt.get(x.at) ?? []), { memberId: n?.memberId ?? null, name, points: x.points - before }]);
      before = x.points;
    }
    return {
      memberId: n?.memberId ?? null, name, rawName: name, matchKind: 'game' as const,
      cumulative: {}, perSummon, total: s.points, played, rank: s.rank,
    };
  });
  players.sort((a, b) => b.total - a.total || a.rank - b.rank || a.name.localeCompare(b.name));

  const data = loadBattleData();
  const mapReads = listBossReads(clanId, key);
  const lastReadAt = reads[reads.length - 1]?.readAt ?? '';
  const newestMap = mapReads[mapReads.length - 1];
  const map = newestMap && newestMap.readAt > lastReadAt ? newestMap : null;
  const columns = split.groups.map((g, gi): GameSummonColumn => {
    const later = gi === split.groups.length - 1 ? map : null;
    const outcome = summonOutcome(g, reads, data, later?.bossId ?? null);
    const timeline: SummonMoment[] = [];
    let health: number | null = null;
    // What the map showed of this summon's Ancients, between the points reads.
    const firstId = g.from === null ? null : reads[g.from].bossId;
    const seen = firstId === null ? [] : mapReads.filter((m) => m.readAt > reads[g.from as number].readAt
      && (m.objectId ? m.bossId >= firstId && m.bossId <= firstId + g.last - g.first
        : m.bossId > firstId && m.bossId <= firstId + g.last - g.first + 1));
    const addSeen = (before: string | null): void => {
      while (seen.length && (before === null || seen[0].readAt < before)) {
        const m = seen.shift() as BossRead;
        const h = m.objectId ? m.health : 0;
        if (h === null || h === health) continue;
        timeline.push({ at: m.readAt, since: null, health: h, stacks: m.objectId ? m.stacks : 0, scored: [] });
        health = h;
      }
    };
    for (let i = g.from === null ? 0 : g.from + 1; i <= g.to; i++) {
      const r = reads[i];
      addSeen(r.readAt);
      const scored = (scoredAt.get(r.readAt) ?? []).sort((a, b) => b.points - a.points);
      // Gone after a read that saw him: killed, when the level went up (his time may also have run out).
      const killed = r.bossObject === 0 && outcome.kills && r.bossId !== reads[i - 1]?.bossId;
      const now: number | null = !killed ? r.bossHealth ?? null : health === 0 ? null : 0; // the map may have shown the kill already
      if (!scored.length && (now === null || now === health)) continue;
      timeline.push({ at: r.readAt, since: reads[i - 1]?.readAt ?? null, health: now, stacks: now === 0 ? 0 : r.bossStacks ?? null, scored });
      if (now !== null) health = now;
    }
    addSeen(null);
    const over = later !== null && (later.objectId === 0 || (firstId !== null && later.bossId > firstId + g.last - g.first));
    return { first: g.first, last: g.last, live: g.live && !over, ...outcome, timeline };
  });

  const newest = reads.length ? reads[reads.length - 1].readAt
    : standings.reduce((m, s) => (s.updatedAt > m ? s.updatedAt : m), standings[0].updatedAt);
  return {
    run: { ...key, title: run.title },
    live,
    startsAt: iso(run.startsAt),
    endsAt: iso(run.endsAt),
    readAt: newest,
    reads: reads.filter((r) => r.summonsLeft !== null).length,
    summonsLeft: split.left,
    summonsMax: split.max,
    summonsUsed: split.used,
    columns,
    boss: live ? standingTinman(reads, data, nowMs, map) : null,
    pointsWait: live && map !== null,
    players,
  };
}

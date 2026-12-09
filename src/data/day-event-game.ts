/**
 * Ragnarök and Dark Omens per-day tables built from the game (Events →
 * Ragnarok / Dark Omens, Tools → Rewards): points per day, total and rank,
 * read every scan the way every event is (game_event_runs / _standings /
 * _standing_history) instead of pasted.
 *
 * A run's ranking is cumulative, so a day's points are the step between a
 * member's points at the day's 17:00 UTC end and at the previous day's — a
 * member's points at a moment are their newest standing-history row at or
 * before it, as Olympus' are (olympus-game.ts). The last day keeps every read
 * until the run closes, so its cumulative points are the final ones. A
 * one-day run (Seasonal Kingdom Ragnarök, Nov 2026) is one column; a two-day
 * run two.
 *
 * Dark Omens has three rankings, each a game event of its own
 * (game-protocol/dark-omens.ts), split into days the same way — the card's
 * measures, in this order: Essence (the DARK OMENS run's Clan members ranking,
 * the Omen Essence each member put into the chalice — the first, and what the
 * player's own fields carry), Damage (Spoils of Dread: damage to the monsters
 * other clans summon on us) and Restoration of Balance (damage against the
 * Epic Arcanomancer). Plus the clan-vs-clan matchup, as Olympus'.
 *
 * Runs are found by title (event-mapping's catalogKeyForEventTitle) and keyed
 * like the pasted ones and the Events page's runs, by the game day they start
 * on.
 */
import { gameDateFor } from '../utils/game-day.js';
import { catalogKeyForEventTitle } from '../game-protocol/event-mapping.js';
import { DARK_OMENS_EVENT_TYPE, darkOmensSubEvent } from '../game-protocol/dark-omens.js';
import {
  getEventStandings, listEventRuns, listStandingHistory, type StoredEventRun,
} from './repositories/game-event-repo.js';
import { gamePlayerNames } from './game-player-names.js';
import { matchupWithOwn, type GameOlympus } from './olympus-game.js';

export type DayEventKey = 'ragnarok' | 'dark-omens';

/** Dark Omens' rankings, in the card's order: the first is the run's own. */
export type DayMeasureKey = 'essence' | 'damage' | 'restoration';
const DARK_OMENS_MEASURES: readonly DayMeasureKey[] = ['essence', 'damage', 'restoration'];

const DAY_MS = 86_400_000;

/** When game day `date` starts (its rollover), epoch ms. */
function dayStartMs(date: string, rolloverUtcHour: number): number {
  return Date.parse(`${date}T00:00:00Z`) + rolloverUtcHour * 3_600_000;
}

/** The game day a run starts on (or, with no start, the day holding its last moment). */
function runStartDay(run: Pick<StoredEventRun, 'startsAt' | 'endsAt'>, rolloverUtcHour: number): string | null {
  if (run.startsAt !== null) return gameDateFor(run.startsAt * 1000, rolloverUtcHour);
  if (run.endsAt !== null) return gameDateFor(run.endsAt * 1000 - 1, rolloverUtcHour);
  return null;
}

/** The clan's runs of the event that have standings, newest first, each with its start day. */
function eventRuns(clanId: number, key: DayEventKey, rolloverUtcHour: number): Array<{ date: string; run: StoredEventRun }> {
  const out: Array<{ date: string; run: StoredEventRun }> = [];
  for (const run of listEventRuns(clanId)) {
    if (catalogKeyForEventTitle(run.title) !== key) continue;
    const date = runStartDay(run, rolloverUtcHour);
    if (date) out.push({ date, run });
  }
  return out;
}

/** Start days of the runs the game has standings for, newest first. */
export function dayEventGameRunDates(clanId: number, key: DayEventKey, rolloverUtcHour: number): string[] {
  return [...new Set(eventRuns(clanId, key, rolloverUtcHour).map((r) => r.date))].sort().reverse();
}

export interface GameDayColumn {
  /** The day; `first` = `last`, the shape the Ancients columns share. */
  first: number;
  last: number;
  /** The day is on now. */
  live: boolean;
}

/** One player's numbers in one ranking. */
export interface GameDaySplit {
  /** Points as they stood after each day (the last one: so far) — what Tools → Rewards splits by. */
  cumulative: Record<number, number>;
  /** Points scored on each day. */
  perSummon: Record<number, number>;
  total: number;
  /** Days with points in them. */
  played: number;
  /** The game's rank (0: no place — outside a matchup-wide ranking's top 100). */
  rank: number;
}

export interface GameDayPlayer extends GameDaySplit {
  memberId: number | null;
  name: string;
  rawName: string;
  matchKind: 'game';
  /** Dark Omens: the player's numbers in each ranking (the own fields are the first measure's). */
  measures?: Partial<Record<DayMeasureKey, GameDaySplit>>;
}

export interface GameDayMeasure {
  key: DayMeasureKey;
  /** The ranking's game event, as the game names it (tGame at display). */
  title: string;
}

export interface GameDayEvent {
  /** The run is on now. */
  live: boolean;
  /** The newest read of the run. */
  readAt: string;
  columns: GameDayColumn[];
  /** Days `cumulative` holds, for Tools → Rewards. */
  days: number[];
  /** Dark Omens: its rankings read, in the card's order (absent for Ragnarök). */
  measures?: GameDayMeasure[];
  /** Dark Omens: the clan-vs-clan matchup, when read. */
  matchup?: GameOlympus['matchup'];
  players: GameDayPlayer[];
}

/** A run's day columns, from its own span and the clock. */
function runDays(run: StoredEventRun, date: string, rolloverUtcHour: number, nowMs: number) {
  const start = dayStartMs(date, rolloverUtcHour);
  const endMs = run.endsAt !== null ? run.endsAt * 1000 : null;
  // Days the run spans (by its own end), else days begun by now; at least one.
  const span = endMs !== null ? Math.ceil((endMs - start) / DAY_MS) : Math.floor((nowMs - start) / DAY_MS) + 1;
  const total = Math.max(1, span);
  const begun = Math.min(total, Math.max(1, Math.floor((nowMs - start) / DAY_MS) + 1));
  return { start, total, days: Array.from({ length: begun }, (_, i) => i + 1) };
}

/** Every player of one run split into days (see the file header). */
function splitRun(
  clanId: number, run: StoredEventRun, frame: { start: number; total: number; days: number[] }, nowMs: number,
): Map<number, GameDaySplit> {
  const standings = getEventStandings(clanId, run);
  const history = listStandingHistory(clanId, run);
  const out = new Map<number, GameDaySplit>();
  for (const s of standings) {
    const h = history.get(s.playerId) ?? [];
    const pointsAt = (ms: number): number => {
      const iso = new Date(ms).toISOString();
      let v = 0;
      for (const x of h) {
        if (x.at > iso) break;
        v = x.points;
      }
      return v;
    };
    const cumulative: Record<number, number> = {};
    const perSummon: Record<number, number> = {};
    let prev = 0;
    for (const d of frame.days) {
      // The run's last day has no next day: it keeps every read until the run
      // closes, so its total is the final standing.
      const cum = d === frame.total ? s.points : Math.min(pointsAt(Math.min(frame.start + d * DAY_MS, nowMs)), s.points);
      cumulative[d] = cum;
      perSummon[d] = cum - prev;
      prev = cum;
    }
    out.set(s.playerId, {
      cumulative, perSummon, total: s.points,
      played: Object.values(perSummon).filter((v) => v > 0).length,
      rank: s.rank,
    });
  }
  return out;
}

const isLive = (r: StoredEventRun, nowMs: number): boolean => {
  const nowSec = nowMs / 1000;
  return (r.startsAt ?? 0) <= nowSec && (r.endsAt === null || r.endsAt > nowSec);
};

/** A player absent from a ranking: nothing on any day. */
const emptySplit = (days: number[]): GameDaySplit => ({
  cumulative: Object.fromEntries(days.map((d) => [d, 0])),
  perSummon: Object.fromEntries(days.map((d) => [d, 0])),
  total: 0, played: 0, rank: 0,
});

/**
 * The run that started on game day `date`, or null when the game has no
 * standings for one. Two runs on one start day (can't happen with one run per
 * day) keep the one read last.
 */
export function buildGameDayEvent(
  clanId: number, key: DayEventKey, date: string, rolloverUtcHour: number, nowMs = Date.now(),
): GameDayEvent | null {
  // The run(s) of that day: Ragnarök's one; Dark Omens' three rankings by kind.
  const byMeasure = new Map<DayMeasureKey | 'run', StoredEventRun>();
  for (const r of eventRuns(clanId, key, rolloverUtcHour)) {
    if (r.date !== date) continue;
    const slot: DayMeasureKey | 'run' = key !== 'dark-omens' ? 'run'
      : r.run.eventType === DARK_OMENS_EVENT_TYPE ? 'essence'
      : darkOmensSubEvent(r.run) ?? 'run';
    if (slot === 'run' && key === 'dark-omens') continue; // a Dark Omens run of no known kind
    const had = byMeasure.get(slot);
    if (!had || r.run.lastRead > had.lastRead) byMeasure.set(slot, r.run);
  }
  const measureKeys = key === 'dark-omens' ? DARK_OMENS_MEASURES.filter((m) => byMeasure.has(m)) : [];
  const primary = key === 'dark-omens' ? (measureKeys[0] ? byMeasure.get(measureKeys[0]) : undefined) : byMeasure.get('run');
  if (!primary || !getEventStandings(clanId, primary).length) return null;

  const frame = runDays(primary, date, rolloverUtcHour, nowMs);
  const dayLive = (d: number) => isLive(primary, nowMs) && nowMs >= frame.start + (d - 1) * DAY_MS && nowMs < frame.start + d * DAY_MS;
  const splits = new Map<DayMeasureKey | 'run', Map<number, GameDaySplit>>();
  if (key === 'dark-omens') for (const m of measureKeys) splits.set(m, splitRun(clanId, byMeasure.get(m)!, frame, nowMs));
  else splits.set('run', splitRun(clanId, primary, frame, nowMs));
  const first = key === 'dark-omens' ? measureKeys[0] : 'run';

  const ids = new Set<number>();
  for (const s of splits.values()) for (const id of s.keys()) ids.add(id);
  const names = gamePlayerNames(clanId, [...ids]);
  const players: GameDayPlayer[] = [...ids].map((playerId) => {
    const n = names.get(playerId);
    const name = n?.name || `#${playerId}`;
    const own = splits.get(first)!.get(playerId) ?? emptySplit(frame.days);
    const player: GameDayPlayer = { memberId: n?.memberId ?? null, name, rawName: name, matchKind: 'game' as const, ...own };
    if (key === 'dark-omens') {
      player.measures = Object.fromEntries(measureKeys.map((m) => [m, splits.get(m)!.get(playerId) ?? emptySplit(frame.days)]));
    }
    return player;
  });
  players.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));

  const runs = [...byMeasure.values()];
  return {
    live: isLive(primary, nowMs),
    readAt: runs.reduce((m, r) => (r.lastRead > m ? r.lastRead : m), runs[0].lastRead),
    columns: frame.days.map((d) => ({ first: d, last: d, live: dayLive(d) })),
    days: frame.days,
    ...(key === 'dark-omens' ? {
      measures: measureKeys.map((m) => ({ key: m, title: byMeasure.get(m)!.title })),
      matchup: matchupWithOwn(clanId, byMeasure.get('essence') ?? null),
    } : {}),
    players,
  };
}

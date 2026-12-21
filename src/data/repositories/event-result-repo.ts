/**
 * Tournament results from the journal (v160, game-protocol/tournament-results.ts):
 * each member's points and place in their division when a run ended, for the
 * runs whose Clan members tab answers every member at 0 (the epic events).
 *
 *   game_event_result_reads  one row per run read: the journal entry, when it
 *                            was written, how many of our players it ranked;
 *   game_event_results       our players' lines: points, place, division and
 *                            its size ("#31 of 384").
 *
 * The points also become the run's standings (game_event_standings), so
 * everything that lists runs and standings shows them: rank there is the
 * player's place among the clan (by points), 0 for a member who didn't play.
 */
import { getDb } from '../database.js';
import { RESULT_LIST_CAP, type PlayerResult } from '../../game-protocol/tournament-results.js';
import { saveEventStandings, type EventRunKey, type StoredEventRun } from './game-event-repo.js';

/** How long before a result entry its run may have ended (the entry is written within a minute or two). */
const RESULT_AFTER_END_MAX_S = 6 * 3600;
/** How long after a result entry its run's stored end may lie (a clock between the two). */
const RESULT_BEFORE_END_MAX_S = 15 * 60;

/** The clan's run a result entry written at `atSec` is the result of, or null when the scans never saw it. */
export function findRunForResult(clanId: number, eventType: number, run: number, atSec: number): StoredEventRun | null {
  const r = getDb().prepare(
    `SELECT * FROM game_event_runs
      WHERE clan_id = ? AND event_type = ? AND run = ? AND ends_at IS NOT NULL AND ends_at BETWEEN ? AND ?
      ORDER BY ends_at DESC LIMIT 1`,
  ).get(clanId, eventType, run, atSec - RESULT_AFTER_END_MAX_S, atSec + RESULT_BEFORE_END_MAX_S) as {
    event_type: number; run: number; occurrence: number; code: string; title: string;
    starts_at: number | null; ends_at: number | null; first_seen: string; last_read: string;
  } | undefined;
  return r ? {
    eventType: r.event_type, run: r.run, occurrence: r.occurrence, code: r.code, title: r.title,
    startsAt: r.starts_at, endsAt: r.ends_at, firstSeen: r.first_seen, lastRead: r.last_read,
  } : null;
}

/**
 * The earliest a result entry may have been written for an epic run (type
 * `eventType`) that ended between `endedFrom` and `endedTo` (unix s) and still
 * has no result — none read, nobody's points — or null when every such run has
 * one. The journal sweep pages back to here for a result it missed
 * (clan-announcements.ts): a read that failed, an item not there yet.
 */
export function earliestAwaitedResultAt(clanId: number, eventType: number, endedFrom: number, endedTo: number): number | null {
  const r = getDb().prepare(
    `SELECT MIN(r.ends_at) AS end FROM game_event_runs r
      WHERE r.clan_id = ? AND r.event_type = ? AND r.ends_at BETWEEN ? AND ?
        AND NOT EXISTS (SELECT 1 FROM game_event_result_reads rr
                         WHERE rr.clan_id = r.clan_id AND rr.event_type = r.event_type AND rr.run = r.run AND rr.occurrence = r.occurrence)
        AND NOT EXISTS (SELECT 1 FROM game_event_standings st
                         WHERE st.clan_id = r.clan_id AND st.event_type = r.event_type AND st.run = r.run AND st.occurrence = r.occurrence
                           AND st.points > 0)`,
  ).get(clanId, eventType, endedFrom, endedTo) as { end: number | null } | undefined;
  return r?.end != null ? r.end - RESULT_BEFORE_END_MAX_S : null;
}

const keyArgs = (k: EventRunKey) => [k.eventType, k.run, k.occurrence] as const;

/** Whether the run's result was already read from the journal. */
export function hasEventResult(clanId: number, key: EventRunKey): boolean {
  return !!getDb().prepare(
    'SELECT 1 FROM game_event_result_reads WHERE clan_id = ? AND event_type = ? AND run = ? AND occurrence = ?',
  ).get(clanId, ...keyArgs(key));
}

/** Whether anyone has points in the run's standings (the Clan members tab worked: no result needed). */
export function runHasPoints(clanId: number, key: EventRunKey): boolean {
  return !!getDb().prepare(
    'SELECT 1 FROM game_event_standings WHERE clan_id = ? AND event_type = ? AND run = ? AND occurrence = ? AND points > 0 LIMIT 1',
  ).get(clanId, ...keyArgs(key));
}

/**
 * The players the run's result is looked up for: the clan's roster as the run's
 * Clan members tab listed it, or — a run without one — the clan's players now.
 * Never someone who was only ever in the clan at another time.
 */
export function rosterForRun(clanId: number, key: EventRunKey): number[] {
  const db = getDb();
  const listed = (db.prepare(
    'SELECT player_id FROM game_event_standings WHERE clan_id = ? AND event_type = ? AND run = ? AND occurrence = ?',
  ).all(clanId, ...keyArgs(key)) as Array<{ player_id: number }>).map((r) => r.player_id);
  if (listed.length) return listed;
  return (db.prepare('SELECT player_id FROM game_players WHERE clan_id = ? AND in_clan = 1').all(clanId) as Array<{ player_id: number }>)
    .map((r) => r.player_id);
}

/**
 * Store a run's result: the read, our players' lines, and the run's standings
 * from them (every roster player: their points, or 0 with no rank).
 */
export function saveEventResult(
  clanId: number, key: EventRunKey, entry: { entryId: string; at: number }, lines: PlayerResult[], roster: number[],
  now = new Date().toISOString(),
): void {
  const db = getDb();
  const byPlayer = new Map(lines.map((l) => [l.playerId, l]));
  const players = [...new Set([...roster, ...byPlayer.keys()])];
  const scored = players.filter((p) => (byPlayer.get(p)?.points ?? 0) > 0)
    .sort((a, b) => byPlayer.get(b)!.points - byPlayer.get(a)!.points || byPlayer.get(a)!.place - byPlayer.get(b)!.place);
  const clanRank = new Map(scored.map((p, i) => [p, i + 1]));
  db.transaction(() => {
    db.prepare(
      `INSERT OR REPLACE INTO game_event_result_reads (clan_id, event_type, run, occurrence, entry_id, entry_at, players, read_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(clanId, ...keyArgs(key), entry.entryId, entry.at, lines.length, now);
    db.prepare('DELETE FROM game_event_results WHERE clan_id = ? AND event_type = ? AND run = ? AND occurrence = ?')
      .run(clanId, ...keyArgs(key));
    const ins = db.prepare(
      `INSERT INTO game_event_results (clan_id, event_type, run, occurrence, player_id, points, place, division, division_size)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const l of lines) ins.run(clanId, ...keyArgs(key), l.playerId, l.points, l.place, l.division, l.divisionSize);
    saveEventStandings(clanId, key, players.map((p) => ({
      playerId: p, points: byPlayer.get(p)?.points ?? 0, rank: clanRank.get(p) ?? 0,
    })), now);
  })();
}

/**
 * Whether the run's result lists only part of the clan: a member's group was
 * cut at the game's RESULT_LIST_CAP, so a member missing from it may have
 * played. Rankings that would score a missing member as sitting the run out
 * (the profile, Performance) use chests for such a run.
 */
export function isPartialResult(clanId: number, key: EventRunKey): boolean {
  return !!getDb().prepare(
    `SELECT 1 FROM game_event_results
      WHERE clan_id = ? AND event_type = ? AND run = ? AND occurrence = ? AND division_size >= ? LIMIT 1`,
  ).get(clanId, ...keyArgs(key), RESULT_LIST_CAP);
}

export interface EventResultLine {
  points: number;
  place: number;
  division: number;
  divisionSize: number;
}

export interface EventResults {
  entryAt: number;
  readAt: string;
  lines: Map<number, EventResultLine>;
}

/** The run's result from the journal, or null when it has none. */
export function getEventResults(clanId: number, key: EventRunKey): EventResults | null {
  const db = getDb();
  const read = db.prepare(
    'SELECT entry_at, read_at FROM game_event_result_reads WHERE clan_id = ? AND event_type = ? AND run = ? AND occurrence = ?',
  ).get(clanId, ...keyArgs(key)) as { entry_at: number; read_at: string } | undefined;
  if (!read) return null;
  const rows = db.prepare(
    `SELECT player_id, points, place, division, division_size FROM game_event_results
      WHERE clan_id = ? AND event_type = ? AND run = ? AND occurrence = ?`,
  ).all(clanId, ...keyArgs(key)) as Array<{ player_id: number; points: number; place: number; division: number; division_size: number }>;
  return {
    entryAt: read.entry_at,
    readAt: read.read_at,
    lines: new Map(rows.map((r) => [r.player_id, { points: r.points, place: r.place, division: r.division, divisionSize: r.division_size }])),
  };
}

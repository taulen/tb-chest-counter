/**
 * Event standings read from the game (v121): every running event's "Clan
 * members" tab (message 38003), per run. A run is (event_type, run,
 * occurrence) — the occurrence changes each time the event comes round, so a
 * finished run keeps its standings. History rows only when a player's points
 * move; the first read of a run is its baseline (stored, never a "change").
 */
import { getDb } from '../database.js';
import type { GameEventEntry, GameEventStanding } from '../../game-protocol/messages.js';
import { OLYMPUS_CODE, OLYMPUS_EVENT_TYPE } from '../../game-protocol/olympus.js';
import { DARK_OMENS_CODE, DARK_OMENS_EVENT_TYPE } from '../../game-protocol/dark-omens.js';

export interface EventRunKey {
  eventType: number;
  run: number;
  occurrence: number;
}

export interface StoredEventRun extends EventRunKey {
  code: string;
  title: string;
  startsAt: number | null;
  endsAt: number | null;
  firstSeen: string;
  lastRead: string;
}

const OPEN_ENDED = 4294967295;

/** Record (or refresh) a run the list showed running. */
export function saveEventRun(clanId: number, e: GameEventEntry, meta: { code: string; title: string }, now = new Date().toISOString()): void {
  getDb().prepare(
    `INSERT INTO game_event_runs (clan_id, event_type, run, occurrence, code, title, starts_at, ends_at, first_seen, last_read)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (clan_id, event_type, run, occurrence) DO UPDATE SET
       code = CASE WHEN excluded.code != '' THEN excluded.code ELSE game_event_runs.code END,
       title = CASE WHEN excluded.title != '' THEN excluded.title ELSE game_event_runs.title END,
       starts_at = excluded.starts_at, ends_at = excluded.ends_at, last_read = excluded.last_read`,
  ).run(
    clanId, e.type, e.run, e.occurrence, meta.code, meta.title,
    e.startsAt, e.endsAt === OPEN_ENDED ? null : e.endsAt, now, now,
  );
}

/** A run read again between scans: only its last-read time moves. */
export function touchEventRun(clanId: number, key: EventRunKey, now = new Date().toISOString()): void {
  getDb().prepare(
    'UPDATE game_event_runs SET last_read = ? WHERE clan_id = ? AND event_type = ? AND run = ? AND occurrence = ?',
  ).run(now, clanId, key.eventType, key.run, key.occurrence);
}

export interface EventStandingsSaved {
  /** Players already in the run whose points moved. */
  moved: number;
  /** Players whose points moved since the run's previous read, a newcomer with points included; 0 = a flat read. */
  changed: number;
}

/**
 * The run's standings as read now. Upserts every player's latest points/rank;
 * a history row when the player is new to the run or the points moved.
 */
export function saveEventStandings(clanId: number, key: EventRunKey, rows: GameEventStanding[], now = new Date().toISOString()): EventStandingsSaved {
  const db = getDb();
  const prev = new Map(
    (db.prepare(
      `SELECT player_id, points FROM game_event_standings
        WHERE clan_id = ? AND event_type = ? AND run = ? AND occurrence = ?`,
    ).all(clanId, key.eventType, key.run, key.occurrence) as Array<{ player_id: number; points: number }>)
      .map((r) => [r.player_id, r.points]),
  );
  const upsert = db.prepare(
    `INSERT INTO game_event_standings (clan_id, event_type, run, occurrence, player_id, points, rank, first_seen, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (clan_id, event_type, run, occurrence, player_id) DO UPDATE SET
       points = excluded.points, rank = excluded.rank, updated_at = excluded.updated_at`,
  );
  const hist = db.prepare(
    `INSERT OR IGNORE INTO game_event_standing_history (clan_id, event_type, run, occurrence, player_id, points, rank, changed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  let moved = 0;
  let changed = 0;
  db.transaction(() => {
    for (const r of rows) {
      upsert.run(clanId, key.eventType, key.run, key.occurrence, r.playerId, r.points, r.rank, now, now);
      const before = prev.get(r.playerId);
      if (before === undefined || before !== r.points) {
        hist.run(clanId, key.eventType, key.run, key.occurrence, r.playerId, r.points, r.rank, now);
        if (before !== undefined) moved++;
        if (r.points !== (before ?? 0)) changed++;
      }
    }
  })();
  return { moved, changed };
}

export interface EventRead {
  readAt: string;
  source: 'scan' | 'poll';
  members: number;
  totalPoints: number;
  changed: number;
  summonsLeft: number | null;
  summonsMax: number | null;
  summonsUsed: number | null;
  bossId: number | null;
  /** The standing Tin Man's map object, 0 = none standing, null = not known (v168). */
  bossObject?: number | null;
  /** Of the standing Tin Man (v169): health left 0–1, stacks left, when his time is up (unix s). */
  bossHealth?: number | null;
  bossStacks?: number | null;
  bossEndsAt?: number | null;
  /** The Tome of Knowledge's level at the read. */
  tomeLevel?: number | null;
}

/** One read of a run's standings (v123), scan or poll. */
export function saveEventRead(clanId: number, key: EventRunKey, read: EventRead): void {
  getDb().prepare(
    `INSERT OR REPLACE INTO game_event_reads
       (clan_id, event_type, run, occurrence, read_at, source, members, total_points, changed,
        summons_left, summons_max, summons_used, boss_id, boss_object,
        boss_health, boss_stacks, boss_ends_at, tome_level)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    clanId, key.eventType, key.run, key.occurrence, read.readAt, read.source, read.members, read.totalPoints, read.changed,
    read.summonsLeft, read.summonsMax, read.summonsUsed, read.bossId, read.bossObject ?? null,
    read.bossHealth ?? null, read.bossStacks ?? null, read.bossEndsAt ?? null, read.tomeLevel ?? null,
  );
}

/** Every read of a run, oldest first. */
export function listEventReads(clanId: number, key: EventRunKey): EventRead[] {
  return (getDb().prepare(
    `SELECT read_at, source, members, total_points, changed, summons_left, summons_max, summons_used, boss_id, boss_object,
            boss_health, boss_stacks, boss_ends_at, tome_level
       FROM game_event_reads
      WHERE clan_id = ? AND event_type = ? AND run = ? AND occurrence = ?
      ORDER BY read_at`,
  ).all(clanId, key.eventType, key.run, key.occurrence) as Array<{
    read_at: string; source: string; members: number; total_points: number; changed: number;
    summons_left: number | null; summons_max: number | null; summons_used: number | null; boss_id: number | null; boss_object: number | null;
    boss_health: number | null; boss_stacks: number | null; boss_ends_at: number | null; tome_level: number | null;
  }>).map((r) => ({
    readAt: r.read_at,
    source: r.source === 'poll' ? 'poll' : 'scan',
    members: r.members,
    totalPoints: r.total_points,
    changed: r.changed,
    summonsLeft: r.summons_left,
    summonsMax: r.summons_max,
    summonsUsed: r.summons_used,
    bossId: r.boss_id,
    bossObject: r.boss_object,
    bossHealth: r.boss_health,
    bossStacks: r.boss_stacks,
    bossEndsAt: r.boss_ends_at,
    tomeLevel: r.tome_level,
  }));
}

/** The run's newest read, or null. */
export function lastEventRead(clanId: number, key: EventRunKey): EventRead | null {
  const reads = listEventReads(clanId, key);
  return reads[reads.length - 1] ?? null;
}

/** One look at the Tin Man on the map, made while the event reads are refused (v170, scheduler/tinman-map.ts). */
export interface BossRead {
  readAt: string;
  /** As in the event header: the Ancient standing or next in line, one up with each kill. */
  bossId: number;
  /** His map object, 0 = none standing. */
  objectId: number;
  health: number | null;
  stacks: number | null;
  /** When his time is up (unix s). */
  endsAt: number | null;
}

export function saveBossRead(clanId: number, key: EventRunKey, r: BossRead): void {
  getDb().prepare(
    `INSERT OR REPLACE INTO game_boss_reads (clan_id, event_type, run, occurrence, read_at, boss_id, object_id, health, stacks, ends_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(clanId, key.eventType, key.run, key.occurrence, r.readAt, r.bossId, r.objectId, r.health, r.stacks, r.endsAt);
}

/** Every map look of a run, oldest first. */
export function listBossReads(clanId: number, key: EventRunKey): BossRead[] {
  return getDb().prepare(
    `SELECT read_at AS readAt, boss_id AS bossId, object_id AS objectId, health, stacks, ends_at AS endsAt
       FROM game_boss_reads
      WHERE clan_id = ? AND event_type = ? AND run = ? AND occurrence = ?
      ORDER BY read_at`,
  ).all(clanId, key.eventType, key.run, key.occurrence) as BossRead[];
}

/** Every points change of a run, per player in time order — a player's points at a read are their newest row at or before it. */
export function listStandingHistory(clanId: number, key: EventRunKey): Map<number, Array<{ points: number; at: string }>> {
  const rows = getDb().prepare(
    `SELECT player_id, points, changed_at FROM game_event_standing_history
      WHERE clan_id = ? AND event_type = ? AND run = ? AND occurrence = ?
      ORDER BY player_id, changed_at`,
  ).all(clanId, key.eventType, key.run, key.occurrence) as Array<{ player_id: number; points: number; changed_at: string }>;
  const out = new Map<number, Array<{ points: number; at: string }>>();
  for (const r of rows) {
    const list = out.get(r.player_id) ?? [];
    list.push({ points: r.points, at: r.changed_at });
    out.set(r.player_id, list);
  }
  return out;
}

/** The clan's run of an event type that is on now (started, not ended), newest first; null when none. */
export function liveEventRun(clanId: number, eventType: number, nowSec = Math.floor(Date.now() / 1000)): StoredEventRun | null {
  const r = getDb().prepare(
    `SELECT * FROM game_event_runs
      WHERE clan_id = ? AND event_type = ? AND COALESCE(starts_at, 0) <= ? AND (ends_at IS NULL OR ends_at > ?)
      ORDER BY COALESCE(starts_at, 0) DESC, last_read DESC LIMIT 1`,
  ).get(clanId, eventType, nowSec, nowSec) as Parameters<typeof rowToRun>[0] | undefined;
  return r ? rowToRun(r) : null;
}

/**
 * The clan's run of an event that is on now, by the game's code and English
 * title (an Olympus stage's type and run differ between variants, so its
 * title is what knows it — game-protocol/olympus.ts); null when none.
 */
export function liveEventRunByTitle(clanId: number, code: string, title: string, nowSec = Math.floor(Date.now() / 1000)): StoredEventRun | null {
  const r = getDb().prepare(
    `SELECT * FROM game_event_runs
      WHERE clan_id = ? AND code = ? AND LOWER(TRIM(title)) = LOWER(TRIM(?))
        AND COALESCE(starts_at, 0) <= ? AND (ends_at IS NULL OR ends_at > ?)
      ORDER BY COALESCE(starts_at, 0) DESC, last_read DESC LIMIT 1`,
  ).get(clanId, code, title, nowSec, nowSec) as Parameters<typeof rowToRun>[0] | undefined;
  return r ? rowToRun(r) : null;
}

/** One player's points in a run as last read, or null when the run never listed them. */
export function getPlayerEventPoints(clanId: number, key: EventRunKey, playerId: number): { points: number; updatedAt: string } | null {
  const r = getDb().prepare(
    `SELECT points, updated_at FROM game_event_standings
      WHERE clan_id = ? AND event_type = ? AND run = ? AND occurrence = ? AND player_id = ?`,
  ).get(clanId, key.eventType, key.run, key.occurrence, playerId) as { points: number; updated_at: string } | undefined;
  return r ? { points: r.points, updatedAt: r.updated_at } : null;
}

/** Every run of one event type the clan has, newest first. */
export function listRunsOfType(clanId: number, eventType: number): StoredEventRun[] {
  return (getDb().prepare(
    `SELECT * FROM game_event_runs WHERE clan_id = ? AND event_type = ?
      ORDER BY COALESCE(starts_at, 0) DESC, last_read DESC`,
  ).all(clanId, eventType) as Parameters<typeof rowToRun>[0][]).map(rowToRun);
}

/**
 * Every run of one event, by the game's code, with both ends known: [start,
 * end) in epoch seconds, oldest first. One row per run, whatever type and
 * run number the game filed it under.
 */
export function listRunSpansByCode(clanId: number, code: string): Array<{ startsAt: number; endsAt: number }> {
  return getDb().prepare(
    `SELECT starts_at AS startsAt, ends_at AS endsAt FROM game_event_runs
      WHERE clan_id = ? AND code = ? AND starts_at IS NOT NULL AND ends_at IS NOT NULL AND ends_at > starts_at
      ORDER BY starts_at`,
  ).all(clanId, code) as Array<{ startsAt: number; endsAt: number }>;
}

/** Every run of one event, by the game's code, with both ends known; newest first. */
export function listRunsByCode(clanId: number, code: string): StoredEventRun[] {
  return (getDb().prepare(
    `SELECT * FROM game_event_runs
      WHERE clan_id = ? AND code = ? AND starts_at IS NOT NULL AND ends_at IS NOT NULL AND ends_at > starts_at
      ORDER BY starts_at DESC`,
  ).all(clanId, code) as Parameters<typeof rowToRun>[0][]).map(rowToRun);
}

/**
 * The clan's runs of these events (by code) that are on now and end within
 * `withinSec`, soonest end first — the poller's closing reads (event-poller.ts).
 */
export function endingEventRuns(clanId: number, codes: readonly string[], nowSec: number, withinSec: number): StoredEventRun[] {
  if (!codes.length) return [];
  return (getDb().prepare(
    `SELECT * FROM game_event_runs
      WHERE clan_id = ? AND code IN (${codes.map(() => '?').join(',')})
        AND COALESCE(starts_at, 0) <= ? AND ends_at IS NOT NULL AND ends_at > ? AND ends_at <= ?
      ORDER BY ends_at`,
  ).all(clanId, ...codes, nowSec, nowSec, nowSec + withinSec) as Parameters<typeof rowToRun>[0][]).map(rowToRun);
}

/** The clan's newest event run: a real one to ask the event service about. */
export function newestEventRun(clanId: number): EventRunKey | null {
  const r = getDb().prepare(
    `SELECT event_type, run, occurrence FROM game_event_runs WHERE clan_id = ? ORDER BY COALESCE(starts_at, 0) DESC, last_read DESC LIMIT 1`,
  ).get(clanId) as { event_type: number; run: number; occurrence: number } | undefined;
  return r ? { eventType: r.event_type, run: r.run, occurrence: r.occurrence } : null;
}

/** When the run's standings were last read (epoch ms), or null when never. */
export function lastEventReadMs(clanId: number, key: EventRunKey): number | null {
  const r = getDb().prepare(
    `SELECT MAX(read_at) AS at FROM game_event_reads
      WHERE clan_id = ? AND event_type = ? AND run = ? AND occurrence = ?`,
  ).get(clanId, key.eventType, key.run, key.occurrence) as { at: string | null } | undefined;
  const ms = r?.at ? Date.parse(r.at) : NaN;
  return Number.isFinite(ms) ? ms : null;
}

const rowToRun = (r: {
  event_type: number; run: number; occurrence: number; code: string; title: string;
  starts_at: number | null; ends_at: number | null; first_seen: string; last_read: string;
}): StoredEventRun => ({
  eventType: r.event_type, run: r.run, occurrence: r.occurrence, code: r.code, title: r.title,
  startsAt: r.starts_at, endsAt: r.ends_at, firstSeen: r.first_seen, lastRead: r.last_read,
});

/** Every run of the clan that has standings, newest first. */
export function listEventRuns(clanId: number): StoredEventRun[] {
  return (getDb().prepare(
    `SELECT r.* FROM game_event_runs r
      WHERE r.clan_id = ?
        AND EXISTS (SELECT 1 FROM game_event_standings s
                     WHERE s.clan_id = r.clan_id AND s.event_type = r.event_type AND s.run = r.run AND s.occurrence = r.occurrence)
      ORDER BY COALESCE(r.starts_at, 0) DESC, r.last_read DESC`,
  ).all(clanId) as Parameters<typeof rowToRun>[0][]).map(rowToRun);
}

/**
 * A run shorter than this is one of the game's rotating tournaments (War
 * Tools, Battle Training, Capital Challenge…: 2–5 hours, several a day), not
 * an event of a day or more. Told apart by length, not by a `_tournament`
 * code: Summon Mastery (scrolls_tournament) runs two days.
 */
export const SHORT_RUN_SECONDS = 12 * 3600;

/** Whether the run is one of the short rotating tournaments (SHORT_RUN_SECONDS). */
export function isShortRun(r: Pick<StoredEventRun, 'startsAt' | 'endsAt'>): boolean {
  return r.startsAt !== null && r.endsAt !== null && r.endsAt - r.startsAt < SHORT_RUN_SECONDS;
}

const slugify = (s: string): string => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/**
 * The event a run is a run of, as a key that is safe in an address
 * (#events/in-game?event=<key>): the game's code — the same code is the same
 * event — and a code-less run by its type (`type-1029`). Olympus's overall
 * ranking and its stages share one code: the ranking keeps the code, each
 * stage and other sub-event is its own event by title
 * (`multistage.trial-of-the-chimera`). Dark Omens' overall ranking shares its
 * code with Restoration of Balance the same way (`sabotage.restoration-of-balance`).
 */
export function eventGroupKey(r: Pick<StoredEventRun, 'eventType' | 'code' | 'title'>): string {
  if (!r.code) return `type-${r.eventType}`;
  const code = /^[a-z0-9_]+$/.test(r.code) ? r.code : slugify(r.code) || `type-${r.eventType}`;
  if (r.code === OLYMPUS_CODE && r.eventType !== OLYMPUS_EVENT_TYPE) return `${code}.${slugify(r.title) || r.eventType}`;
  if (r.code === DARK_OMENS_CODE && r.eventType !== DARK_OMENS_EVENT_TYPE) return `${code}.${slugify(r.title) || r.eventType}`;
  return code;
}

export interface EventGroup {
  key: string;
  /** The newest run's title (the game's name for the event; '' for a few code-less ones) and type. */
  title: string;
  eventType: number;
  /** The newest run is a short rotating tournament. */
  short: boolean;
  runs: number;
}

/** Runs (newest first, as listEventRuns gives them) folded into one entry per event (eventGroupKey). */
export function groupEventRuns(runs: StoredEventRun[]): EventGroup[] {
  const out = new Map<string, EventGroup>();
  for (const r of runs) {
    const key = eventGroupKey(r);
    const g = out.get(key);
    if (g) g.runs++;
    else out.set(key, { key, title: r.title, eventType: r.eventType, short: isShortRun(r), runs: 1 });
  }
  return [...out.values()];
}

export interface EventRunSummary extends StoredEventRun {
  /** Players the game lists in the run, with points or not. */
  members: number;
  withPoints: number;
  /** The run's best-ranked player, while they have points. */
  leader: { playerId: number; points: number } | null;
}

/**
 * The runs worth listing: all but those the game gives no name AND nobody has
 * points in. Type 1029 is one — nameless, three months long, never a point —
 * and sat under Live now as "Event 1029" saying nothing. One that gains points
 * is listed again.
 */
export function listableEventRuns(clanId: number, runs: StoredEventRun[]): StoredEventRun[] {
  const key = (r: EventRunKey) => `${r.eventType}:${r.run}:${r.occurrence}`;
  const quiet = new Set(summarizeEventRuns(clanId, runs.filter((r) => !r.title)).filter((s) => s.withPoints === 0).map(key));
  return quiet.size ? runs.filter((r) => !quiet.has(key(r))) : runs;
}

/** Each run's head count and leader, one indexed query per run, in the order given. */
export function summarizeEventRuns(clanId: number, runs: StoredEventRun[]): EventRunSummary[] {
  // With exactly one MIN() aggregate, SQLite takes the bare player_id/points
  // from the row holding it: the best rank's. Rank 0 is "no rank" (a member
  // outside a matchup-ranked run's top 100), never the leader.
  const stmt = getDb().prepare(
    `SELECT COUNT(*) AS members, COALESCE(SUM(points > 0), 0) AS with_points, MIN(NULLIF(rank, 0)) AS top_rank, player_id, points
       FROM game_event_standings
      WHERE clan_id = ? AND event_type = ? AND run = ? AND occurrence = ?`,
  );
  return runs.map((r) => {
    const s = stmt.get(clanId, r.eventType, r.run, r.occurrence) as {
      members: number; with_points: number; top_rank: number | null; player_id: number | null; points: number | null;
    };
    return {
      ...r,
      members: s.members,
      withPoints: s.with_points,
      leader: s.top_rank !== null && s.player_id !== null && (s.points ?? 0) > 0 ? { playerId: s.player_id, points: s.points ?? 0 } : null,
    };
  });
}

export interface EventStandingRow {
  playerId: number;
  points: number;
  /** 0 = no rank: a member outside the top 100 of a matchup-ranked run (Sealed in Flame). */
  rank: number;
  /** Points at the read before the latest change; null for the run's first read (the baseline). */
  previousPoints: number | null;
  /** When the points last moved (null: never moved since the baseline). */
  changedAt: string | null;
  updatedAt: string;
}

/** A run's standings, best first (members without a rank last), with each player's previous points. */
export function getEventStandings(clanId: number, key: EventRunKey): EventStandingRow[] {
  const db = getDb();
  const rows = db.prepare(
    `SELECT player_id, points, rank, updated_at FROM game_event_standings
      WHERE clan_id = ? AND event_type = ? AND run = ? AND occurrence = ?
      ORDER BY rank = 0, rank, points DESC`,
  ).all(clanId, key.eventType, key.run, key.occurrence) as Array<{ player_id: number; points: number; rank: number; updated_at: string }>;
  // The two newest history rows per player: [latest, previous].
  const hist = db.prepare(
    `SELECT player_id, points, changed_at FROM game_event_standing_history
      WHERE clan_id = ? AND event_type = ? AND run = ? AND occurrence = ?
      ORDER BY player_id, changed_at DESC`,
  ).all(clanId, key.eventType, key.run, key.occurrence) as Array<{ player_id: number; points: number; changed_at: string }>;
  const latestTwo = new Map<number, Array<{ points: number; changedAt: string }>>();
  for (const h of hist) {
    const list = latestTwo.get(h.player_id) ?? [];
    if (list.length < 2) list.push({ points: h.points, changedAt: h.changed_at });
    latestTwo.set(h.player_id, list);
  }
  return rows.map((r) => {
    const h = latestTwo.get(r.player_id) ?? [];
    const previous = h.length >= 2 ? h[1] : null;
    return {
      playerId: r.player_id,
      points: r.points,
      rank: r.rank,
      previousPoints: previous ? previous.points : null,
      changedAt: previous ? h[0].changedAt : null,
      updatedAt: r.updated_at,
    };
  });
}

// ─── Clan-vs-clan matchup (v136, Trials of Olympus) ─────────────────────────

export interface MatchupClan {
  gameClanId: number;
  rank: number;
  points: number;
  /** The kingdom the clan is in (the registration server's answer); null until read. */
  kingdom: number | null;
  tag: string | null;
  name: string | null;
  members: number | null;
  memberLimit: number | null;
  might: number | null;
}

export interface Matchup {
  groupId: number | null;
  /** The score the clan needs for any reward (Olympus: 600K). */
  rewardMinPoints: number | null;
  readAt: string;
  /** Best first. */
  clans: MatchupClan[];
}

/** Record the run's matchup: group, reward minimum, and every clan's rank and score (headlines kept when not re-read). */
export function saveMatchup(
  clanId: number,
  key: EventRunKey,
  m: { groupId: number | null; rewardMinPoints: number | null; clans: Array<Pick<MatchupClan, 'gameClanId' | 'rank' | 'points'> & Partial<MatchupClan>> },
  now = new Date().toISOString(),
): void {
  const db = getDb();
  const k = [clanId, key.eventType, key.run, key.occurrence] as const;
  db.transaction(() => {
    db.prepare(
      `INSERT INTO game_event_matchups (clan_id, event_type, run, occurrence, group_id, reward_min_points, read_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (clan_id, event_type, run, occurrence) DO UPDATE SET
         group_id = COALESCE(excluded.group_id, game_event_matchups.group_id),
         reward_min_points = COALESCE(excluded.reward_min_points, game_event_matchups.reward_min_points),
         read_at = excluded.read_at`,
    ).run(...k, m.groupId, m.rewardMinPoints, now);
    const upsert = db.prepare(
      `INSERT INTO game_event_matchup_clans
         (clan_id, event_type, run, occurrence, game_clan_id, rank, points, kingdom, tag, name, members, member_limit, might, read_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (clan_id, event_type, run, occurrence, game_clan_id) DO UPDATE SET
         rank = excluded.rank, points = excluded.points, read_at = excluded.read_at,
         kingdom = COALESCE(excluded.kingdom, game_event_matchup_clans.kingdom),
         tag = COALESCE(excluded.tag, game_event_matchup_clans.tag),
         name = COALESCE(excluded.name, game_event_matchup_clans.name),
         members = COALESCE(excluded.members, game_event_matchup_clans.members),
         member_limit = COALESCE(excluded.member_limit, game_event_matchup_clans.member_limit),
         might = COALESCE(excluded.might, game_event_matchup_clans.might)`,
    );
    for (const c of m.clans) {
      upsert.run(...k, c.gameClanId, c.rank, c.points, c.kingdom ?? null, c.tag ?? null, c.name ?? null,
        c.members ?? null, c.memberLimit ?? null, c.might ?? null, now);
    }
  })();
}

/** The run's matchup, or null when none was read. */
export function getMatchup(clanId: number, key: EventRunKey): Matchup | null {
  const db = getDb();
  const head = db.prepare(
    'SELECT group_id, reward_min_points, read_at FROM game_event_matchups WHERE clan_id = ? AND event_type = ? AND run = ? AND occurrence = ?',
  ).get(clanId, key.eventType, key.run, key.occurrence) as { group_id: number | null; reward_min_points: number | null; read_at: string } | undefined;
  if (!head) return null;
  const clans = db.prepare(
    `SELECT game_clan_id, rank, points, kingdom, tag, name, members, member_limit, might FROM game_event_matchup_clans
      WHERE clan_id = ? AND event_type = ? AND run = ? AND occurrence = ? ORDER BY rank, points DESC`,
  ).all(clanId, key.eventType, key.run, key.occurrence) as Array<{
    game_clan_id: number; rank: number; points: number; kingdom: number | null; tag: string | null; name: string | null;
    members: number | null; member_limit: number | null; might: number | null;
  }>;
  return {
    groupId: head.group_id,
    rewardMinPoints: head.reward_min_points,
    readAt: head.read_at,
    clans: clans.map((c) => ({
      gameClanId: c.game_clan_id, rank: c.rank, points: c.points, kingdom: c.kingdom, tag: c.tag, name: c.name,
      members: c.members, memberLimit: c.member_limit, might: c.might,
    })),
  };
}

/** Rival clans of the run whose headline isn't stored yet (the scan reads those once). */
export function matchupClansWithoutName(clanId: number, key: EventRunKey): number[] {
  return (getDb().prepare(
    `SELECT game_clan_id FROM game_event_matchup_clans
      WHERE clan_id = ? AND event_type = ? AND run = ? AND occurrence = ? AND (name IS NULL OR kingdom IS NULL)`,
  ).all(clanId, key.eventType, key.run, key.occurrence) as Array<{ game_clan_id: number }>).map((r) => r.game_clan_id);
}

/** One run's stored row, or null. */
export function getEventRun(clanId: number, key: EventRunKey): StoredEventRun | null {
  const r = getDb().prepare(
    'SELECT * FROM game_event_runs WHERE clan_id = ? AND event_type = ? AND run = ? AND occurrence = ?',
  ).get(clanId, key.eventType, key.run, key.occurrence) as Parameters<typeof rowToRun>[0] | undefined;
  return r ? rowToRun(r) : null;
}

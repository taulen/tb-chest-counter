/**
 * A tournament's result as the game writes it into the journal when the
 * tournament ends (recorded Dec 19 2026 from taulen's journal: Doomsday
 * [1007, 15] and Hellforge [1007, 19] of SK7, Rise of the Ancients [1024, 2],
 * rotating tournaments [1015, n]) — docs/game-protocol.md#tournament-results.
 *
 *   - The journal entry, type `global_tournament_user_result`, holds only
 *     `["global_tournament_user_result", null, [type, run], flag]` (flag 0, or
 *     1 for Rise of the Ancients; not decoded) and, as its row's last field,
 *     the id of its one journal item.
 *   - The item (journal.ts fetchJournalItem) is the whole ranking:
 *     `["global_tournament_user_result", [type, run], 0, [division…]]`,
 *     division = `[division, subdivision, [[[playerId], points]…], rewardTier…]`,
 *     every player who scored, best first — not the top 100 the game shows.
 *     The epic events have one division per kingdom (Hellforge: 27, SK7's
 *     1071 with 384 players; Doomsday's 601), so a member's place is their
 *     row's position in their division, "#31 of 384" (DragonFly, 24,763,113 —
 *     as other tools show it).
 *
 * The epic events (type 1007) answer their Clan members tab (38003) with every
 * member at 0: they are personal rankings (T44 f8 `usersRewards`, f9
 * `divisions`), and this is where their points are.
 */
import { decodeJournalValues, type Wire } from './codec.js';

export const USER_RESULT_ENTRY = 'global_tournament_user_result';

/** The epic events' type (Doomsday, Hellforge, Armageddon, Shadow Invasion, Arachne's Swarm): their points are only here. */
export const EPIC_EVENT_TYPE = 1007;

/**
 * The most rows the game lists for one group. A normal kingdom's epic events
 * are leagues by strength (divisions 9, 10, 12…), each split into groups of
 * 200–300 kingdoms; a group of a lower league is cut at exactly this many
 * (CWB's Doomsday of Dec 13 2026: 6 of its 100 members listed, 5 of them in
 * groups of 1,000). A member below it can't be told from one who didn't play.
 * A Seasonal Kingdom's division is its one kingdom (SK7: 384, 601) — whole.
 */
export const RESULT_LIST_CAP = 1000;

/** What the entry itself says: which tournament it is the result of. */
export interface ResultEntryHead {
  eventType: number;
  run: number;
}

/** The entry's tournament, or null when the bytes aren't a user result. */
export function parseResultEntry(bytes: Buffer): ResultEntryHead | null {
  let values: Wire[];
  try {
    values = decodeJournalValues(bytes);
  } catch {
    return null;
  }
  const a = values[0];
  if (!Array.isArray(a) || a[0] !== USER_RESULT_ENTRY) return null;
  return keyOf(a[2]);
}

function keyOf(v: Wire | undefined): ResultEntryHead | null {
  if (!Array.isArray(v) || !Number.isInteger(v[0]) || !Number.isInteger(v[1])) return null;
  return { eventType: v[0] as number, run: v[1] as number };
}

export interface ResultRow {
  playerId: number;
  points: number;
}

export interface ResultDivision {
  division: number;
  subdivision: number;
  /** Best first: a row's place is its index + 1. */
  rows: ResultRow[];
}

export interface TournamentResult extends ResultEntryHead {
  divisions: ResultDivision[];
}

/** The item's whole ranking, or null when the bytes aren't one. */
export function parseResultItem(bytes: Buffer): TournamentResult | null {
  let values: Wire[];
  try {
    values = decodeJournalValues(bytes);
  } catch {
    return null;
  }
  const a = values[0];
  if (!Array.isArray(a) || a[0] !== USER_RESULT_ENTRY || !Array.isArray(a[3])) return null;
  const key = keyOf(a[1]);
  if (!key) return null;
  const divisions: ResultDivision[] = [];
  for (const g of a[3]) {
    if (!Array.isArray(g) || !Array.isArray(g[2])) continue;
    const rows: ResultRow[] = [];
    for (const r of g[2]) {
      const who = Array.isArray(r) && Array.isArray(r[0]) ? r[0][0] : undefined;
      const points = Array.isArray(r) ? r[1] : undefined;
      if (typeof who !== 'number' || !Number.isSafeInteger(who) || typeof points !== 'number') continue;
      rows.push({ playerId: who, points });
    }
    divisions.push({ division: typeof g[0] === 'number' ? g[0] : 0, subdivision: typeof g[1] === 'number' ? g[1] : 0, rows });
  }
  return { ...key, divisions };
}

/** A player's line in the result: points, place in their division and its size. */
export interface PlayerResult extends ResultRow {
  place: number;
  division: number;
  divisionSize: number;
}

/** The lines of the given players, wherever their division. */
export function resultsFor(result: TournamentResult, players: ReadonlySet<number>): PlayerResult[] {
  const out: PlayerResult[] = [];
  for (const d of result.divisions) {
    d.rows.forEach((r, i) => {
      if (players.has(r.playerId)) out.push({ ...r, place: i + 1, division: d.division, divisionSize: d.rows.length });
    });
  }
  return out;
}

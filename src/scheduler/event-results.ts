/**
 * Tournament results read from the scanner account's journal
 * (game-protocol/tournament-results.ts, docs/game-protocol.md#tournament-results).
 * The announcement sweep (clan-announcements.ts) pages the journal anyway and
 * hands each `global_tournament_user_result` entry here, on its open session.
 *
 * A result is read only for a run that needs it: one the scans saw (by type,
 * run and an end just before the entry), with nobody's points in its
 * standings — the epic events, whose Clan members tab answers every member at
 * 0 — and not read before. Then its journal item (the whole ranking, every
 * division) is fetched once and our players' lines kept; the division(s) they
 * were in are archived raw (game_raw_snapshots `event_result`). Read-only in
 * the game; never throws.
 */
import { loadConfig } from '../config/index.js';
import { fetchJournalItem, type JournalEntry, type JournalSession } from '../game-protocol/journal.js';
import { parseResultEntry, parseResultItem, resultsFor } from '../game-protocol/tournament-results.js';
import { findRunForResult, hasEventResult, rosterForRun, runHasPoints, saveEventResult } from '../data/repositories/event-result-repo.js';
import { saveRawSnapshot } from '../data/repositories/game-protocol-repo.js';
import { gameDateFor } from '../utils/game-day.js';

export type ResultReadOutcome = 'saved' | 'not-needed' | 'unknown-run' | 'failed';

export async function readEventResult(
  clanId: number, session: Pick<JournalSession, 'call'>, e: JournalEntry, nowMs = Date.now(),
): Promise<ResultReadOutcome> {
  const head = e.payload ? parseResultEntry(e.payload) : null;
  if (!head || !e.itemId) return 'failed';
  const run = findRunForResult(clanId, head.eventType, head.run, e.at);
  if (!run) return 'unknown-run';
  if (hasEventResult(clanId, run) || runHasPoints(clanId, run)) return 'not-needed';
  let bytes: Buffer | null;
  try {
    bytes = await fetchJournalItem(session, e.entryId, e.itemId);
  } catch {
    return 'failed';
  }
  const result = bytes ? parseResultItem(bytes) : null;
  if (!result || result.eventType !== head.eventType || result.run !== head.run) return 'failed';
  try {
    const roster = rosterForRun(clanId, run);
    const lines = resultsFor(result, new Set(roster));
    const now = new Date(nowMs).toISOString();
    // Only the division(s) our players were in: the whole ranking is every kingdom's.
    const ours = new Set(lines.map((l) => l.division));
    saveRawSnapshot(
      clanId, 'event_result', run.eventType * 1000 + run.run,
      gameDateFor((run.endsAt ?? e.at) * 1000 - 1, loadConfig().gameDayRolloverUtcHour),
      { entryId: e.entryId, at: e.at, occurrence: run.occurrence, divisions: result.divisions.filter((d) => ours.has(d.division)) },
      now,
    );
    saveEventResult(clanId, run, { entryId: e.entryId, at: e.at }, lines, roster, now);
    return 'saved';
  } catch {
    return 'failed';
  }
}

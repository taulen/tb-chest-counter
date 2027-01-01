/**
 * What became of a vault (Events → Ancients → Vaults). Every vault leaves the
 * map the moment Ancients' Treasure closes — 16:30 UTC in normal kingdoms,
 * 17:00 in a Seasonal Kingdom, its own 24 h still running — so a vault missing
 * after that says nothing: only one gone before the close was taken down (the
 * user, Jan 1 2027).
 */
import type { RaisedVault } from './repositories/game-protocol-repo.js';

/** standing: up now. stood: still up as the event closed. unknown: no check near enough to the close. */
export type VaultOutcome = 'down' | 'standing' | 'stood' | 'unknown';

/** A vault seen this close to the end counts as not taken down. Checks are a minute apart now; older runs had a scan an hour or so. */
export const STOOD_WITHIN_MS = 2 * 3_600_000;
/** The close itself: a check this close before the end may already miss vaults it removed. */
const CLOSE_SLACK_MS = 20_000;

export function vaultOutcome(
  v: Pick<RaisedVault, 'raisedAt' | 'firstSeen' | 'lastSeen' | 'goneAt'>,
  runs: ReadonlyArray<{ startsAt: number | null; endsAt: number | null }>,
  nowMs: number,
): VaultOutcome {
  const raised = Date.parse(v.raisedAt ?? v.firstSeen);
  const run = runs.find((r) => r.startsAt !== null && r.endsAt !== null && raised >= r.startsAt * 1000 - 120_000 && raised < r.endsAt * 1000);
  // No run on record: its own 24 h.
  const endMs = run ? run.endsAt! * 1000 : raised + 86_400_000;
  if (v.goneAt !== null && Date.parse(v.goneAt) < endMs - CLOSE_SLACK_MS) return 'down';
  if (nowMs < endMs) return 'standing';
  return endMs - Date.parse(v.lastSeen) <= STOOD_WITHIN_MS ? 'stood' : 'unknown';
}

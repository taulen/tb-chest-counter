/**
 * What became of a vault (Events → Ancients → Vaults). Every vault leaves the
 * map the moment Ancients' Treasure closes — 16:30 UTC in normal kingdoms,
 * 17:00 in a Seasonal Kingdom, its own 24 h still running — so a vault missing
 * after that says nothing: only one gone before the close was taken down (the
 * user, Jan 1 2027).
 *
 * Vault chests are the proof (settleByChests): each kill drops one, so a vault
 * nobody saw go was still taken down if a chest of its level came in later —
 * two of SK7's Dec 31 2026 run, last seen 16:42, were killed at 16:53 and 16:54.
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

export interface VaultChest { at: number; from: number; to: number }

/** The levels a Vault chest's source names: "Level 40–44 Vault of the Ancients", "Level 45 …". */
export function vaultChestLevels(source: string): { from: number; to: number } | null {
  const m = /(\d+)(?:\s*[–-]\s*(\d+))?/.exec(source);
  return m ? { from: Number(m[1]), to: Number(m[2] ?? m[1]) } : null;
}

/**
 * Vaults of a closed run nobody saw go ('stood' / 'unknown'), settled by the
 * chests of their level that came in after each was last seen: none = it
 * stood; one for every such vault = they were taken down; fewer = unknown.
 */
export function settleByChests<T extends Pick<RaisedVault, 'raisedAt' | 'firstSeen' | 'lastSeen' | 'level'> & { outcome: VaultOutcome }>(
  vaults: readonly T[], chests: readonly VaultChest[],
): T[] {
  const DAY = 86_400_000;
  const raised = (v: T) => Date.parse(v.raisedAt ?? v.firstSeen);
  const open = vaults.filter((v) => v.level !== null && (v.outcome === 'stood' || v.outcome === 'unknown'));
  return vaults.map((v) => {
    if (!open.includes(v)) return v;
    const seen = Date.parse(v.lastSeen);
    // Its level's chests until its own 24 h ran out: the next run is days away.
    const after = chests.filter((c) => c.at > seen && c.at <= raised(v) + DAY && v.level! >= c.from && v.level! <= c.to);
    if (!after.length) return { ...v, outcome: 'stood' as const };
    const { from, to } = after[0];
    const rivals = open.filter((o) => o.level! >= from && o.level! <= to && Math.abs(raised(o) - raised(v)) < 2 * DAY).length;
    return { ...v, outcome: after.length >= rivals ? 'down' as const : 'unknown' as const };
  });
}

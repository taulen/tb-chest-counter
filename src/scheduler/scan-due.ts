/**
 * When each clan's next scheduled scan is due. Every clan keeps its own
 * schedule: a full interval after its last scan, where the interval is the
 * clan's own (Clans page, clans.scan_interval_minutes) or the global one
 * (System page, SCAN_INTERVAL_MS) when it has none.
 *
 * Until Nov 2026 the loop ran ONE global timer and every active clan scanned
 * together; the per-clan interval was stored and editable but nothing read it.
 *
 * A clan's last scan is when the cycle that scanned it ENDED (so clans on the
 * same interval that scan together stay in step), or when its manual scan
 * finished. A clan with no scan on record is due now. After a restart every
 * clan scans once, soon (restartScanAt).
 */
import { MIN_CLAN_SCAN_INTERVAL_MINUTES } from '../data/repositories/clan-repo.js';

export interface ClanDue {
  id: number;
  intervalMs: number;
  /** Epoch ms of the clan's last scan; null when it has none. */
  lastScanAt: number | null;
}

/** A clan's interval: its own when it has one, else the global one. */
export function clanIntervalMs(clanMinutes: number | null, globalMs: number): number {
  return clanMinutes !== null && clanMinutes > 0 ? clanMinutes * 60_000 : globalMs;
}

export function dueAt(clan: ClanDue, now: number): number {
  return clan.lastScanAt === null ? now : clan.lastScanAt + clan.intervalMs;
}

/**
 * How early a clan may join a cycle that starts for another clan: up to a
 * minute, never more than a tenth of its own interval. Saves a second cycle
 * (and a second game login on a shared account) seconds after the first.
 */
export function joinEarlyMs(intervalMs: number): number {
  return Math.min(60_000, Math.floor(intervalMs / 10));
}

/** The clans a scheduled cycle starting now scans, in the order given. */
export function dueClanIds(clans: readonly ClanDue[], now: number): number[] {
  return clans.filter((c) => dueAt(c, now) <= now + joinEarlyMs(c.intervalMs)).map((c) => c.id);
}

/**
 * How long after a restart its scan of every clan starts (loop.ts
 * seedSchedule): after the startup login check (60 s) has had its say on
 * logged-out clans, and long enough that a build crashing in its first
 * minute and a half never reaches the game at all.
 */
export const RESTART_SCAN_DELAY_MS = 90_000;

/**
 * A restart scan never starts sooner than this after the clan's last scan
 * attempt — whatever its outcome, a crash mid-login included — so a crash or
 * deploy loop signs in no more often than the fastest schedule a clan may
 * have (the 10-minute floor).
 */
export const RESTART_SCAN_MIN_GAP_MS = MIN_CLAN_SCAN_INTERVAL_MINUTES * 60_000;

/**
 * When a clan's scan after a restart at `now` is due, from its last scan
 * attempt (null = none).
 *
 * `skipFloor` (a clean, recent shutdown — a deploy or manual restart, proved by
 * the restart marker) drops the 10-minute floor: the kept game session lived
 * only in the old process's memory, so re-scanning ~90 s in costs a deploy no
 * more than the gap between reads, not up to 10 minutes of lost data. The 90-s
 * delay still stands, so even a clean restart that crashes at once never
 * hammers the game. A crash leaves no marker, so `skipFloor` is false and the
 * floor throttles the loop as before.
 */
export function restartScanAt(lastAttemptAt: number | null, now: number, skipFloor = false): number {
  const earliest = now + RESTART_SCAN_DELAY_MS;
  if (skipFloor || lastAttemptAt === null) return earliest;
  return Math.max(earliest, lastAttemptAt + RESTART_SCAN_MIN_GAP_MS);
}

/** When the next scheduled cycle should start; null when there are no clans. */
export function soonestDue(clans: readonly ClanDue[], now: number): number | null {
  let soonest: number | null = null;
  for (const c of clans) {
    const at = dueAt(c, now);
    if (soonest === null || at < soonest) soonest = at;
  }
  return soonest;
}

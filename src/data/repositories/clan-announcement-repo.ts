/**
 * Clan announcements from the game's journal (v147, docs/battle-reports.md →
 * Clan announcements). The game puts every announcement in each member's
 * journal; scheduler/clan-announcements.ts reads the scanner account's and
 * keeps them here. Chat links are not read for them any more (Nov 29 2026):
 * only what the journal holds is the clan's.
 */
import zlib from 'zlib';
import { getDb } from '../database.js';
import { gamePlayerNames } from '../game-player-names.js';
import { announcementHeadline } from '../announcement-headline.js';

export interface ClanAnnouncement {
  entryId: string;
  /** When it was announced (ISO). */
  at: string;
  /** Its author's name ('' when the clan doesn't know them). */
  author: string;
  headline: string;
  text: string;
}

/** Keep one announcement for the clan. Returns whether it was new. */
export function saveAnnouncement(clanId: number, a: {
  entryId: string; at: number; authorPlayerId: number | null; text: string; raw: Buffer | null; now?: string;
}): boolean {
  return getDb().prepare(
    `INSERT INTO clan_announcements (clan_id, entry_id, announced_at, author_player_id, text, raw, read_at)
     VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (clan_id, entry_id) DO NOTHING`,
  ).run(clanId, a.entryId, a.at, a.authorPlayerId, a.text, a.raw ? zlib.gzipSync(a.raw) : null, a.now ?? new Date().toISOString()).changes > 0;
}

/**
 * Whether a game player is or was in the clan: on its roster now or any time
 * the site saw it (members keeps those who left). An announcement whose
 * author is not came from another clan the account was in before.
 */
export function isClanPlayer(clanId: number, playerId: number): boolean {
  return !!getDb().prepare(
    `SELECT 1 FROM members WHERE clan_id = ? AND game_player_id = ?
     UNION ALL SELECT 1 FROM game_players WHERE clan_id = ? AND player_id = ? LIMIT 1`,
  ).get(clanId, playerId, clanId, playerId);
}

/**
 * The clan's announcements, newest first, each with its one-line headline
 * (announcement-headline.ts). `sinceIso` keeps only those announced since then.
 */
export function listAnnouncements(clanId: number, limit = 50, sinceIso: string | null = null): ClanAnnouncement[] {
  const sinceS = sinceIso ? Math.floor(Date.parse(sinceIso) / 1000) : null;
  const rows = getDb().prepare(
    `SELECT entry_id, announced_at, author_player_id, text FROM clan_announcements
     WHERE clan_id = ? AND (? IS NULL OR announced_at >= ?)
     ORDER BY announced_at DESC LIMIT ?`,
  ).all(clanId, sinceS, sinceS, limit) as Array<{ entry_id: string; announced_at: number; author_player_id: number | null; text: string }>;
  const names = gamePlayerNames(clanId, [...new Set(rows.map((r) => r.author_player_id).filter((p): p is number => p !== null))]);
  return rows.filter((r) => r.text.trim()).map((r) => ({
    entryId: r.entry_id,
    at: new Date(r.announced_at * 1000).toISOString(),
    author: r.author_player_id !== null ? names.get(r.author_player_id)?.name ?? '' : '',
    headline: announcementHeadline(r.text),
    text: r.text,
  }));
}

/** One of the clan's announcements' text (the Translate button), or null. */
export function getAnnouncementText(clanId: number, entryId: string): string | null {
  const r = getDb().prepare('SELECT text FROM clan_announcements WHERE clan_id = ? AND entry_id = ?').get(clanId, entryId) as { text: string } | undefined;
  return r?.text ?? null;
}

// ── Re-posted to Discord (v154, discord/announcement-posts.ts) ─────────────

export interface AnnouncementToRepost {
  entryId: string;
  /** When it was announced (epoch ms). */
  atMs: number;
  /** Its author's name ('' when the clan doesn't know them). */
  author: string;
  text: string;
  /** Failed posts so far, and when the last one was tried (epoch ms). */
  attempts: number;
  triedAt: number | null;
}

/**
 * The clan's announcements made since `sinceS` (unix s) that are not on
 * Discord yet and have failed fewer than `maxAttempts` times, oldest first.
 */
export function listAnnouncementsToRepost(clanId: number, sinceS: number, maxAttempts: number, limit: number): AnnouncementToRepost[] {
  const rows = getDb().prepare(
    `SELECT entry_id, announced_at, author_player_id, text, discord_attempts, discord_tried_at FROM clan_announcements
     WHERE clan_id = ? AND announced_at >= ? AND discord_posted_at IS NULL AND discord_attempts < ?
     ORDER BY announced_at, entry_id LIMIT ?`,
  ).all(clanId, sinceS, maxAttempts, limit) as Array<{
    entry_id: string; announced_at: number; author_player_id: number | null; text: string; discord_attempts: number; discord_tried_at: number | null;
  }>;
  const names = gamePlayerNames(clanId, [...new Set(rows.map((r) => r.author_player_id).filter((p): p is number => p !== null))]);
  return rows.filter((r) => r.text.trim()).map((r) => ({
    entryId: r.entry_id,
    atMs: r.announced_at * 1000,
    author: r.author_player_id !== null ? names.get(r.author_player_id)?.name ?? '' : '',
    text: r.text,
    attempts: r.discord_attempts,
    triedAt: r.discord_tried_at,
  }));
}

/** Discord took it: never posted again. */
export function markAnnouncementPosted(clanId: number, entryId: string, nowIso: string): void {
  getDb().prepare('UPDATE clan_announcements SET discord_posted_at = ? WHERE clan_id = ? AND entry_id = ?').run(nowIso, clanId, entryId);
}

/** One more failed post; returns the failures so far. */
export function markAnnouncementPostFailed(clanId: number, entryId: string, nowMs: number): number {
  const r = getDb().prepare(
    `UPDATE clan_announcements SET discord_attempts = discord_attempts + 1, discord_tried_at = ?
     WHERE clan_id = ? AND entry_id = ? RETURNING discord_attempts`,
  ).get(nowMs, clanId, entryId) as { discord_attempts: number } | undefined;
  return r?.discord_attempts ?? 0;
}

/** Start the tries over for every announcement not on Discord yet (the settings were saved). Returns how many. */
export function retryAnnouncementPosts(clanId: number): number {
  return getDb().prepare(
    `UPDATE clan_announcements SET discord_attempts = 0, discord_tried_at = NULL
     WHERE clan_id = ? AND discord_posted_at IS NULL AND discord_attempts > 0`,
  ).run(clanId).changes;
}

// ── How far the scanner account's journal was read ─────────────────────────

/**
 * A sweep reads the journal from the newest entry back to `stopCursor` (the
 * newest entry the last full sweep saw; none = back as far as the reader
 * goes). A sweep longer than one run resumes after `resumeCursor`, and
 * `sweepTop` keeps its newest entry until it ends. Cursors are the journal's
 * own numbers, kept as text and handed back as they came.
 */
export interface JournalReadState {
  playerId: number | null;
  stopCursor: string | null;
  resumeCursor: string | null;
  sweepTop: string | null;
  sweptAt: string | null;
  /** Epoch ms of the last read. */
  checkedAt: number | null;
}

export function getJournalRead(clanId: number): JournalReadState {
  const r = getDb().prepare(
    'SELECT player_id, stop_cursor, resume_cursor, sweep_top, swept_at, checked_at FROM clan_journal_reads WHERE clan_id = ?',
  ).get(clanId) as { player_id: number | null; stop_cursor: string | null; resume_cursor: string | null; sweep_top: string | null; swept_at: string | null; checked_at: number | null } | undefined;
  return {
    playerId: r?.player_id ?? null, stopCursor: r?.stop_cursor ?? null, resumeCursor: r?.resume_cursor ?? null,
    sweepTop: r?.sweep_top ?? null, sweptAt: r?.swept_at ?? null, checkedAt: r?.checked_at ?? null,
  };
}

export function setJournalRead(clanId: number, s: JournalReadState): void {
  getDb().prepare(
    `INSERT INTO clan_journal_reads (clan_id, player_id, stop_cursor, resume_cursor, sweep_top, swept_at, checked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (clan_id) DO UPDATE SET player_id = excluded.player_id, stop_cursor = excluded.stop_cursor,
       resume_cursor = excluded.resume_cursor, sweep_top = excluded.sweep_top, swept_at = excluded.swept_at, checked_at = excluded.checked_at`,
  ).run(clanId, s.playerId, s.stopCursor, s.resumeCursor, s.sweepTop, s.sweptAt, s.checkedAt);
}

"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.saveAnnouncement = saveAnnouncement;
exports.isClanPlayer = isClanPlayer;
exports.listAnnouncements = listAnnouncements;
exports.getAnnouncementText = getAnnouncementText;
exports.listAnnouncementsToRepost = listAnnouncementsToRepost;
exports.markAnnouncementPosted = markAnnouncementPosted;
exports.markAnnouncementPostFailed = markAnnouncementPostFailed;
exports.retryAnnouncementPosts = retryAnnouncementPosts;
exports.getJournalRead = getJournalRead;
exports.setJournalRead = setJournalRead;
/**
 * Clan announcements from the game's journal (v147, docs/battle-reports.md →
 * Clan announcements). The game puts every announcement in each member's
 * journal; scheduler/clan-announcements.ts reads the scanner account's and
 * keeps them here. Chat links are not read for them any more (Nov 29 2026):
 * only what the journal holds is the clan's.
 */
const zlib_1 = __importDefault(require("zlib"));
const database_js_1 = require("../database.js");
const game_player_names_js_1 = require("../game-player-names.js");
const announcement_headline_js_1 = require("../announcement-headline.js");
/** Keep one announcement for the clan. Returns whether it was new. */
function saveAnnouncement(clanId, a) {
    return (0, database_js_1.getDb)().prepare(`INSERT INTO clan_announcements (clan_id, entry_id, announced_at, author_player_id, text, raw, read_at)
     VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (clan_id, entry_id) DO NOTHING`).run(clanId, a.entryId, a.at, a.authorPlayerId, a.text, a.raw ? zlib_1.default.gzipSync(a.raw) : null, a.now ?? new Date().toISOString()).changes > 0;
}
/**
 * Whether a game player is or was in the clan: on its roster now or any time
 * the site saw it (members keeps those who left). An announcement whose
 * author is not came from another clan the account was in before.
 */
function isClanPlayer(clanId, playerId) {
    return !!(0, database_js_1.getDb)().prepare(`SELECT 1 FROM members WHERE clan_id = ? AND game_player_id = ?
     UNION ALL SELECT 1 FROM game_players WHERE clan_id = ? AND player_id = ? LIMIT 1`).get(clanId, playerId, clanId, playerId);
}
/**
 * The clan's announcements, newest first, each with its one-line headline
 * (announcement-headline.ts). `sinceIso` keeps only those announced since then.
 */
function listAnnouncements(clanId, limit = 50, sinceIso = null) {
    const sinceS = sinceIso ? Math.floor(Date.parse(sinceIso) / 1000) : null;
    const rows = (0, database_js_1.getDb)().prepare(`SELECT entry_id, announced_at, author_player_id, text FROM clan_announcements
     WHERE clan_id = ? AND (? IS NULL OR announced_at >= ?)
     ORDER BY announced_at DESC LIMIT ?`).all(clanId, sinceS, sinceS, limit);
    const names = (0, game_player_names_js_1.gamePlayerNames)(clanId, [...new Set(rows.map((r) => r.author_player_id).filter((p) => p !== null))]);
    return rows.filter((r) => r.text.trim()).map((r) => ({
        entryId: r.entry_id,
        at: new Date(r.announced_at * 1000).toISOString(),
        author: r.author_player_id !== null ? names.get(r.author_player_id)?.name ?? '' : '',
        headline: (0, announcement_headline_js_1.announcementHeadline)(r.text),
        text: r.text,
    }));
}
/** One of the clan's announcements' text (the Translate button), or null. */
function getAnnouncementText(clanId, entryId) {
    const r = (0, database_js_1.getDb)().prepare('SELECT text FROM clan_announcements WHERE clan_id = ? AND entry_id = ?').get(clanId, entryId);
    return r?.text ?? null;
}
/**
 * The clan's announcements made since `sinceS` (unix s) that are not on
 * Discord yet and have failed fewer than `maxAttempts` times, oldest first.
 */
function listAnnouncementsToRepost(clanId, sinceS, maxAttempts, limit) {
    const rows = (0, database_js_1.getDb)().prepare(`SELECT entry_id, announced_at, author_player_id, text, discord_attempts, discord_tried_at FROM clan_announcements
     WHERE clan_id = ? AND announced_at >= ? AND discord_posted_at IS NULL AND discord_attempts < ?
     ORDER BY announced_at, entry_id LIMIT ?`).all(clanId, sinceS, maxAttempts, limit);
    const names = (0, game_player_names_js_1.gamePlayerNames)(clanId, [...new Set(rows.map((r) => r.author_player_id).filter((p) => p !== null))]);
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
function markAnnouncementPosted(clanId, entryId, nowIso) {
    (0, database_js_1.getDb)().prepare('UPDATE clan_announcements SET discord_posted_at = ? WHERE clan_id = ? AND entry_id = ?').run(nowIso, clanId, entryId);
}
/** One more failed post; returns the failures so far. */
function markAnnouncementPostFailed(clanId, entryId, nowMs) {
    const r = (0, database_js_1.getDb)().prepare(`UPDATE clan_announcements SET discord_attempts = discord_attempts + 1, discord_tried_at = ?
     WHERE clan_id = ? AND entry_id = ? RETURNING discord_attempts`).get(nowMs, clanId, entryId);
    return r?.discord_attempts ?? 0;
}
/** Start the tries over for every announcement not on Discord yet (the settings were saved). Returns how many. */
function retryAnnouncementPosts(clanId) {
    return (0, database_js_1.getDb)().prepare(`UPDATE clan_announcements SET discord_attempts = 0, discord_tried_at = NULL
     WHERE clan_id = ? AND discord_posted_at IS NULL AND discord_attempts > 0`).run(clanId).changes;
}
function getJournalRead(clanId) {
    const r = (0, database_js_1.getDb)().prepare('SELECT player_id, stop_cursor, resume_cursor, sweep_top, swept_at, checked_at FROM clan_journal_reads WHERE clan_id = ?').get(clanId);
    return {
        playerId: r?.player_id ?? null, stopCursor: r?.stop_cursor ?? null, resumeCursor: r?.resume_cursor ?? null,
        sweepTop: r?.sweep_top ?? null, sweptAt: r?.swept_at ?? null, checkedAt: r?.checked_at ?? null,
    };
}
function setJournalRead(clanId, s) {
    (0, database_js_1.getDb)().prepare(`INSERT INTO clan_journal_reads (clan_id, player_id, stop_cursor, resume_cursor, sweep_top, swept_at, checked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (clan_id) DO UPDATE SET player_id = excluded.player_id, stop_cursor = excluded.stop_cursor,
       resume_cursor = excluded.resume_cursor, sweep_top = excluded.sweep_top, swept_at = excluded.swept_at, checked_at = excluded.checked_at`).run(clanId, s.playerId, s.stopCursor, s.resumeCursor, s.sweepTop, s.sweptAt, s.checkedAt);
}
//# sourceMappingURL=clan-announcement-repo.js.map
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.BATCH = exports.MAX_ATTEMPTS = void 0;
exports.retryDelayMs = retryDelayMs;
exports.announcementPostWarningKey = announcementPostWarningKey;
exports.announcementPlainText = announcementPlainText;
exports.announcementEmbed = announcementEmbed;
exports.resetAnnouncementPostsForTests = resetAnnouncementPostsForTests;
exports.repostAnnouncements = repostAnnouncements;
/**
 * Clan announcements re-posted to Discord (v154, docs/battle-reports.md →
 * Re-posted to Discord). The site already keeps every announcement the game
 * puts in the scanner account's journal (scheduler/clan-announcements.ts);
 * with the clan's switch on, each one made since the switch went on is posted
 * once to the clan's announcements channel (else its Discord channel), oldest
 * first, as the leaders wrote it.
 *
 *  - Run by the between-scans chat poll right after the journal read (every
 *    minute), and when the bot connects or its settings are saved.
 *  - Recorded only once Discord took it. A failed post is tried again, backing
 *    off 5 → 80 min, up to MAX_ATTEMPTS times; the clan's later announcements
 *    wait behind it so the channel stays in order. Saving the Discord settings
 *    starts the tries over.
 *  - Game markup (a coordinates link) becomes its text, Discord's markdown is
 *    escaped so the text reads as it does in the game, and nobody is pinged.
 *
 * Never throws.
 */
const discord_js_1 = require("discord.js");
const clan_announcement_repo_js_1 = require("../data/repositories/clan-announcement-repo.js");
const clan_repo_js_1 = require("../data/repositories/clan-repo.js");
const log_buffer_js_1 = require("../utils/log-buffer.js");
const logger_js_1 = require("../utils/logger.js");
const log = (0, logger_js_1.childLogger)('discord');
/** Failed posts before an announcement is given up on (5 + 10 + 20 + 40 + 80 min of waits). */
exports.MAX_ATTEMPTS = 6;
/** Announcements a run posts at most (the rest follow a minute later). */
exports.BATCH = 5;
const RETRY_BASE_MS = 5 * 60_000;
/** Discord's limit on an embed's description. */
const DESCRIPTION_MAX = 4096;
/** The site's accent gold (--accent-gold). */
const ANNOUNCEMENT_COLOR = 0xf0c040;
/** How long after its `attempts`-th failed post an announcement is tried again. */
function retryDelayMs(attempts) {
    return RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1);
}
/** The System page entry a clan's failed re-posts are logged under; a post that goes out clears it. */
function announcementPostWarningKey(clanId) {
    return `discord-announcements:clan:${clanId}`;
}
const TAG = /<\/?(?:a|u|b|i|s|strong|em|font|color|size|span|p)\b[^>]*>/gi;
const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
/**
 * The announcement as plain text: the game's markup (`<a href="event:K:1071
 * X:887 Y:747"><u>Player's City … (K:1071 X:887 Y:747)</u></a>`, the one kind
 * seen by Dec 11 2026) reduced to the words it shows, runs of blank lines
 * folded.
 */
function announcementPlainText(text) {
    return String(text ?? '')
        .replace(/\r\n?/g, '\n')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(TAG, '')
        .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, (_, e) => ENTITY[e])
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}
/** The Discord embed for one announcement. `test` marks the settings page's test post. */
function announcementEmbed(a, clanName, opts = {}) {
    let body = (0, discord_js_1.escapeMarkdown)(announcementPlainText(a.text) || a.text.trim());
    if (body.length > DESCRIPTION_MAX)
        body = `${body.slice(0, DESCRIPTION_MAX - 1)}…`;
    const embed = new discord_js_1.EmbedBuilder()
        .setTitle('📣 Clan announcement')
        .setDescription(body)
        .setColor(ANNOUNCEMENT_COLOR)
        .setFooter({ text: opts.test ? `${clanName} · test post` : clanName })
        .setTimestamp(new Date(a.atMs));
    if (a.author)
        embed.setAuthor({ name: a.author });
    return embed;
}
const running = new Set();
/** Test seam. */
function resetAnnouncementPostsForTests() {
    running.clear();
}
const shorten = (err, max = 200) => {
    const msg = String(err instanceof Error ? err.message : err);
    return msg.length > max ? `${msg.slice(0, max - 1)}…` : msg;
};
/**
 * Post the clan's announcements made since `sinceS` (unix s) that are not on
 * Discord yet, oldest first. Stops at the first one still waiting out a
 * failure, or failing now. Never throws.
 */
async function repostAnnouncements(clanId, sinceS, deps) {
    if (running.has(clanId))
        return { posted: 0, error: null };
    running.add(clanId);
    const now = deps.now ?? Date.now;
    let posted = 0;
    try {
        for (const a of (0, clan_announcement_repo_js_1.listAnnouncementsToRepost)(clanId, sinceS, exports.MAX_ATTEMPTS, exports.BATCH)) {
            if (a.attempts > 0 && a.triedAt !== null && now() - a.triedAt < retryDelayMs(a.attempts))
                break;
            try {
                await deps.send(a);
            }
            catch (err) {
                const error = shorten(err);
                const attempts = (0, clan_announcement_repo_js_1.markAnnouncementPostFailed)(clanId, a.entryId, now());
                const gaveUp = attempts >= exports.MAX_ATTEMPTS;
                const status = gaveUp ? `${error} (gave up after ${attempts} tries)` : error;
                (0, clan_repo_js_1.setClanAnnouncementPostStatus)(clanId, { at: new Date(now()).toISOString(), error: status });
                log.warn({ resolveKey: announcementPostWarningKey(clanId) }, `Clan #${clanId}: announcement ${a.entryId} not posted to Discord (try ${attempts} of ${exports.MAX_ATTEMPTS}${gaveUp ? ', giving up' : ''}): ${error}`);
                return { posted, error: status };
            }
            (0, clan_announcement_repo_js_1.markAnnouncementPosted)(clanId, a.entryId, new Date(now()).toISOString());
            (0, clan_repo_js_1.setClanAnnouncementPostStatus)(clanId, { at: new Date(now()).toISOString(), error: '' });
            posted++;
        }
        if (posted) {
            (0, log_buffer_js_1.resolveEntries)(announcementPostWarningKey(clanId));
            log.info(`Clan #${clanId}: ${posted} announcement${posted === 1 ? '' : 's'} posted to Discord`);
        }
        return { posted, error: null };
    }
    catch (err) {
        // The store itself failed: the next run picks up where this one stood.
        log.warn({ noAlert: true }, `Clan #${clanId}: announcements not posted to Discord this time: ${String(err)}`);
        return { posted, error: null };
    }
    finally {
        running.delete(clanId);
    }
}
//# sourceMappingURL=announcement-posts.js.map
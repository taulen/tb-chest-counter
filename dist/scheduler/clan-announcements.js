"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.JOURNAL_BACKFILL_DAYS = exports.PAGE_SIZE = exports.PAGES_PER_RUN = exports.CHECK_EVERY_MS = void 0;
exports.resetAnnouncementReaderForTests = resetAnnouncementReaderForTests;
exports.readJournalAnnouncements = readJournalAnnouncements;
/**
 * Clan announcements from the game's journal (docs/battle-reports.md → Clan
 * announcements). The game puts every announcement in each member's journal,
 * so the scanner account's own journal (journal.ts fetchJournalPage) holds all
 * of them — none has to be linked in chat. Runs with the between-scans chat
 * poll (chat-capture.ts) on the journal token of the clan's last scan login:
 *
 *   - A sweep pages the journal from the newest entry back to the newest one
 *     the last full sweep saw — one page when nothing came. The first sweep
 *     goes back JOURNAL_BACKFILL_DAYS.
 *   - A sweep is at most PAGES_PER_RUN pages a run; a longer one (the first)
 *     resumes on the next poll, a minute later. Otherwise the journal is read
 *     every CHECK_EVERY_MS.
 *   - Only `clan_announcement` entries are kept, and only when their author is
 *     or was a player of the clan: an account that changed clans still holds
 *     its old clan's announcements.
 *   - Another account's journal (the clan's login changed) starts over.
 *   - A tournament's result entry (`global_tournament_user_result`) goes to
 *     event-results.ts, which reads it when its run's Clan members tab had no
 *     points (the epic events) — on this session, in the same pass.
 *
 * Read-only in the game; never throws.
 */
const journal_js_1 = require("../game-protocol/journal.js");
const journal_token_js_1 = require("../game-protocol/journal-token.js");
const battle_report_js_1 = require("../game-protocol/battle-report.js");
const tournament_results_js_1 = require("../game-protocol/tournament-results.js");
const event_results_js_1 = require("./event-results.js");
const clan_announcement_repo_js_1 = require("../data/repositories/clan-announcement-repo.js");
const logger_js_1 = require("../utils/logger.js");
const log_throttle_js_1 = require("../utils/log-throttle.js");
const log = (0, logger_js_1.childLogger)('announcements');
const warner = (0, log_throttle_js_1.createCoalescedWarner)((m) => log.warn({ noAlert: true }, m), 60 * 60_000);
/** How often the journal is read once it is caught up. */
exports.CHECK_EVERY_MS = 5 * 60_000;
/** Pages a run: a first sweep of a busy journal takes a few minutes, a minute apart. */
exports.PAGES_PER_RUN = 10;
/** Entries a page (the client's own first page asks for 21). */
exports.PAGE_SIZE = 21;
/** How far back a first sweep reads. */
exports.JOURNAL_BACKFILL_DAYS = 90;
const running = new Set();
/** Clans whose service refused the ALL tab: read on the client's default tab instead. */
const defaultTabOnly = new Set();
/** Test seam: forget which clans fell back to the default tab. */
function resetAnnouncementReaderForTests() {
    defaultTabOnly.clear();
    running.clear();
}
/** A cursor as kept (decimal digits). */
const keep = (c) => String(c).replace(/n$/, '');
/** A kept cursor as the journal wants it back: a number, or the codec's exact "<n>n" past 2^53. */
const wire = (c) => (Number.isSafeInteger(Number(c)) ? Number(c) : `${c}n`);
const atOrBefore = (c, stop) => BigInt(c) <= BigInt(stop);
/** Read the clan's new announcements from the scanner account's journal. Never throws. */
async function readJournalAnnouncements(clanId, token, opts = {}) {
    const now = opts.now ?? Date.now();
    if (!token)
        return { note: '', tokenBad: false };
    const exp = (0, journal_token_js_1.journalTokenExpiry)(token);
    if (exp !== null && exp * 1000 < now + 60_000)
        return { note: '', tokenBad: true };
    if (running.has(clanId))
        return { note: '', tokenBad: false };
    const tokenPlayer = Number((0, journal_token_js_1.journalTokenPayload)(token)?.name);
    const playerId = Number.isSafeInteger(tokenPlayer) && tokenPlayer > 0 ? tokenPlayer : null;
    let state = (0, clan_announcement_repo_js_1.getJournalRead)(clanId);
    if (playerId !== null && state.playerId !== null && state.playerId !== playerId) {
        // Another account's journal: its own entries, from the top.
        state = { playerId, stopCursor: null, resumeCursor: null, sweepTop: null, sweptAt: null, checkedAt: null };
    }
    const midSweep = state.resumeCursor !== null;
    if (!midSweep && state.checkedAt !== null && now - state.checkedAt < exports.CHECK_EVERY_MS)
        return { note: '', tokenBad: false };
    running.add(clanId);
    let session = null;
    try {
        try {
            session = await (opts.open ?? journal_js_1.JournalSession.open)(token);
        }
        catch (err) {
            const msg = String(err);
            warner.warn(`open:${clanId}`, `Clan #${clanId}: could not reach the game's journal for announcements: ${msg}`);
            return { note: '', tokenBad: /HTTP 40[13]/.test(msg) };
        }
        const oldest = Math.floor(now / 1000) - exports.JOURNAL_BACKFILL_DAYS * 86_400;
        let cursor = state.resumeCursor;
        let top = midSweep ? state.sweepTop : null;
        let done = false;
        let added = 0;
        let otherClan = 0;
        let results = 0;
        let resultsFailed = 0;
        for (let page = 0; page < exports.PAGES_PER_RUN && !done; page++) {
            const tab = defaultTabOnly.has(clanId) ? journal_js_1.JOURNAL_CATEGORY.allButFavorite : journal_js_1.JOURNAL_CATEGORY.all;
            let r = await (0, journal_js_1.fetchJournalPage)(session, tab, cursor === null ? null : wire(cursor), exports.PAGE_SIZE);
            if (!r.ok && tab === journal_js_1.JOURNAL_CATEGORY.all) {
                // ALL is the service's own tab (its unread counts list it) but the
                // client was only recorded paging ALL_BUT_FAVORITE: fall back once.
                defaultTabOnly.add(clanId);
                r = await (0, journal_js_1.fetchJournalPage)(session, journal_js_1.JOURNAL_CATEGORY.allButFavorite, cursor === null ? null : wire(cursor), exports.PAGE_SIZE);
            }
            if (!r.ok) {
                warner.warn(`page:${clanId}`, `Clan #${clanId}: the game's journal refused a page of announcements (status ${r.status}${r.error ? `: ${r.error}` : ''})`);
                break; // the sweep resumes where it stood on the next run
            }
            if (!r.entries.length) {
                done = true;
                break;
            }
            let last = null;
            for (const e of r.entries) {
                const c = keep(e.cursor);
                if (top === null)
                    top = c;
                if (state.stopCursor !== null && atOrBefore(c, state.stopCursor)) {
                    done = true;
                    break;
                }
                if (e.at < oldest) {
                    done = true;
                    break;
                }
                last = e;
                if (e.type === tournament_results_js_1.USER_RESULT_ENTRY) {
                    // A tournament's result (event-results.ts): read when its run needs it.
                    const outcome = await (0, event_results_js_1.readEventResult)(clanId, session, e, now);
                    if (outcome === 'saved')
                        results++;
                    else if (outcome === 'failed')
                        resultsFailed++;
                    continue;
                }
                if (e.type !== 'clan_announcement' || !e.payload)
                    continue;
                const a = (0, battle_report_js_1.parseAnnouncement)(e.payload);
                if (!a || !a.text.trim())
                    continue;
                if (a.authorPlayerId === null || !(0, clan_announcement_repo_js_1.isClanPlayer)(clanId, a.authorPlayerId)) {
                    otherClan++;
                    continue;
                }
                if ((0, clan_announcement_repo_js_1.saveAnnouncement)(clanId, { entryId: e.entryId, at: e.at, authorPlayerId: a.authorPlayerId, text: a.text, raw: e.payload }))
                    added++;
            }
            if (!done && last)
                cursor = keep(last.cursor);
        }
        const finished = done
            ? { playerId: playerId ?? state.playerId, stopCursor: top ?? state.stopCursor, resumeCursor: null, sweepTop: null, sweptAt: new Date(now).toISOString(), checkedAt: now }
            : { ...state, playerId: playerId ?? state.playerId, resumeCursor: cursor, sweepTop: top, checkedAt: now };
        (0, clan_announcement_repo_js_1.setJournalRead)(clanId, finished);
        const parts = [added ? `${added} new` : '', otherClan ? `${otherClan} from another clan skipped` : ''].filter(Boolean);
        const resultParts = [results ? `${results} read` : '', resultsFailed ? `${resultsFailed} unreadable` : ''].filter(Boolean);
        const notes = [
            parts.length ? `announcements: ${parts.join(', ')}` : '',
            resultParts.length ? `tournament results: ${resultParts.join(', ')}` : '',
        ].filter(Boolean);
        return { note: notes.join('; '), tokenBad: false };
    }
    catch (err) {
        // The connection went: the sweep resumes where it last stood.
        warner.warn(`read:${clanId}`, `Clan #${clanId}: reading announcements from the game's journal failed: ${String(err)}`);
        return { note: '', tokenBad: false };
    }
    finally {
        session?.close();
        running.delete(clanId);
    }
}
//# sourceMappingURL=clan-announcements.js.map
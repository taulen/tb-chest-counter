"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RESULT_LOOKBACK_DAYS = exports.RESULT_LOOKBACK_EVERY_MS = exports.JOURNAL_BACKFILL_DAYS = exports.PAGE_SIZE = exports.PAGES_PER_RUN = exports.CHECK_EVERY_MS = void 0;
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
 *   - An epic run that ended in the last RESULT_LOOKBACK_DAYS with no result
 *     yet sends a sweep, every RESULT_LOOKBACK_EVERY_MS, back past where the
 *     last one stopped to that run's end: a read that failed is tried again,
 *     where the stop cursor alone had passed it for good (CWB's Hellforge and
 *     Doomsday of Dec 19–20 2026 were never read). Entries seen before are
 *     only looked at for results.
 *
 * Read-only in the game; never throws.
 */
const journal_js_1 = require("../game-protocol/journal.js");
const journal_token_js_1 = require("../game-protocol/journal-token.js");
const battle_report_js_1 = require("../game-protocol/battle-report.js");
const tournament_results_js_1 = require("../game-protocol/tournament-results.js");
const event_result_repo_js_1 = require("../data/repositories/event-result-repo.js");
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
/** How often a sweep pages back for an epic run's result still missing. */
exports.RESULT_LOOKBACK_EVERY_MS = 30 * 60_000;
/** How long after its run ended a missing result is looked for. */
exports.RESULT_LOOKBACK_DAYS = 3;
/** How long after a run's end its result counts as missing (the entry comes within a minute or two). */
const RESULT_GRACE_S = 5 * 60;
const running = new Set();
/** Clans whose service refused the ALL tab: read on the client's default tab instead. */
const defaultTabOnly = new Set();
/** When each clan's sweep last paged back for a missing result. */
const lastLookback = new Map();
/** A sweep paging back that resumes on the next run: how far back it goes (unix s). */
const lookbackFloor = new Map();
/** Test seam: forget which clans fell back to the default tab, and every look back. */
function resetAnnouncementReaderForTests() {
    defaultTabOnly.clear();
    running.clear();
    lastLookback.clear();
    lookbackFloor.clear();
}
/** A result entry's run for the sweep's note: "1007/11". */
function resultLabel(e) {
    const head = e.payload ? (0, tournament_results_js_1.parseResultEntry)(e.payload) : null;
    return head ? `${head.eventType}/${head.run}` : e.entryId;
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
    // An epic run's result still missing: this sweep goes back past the stop
    // cursor to the run's end (a first sweep goes back further anyway).
    let floorAt = midSweep ? lookbackFloor.get(clanId) ?? null : null;
    if (!midSweep && state.stopCursor !== null && now - (lastLookback.get(clanId) ?? -Infinity) >= exports.RESULT_LOOKBACK_EVERY_MS) {
        const nowS = Math.floor(now / 1000);
        floorAt = (0, event_result_repo_js_1.earliestAwaitedResultAt)(clanId, tournament_results_js_1.EPIC_EVENT_TYPE, nowS - exports.RESULT_LOOKBACK_DAYS * 86_400, nowS - RESULT_GRACE_S);
        if (floorAt !== null)
            lastLookback.set(clanId, now);
    }
    if (floorAt !== null)
        lookbackFloor.set(clanId, floorAt);
    else
        lookbackFloor.delete(clanId);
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
        const unreadable = [];
        const unknownRuns = [];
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
                const seen = state.stopCursor !== null && atOrBefore(c, state.stopCursor);
                if (seen && (floorAt === null || e.at < floorAt)) {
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
                        unreadable.push(resultLabel(e));
                    else if (outcome === 'unknown-run' && !seen)
                        unknownRuns.push(resultLabel(e));
                    continue;
                }
                if (seen)
                    continue; // paging back for a result: the rest was read before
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
        if (done)
            lookbackFloor.delete(clanId);
        const parts = [added ? `${added} new` : '', otherClan ? `${otherClan} from another clan skipped` : ''].filter(Boolean);
        const resultParts = [
            results ? `${results} read` : '',
            unreadable.length ? `${unreadable.length} unreadable (${unreadable.join(', ')})` : '',
            unknownRuns.length ? `${unknownRuns.length} of runs the scans never saw (${unknownRuns.join(', ')})` : '',
        ].filter(Boolean);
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
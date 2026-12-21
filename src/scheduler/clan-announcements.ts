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
import { JOURNAL_CATEGORY, JournalSession, fetchJournalPage, type JournalEntry } from '../game-protocol/journal.js';
import { journalTokenExpiry, journalTokenPayload } from '../game-protocol/journal-token.js';
import { parseAnnouncement } from '../game-protocol/battle-report.js';
import { EPIC_EVENT_TYPE, USER_RESULT_ENTRY, parseResultEntry } from '../game-protocol/tournament-results.js';
import { earliestAwaitedResultAt } from '../data/repositories/event-result-repo.js';
import { readEventResult } from './event-results.js';
import { getJournalRead, isClanPlayer, saveAnnouncement, setJournalRead, type JournalReadState } from '../data/repositories/clan-announcement-repo.js';
import { childLogger } from '../utils/logger.js';
import { createCoalescedWarner } from '../utils/log-throttle.js';

const log = childLogger('announcements');
const warner = createCoalescedWarner((m) => log.warn({ noAlert: true }, m), 60 * 60_000);

/** How often the journal is read once it is caught up. */
export const CHECK_EVERY_MS = 5 * 60_000;
/** Pages a run: a first sweep of a busy journal takes a few minutes, a minute apart. */
export const PAGES_PER_RUN = 10;
/** Entries a page (the client's own first page asks for 21). */
export const PAGE_SIZE = 21;
/** How far back a first sweep reads. */
export const JOURNAL_BACKFILL_DAYS = 90;
/** How often a sweep pages back for an epic run's result still missing. */
export const RESULT_LOOKBACK_EVERY_MS = 30 * 60_000;
/** How long after its run ended a missing result is looked for. */
export const RESULT_LOOKBACK_DAYS = 3;
/** How long after a run's end its result counts as missing (the entry comes within a minute or two). */
const RESULT_GRACE_S = 5 * 60;

const running = new Set<number>();
/** Clans whose service refused the ALL tab: read on the client's default tab instead. */
const defaultTabOnly = new Set<number>();
/** When each clan's sweep last paged back for a missing result. */
const lastLookback = new Map<number, number>();
/** A sweep paging back that resumes on the next run: how far back it goes (unix s). */
const lookbackFloor = new Map<number, number>();

/** Test seam: forget which clans fell back to the default tab, and every look back. */
export function resetAnnouncementReaderForTests(): void {
  defaultTabOnly.clear();
  running.clear();
  lastLookback.clear();
  lookbackFloor.clear();
}

/** A result entry's run for the sweep's note: "1007/11". */
function resultLabel(e: JournalEntry): string {
  const head = e.payload ? parseResultEntry(e.payload) : null;
  return head ? `${head.eventType}/${head.run}` : e.entryId;
}

export interface AnnouncementReadOptions {
  now?: number;
  /** Tests hand in a fake connection. */
  open?: (token: string) => Promise<Pick<JournalSession, 'call' | 'close'>>;
}

export interface AnnouncementReadResult {
  note: string;
  /** The token was refused or has run out: the caller drops it until the next scan's login. */
  tokenBad: boolean;
}

/** A cursor as kept (decimal digits). */
const keep = (c: number | string): string => String(c).replace(/n$/, '');
/** A kept cursor as the journal wants it back: a number, or the codec's exact "<n>n" past 2^53. */
const wire = (c: string): number | string => (Number.isSafeInteger(Number(c)) ? Number(c) : `${c}n`);
const atOrBefore = (c: string, stop: string): boolean => BigInt(c) <= BigInt(stop);

/** Read the clan's new announcements from the scanner account's journal. Never throws. */
export async function readJournalAnnouncements(
  clanId: number, token: string | null | undefined, opts: AnnouncementReadOptions = {},
): Promise<AnnouncementReadResult> {
  const now = opts.now ?? Date.now();
  if (!token) return { note: '', tokenBad: false };
  const exp = journalTokenExpiry(token);
  if (exp !== null && exp * 1000 < now + 60_000) return { note: '', tokenBad: true };
  if (running.has(clanId)) return { note: '', tokenBad: false };

  const tokenPlayer = Number(journalTokenPayload(token)?.name);
  const playerId = Number.isSafeInteger(tokenPlayer) && tokenPlayer > 0 ? tokenPlayer : null;
  let state = getJournalRead(clanId);
  if (playerId !== null && state.playerId !== null && state.playerId !== playerId) {
    // Another account's journal: its own entries, from the top.
    state = { playerId, stopCursor: null, resumeCursor: null, sweepTop: null, sweptAt: null, checkedAt: null };
  }
  const midSweep = state.resumeCursor !== null;
  if (!midSweep && state.checkedAt !== null && now - state.checkedAt < CHECK_EVERY_MS) return { note: '', tokenBad: false };

  // An epic run's result still missing: this sweep goes back past the stop
  // cursor to the run's end (a first sweep goes back further anyway).
  let floorAt = midSweep ? lookbackFloor.get(clanId) ?? null : null;
  if (!midSweep && state.stopCursor !== null && now - (lastLookback.get(clanId) ?? -Infinity) >= RESULT_LOOKBACK_EVERY_MS) {
    const nowS = Math.floor(now / 1000);
    floorAt = earliestAwaitedResultAt(clanId, EPIC_EVENT_TYPE, nowS - RESULT_LOOKBACK_DAYS * 86_400, nowS - RESULT_GRACE_S);
    if (floorAt !== null) lastLookback.set(clanId, now);
  }
  if (floorAt !== null) lookbackFloor.set(clanId, floorAt);
  else lookbackFloor.delete(clanId);

  running.add(clanId);
  let session: Pick<JournalSession, 'call' | 'close'> | null = null;
  try {
    try {
      session = await (opts.open ?? JournalSession.open)(token);
    } catch (err) {
      const msg = String(err);
      warner.warn(`open:${clanId}`, `Clan #${clanId}: could not reach the game's journal for announcements: ${msg}`);
      return { note: '', tokenBad: /HTTP 40[13]/.test(msg) };
    }

    const oldest = Math.floor(now / 1000) - JOURNAL_BACKFILL_DAYS * 86_400;
    let cursor: string | null = state.resumeCursor;
    let top: string | null = midSweep ? state.sweepTop : null;
    let done = false;
    let added = 0;
    let otherClan = 0;
    let results = 0;
    const unreadable: string[] = [];
    const unknownRuns: string[] = [];
    for (let page = 0; page < PAGES_PER_RUN && !done; page++) {
      const tab = defaultTabOnly.has(clanId) ? JOURNAL_CATEGORY.allButFavorite : JOURNAL_CATEGORY.all;
      let r = await fetchJournalPage(session, tab, cursor === null ? null : wire(cursor), PAGE_SIZE);
      if (!r.ok && tab === JOURNAL_CATEGORY.all) {
        // ALL is the service's own tab (its unread counts list it) but the
        // client was only recorded paging ALL_BUT_FAVORITE: fall back once.
        defaultTabOnly.add(clanId);
        r = await fetchJournalPage(session, JOURNAL_CATEGORY.allButFavorite, cursor === null ? null : wire(cursor), PAGE_SIZE);
      }
      if (!r.ok) {
        warner.warn(`page:${clanId}`, `Clan #${clanId}: the game's journal refused a page of announcements (status ${r.status}${r.error ? `: ${r.error}` : ''})`);
        break; // the sweep resumes where it stood on the next run
      }
      if (!r.entries.length) { done = true; break; }
      let last: JournalEntry | null = null;
      for (const e of r.entries) {
        const c = keep(e.cursor);
        if (top === null) top = c;
        const seen = state.stopCursor !== null && atOrBefore(c, state.stopCursor);
        if (seen && (floorAt === null || e.at < floorAt)) { done = true; break; }
        if (e.at < oldest) { done = true; break; }
        last = e;
        if (e.type === USER_RESULT_ENTRY) {
          // A tournament's result (event-results.ts): read when its run needs it.
          const outcome = await readEventResult(clanId, session, e, now);
          if (outcome === 'saved') results++;
          else if (outcome === 'failed') unreadable.push(resultLabel(e));
          else if (outcome === 'unknown-run' && !seen) unknownRuns.push(resultLabel(e));
          continue;
        }
        if (seen) continue; // paging back for a result: the rest was read before
        if (e.type !== 'clan_announcement' || !e.payload) continue;
        const a = parseAnnouncement(e.payload);
        if (!a || !a.text.trim()) continue;
        if (a.authorPlayerId === null || !isClanPlayer(clanId, a.authorPlayerId)) { otherClan++; continue; }
        if (saveAnnouncement(clanId, { entryId: e.entryId, at: e.at, authorPlayerId: a.authorPlayerId, text: a.text, raw: e.payload })) added++;
      }
      if (!done && last) cursor = keep(last.cursor);
    }

    const finished: JournalReadState = done
      ? { playerId: playerId ?? state.playerId, stopCursor: top ?? state.stopCursor, resumeCursor: null, sweepTop: null, sweptAt: new Date(now).toISOString(), checkedAt: now }
      : { ...state, playerId: playerId ?? state.playerId, resumeCursor: cursor, sweepTop: top, checkedAt: now };
    setJournalRead(clanId, finished);
    if (done) lookbackFloor.delete(clanId);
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
  } catch (err) {
    // The connection went: the sweep resumes where it last stood.
    warner.warn(`read:${clanId}`, `Clan #${clanId}: reading announcements from the game's journal failed: ${String(err)}`);
    return { note: '', tokenBad: false };
  } finally {
    session?.close();
    running.delete(clanId);
  }
}

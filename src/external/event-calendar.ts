/**
 * Event calendar — per-occurrence timeframe windows, sourced from the public
 * tbclanportal iCal feed (feed.ics) or, for events the feed doesn't carry,
 * synthesised from a fixed rolling cycle (see `cycle` in the catalog).
 *
 * The Events page's fixed Weekly/Monthly selector double-counts events that run
 * more than once a week (a 1-day event that recurs every ~6 days shows twice in
 * one weekly bucket). Instead we treat ONE event run as ONE selectable window.
 * The feed is the authoritative schedule: individual dated VEVENTs (no RRULE),
 * every event running 17:00→17:00 UTC — the same game-day rollover the rest of
 * the site uses — so each occurrence drops straight into the existing
 * `[from, to]` aggregation (getEventBreakdown).
 *
 * Multi-day events are emitted as consecutive per-day VEVENTs (Olympus is five
 * "Day x/5" rows; Ancients pairs "Ancients' Treasure" day 1 with the
 * back-to-back "Rise of the Ancients" day 2). Grouping same-event VEVENTs that
 * touch in time (prev.DTEND == next.DTSTART) fuses each run into a single
 * occurrence, which handles multi-part events and the Ancients merge uniformly.
 *
 * That grouping alone trusts the feed to emit every day of a run, and it does
 * not: the 2026-09-03 Dark Omens carried only its "(Day 1/2)" row, so the
 * occurrence covered one game day of a two-day event and every chest earned on
 * day 2 fell outside the window — a short total that reads exactly like a quiet
 * event. So when a SUMMARY declares "(Day i/n)" we expand that VEVENT to the
 * whole run it belongs to before grouping (start back i-1 days, end n days
 * after that), and fusion collapses the overlaps. One surviving row of a run is
 * then enough to describe it, whichever day the feed kept. Days are always
 * 17:00→17:00 UTC, so the arithmetic is exact.
 *
 * The catalog (src/config/event-catalog.ts) declares which SUMMARY name(s) map
 * to each event via `calendarNames`. An event can instead declare a `cycle`
 * (Triumphal: a rolling 30 days that restarts at the reset the instant it
 * ends) — those windows are computed arithmetically from the cycle anchor, with
 * no feed involved, and are unbounded backwards, so the list is floored at the
 * cycle holding the clan's oldest chest for that event. An event can also be
 * timed by the game itself (`gameEventCode`: Gifts of the Forest, whose weekly
 * runs touch, so the feed's rows would fuse into one season-long run) — its
 * windows are the clan's own stored runs of it (game_event_runs). An event
 * with none of these (Citadels, which is 24/7 ongoing) has no occurrences and
 * keeps the page's fixed Weekly/Monthly selector.
 *
 * The feed is not the last word on a run's dates. It forgets runs after about
 * a month (so seen runs are archived), and it lags the game when the game moves
 * its rotation (so a superadmin can correct a run) — see `backfilledGroups` and
 * `applyCorrections`.
 *
 * Scan-time caveat: captured_at is the scan/claim time, not the in-game earn
 * time, so an occurrence's upper bound is extended to the first completed scan
 * after its reset (see getFirstCompletedAtOrAfter) to catch chests claimed just
 * after the event ended.
 *
 * Two feeds, one per REALM. A clan marked as playing a Seasonal Kingdom reads
 * tbclanportal's SK calendar (`feed.ics?realm=season`, the "Seasonal Kingdoms"
 * toggle on its calendar page) — same format, same 17:00 UTC days, but its own
 * rotation: in SK 2026 Ancients, Ragnarök and Pursuit of Experience each came
 * every 5 days, and Olympus and Dark Omens weren't listed at all. Each realm is
 * fetched, cached and archived on its own, and checked against its own Tinman
 * week cadence; superadmin corrections are the normal kingdom's only.
 * docs/seasonal-kingdoms.md.
 */

import { childLogger } from '../utils/logger.js';
import { resolveEntries } from '../utils/log-buffer.js';
import { gameDateFor, isTinmanDay, SK_TINMAN_ANCHOR } from '../utils/game-day.js';
import { loadConfig } from '../config/index.js';
import { EVENT_CATALOG, getEventDef, isRollingEvent } from '../config/event-catalog.js';
import { getFirstCompletedAtOrAfter } from '../data/repositories/session-repo.js';
import { getEventDataStart } from '../data/repositories/event-repo.js';
import { clanCalendarRealm, listClans, type CalendarRealm } from '../data/repositories/clan-repo.js';
import { listRunSpansByCode, listRunsByCode } from '../data/repositories/game-event-repo.js';
import { latestRawSnapshot } from '../data/repositories/game-protocol-repo.js';
import { parseEventList } from '../game-protocol/messages.js';
import type { Frame } from '../game-protocol/codec.js';
import { cached } from '../utils/ttl-cache.js';
import {
  listArchivedRuns,
  listCorrections,
  setCorrection,
  syncArchivedRuns,
  type CalendarRun,
} from '../data/repositories/event-schedule-repo.js';

const log = childLogger('event-calendar');

const FEED_URLS: Record<CalendarRealm, string> = {
  default: process.env.EVENT_CALENDAR_ICS_URL || 'https://tbclanportal.com/calendar/feed.ics',
  season:
    process.env.EVENT_CALENDAR_SK_ICS_URL || 'https://tbclanportal.com/calendar/feed.ics?realm=season',
};

/** The feed a clan's events follow; the normal kingdom's when no clan is given. */
function realmFor(clanId?: number): CalendarRealm {
  return clanId == null ? 'default' : clanCalendarRealm(clanId);
}
const USER_AGENT = 'tb-chest-counter/1.0 (+self-hosted personal use)';
// The schedule changes at most once a day (17:00 UTC reset). A few hours keeps
// the feed fresh without hammering it — the parsed result is reused across
// every clan and every Events page hit in between.
const TTL_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15_000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface EventOccurrence {
  /** ISO UTC, inclusive start (first VEVENT DTSTART = the event's opening reset). */
  from: string;
  /**
   * ISO UTC upper bound for the aggregation. Normally the event's closing reset
   * (last VEVENT DTEND), but extended to the first completed scan after that
   * reset so trailing chests (claimed post-reset) are counted.
   */
  to: string;
  /**
   * ISO UTC of the event's closing reset (last VEVENT DTEND) — `to` without the
   * scan-tail extension. Chest aggregation wants the extended bound; anything
   * *describing* the occurrence (its label, the game-days it covers) wants this
   * one, or a run reads as a day longer than it was.
   */
  resetAt: string;
  /** Compact human label over the event's game-days, e.g. "Jul 2–6" or "Jul 19". */
  label: string;
  /** True when the event is currently in progress (now is before its reset). */
  isCurrent: boolean;
  /**
   * True when the window was reconstructed from the event's cadence because it
   * predates the feed's rolling history (see `backfilledGroups`), rather than
   * read from a VEVENT. The dates are then a projection, not a record.
   */
  estimated: boolean;
}

interface VEvent {
  key: string; // catalog event key this VEVENT resolves to
  start: number; // epoch ms (DTSTART)
  end: number; // epoch ms (DTEND)
}

// Strip diacritics + the leading emoji/symbols so feed names compare cleanly:
// "🏛️ Trials of Olympus - Chimera (Day 1/5)" → "trials of olympus - chimera …".
function norm(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/^[^\p{L}]+/u, '')
    .trim()
    .toLowerCase();
}

// Catalog keys that declare calendar names, with those names pre-normalised.
const NAME_INDEX = EVENT_CATALOG.filter(
  (e) => Array.isArray(e.calendarNames) && e.calendarNames.length,
).map((e) => ({ key: e.key, names: (e.calendarNames as string[]).map(norm) }));

// Resolve a VEVENT SUMMARY to a catalog key by prefix match (so per-day and
// per-variant suffixes don't matter), or null when it's an event we don't track.
function keyForSummary(summary: string): string | null {
  const s = norm(summary);
  for (const { key, names } of NAME_INDEX) {
    if (names.some((n) => n.length > 0 && s.startsWith(n))) return key;
  }
  return null;
}

// Trailing "(Day i/n)" on a SUMMARY. The feed writes it on every day of a
// multi-day run, so any one row names the run's length and this row's place in it.
const DAY_LABEL_RE = /\(\s*day\s+(\d+)\s*\/\s*(\d+)\s*\)\s*$/i;
// Nothing in the game runs longer than a week; a garbled label can't stretch a
// window past this. Olympus, the longest, is 5 days.
const MAX_DECLARED_RUN_DAYS = 10;

/** One parsed "(Day i/n)" row: which run it belongs to, and its place in it. */
interface DeclaredDay {
  key: string;
  runStart: number;
  total: number;
  index: number;
}

/**
 * Widen one VEVENT to the full run its "(Day i/n)" label declares, so a run the
 * feed emitted with days missing still spans its real length (see the header).
 * Unlabelled rows — and labels that don't make sense — pass through untouched.
 */
function declaredRunSpan(
  summary: string,
  start: number,
  end: number,
): { start: number; end: number; declared: Omit<DeclaredDay, 'key'> | null } {
  const m = DAY_LABEL_RE.exec(summary);
  if (!m) return { start, end, declared: null };
  const index = Number(m[1]);
  const total = Number(m[2]);
  if (!(index >= 1 && total >= index && total <= MAX_DECLARED_RUN_DAYS)) {
    return { start, end, declared: null };
  }
  const runStart = start - (index - 1) * DAY_MS;
  const runEnd = runStart + total * DAY_MS;
  return {
    start: Math.min(start, runStart),
    end: Math.max(end, runEnd),
    declared: { runStart, total, index },
  };
}

// "YYYYMMDDTHHMMSSZ" → epoch ms (UTC). Returns null on any other shape.
function parseIcsUtc(v: string): number | null {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(v.trim());
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
}

/** One parsed feed: the tracked VEVENTs, and how far back the feed reaches. */
interface Feed {
  events: VEvent[];
  /**
   * Earliest DTSTART of ANY VEVENT, tracked or not — where the feed's rolling
   * window begins. Before it, the feed's silence about a run means nothing; at
   * or after it, it means the run isn't (or is no longer) scheduled.
   */
  horizon: number | null;
  /**
   * DTSTART of every "Rise of the Ancients" row: the Tinman days as the feed
   * lists them, for `checkTinmanCadence`.
   */
  riseStarts: number[];
}

// The Rise of the Ancients row is the Tinman day itself (docs/tinman-scores.md).
const RISE_OF_THE_ANCIENTS = norm('Rise of the Ancients');

function parseVevents(text: string): Feed {
  // Unfold RFC-5545 continuation lines (a CRLF/LF followed by space or tab).
  const unfolded = text.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '');
  const lines = unfolded.split(/\r\n|\n|\r/);
  const out: VEvent[] = [];
  let horizon: number | null = null;
  const riseStarts: number[] = [];
  // Every "(Day i/n)" row seen, for the missing-day audit below.
  const declared: DeclaredDay[] = [];
  let inEvent = false;
  let summary = '';
  let dtstart = '';
  let dtend = '';
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      inEvent = true;
      summary = dtstart = dtend = '';
      continue;
    }
    if (line === 'END:VEVENT') {
      if (inEvent) {
        const key = keyForSummary(summary);
        const start = parseIcsUtc(dtstart);
        const end = parseIcsUtc(dtend);
        if (start !== null && (horizon === null || start < horizon)) horizon = start;
        if (key && start !== null && end !== null && end > start) {
          const span = declaredRunSpan(summary, start, end);
          if (span.declared) declared.push({ ...span.declared, key });
          out.push({ key, start: span.start, end: span.end });
          if (key === 'ancients' && norm(summary).startsWith(RISE_OF_THE_ANCIENTS)) riseStarts.push(start);
        }
      }
      inEvent = false;
      continue;
    }
    if (!inEvent) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    // Property name may carry parameters after ';' (e.g. DTSTART;TZID=…) — drop them.
    const name = line.slice(0, idx).split(';')[0].toUpperCase();
    const value = line.slice(idx + 1);
    if (name === 'SUMMARY') summary = value;
    else if (name === 'DTSTART') dtstart = value;
    else if (name === 'DTEND') dtend = value;
  }
  warnOnMissingRunDays(declared);
  return { events: out, horizon, riseStarts };
}

/**
 * The expansion above quietly covers for a feed that dropped days of a run, so
 * say when it did. Silence here would make an incomplete feed indistinguishable
 * from a complete one — the exact ambiguity that hid the 2026-09-03 Dark Omens
 * run reading as a single game day.
 */
function warnOnMissingRunDays(declared: DeclaredDay[]): void {
  // One run == one (event key, run start) pair, since the label pins both.
  const runs = new Map<string, { key: string; runStart: number; total: number; days: Set<number> }>();
  for (const d of declared) {
    const id = `${d.key}@${d.runStart}`;
    const run = runs.get(id) ?? { key: d.key, runStart: d.runStart, total: d.total, days: new Set<number>() };
    run.days.add(d.index);
    runs.set(id, run);
  }
  const gaps: string[] = [];
  for (const run of runs.values()) {
    if (run.days.size >= run.total) continue;
    const missing: number[] = [];
    for (let i = 1; i <= run.total; i++) if (!run.days.has(i)) missing.push(i);
    const day = new Date(run.runStart).toISOString().slice(0, 10);
    gaps.push(`${run.key} ${day} missing day ${missing.join('+')} of ${run.total}`);
  }
  if (gaps.length) {
    log.warn(
      { noAlert: true },
      `Event calendar feed omitted run days (windows widened from the "Day i/n" label): ${gaps.join('; ')}`,
    );
  }
}

async function fetchFeed(realm: CalendarRealm): Promise<Feed> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  let text: string;
  try {
    const res = await fetch(FEED_URLS[realm], {
      headers: { accept: 'text/calendar', 'user-agent': USER_AGENT },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
    text = await res.text();
  } finally {
    clearTimeout(timer);
  }
  return parseVevents(text);
}

// In-process cache of each realm's parsed feed (shared across clans). `inflight`
// coalesces concurrent misses into one fetch; a fetch failure serves the last
// good result when we have one, so a transient feed outage is invisible.
const caches = new Map<CalendarRealm, { expires: number; feed: Feed }>();
const inflights = new Map<CalendarRealm, Promise<Feed>>();

async function getFeed(realm: CalendarRealm = 'default'): Promise<Feed> {
  const now = Date.now();
  const cached = caches.get(realm);
  if (cached && cached.expires > now) return cached.feed;
  const pending = inflights.get(realm);
  if (pending) return pending;
  const inflight = fetchFeed(realm)
    .then((feed) => {
      caches.set(realm, { feed, expires: Date.now() + TTL_MS });
      log.info(`Loaded ${feed.events.length} tracked calendar VEVENTs from ${FEED_URLS[realm]}`);
      archiveFeed(feed, realm);
      // Each feed guards its own kingdom's Tinman weeks.
      if (realm === 'default') checkTinmanCadence(feed);
      else checkSeasonalTinmanCadence(feed);
      return feed;
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      log.warn(`Event calendar fetch failed (${FEED_URLS[realm]}): ${msg}`);
      const stale = caches.get(realm);
      if (stale) return stale.feed; // serve stale rather than break the page
      throw err;
    })
    .finally(() => {
      inflights.delete(realm);
    });
  inflights.set(realm, inflight);
  return inflight;
}

/**
 * Fuse spans that touch or overlap into single runs, ascending. Shared by the
 * feed's per-day VEVENTs, the archive merge and the corrections pass.
 */
function fuse(spans: Array<{ start: number; end: number }>): Array<{ start: number; end: number }> {
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const groups: Array<{ start: number; end: number }> = [];
  for (const s of sorted) {
    const last = groups[groups.length - 1];
    if (last && s.start <= last.end) {
      if (s.end > last.end) last.end = s.end;
    } else {
      groups.push({ start: s.start, end: s.end });
    }
  }
  return groups;
}

/**
 * Record every started run in this fetch (see `syncArchivedRuns`). Once per
 * fetch, so at most every TTL. A failure costs nothing the feed doesn't still
 * hold, so it is logged and swallowed rather than allowed to break the page.
 */
function archiveFeed(feed: Feed, realm: CalendarRealm): void {
  if (feed.horizon == null || !feed.events.length) return;
  try {
    const runs: CalendarRun[] = [];
    for (const key of new Set(feed.events.map((e) => e.key))) {
      for (const g of fuse(feed.events.filter((e) => e.key === key))) {
        runs.push({ eventKey: key, start: g.start, end: g.end });
      }
    }
    syncArchivedRuns(feed.horizon, Date.now(), runs, realm);
  } catch (err) {
    log.warn(`Event calendar archive failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

const TINMAN_CADENCE_KEY = 'event-calendar:tinman-cadence';

/**
 * Tinman-to-Tinman weeks are computed from a fixed anchor and a 6-day cadence
 * (ANCIENTS_TINMAN_ANCHOR in utils/game-day.ts), not from this feed — they
 * have to be pure arithmetic on both server and client. So if the game ever
 * moves Ancients, those clans' weeks would silently straddle the event. Every
 * fetch checks each Rise of the Ancients day in the feed (the Tinman day)
 * against the cadence and warns on a mismatch; the fix is moving the anchor
 * constant in both places. Clears itself once the feed agrees again (e.g.
 * after a corrected feed or a moved anchor).
 *
 * Only a listed Rise row is judged, never where a run seems to end. The feed's
 * window is cut by DTSTART, so the last run often stops after its Treasure day
 * and "ends" a day before Tinman. Twice that raised a false alarm: on
 * 2026-10-26 for the 2027-01-26 run, and on 2026-11-07 for the 2027-02-07 run.
 * The first fix skipped runs reaching the latest DTEND, which a 28-day
 * "Season's Legacy" starting that same day pushed a month further out.
 *
 * A run a superadmin corrected is judged where the correction put it, since
 * the feed's own date is the one known to be wrong.
 */
function checkTinmanCadence(feed: Feed): void {
  if (!feed.riseStarts.length) return;
  const rollover = loadConfig().gameDayRolloverUtcHour;
  const moved = new Map<number, number>();
  for (const c of listCorrections()) {
    if (c.eventKey === 'ancients') moved.set(Date.parse(c.feedStartAt), Date.parse(c.actualStartAt));
  }
  const days: string[] = [];
  for (const run of fuse(feed.events.filter((e) => e.key === 'ancients'))) {
    const rise = feed.riseStarts.find((ms) => ms >= run.start && ms < run.end);
    if (rise === undefined) continue; // cut off by the feed's window: nothing to judge
    days.push(gameDateFor(rise + ((moved.get(run.start) ?? run.start) - run.start), rollover));
  }
  const off = days.filter((day) => !isTinmanDay(day));
  if (off.length) {
    log.warn(
      { resolveKey: TINMAN_CADENCE_KEY },
      `Ancients has moved off the Tinman-to-Tinman week cadence: ${off.length} of ${days.length} `
      + `Rise of the Ancients days in the calendar aren't Tinman days (first: ${off[0]}). Clans using `
      + 'Tinman weeks are now cut at the wrong day — update ANCIENTS_TINMAN_ANCHOR in '
      + 'utils/game-day.ts and lib/period.js.',
    );
  } else {
    resolveEntries(TINMAN_CADENCE_KEY);
  }
}

const SK_TINMAN_CADENCE_KEY = 'event-calendar:sk-tinman-cadence';

/**
 * The Seasonal Kingdom counterpart of `checkTinmanCadence`: SK clans' Tinman
 * weeks ('ancients-sk') are cut on SK_TINMAN_ANCHOR + SK_CYCLE_DAYS, which hold
 * for one season only — every new season opens on its own dates. So this
 * judges the UPCOMING Tinman days in the SK feed (today's included) and warns
 * as soon as they stop fitting. Past days, and any before the anchor, are left
 * alone: a season's first Tinman is off its own cadence (SK 2026: Nov 13, then
 * every 5 days from the Nov 17 anchor), and that is known, not news. Quiet, and
 * any old warning resolved, while no clan uses SK Tinman weeks — then the
 * constants cut nothing.
 */
function checkSeasonalTinmanCadence(feed: Feed): void {
  if (!listClans().some((c) => c.weekStart === 'ancients-sk')) {
    resolveEntries(SK_TINMAN_CADENCE_KEY);
    return;
  }
  const rollover = loadConfig().gameDayRolloverUtcHour;
  const today = gameDateFor(Date.now(), rollover);
  const days = [...new Set(feed.riseStarts.map((ms) => gameDateFor(ms, rollover)))]
    .filter((d) => d >= today && d >= SK_TINMAN_ANCHOR)
    .sort();
  if (!days.length) return; // nothing scheduled yet: nothing to judge
  const off = days.filter((day) => !isTinmanDay(day, 'ancients-sk'));
  if (off.length) {
    log.warn(
      { resolveKey: SK_TINMAN_CADENCE_KEY },
      `Seasonal Kingdom Ancients is off the SK Tinman-week cadence: ${off.length} of ${days.length} `
      + `upcoming Rise of the Ancients days in the SK calendar aren't Tinman days (first: ${off[0]}). `
      + 'SK clans using Tinman weeks are now cut at the wrong day — a new season brings new dates; '
      + 'update SK_TINMAN_ANCHOR / SK_CYCLE_DAYS in utils/game-day.ts and lib/period.js.',
    );
  } else {
    resolveEntries(SK_TINMAN_CADENCE_KEY);
  }
}

/**
 * An event's runs as the feed has given them: what it carries now, plus the
 * archived runs from before its rolling window began. Corrections NOT applied.
 */
async function feedRunsFor(
  eventKey: string,
  realm: CalendarRealm = 'default',
): Promise<Array<{ start: number; end: number }>> {
  const feed = await getFeed(realm);
  const current = feed.events.filter((e) => e.key === eventKey);
  const horizon = feed.horizon ?? Infinity;
  const archived = listArchivedRuns(eventKey, realm).filter((r) => r.start < horizon);
  return fuse([...archived, ...current]);
}

/**
 * Move each feed run an admin corrected (see `event_schedule_corrections`).
 * A correction matches a run by its exact feed start, so once the portal fixes
 * its own feed there is no run left at that start and the correction just stops
 * applying — it never fights a feed that has caught up.
 *
 * Normal-kingdom feed only. A correction is keyed by event and feed start, and
 * the SK feed often has a run of the same event starting the same day, which a
 * correction made for the normal feed would otherwise move as well.
 */
function applyCorrections(
  eventKey: string,
  runs: Array<{ start: number; end: number }>,
  realm: CalendarRealm,
): Array<{ start: number; end: number }> {
  if (realm !== 'default') return runs;
  const moves = new Map<number, number>();
  for (const c of listCorrections()) {
    if (c.eventKey === eventKey) moves.set(Date.parse(c.feedStartAt), Date.parse(c.actualStartAt));
  }
  if (!moves.size) return runs;
  return fuse(
    runs.map((r) => {
      const to = moves.get(r.start);
      return to === undefined ? r : { start: to, end: to + (r.end - r.start) };
    }),
  );
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Label an occurrence by its game-days. `endMs` is the exclusive closing reset,
// so the last game-day is the day before it: a Jul-2→Jul-7 run reads "Jul 2–6".
function labelFor(startMs: number, endMs: number): string {
  const a = new Date(startMs);
  // A run of hours (the Seasonal Kingdom's 2-hour events, two of one event
  // can fall on the same day): its start, by the game's clock.
  if (endMs - startMs < DAY_MS) {
    const hhmm = `${String(a.getUTCHours()).padStart(2, '0')}:${String(a.getUTCMinutes()).padStart(2, '0')}`;
    return `${MONTHS[a.getUTCMonth()]} ${a.getUTCDate()} ${hhmm} UTC`;
  }
  const b = new Date(endMs - DAY_MS);
  const am = a.getUTCMonth();
  const ad = a.getUTCDate();
  const bm = b.getUTCMonth();
  const bd = b.getUTCDate();
  if (am === bm && ad === bd) return `${MONTHS[am]} ${ad}`;
  if (am === bm) return `${MONTHS[am]} ${ad}–${bd}`;
  return `${MONTHS[am]} ${ad} – ${MONTHS[bm]} ${bd}`;
}

// An event's occurrence spans, ascending: feed + archive, with admin
// corrections applied. Shared by the occurrence list and the schedule.
async function groupsFor(
  eventKey: string,
  realm: CalendarRealm,
): Promise<Array<{ start: number; end: number }>> {
  return applyCorrections(eventKey, await feedRunsFor(eventKey, realm), realm);
}

// A rolling cycle is infinite backwards, so the list is floored at the clan's
// oldest chest for the event. This caps it regardless — a bad anchor, or a very
// long-lived clan, can't turn the "older" arrow into an endless walk.
const MAX_CYCLE_WINDOWS = 60;

/** One occurrence span, and whether it came from the feed or was reconstructed. */
interface Span {
  start: number;
  end: number;
  estimated: boolean;
}

/**
 * The feed is a ROLLING window, not an archive: measured 2026-09-18 it carried
 * 2026-08-18 → 2026-12-18, i.e. about a month back. A 6-day event therefore
 * still has five past runs in it, but a 24-day one (Ragnarök, Dark Omens,
 * Olympus, Armageddon, Hell Forge) has ONE or TWO — which is exactly what made
 * the Events page's "older" arrow stop dead after a step or two while "All
 * time" kept showing the clan's full history.
 *
 * Two things now stand in front of that reconstruction:
 *
 *  - the ARCHIVE (event_calendar_runs, v76) keeps every run the feed has shown,
 *    so from v76 onwards an aged-out run keeps the dates it really had, and
 *  - admin CORRECTIONS (event_schedule_corrections) move a run the feed has
 *    wrong — the feed lags the game when the game moves its rotation, as it did
 *    in Oct 2026.
 *
 * Only runs older than both are reconstructed. Every tracked event was strictly
 * periodic through Sep 2026 — 6, 12 or 24 days, zero exceptions across 374
 * VEVENTs spanning four months — so those are stepped back by that period from
 * the earliest run on the cadence. Two guards keep that from inventing history:
 *
 *  - the period must be PROVEN by the runs (the most common gap, seen at least
 *    twice and outnumbering every other); an event with an irregular or unknown
 *    cadence is left exactly as it was, and
 *  - the walk stops at the clan's oldest chest for the event, so an event the
 *    game introduced last month can't grow runs from before it existed.
 *
 * Reconstructed windows are flagged `estimated` and the page marks them, since
 * their dates are a projection of the schedule rather than a record of it.
 */
const MAX_BACKFILL_WINDOWS = 60;

/**
 * The event's run-to-run period, in ms — but only when the runs prove it: the
 * most common gap, seen at least twice and strictly more often than any other.
 * Anything less regular returns null and gets no backfill.
 *
 * Not "every gap identical": the game does move single runs (Dark Omens'
 * Oct 2026 run came 6 days early, turning its gaps into 18, 30, 24, 24), and
 * the all-identical rule answered one moved run by dropping every
 * reconstructed run of the event's history from the page.
 */
function inferPeriodMs(groups: Array<{ start: number; end: number }>): number | null {
  const counts = new Map<number, number>();
  for (let i = 0; i < groups.length - 1; i++) {
    const gap = groups[i + 1].start - groups[i].start;
    if (gap > 0) counts.set(gap, (counts.get(gap) ?? 0) + 1);
  }
  const ranked = [...counts].sort((a, b) => b[1] - a[1]);
  if (!ranked.length || ranked[0][1] < 2) return null;
  if (ranked.length > 1 && ranked[1][1] === ranked[0][1]) return null;
  return ranked[0][0];
}

/** Known runs, preceded by the reconstructed ones nothing records any more. */
function backfilledGroups(
  groups: Array<{ start: number; end: number }>,
  eventKey: string,
  clanId?: number,
): Span[] {
  const feed: Span[] = groups.map((g) => ({ start: g.start, end: g.end, estimated: false }));
  if (clanId == null || !groups.length) return feed;
  // No schedule to project: a cadence "proven" by two equal gaps would be luck.
  if (getEventDef(eventKey)?.irregular) return feed;
  const period = inferPeriodMs(groups);
  if (period == null) return feed;
  const floorMs = dataFloorMs(eventKey, clanId);
  const earliest = groups[0].start;
  if (floorMs >= earliest) return feed;
  // Step back from the first run that sits ON the cadence (followed by a gap of
  // exactly one period), not blindly from the earliest: when the earliest run
  // is a moved one, stepping from it would shift every reconstructed run by the
  // same few days. Projections that land on or after the earliest known run
  // are skipped — the runs there are records, not guesses.
  let anchor = earliest;
  for (let i = 0; i < groups.length - 1; i++) {
    if (groups[i + 1].start - groups[i].start === period) {
      anchor = groups[i].start;
      break;
    }
  }
  // A run the feed emitted with days missing is SHORT (the 2026-09-03 Dark
  // Omens arrived as its "(Day 1/2)" row alone), so size reconstructed windows
  // by the longest run seen rather than by the first one — and never longer
  // than the period, which would run one window into the next.
  const lenMs = Math.min(Math.max(...groups.map((g) => g.end - g.start)), period);
  const older: Span[] = [];
  for (
    let start = anchor - period;
    start + period > floorMs && older.length < MAX_BACKFILL_WINDOWS;
    start -= period
  ) {
    if (start + lenMs > earliest) continue;
    older.push({ start, end: start + lenMs, estimated: true });
  }
  older.reverse();
  return [...older, ...feed];
}

/**
 * Occurrence spans for a rolling-cycle event (see `cycle` in the catalog),
 * ascending: the cycle containing now, plus every earlier cycle back to the one
 * holding `floorMs`. Boundaries are exact multiples of the cycle length from the
 * anchor, so they all land on the same 17:00 reset the anchor was taken at.
 */
function cycleGroups(
  cycle: { anchor: string; days: number },
  floorMs: number,
): Array<{ start: number; end: number }> {
  const anchorMs = Date.parse(cycle.anchor);
  const lenMs = cycle.days * DAY_MS;
  if (!Number.isFinite(anchorMs) || lenMs <= 0) return [];
  // Cycle index relative to the anchor — negative for cycles that ran before
  // it, so an anchor read off today's in-game timer still describes the past.
  const indexAt = (ms: number) => Math.floor((ms - anchorMs) / lenMs);
  const last = indexAt(Date.now());
  const first = Math.max(Math.min(indexAt(floorMs), last), last - (MAX_CYCLE_WINDOWS - 1));
  const groups: Array<{ start: number; end: number }> = [];
  for (let i = first; i <= last; i++) {
    const start = anchorMs + i * lenMs;
    groups.push({ start, end: start + lenMs });
  }
  return groups;
}

/**
 * Occurrence spans for an event timed by the game itself (`gameEventCode` in
 * the catalog), ascending: the clan's stored runs of it. The game opens a run
 * a few seconds after the reset it starts on (Gifts of the Forest: 17:00:37,
 * 17:01:02 …), so the start is taken back to that hour — a chest bought in
 * those seconds belongs to the run, not to the gap before it. No clan, no runs.
 */
function gameRunGroups(code: string, clanId?: number): Array<{ start: number; end: number }> {
  if (clanId == null) return [];
  const HOUR = 3600;
  return listRunSpansByCode(clanId, code).map((r) => ({
    start: Math.floor(r.startsAt / HOUR) * HOUR * 1000,
    end: r.endsAt * 1000,
  }));
}

// Oldest window worth listing: the one holding this event's first chest for the
// clan. Without a clan (or with no chests yet) nothing older than now is listed
// — a rolling cycle then shows only the current one, and a feed event gets no
// reconstructed runs.
function dataFloorMs(eventKey: string, clanId?: number): number {
  if (clanId == null) return Date.now();
  const first = getEventDataStart(eventKey, clanId);
  const ms = first ? Date.parse(first) : NaN;
  return Number.isFinite(ms) ? ms : Date.now();
}

/** The game's event list's "open until" for a run that isn't on: it is the next run's start. */
const OPEN_ENDED = 4294967295;

/**
 * The next run of an event timed by the game (not a battle pass), from the
 * newest event list a scan stored (24001, every scan, game_raw_snapshots
 * `event_list`): between two runs the game lists the event as not running
 * (state 2) until the instant the next one opens — its end is the next
 * start. Checked on SK7's stored lists, Dec 8–17 2026: 72 of 76 matched the
 * next run's start to the second; the other 4 were runs no scan saw. Null
 * when no list says (no scan yet, or the run is on).
 */
function nextGameRun(code: string, clanId: number | undefined, nowMs: number): EventOccurrence | null {
  if (clanId == null) return null;
  const runs = listRunsByCode(clanId, code);
  if (!runs.length) return null;
  const keys = new Set(runs.map((r) => `${r.eventType},${r.run}`));
  const list = cached(`gameEventList:${clanId}`, 60_000, () => {
    const snap = latestRawSnapshot(clanId, 'event_list', 0);
    return snap ? parseEventList({ body: snap.body } as Frame) : [];
  });
  const nowSec = nowMs / 1000;
  const startSec = list
    .filter((e) => e.state !== 1 && keys.has(`${e.type},${e.run}`) && e.endsAt !== null && e.endsAt < OPEN_ENDED && e.endsAt > nowSec)
    .map((e) => e.endsAt!)
    .sort((a, b) => a - b)[0];
  if (startSec === undefined) return null;
  // As long as its last run (2 hours for the Seasonal Kingdom's events).
  const last = runs[0];
  const length = last.startsAt !== null && last.endsAt !== null ? (last.endsAt - last.startsAt) : 7200;
  const start = startSec * 1000;
  const end = start + Math.max(Math.round(length / 3600), 1) * 3600_000;
  return {
    from: new Date(start).toISOString(),
    to: new Date(end).toISOString(),
    resetAt: new Date(end).toISOString(),
    label: labelFor(start, end),
    isCurrent: false,
    estimated: false,
  };
}

/**
 * Schedule tag for an event: its next UPCOMING occurrence (earliest run that
 * hasn't started yet) and whether one is running right now. Feed-driven — for
 * the "next event" hint on the Events tabs. `clanId` only picks the feed (a
 * Seasonal Kingdom clan's or the normal one); nothing else about the clan
 * matters here.
 *
 * A rolling-cycle event (Triumphal) has neither: it never starts and never
 * stops, so `live` stays false (a permanent "Live now" badge is noise) and
 * `cycleEndsAt` carries the only useful timing — when the current cycle resets.
 * Events with no schedule at all (Citadels) return all three empty.
 */
export async function getEventSchedule(
  eventKey: string,
  clanId?: number,
): Promise<{ next: EventOccurrence | null; live: boolean; cycleEndsAt: string | null }> {
  const def = getEventDef(eventKey);
  const cycle = def?.cycle;
  if (cycle) {
    const current = cycleGroups(cycle, Date.now()).pop();
    return {
      next: null,
      live: false,
      cycleEndsAt: current ? new Date(current.end).toISOString() : null,
    };
  }
  // Timed by the game. A battle pass's week (Gifts of the Forest): like a
  // cycle, the run on now resets; no run on, no countdown. Any other run is
  // live while it's on; the next one isn't known until the game opens it.
  if (def?.gameEventCode) {
    const now = Date.now();
    const current = gameRunGroups(def.gameEventCode, clanId).find((g) => g.start <= now && now < g.end);
    if (!def.battlePass) {
      const next = current ? null : nextGameRun(def.gameEventCode, clanId, now);
      return { next, live: !!current, cycleEndsAt: null };
    }
    return { next: null, live: false, cycleEndsAt: current ? new Date(current.end).toISOString() : null };
  }
  const groups = await groupsFor(eventKey, realmFor(clanId));
  const now = Date.now();
  const live = groups.some((g) => g.start <= now && now < g.end);
  const upcoming = groups
    .filter((g) => g.start > now)
    .sort((a, b) => a.start - b.start)[0];
  const next = upcoming
    ? {
        from: new Date(upcoming.start).toISOString(),
        // A run that hasn't started has no trailing scan to extend to, so the
        // aggregation bound and the closing reset are the same instant.
        to: new Date(upcoming.end).toISOString(),
        resetAt: new Date(upcoming.end).toISOString(),
        label: labelFor(upcoming.start, upcoming.end),
        isCurrent: false,
        estimated: false,
      }
    : null;
  return { next, live, cycleEndsAt: null };
}

/**
 * Occurrence windows for one event, newest first. Only occurrences that have
 * already started are returned (future scheduled runs have no data yet).
 *
 * For a feed-driven event, when `clanId` is given each window's upper bound is
 * extended to the first completed scan after the event's reset (scan-time
 * capture — see the module header) but never past the next occurrence of the
 * same event. For a rolling-cycle event `clanId` instead decides how far back
 * the cycles go (the clan's oldest chest for the event).
 *
 * The feed only reaches about a month back, so a feed-driven event's older runs
 * are reconstructed from its proven cadence and flagged `estimated` — see
 * `backfilledGroups`.
 *
 * `clanId` also picks the feed: a Seasonal Kingdom clan's runs come from the
 * SK calendar. A rolling cycle (Triumphal) is the same in both — the SK feed's
 * Triumphal Challenge resets on the very instants the catalog's anchor gives.
 *
 * Returns [] for events with neither a calendar mapping nor a cycle, and when
 * the feed is empty — which is also what an SK clan gets for an event its feed
 * doesn't list (Olympus, Dark Omens in SK 2026).
 */
export async function getEventOccurrences(
  eventKey: string,
  clanId?: number,
): Promise<EventOccurrence[]> {
  const def = getEventDef(eventKey);
  const cycle = def?.cycle;
  // Back-to-back windows: no scan-tail extension (below).
  const rolling = !!def && isRollingEvent(def);
  const base: Span[] = cycle
    ? cycleGroups(cycle, dataFloorMs(eventKey, clanId)).map((g) => ({ ...g, estimated: false }))
    : def?.gameEventCode
      ? gameRunGroups(def.gameEventCode, clanId).map((g) => ({ ...g, estimated: false }))
      : backfilledGroups(await groupsFor(eventKey, realmFor(clanId)), eventKey, clanId);
  if (!base.length) return [];
  const groups = base.map((g) => ({
    start: g.start,
    end: g.end,
    to: g.end,
    estimated: g.estimated,
  }));

  const now = Date.now();
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    let toMs = g.end;
    // No scan-tail extension for a rolling cycle or the game's own back-to-back
    // runs: extending past a reset would only steal from the next window. Chests
    // earned before the reset but claimed after it are already placed correctly
    // by effective_at (the in-game earn time) where we have it.
    if (clanId != null && !rolling) {
      const ext = getFirstCompletedAtOrAfter(clanId, new Date(g.end).toISOString());
      if (ext) {
        const extMs = Date.parse(ext);
        if (Number.isFinite(extMs) && extMs > toMs) toMs = extMs;
      }
    }
    // Never let the scan-tail extension bleed into this event's next occurrence.
    const nextStart = i + 1 < groups.length ? groups[i + 1].start : Infinity;
    if (toMs > nextStart) toMs = nextStart;
    g.to = toMs;
  }

  return groups
    .filter((g) => g.start <= now)
    .sort((a, b) => b.start - a.start)
    .map((g) => ({
      from: new Date(g.start).toISOString(),
      to: new Date(g.to).toISOString(),
      resetAt: new Date(g.end).toISOString(),
      label: labelFor(g.start, g.end),
      isCurrent: g.start <= now && now < g.end,
      estimated: g.estimated,
    }));
}

// ── Schedule corrections (superadmin) ───────────────────────────────

/** How far back a correctable run may lie — enough to fix a run just missed. */
const CORRECTABLE_PAST_MS = 30 * DAY_MS;
/** A correction moves a run within its own cycle, never into another one. */
const MAX_CORRECTION_SHIFT_MS = 30 * DAY_MS;

export interface ScheduleRunView {
  /** ISO UTC start of the run as the FEED lists it — the correction key. */
  feedStart: string;
  feedLabel: string;
  /** Where a correction moved it, or null when the feed's dates stand. */
  correctedStart: string | null;
  correctedLabel: string | null;
  correctionId: number | null;
}

export interface ScheduleCorrectionView {
  id: number;
  eventKey: string;
  eventName: string;
  feedStart: string;
  feedLabel: string;
  actualStart: string;
  actualLabel: string;
  /**
   * False once the feed no longer lists a run at feedStart — normally because
   * the portal fixed its own feed. The row then does nothing and can go.
   */
  active: boolean;
}

/** Feed-scheduled events (the only ones a correction applies to). */
function calendarEvents() {
  return EVENT_CATALOG.filter((e) => !e.cycle && e.calendarNames?.length).sort(
    (a, b) => a.order - b.order,
  );
}

/**
 * The System page's view: every feed-scheduled event's recent and upcoming runs
 * as the feed lists them, and every stored correction with whether it still
 * applies.
 */
export async function getScheduleCorrectionsView(): Promise<{
  events: Array<{ key: string; name: string; runs: ScheduleRunView[] }>;
  corrections: ScheduleCorrectionView[];
}> {
  const now = Date.now();
  const corrections = listCorrections();
  const events = [];
  const runsByKey = new Map<string, Array<{ start: number; end: number }>>();
  for (const def of calendarEvents()) {
    const runs = await feedRunsFor(def.key);
    runsByKey.set(def.key, runs);
    events.push({
      key: def.key,
      name: def.name,
      runs: runs
        .filter((r) => r.end > now - CORRECTABLE_PAST_MS)
        .map((r) => {
          const c = corrections.find(
            (x) => x.eventKey === def.key && Date.parse(x.feedStartAt) === r.start,
          );
          const to = c ? Date.parse(c.actualStartAt) : null;
          return {
            feedStart: new Date(r.start).toISOString(),
            feedLabel: labelFor(r.start, r.end),
            correctedStart: to == null ? null : new Date(to).toISOString(),
            correctedLabel: to == null ? null : labelFor(to, to + (r.end - r.start)),
            correctionId: c?.id ?? null,
          };
        }),
    });
  }
  return {
    events,
    corrections: corrections.map((c) => {
      const feedStart = Date.parse(c.feedStartAt);
      const actualStart = Date.parse(c.actualStartAt);
      const run = runsByKey.get(c.eventKey)?.find((r) => r.start === feedStart);
      // An inert correction no longer has a run to take a length from; label
      // its start day alone.
      const len = run ? run.end - run.start : DAY_MS;
      return {
        id: c.id,
        eventKey: c.eventKey,
        eventName: getEventDef(c.eventKey)?.name ?? c.eventKey,
        feedStart: c.feedStartAt,
        feedLabel: labelFor(feedStart, feedStart + len),
        actualStart: c.actualStartAt,
        actualLabel: labelFor(actualStart, actualStart + len),
        active: !!run,
      };
    }),
  };
}

/**
 * Validate and store a correction. `actualDate` is the game day the run really
 * opens on (YYYY-MM-DD); runs always open at the 17:00 UTC reset, so that is
 * the only instant a correction may name. Returns an error string for bad
 * input instead of throwing, so the route can answer 400.
 */
export async function saveScheduleCorrection(
  eventKey: string,
  feedStart: string,
  actualDate: string,
  userId: number | null,
): Promise<{ error: string } | { ok: true }> {
  const def = getEventDef(eventKey);
  if (!def || def.cycle || !def.calendarNames?.length) {
    return { error: 'Not a calendar-scheduled event' };
  }
  const feedMs = Date.parse(feedStart);
  const run = (await feedRunsFor(eventKey)).find((r) => r.start === feedMs);
  if (!run) return { error: 'The feed has no run of this event starting then' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(actualDate)) return { error: 'Date must be YYYY-MM-DD' };
  const actualMs = Date.parse(`${actualDate}T17:00:00.000Z`);
  if (!Number.isFinite(actualMs)) return { error: 'Invalid date' };
  if (actualMs === feedMs) return { error: 'That is already the feed’s date' };
  if (Math.abs(actualMs - feedMs) > MAX_CORRECTION_SHIFT_MS) {
    return { error: 'A correction can move a run by at most 30 days' };
  }
  setCorrection(eventKey, feedMs, actualMs, userId);
  return { ok: true };
}

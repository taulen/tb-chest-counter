// Events — per-event chest participation.
//
// One sub-tab per in-game event (Ancients, Ragnarok, Olympus, Dark Omens,
// Triumphal, Citadels, Runics, Heroics — driven by GET /api/events). Each event
// shows summary stat cards, an optional level-distribution card (vaults), and a
// per-player matrix: one column per chest in the event, or one per source level
// (Citadels) / per declared level tier (Heroics), plus Total / Points / Last
// Seen. Every column is sortable; Rank is canonical.
//
// A cell whose column aggregates several things carries its split as a hover
// tooltip — component chests for Dark Omens' Minor/Major/Epic, individual
// levels for a Heroics tier. Both arrive the same way (column.parts +
// row.breakdown) and render through columnBreakdownTip.
//
// Opening the page without a key (#events, i.e. the nav link) selects the event
// that is LIVE right now per the calendar feed — see defaultEventKey().
//
// Timeframe: most events are feed-driven and show a per-OCCURRENCE selector —
// one event run = one selectable window (← older / → newer + "All time"),
// sourced from GET /events/:key/occurrences. This fixes sub-weekly events
// (e.g. Runics) that would otherwise show twice inside one weekly bucket.
// Triumphal uses the same selector over its rolling 30-day cycles (mode:'cycle').
// Events with no schedule at all (Citadels and Heroics, both 24/7 ongoing) —
// and any event when the calendar feed is unavailable — fall back to the classic
// Weekly/Monthly/Yearly/All game-window selector (same as Leaderboard/Resources).
// Timeframe state is module-local and repaints in place, so changing it never
// changes the selected event sub-tab (the sub-tab is the hash route).
//
// Redesign (wave 2, Nov 2026): built on the UI kit (lib/ui-kit.js,
// docs/design-standard.md) — the sub-tab bar (each event's schedule as its
// badge), the event's name + timeframe control (the kit scrubber for
// fixed windows; the same look stepping run by run), stat tiles, the
// Scores | Participants segmented control, and the tables in .ui-table-card.

import { api } from '../lib/api.js';
import { esc, memberLink, formatDate, formatRelativeTime, chestHash, sourceLink, parseHashRoute } from '../lib/ui.js';
import { sortableThHtml } from '../lib/sort-headers.js';
import { nameWithGoldPassHtml } from '../lib/guards-format.js';
import {
  computeGameWindow, gameDaysUntil, gameDayKeyFor, periodOffsetFromAnchor,
} from '../lib/period.js';
import { formatResourceAmount, formatResourceCompact } from '../lib/resource-format.js';
import { formatCompact } from '../lib/ancient-planner.js';
import { mountPlannedTargets, mountTinmanScores, prefetchTinmanScores } from './tinman-scores.js';
import { fetchVaults, mountVaults, vaultsCount, resetVaultsPage } from './ancients-vaults.js';
import { fetchHits, mountHits, hitPlayersCount, resetHitsPage } from './ancients-hits.js';
import {
  fetchGameStandings, mountGameStandings, renderGameRankings, placeText, rankingCopy, runChangeHtml, runStatusHtml, showsRunChange,
} from './game-standings.js';
import {
  subTabsHtml, segHtml, periodScrubberHtml, wirePeriodScrubber, whenFitHtml, setPageActions, tileHtml,
  notesHtml, emptyHtml, errorStateHtml, refusalText, wireRetry, asList, centreCurrentSubTab,
} from '../lib/ui-kit.js';
import { getGameDayRolloverUtcHour, getWeekStart, youRowClass } from '../lib/state.js';
import { t, tn, tGame, playerName } from '../lib/i18n.js';
import { loadGameArt, chestIconUrl, chestLabelHtml } from '../lib/game-art.js';
import { loadEventPeople, eventPersonHtml } from '../lib/event-people.js';

const PAGE_SIZE = 25;
const PERIODS = ['weekly', 'monthly', 'yearly', 'all'];

// Dark Omens gets an extra informational "Essence" column, auto-filled from the
// Resources tab (Omen Essence donated). It's purely informational — never part
// of the event's Total or Points. Only this event; only when the clan tracks
// resources.
const ESSENCE_EVENT_KEY = 'dark-omens';
const ESSENCE_SLUG = 'omen-essence';

// Gifts of the Forest (Seasonal Kingdoms only): the Seasonal store sells a
// member at most `forest.chestLimit` Forest Chests a week, shown beside each
// count, and a Magic Seeds column holds what each member sent the clan in the
// week, from its ledger — ✓ when it is all the week gives at their guards
// level. The API sends `forest` for this event only (data/forest-week.ts).
const FOREST_EVENT_KEY = 'gifts-of-the-forest';
const SEEDS_SLUG = 'magic-seeds';

// Events that carry pasted standings (pages/tinman-scores.js): Ancients, the
// Rise of the Ancients ranking per summon (Tin Man scores), and Olympus,
// Ragnarok and Dark Omens (its Spoils of Dread damage ranking), their ranking
// per day. Each run's are filed under its occurrence's scoresDate.
const SCORES_EVENT_KEYS = new Set(['ancients', 'olympus', 'ragnarok', 'dark-omens']);
// On those, the page is two view tabs. Which one opens is decided per run, in
// reload(): Scores, unless the run has none pasted yet (or All time is on),
// then Participants. A tab the user picks wins from then on — Participants
// stays put while they step through runs, and Scores stays open on an empty
// run (an admin about to paste day 1) — except that a Scores pick still falls
// back to Participants on the next run that has no scores.
let eventsViewPick = 'scores';  // 'scores' | 'participants' | 'vaults' | 'hits' — the last tab clicked
let eventsView = 'scores';      // the tab shown for the current run
// Ancients only: who raised a Vault of the Ancients in the window
// (pages/ancients-vaults.js) — its own view tab beside Scores and Participants.
const VAULTS_EVENT_KEY = 'ancients';
let vaultsData = null;
// Ancients only: Tin Man hits shared as battle reports, with the Tin Man's
// stacks at each (pages/ancients-hits.js) — a view tab beside Vaults.
let hitsData = null;

let period = 'weekly';   // same game-week system as the rest of the site
let periodOffset = 0;    // 0 = current period, 1 = previous, …
// Per-occurrence selector. `occurrences` is a non-empty array only for events
// that have windows (calendar feed, or a rolling cycle) AND they loaded;
// otherwise it's [] and we render the fixed period selector above. `occSel` is
// the selected index (0 = most recent) or the string 'all' for the
// aggregate-across-runs view. `occMode` is 'occurrences' (discrete feed runs) or
// 'cycle' (Triumphal's rolling 30 days) — the latter skips the per-window "live"
// marker, since a cycle that restarts on reset is always the live one.
let occurrences = [];
let occMode = 'occurrences';
/** Ancients: the next run to come ({ label, scoresDate }), to set its targets ahead. */
let nextRun = null;
let eventSeries = null;   // this event, run over run
let occSel = 0;
let page = 1;
/** A points total for a tile: whole up to 9,999,999, then "1.56B" — ten digits broke in the middle of the number. */
const bigPoints = (n) => (n >= 1e7 ? formatCompact(n) : n.toLocaleString());

let sort = { key: 'points', dir: 'desc' };
// The sort the table on screen was drawn with: `sort`, unless that column isn't
// in this table (see paint). A header click toggles what is on screen.
let shownSort = sort;
let currentEventKey = null;
let catalog = null;      // [{ key, name, order, description }]
let cache = null;        // current EventBreakdown from the API
let loadRefusal = '';    // the server's words when it refused the breakdown
// The run's standings read from the game (message 38003, every scan) for the
// selected window — { run, standings } or null. When present they come first
// and the pasted-standings card folds away (it stays for runs the game
// didn't give us).
let gameStandings = null;
/** A scored event's run has scores (the prefetch said so, or couldn't tell): its card is the tab's table. */
let scoresAvailable = true;
// The pseudo-tab listing every event the game reported (Events → In-game rankings).
const IN_GAME_KEY = 'in-game';
// Separate breakdown for the info-card (Finish Reward) recipients. Finish
// rewards are awarded at day-end and scanned AFTER the occurrence's clamped
// window, so the card is computed over a WIDER window — this run's start up to
// the next run's start — while the participation table keeps the clamped
// window. Falls back to `cache` when no widening is needed.
let finishCache = null;
// Omen Essence donated per member (memberId → amount) for the current window,
// or null when not applicable (non-Dark-Omens event, or resources disabled).
let essenceByMember = null;
// Gifts of the Forest: memberId → { sent, full } for the window, or null on
// every other tab (and when the API sent no `forest`).
let seedsById = null;
let activeMembers = [];  // all active clan members (for the non-participants list)
let nonParticipantsOpen = false;  // collapsed by default; remembered across repaints
let seedsShortOpen = false;       // Gifts of the Forest's "not all sent" list, likewise
let mountedEl = null;
let navigateFn = null;
// Ticks the tab schedule tags (countdown + live flip) without a page reload.
let scheduleTimer = null;

export async function renderEvents(el, navigate, eventKey) {
  mountedEl = el;
  navigateFn = navigate;

  const wanted = (eventKey || '').trim();
  // Refetch the catalog on first mount, and again whenever no event key was
  // given: the `live` flags decide which tab opens, and the module-level cache
  // only self-refreshes while the page is mounted — so a cached catalog can be
  // hours stale by the time someone clicks the Events nav link again. The
  // endpoint is feed-cached server-side, so this is cheap.
  if (!catalog || !wanted) {
    try {
      const res = await api('/events');
      if (Array.isArray(res?.events) && res.events.length) catalog = res.events;
    } catch { /* keep the last-known catalog (possibly null → handled below) */ }
    if (!catalog) catalog = [];
  }
  setPageActions('');
  if (!catalog.length) {
    el.innerHTML = emptyHtml(t('No events configured.'));
    return;
  }

  // Resolve the requested event. With no key in the hash (i.e. arriving via the
  // Events nav link) default to whatever is running right now — the first
  // catalog event flagged `live` by the calendar feed — so the page opens on the
  // event people are actually playing. Nothing live (rare quiet days, or a feed
  // outage) falls back to the first event in catalog order (Ancients).
  if (wanted === IN_GAME_KEY) {
    currentEventKey = IN_GAME_KEY;
    el.innerHTML = `<div class="ev">${eventTabsHtml(IN_GAME_KEY)}<div class="game-rankings-mount"></div></div>`;
    centreCurrentTab(el);
    startScheduleRefresh();
    await loadEventPeople();  // the standings' pictures and who has left
    await renderGameRankings(el.querySelector('.game-rankings-mount'));
    return;
  }
  const match = catalog.find((e) => e.key === wanted);
  currentEventKey = match ? match.key : defaultEventKey();

  page = 1;
  sort = { key: 'points', dir: 'desc' };  // columns differ per event → fresh sort
  el.innerHTML = `<div class="ev">${eventTabsHtml(currentEventKey)}${emptyHtml(t('Loading…'))}</div>`;
  centreCurrentTab(el);

  // Load this event's occurrence windows. mode:'occurrences' (feed runs) or
  // 'cycle' (Triumphal's rolling 30 days) with a non-empty list → occurrence
  // selector, defaulting to the most recent window. mode:'fixed' (Citadels) or
  // an empty list (feed down) → fixed period selector.
  occurrences = [];
  occMode = 'occurrences';
  occSel = 0;
  nextRun = null;
  try {
    const occRes = await api(`/events/${encodeURIComponent(currentEventKey)}/occurrences`);
    const list = Array.isArray(occRes?.occurrences) ? occRes.occurrences : [];
    if ((occRes?.mode === 'occurrences' || occRes?.mode === 'cycle') && list.length) {
      occurrences = list;
      occMode = occRes.mode;
      nextRun = occRes.nextRun || null;
    }
  } catch {
    occurrences = [];
  }
  applyRunFromHash();

  await reload();
  startScheduleRefresh();
}

// A link from a member profile (#events/<key>?run=YYYY-MM-DD) opens on the run
// holding that game day: the occurrence or cycle when the event has them, else
// the game week. The parameter is then dropped from the address — the arrows
// move off that run without touching the hash, and a reload shouldn't snap
// back to it.
function applyRunFromHash() {
  const run = parseHashRoute().params.get('run');
  // A run's start (ISO): the one run that starts then — the Seasonal Kingdom's
  // 2-hour events can run twice on one game day.
  const at = run && /^\d{4}-\d{2}-\d{2}T/.test(run) ? Date.parse(run) : NaN;
  if (Number.isFinite(at)) {
    const i = occurrences.findIndex((o) => Date.parse(o.from) <= at && at < Date.parse(o.resetAt || o.to));
    if (i >= 0) occSel = i;
    window.history.replaceState(null, '', `#events/${encodeURIComponent(currentEventKey)}`);
    return;
  }
  if (!run || !/^\d{4}-\d{2}-\d{2}$/.test(run)) return;
  if (occurrences.length) {
    const i = occurrences.findIndex((o) => gameDayKeyFor(Date.parse(o.from)) <= run
      && run <= gameDayKeyFor(Date.parse(o.resetAt || o.to) - 1));
    if (i >= 0) occSel = i;
  } else {
    period = 'weekly';
    periodOffset = periodOffsetFromAnchor('weekly', new URLSearchParams({ week: run }));
  }
  window.history.replaceState(null, '', `#events/${encodeURIComponent(currentEventKey)}`);
}

/**
 * Minutes between a finished run's last read and its end, when that is more
 * than the 5 minutes a read counts as final from (config/season-events.ts
 * FINAL_READ_WITHIN_S); else 0. A run ranked by its Clan members tab is only
 * as complete as its last read: the scans caught the Seasonal Kingdom's
 * 2-hour events partway until they were read in their last minutes (Dec 19
 * 2026). A result read from the journal is the final one.
 */
function readEarlyMinutes(run) {
  if (!run || run.live || run.fromJournal || !run.endsAt || !run.readAt) return 0;
  const early = Math.round((Date.parse(run.endsAt) - Date.parse(run.readAt)) / 60_000);
  return Number.isFinite(early) && early > 5 ? early : 0;
}

// Keep the tab schedule tags live: every minute re-pull the (feed-cached, cheap)
// catalog so `live`/next-occurrence stay current, and re-render the tab bar so
// the countdown ticks down. Self-cleans once the Events page is unmounted (the
// router swaps the container contents, so the .ev-tabs bar disappears).
function startScheduleRefresh() {
  if (scheduleTimer) clearInterval(scheduleTimer);
  scheduleTimer = setInterval(refreshScheduleTags, 60_000);
}

async function refreshScheduleTags() {
  if (!mountedEl || !mountedEl.querySelector('.ev-tabs')) {
    clearInterval(scheduleTimer);
    scheduleTimer = null;
    return;
  }
  try {
    const res = await api('/events');
    if (Array.isArray(res?.events) && res.events.length) catalog = res.events;
  } catch { /* keep last-known catalog; tab still re-renders the countdown */ }
  const bar = mountedEl && mountedEl.querySelector('.ev-tabs');
  if (!bar) return;
  const strip = bar.querySelector('.ui-subtabs');
  const scrolled = strip ? strip.scrollLeft : 0;
  bar.outerHTML = eventTabsHtml(currentEventKey);
  // Keep a phone's sideways strip where the reader left it.
  const fresh = mountedEl.querySelector('.ev-tabs .ui-subtabs');
  if (fresh) fresh.scrollLeft = scrolled;
}

// Which event a bare #events resolves to: the first live one in catalog order
// (two concurrent runs → the earlier tab wins), else the first event overall.
function defaultEventKey() {
  const live = catalog.find((e) => e.live);
  return (live || catalog[0]).key;
}

// Event sub-tab bar — the kit's (subTabsHtml): real links to #events/<key>,
// the current one aria-current="page". Every tab links to its own route,
// including the first: a bare #events means "whatever is live", so the first
// event needs an explicit route to stay selectable while something else runs.
// Clicking one navigates (hashchange → renderEvents) — the only path that
// changes the selected event. Each event's schedule rides in the tab's badge.
// Desktop wraps the bar (a dozen events don't fit one row and nothing should
// hide off to the side); a phone keeps the kit's sideways strip, scrolled so
// the current event is in view (centreCurrentTab).
function eventTabsHtml(activeKey) {
  const items = catalog.map((e) => ({
    key: e.key,
    label: tGame(e.name),
    href: `#events/${e.key}`,
    count: eventScheduleTag(e),
  }));
  items.push({ key: IN_GAME_KEY, label: t('In-game rankings'), href: `#events/${IN_GAME_KEY}` });
  return `<div class="ev-tabs">${subTabsHtml({ label: t('Events'), items, current: activeKey })}</div>`;
}

// The schedule in an event tab's badge (plain text — the kit escapes it):
// "● Live now" while a run is in progress, else "in Nd" for the next run. A
// rolling-cycle event (Triumphal) is always running, so a "live" badge would
// say nothing — it gets the countdown to its next reset instead. No badge for
// events with no schedule at all (Citadels, Heroics) or a down feed.
function eventScheduleTag(e) {
  if (e.endsAt) return t('Resets in {time}', { time: timeLeftUntil(e.endsAt) });
  if (e.live) return `● ${t('Live now')}`;
  if (!e.nextFrom) return null;
  return relativeUntil(e.nextFrom);
}

// On a phone the tab strip scrolls sideways: bring the current event into
// view (the kit's centreCurrentSubTab). A no-op where it wraps.
function centreCurrentTab(root) {
  centreCurrentSubTab(root.querySelector('.ev-tabs .ui-subtabs'));
}

// Compact countdown to an upcoming ISO timestamp, single unit, stepping down as
// it nears: game-DAYS while ≥ a day out (17:00-reset aligned, like the date
// label — an event starts on a reset, so "in 2d" = two resets away), then
// wall-clock hours in the final day, then minutes in the final hour.
export function relativeUntil(iso) {
  const startMs = Date.parse(iso);
  if (!Number.isFinite(startMs)) return '';
  const wallMs = startMs - Date.now();
  const HOUR = 60 * 60 * 1000;
  if (wallMs <= 0) return t('now');
  if (wallMs < 24 * HOUR) {
    if (wallMs >= HOUR) return tn(Math.floor(wallMs / HOUR), 'in {n}h', 'in {n}h');
    const mins = Math.floor(wallMs / (60 * 1000));
    return mins < 1 ? t('now') : tn(mins, 'in {n}m', 'in {n}m');
  }
  return tn(gameDaysUntil(startMs), 'in {n}d', 'in {n}d');
}

// Time left until a reset, two units, mirroring the in-game timer — which counts
// real hours down ("26d 6h left"), not reset boundaries like relativeUntil.
export function timeLeftUntil(iso) {
  const ms = Date.parse(iso) - Date.now();
  if (!Number.isFinite(ms)) return '';
  const MIN = 60 * 1000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;
  if (ms <= 0) return t('moments');
  if (ms >= DAY) return t('{days}d {hours}h', { days: Math.floor(ms / DAY), hours: Math.floor((ms % DAY) / HOUR) });
  if (ms >= HOUR) return t('{hours}h {minutes}m', { hours: Math.floor(ms / HOUR), minutes: Math.floor((ms % HOUR) / MIN) });
  return t('{minutes}m', { minutes: Math.max(1, Math.floor(ms / MIN)) });
}

// Real-UTC ISO [from, to] window for the current selection (empty → all-time).
// Occurrence mode uses the selected run's window (already scan-tail-adjusted by
// the backend); 'all' and the fixed selector's "all" both mean no bounds.
function periodWindow() {
  if (occurrences.length) {
    if (occSel === 'all') return { from: '', to: '' };
    const occ = occurrences[occSel] || occurrences[0];
    return { from: occ.from, to: occ.to };
  }
  const win = computeGameWindow(period, periodOffset, getGameDayRolloverUtcHour(), getWeekStart());
  return win ? { from: win.from, to: win.to } : { from: '', to: '' };
}

async function reload() {
  const { from, to } = periodWindow();
  const qs = new URLSearchParams();
  if (from) qs.set('from', from);
  if (to) qs.set('to', to);
  // Whether this run has pasted scores picks the tab it opens on. Read
  // alongside the breakdown; the scores card reuses the response.
  const gamePending = fetchGameStandings(currentEventKey, from, to);
  const scoresPending = SCORES_EVENT_KEYS.has(currentEventKey)
    ? prefetchTinmanScores(currentEventKey, scoresDateForSelection()).catch(() => null)
    : Promise.resolve(null);
  const vaultsPending = currentEventKey === VAULTS_EVENT_KEY ? fetchVaults(from, to) : Promise.resolve(null);
  const hitsPending = currentEventKey === VAULTS_EVENT_KEY ? fetchHits(from, to) : Promise.resolve(null);
  resetVaultsPage();
  resetHitsPage();
  try {
    const [breakdown, membersRes] = await Promise.all([
      api(`/events/${encodeURIComponent(currentEventKey)}?${qs}`),
      // Active members (the non-participants list), and every table's
      // pictures and "Left" marks (lib/event-people.js).
      loadEventPeople(),
      loadGameArt(),    // the Finish Reward cards' chest pictures (never rejects)
    ]);
    // api() hands back whatever JSON the server sent: a refusal (a 429, a
    // 500's { error, ref }) is an object without `players` — the error state.
    loadRefusal = refusalText(breakdown);
    cache = breakdown && Array.isArray(breakdown.players) ? breakdown : null;
    activeMembers = asList(membersRes);
  } catch {
    loadRefusal = '';
    cache = null;
  }
  seedsById = currentEventKey === FOREST_EVENT_KEY && cache?.forest
    ? new Map(asList(cache.forest.seeds).map((s) => [s.memberId, s]))
    : null;
  // null (couldn't tell) keeps the pick: the card shows its own load error.
  const hasScores = await scoresPending;
  scoresAvailable = hasScores !== false;
  gameStandings = await gamePending;
  vaultsData = await vaultsPending;
  hitsData = await hitsPending;
  // A Vaults or Hits pick means Scores on an event without them.
  const pick = (eventsViewPick === 'vaults' || eventsViewPick === 'hits') && currentEventKey !== VAULTS_EVENT_KEY ? 'scores' : eventsViewPick;
  eventsView = pick === 'scores' && hasScores === false && !gameStandings ? 'participants' : pick;
  await loadFinishReward(from, to);
  await loadEssence(from, to);
  // Run-over-run history. Independent of the selected occurrence — it is
  // always "the last N runs of this event" — so it is fetched here rather than
  // recomputed per timeframe change.
  eventSeries = await api(`/events/${encodeURIComponent(currentEventKey)}/series`)
    .catch(() => null);
  paint();
}

// Finish Reward (info card) window. A run's end-of-event ranking chest is
// awarded at day-end and captured in a scan that often lands after the
// occurrence's clamped upper bound — so the clamped window misses it. Recompute
// the info-card recipients over the run's FULL span: [this occurrence's start,
// next occurrence's start). Occurrences are newest-first, so the next
// chronological run is at occSel-1; the most-recent run stays open-ended (to
// "now"). Only meaningful for a single selected occurrence — "All time" and the
// fixed period selector are already wide enough, so we reuse the main breakdown.
async function loadFinishReward(from, to) {
  finishCache = null;
  if (!cache) return;
  const hasInfoCard = (cache.columns || []).some((c) => c.infoCard);
  if (!hasInfoCard) return;                       // no info card → nothing to widen
  if (!occurrences.length || occSel === 'all') { finishCache = cache; return; }

  const occ = occurrences[occSel] || occurrences[0];
  const nextOcc = occSel > 0 ? occurrences[occSel - 1] : null;  // newer run, or none
  const fFrom = occ.from || '';
  const fTo = nextOcc ? (nextOcc.from || '') : '';             // open-ended for latest run
  // Same bounds as the participation window → nothing gained, reuse it.
  if (fFrom === (from || '') && fTo === (to || '')) { finishCache = cache; return; }

  try {
    const q = new URLSearchParams();
    if (fFrom) q.set('from', fFrom);
    if (fTo) q.set('to', fTo);
    finishCache = await api(`/events/${encodeURIComponent(currentEventKey)}?${q}`);
  } catch {
    finishCache = cache;  // fall back to the clamped window rather than blank
  }
}

// Dark Omens' informational Essence column. Pulls each member's Omen Essence
// donated (Sent) for the current window from the Resources tab and keys it by
// memberId. Leaves essenceByMember null (→ no column) for other events, when
// the clan has no Omen Essence resource type, or on any error — it's a
// nice-to-have that must never break the event table. Resource dates are
// day-granular, so the event window's ISO bounds are sliced to YYYY-MM-DD
// (same as Resources Totals).
async function loadEssence(from, to) {
  essenceByMember = null;
  if (currentEventKey !== ESSENCE_EVENT_KEY) return;
  try {
    const eqs = new URLSearchParams();
    if (from) eqs.set('from', from.slice(0, 10));
    if (to) eqs.set('to', to.slice(0, 10));
    const [typesRes, summaryRes] = await Promise.all([
      api('/resources/types'),
      api(`/resources/summary?${eqs}`),
    ]);
    const types = Array.isArray(typesRes) ? typesRes : (typesRes?.types ?? []);
    const essenceType = types.find((type) => type.slug === ESSENCE_SLUG);
    if (!essenceType) return;  // clan/type not present → no column
    const summary = Array.isArray(summaryRes?.rows) ? summaryRes.rows : [];
    const map = new Map();
    for (const r of summary) {
      if (r.resourceTypeId === essenceType.id && r.sentAmount > 0) {
        map.set(r.memberId, (map.get(r.memberId) || 0) + r.sentAmount);
      }
    }
    essenceByMember = map;
  } catch {
    essenceByMember = null;
  }
}

/** Magic Seeds the member sent in the window (Gifts of the Forest), 0 when none. */
function seedsSent(memberId) {
  return seedsById?.get(memberId)?.sent || 0;
}

// Canonical rank: countable points desc, then countable Total desc, then
// name — matches the default sort so the initial view's ranks read in order.
// Assigned before the user's chosen sort so Rank stays stable across re-sorts.
function rankPlayers(players) {
  const ranked = [...players];
  ranked.sort(
    (a, b) =>
      (b.countablePoints - a.countablePoints) ||
      (b._ctotal - a._ctotal) ||
      (a.memberName || '').localeCompare(b.memberName || ''),
  );
  ranked.forEach((p, i) => { p._rank = i + 1; });
  return ranked;
}

function sortedForDisplay(players, columns, by) {
  const arr = [...players];
  const { key, dir } = by;
  const mul = dir === 'asc' ? 1 : -1;
  // A stale column sort (level columns can vanish across timeframes) → Total.
  const colKey = key.startsWith('col:') ? key.slice(4) : null;
  const colValid = colKey !== null && columns.some((c) => c.key === colKey);
  arr.sort((a, b) => {
    if (key === 'name') return (a.memberName || '').localeCompare(b.memberName || '') * mul;
    let av;
    let bv;
    if (key === 'rank') { av = a._rank; bv = b._rank; }
    else if (key === 'points') { av = a.countablePoints; bv = b.countablePoints; }
    else if (key === 'essence') {
      av = essenceByMember?.get(a.memberId) || 0;
      bv = essenceByMember?.get(b.memberId) || 0;
    }
    else if (key === 'seeds') {
      av = seedsSent(a.memberId);
      bv = seedsSent(b.memberId);
    }
    else if (colValid) { av = a.counts[colKey] || 0; bv = b.counts[colKey] || 0; }
    else { av = a._ctotal; bv = b._ctotal; }  // default 'total' (countable)
    if (av < bv) return -1 * mul;
    if (av > bv) return 1 * mul;
    return 0;
  });
  return arr;
}

// ─── The game's ranking with the chests beside it ───────────────────────────
// When the game has the event's own points for the run on screen (its Clan
// members tab, or — the epic events — its result in the journal), the table
// is that ranking: every member the game ranked, best first, each with the
// chests they collected in the run; then members with chests but no points.
// Chests were the only proof of taking part before the game's own numbers
// were read. Members with neither are the "did not participate" fold.

function combinedRows(players, standings) {
  const byMember = new Map(players.filter((p) => p.memberId != null).map((p) => [p.memberId, p]));
  const used = new Set();
  const rows = [];
  for (const s of standings) {
    const p = s.memberId != null ? byMember.get(s.memberId) : undefined;
    if (!(s.points > 0) && !p) continue;
    if (p) used.add(p.memberId);
    rows.push({
      memberId: s.memberId ?? null,
      memberName: s.name || p?.memberName || '',
      counts: p?.counts || {},
      breakdown: p?.breakdown || null,
      _ctotal: p?._ctotal || 0,
      game: s,
    });
  }
  for (const p of players) if (!used.has(p.memberId)) rows.push({ ...p, game: null });
  return rows;
}

/** The combined rows in the current sort: Points (and Rank) by the game's points, chests by count. */
function sortedCombined(rows, columns, by) {
  const { key, dir } = by;
  const mul = dir === 'asc' ? 1 : -1;
  const colKey = key.startsWith('col:') ? key.slice(4) : null;
  const colValid = colKey !== null && columns.some((c) => c.key === colKey);
  const pts = (r) => r.game?.points || 0;
  return [...rows].sort((a, b) => {
    if (key === 'name') return (a.memberName || '').localeCompare(b.memberName || '') * mul;
    let av;
    let bv;
    // Rank ascending is the best first: the most points.
    let m = mul;
    if (colValid) { av = a.counts[colKey] || 0; bv = b.counts[colKey] || 0; }
    else if (key === 'total') { av = a._ctotal; bv = b._ctotal; }
    else { av = pts(a); bv = pts(b); if (key === 'rank') m = -mul; }
    if (av !== bv) return (av < bv ? -1 : 1) * m;
    return (pts(b) - pts(a)) || (b._ctotal - a._ctotal);
  });
}

// Tooltip text for an aggregated column's cell — "Minor Omen: 2 · Major Omen: 3
// · Epic Omen: 1", in the column's declared part order. Returns '' for
// single-chest columns or when this player has no split for it.
function columnBreakdownTip(column, row) {
  const parts = Array.isArray(column.parts) ? column.parts : null;
  if (!parts || !parts.length) return '';
  const split = (row.breakdown && row.breakdown[column.key]) || {};
  return parts
    .map((name) => {
      const shown = tGame(name);
      return `${shown === name ? name.replace(/\s*Chest$/i, '') : shown}: ${(split[name] || 0).toLocaleString()}`;
    })
    .join(' · ');
}

// Fixed Week / Month / Year / All — the kit's period scrubber, for events with
// no calendar schedule (Citadels, Heroics) or when the feed is unavailable.
function fixedControlsHtml() {
  const rolloverHr = getGameDayRolloverUtcHour();
  const weekStart = getWeekStart();
  return periodScrubberHtml({
    periods: PERIODS, period, offset: periodOffset, rolloverHr, weekStart,
    win: computeGameWindow(period, periodOffset, rolloverHr, weekStart),
  });
}

// Run by run: the scrubber's look (kit classes) over this event's occurrences —
// "One run | All time", then ‹ the run › with what it is under the dates (live,
// a cycle's reset, projected dates). `occSel` is the index or 'all'; ‹ moves to
// an older run (higher index, the list is newest-first). In "All time" the
// arrows stay enabled as the way back into the list (‹ the oldest, › the newest).
function occurrenceControlsHtml() {
  const len = occurrences.length;
  const isAll = occSel === 'all';
  const isCycle = occMode === 'cycle';
  const occ = isAll ? null : (occurrences[occSel] || occurrences[0]);
  const label = isAll ? t('All time') : (occ ? occ.label : '');
  const isCurrent = !isAll && occ && occ.isCurrent;
  // Under the dates, plain facts: a run in progress; the newest cycle's reset
  // (a cycle is always "live", so the countdown is what says something); and
  // runs older than the feed's ~1-month reach, whose dates are projected from
  // the event's cadence (only the window's edges are inferred, the totals are
  // the clan's own chests — a footnote, not a warning).
  const factsOf = (o) => [
    o.isCurrent && !isCycle ? `● ${t('Live now')}` : '',
    o.isCurrent && isCycle && o.to ? t('Current cycle — resets in {time}', { time: timeLeftUntil(o.to) }) : '',
    o.estimated ? t('Estimated dates') : '',
  ].filter(Boolean);
  const facts = occ ? factsOf(occ) : [];
  const fit = whenFitHtml({
    labels: [t('All time'), ...occurrences.map((o) => o.label || '')],
    subs: occurrences.map((o) => factsOf(o).join(' · ')),
  });
  const estTitle = !isAll && occ && occ.estimated
    ? t("Dates projected from this event's schedule — the calendar feed only carries about a month of history")
    : '';
  const prevDisabled = !isAll && occSel >= len - 1;
  const nextDisabled = !isAll && occSel <= 0;
  const prevTitle = isAll
    ? (isCycle ? t('Oldest cycle') : t('Oldest occurrence'))
    : (isCycle ? t('Older cycle') : t('Older occurrence'));
  const nextTitle = isAll
    ? (isCycle ? t('Newest cycle') : t('Newest occurrence'))
    : (isCycle ? t('Newer cycle') : t('Newer occurrence'));
  const seg = segHtml({
    label: t('Timeframe'),
    items: [
      { value: 'run', label: isCycle ? t('One cycle') : t('One run') },
      { value: 'all', label: t('All time') },
    ],
    current: isAll ? 'all' : 'run',
    attr: 'ev-occ',
  });
  const short = [label, isCurrent && !isCycle ? t('Live now') : ''].filter(Boolean).join(' · ');
  return `<div class="ui-period">
      ${seg}
      <div class="ui-step">
        <button type="button" class="ui-arrow" data-occ-nav="prev" aria-label="${esc(prevTitle)}" title="${esc(prevTitle)}"${prevDisabled ? ' disabled' : ''}>‹</button>
        <div class="ui-when"${estTitle ? ` title="${esc(estTitle)}"` : ''}>
          <span class="ui-when-label">${esc(label)}</span>${facts.length ? `<span class="ui-when-sub${isCurrent && !isCycle ? ' ev-live' : ''}">${esc(facts.join(' · '))}</span>` : ''}
          ${fit}
          <span class="ui-when-short">${esc(short)}</span>
        </div>
        <button type="button" class="ui-arrow" data-occ-nav="next" aria-label="${esc(nextTitle)}" title="${esc(nextTitle)}"${nextDisabled ? ' disabled' : ''}>›</button>
      </div>
    </div>`;
}

/**
 * The same event, run over run.
 *
 * "How does this cycle compare to the last one" is the question a leader
 * actually has about an event, and every calendar-window delta answers it with
 * noise: a week containing Ragnarok against a week that doesn't is a
 * coincidence of the calendar, not a comparison. Only occurrence-to-occurrence
 * is honest.
 *
 * A run with no data at all draws as a GAP rather than a zero — the event may
 * simply predate this clan's history, and a zero bar says the clan turned up
 * and scored nothing.
 */
function seriesDeltaSentence(delta, inProgress) {
  const pct = Math.abs(delta);
  if (delta === 0) {
    return inProgress
      ? t('The latest run is level with the one before it, and is still in progress.')
      : t('The latest run is level with the one before it.');
  }
  if (delta > 0) {
    return inProgress
      ? t('The latest run is {pct}% above the one before it, and is still in progress.', { pct })
      : t('The latest run is {pct}% above the one before it.', { pct });
  }
  return inProgress
    ? t('The latest run is {pct}% below the one before it, and is still in progress.', { pct })
    : t('The latest run is {pct}% below the one before it.', { pct });
}

// The chests each run paid out: a count, never the site's chest points (Dec
// 2026: the event's own points come from the game, in the table below).
function eventSeriesCardHtml() {
  const runs = (eventSeries?.runs || []).filter(Boolean);
  // Two points is a line, not a trend; three is the least that shows a shape.
  if (runs.filter((r) => r.chests !== null).length < 3) return '';

  const peak = Math.max(1, ...runs.map((r) => r.chests || 0));
  const bars = runs.map((r) => {
    // Runs older than the calendar feed's reach carry projected dates (see
    // `estimated`), so the hover text says so rather than presenting them as read.
    const run = r.estimated ? t('{run} (estimated dates)', { run: esc(r.label) }) : esc(r.label);
    if (r.chests === null) {
      return `<span class="evseries-col" title="${t('{run}: no data', { run })}">
          <span class="evseries-gap"></span>
        </span>`;
    }
    const h = Math.max(2, Math.round((r.chests / peak) * 100));
    return `<span class="evseries-col" title="${t('{run}: {chests} · {players}', {
      run,
      chests: tn(r.chests, '{n} chest', '{n} chests'),
      players: tn(r.participants ?? 0, '{n} player', '{n} players'),
    })}">
        <span class="evseries-bar${r.isCurrent ? ' is-current' : ''}" style="height: ${h}%"></span>
      </span>`;
  }).join('');

  const withData = runs.filter((r) => r.chests !== null);
  const latest = withData[withData.length - 1];
  const prior = withData[withData.length - 2];
  const delta = latest && prior && prior.chests > 0
    ? Math.round(((latest.chests - prior.chests) / prior.chests) * 100)
    : null;

  return tileHtml('ev-series', t('Run over run'), `
      <p class="ui-sub">${t('Chests per occurrence · newest on the right')}</p>
      <div class="evseries-chart">${bars}</div>
      <div class="evseries-labels">
        <span>${esc(runs[0]?.label || '')}</span>
        <span>${esc(runs[runs.length - 1]?.label || '')}</span>
      </div>
      ${delta !== null ? `<p class="ui-copy evseries-note">${seriesDeltaSentence(delta, latest.isCurrent)}</p>` : ''}`,
  { span: 12 });
}

function paint() {
  if (!mountedEl) return;
  const el = mountedEl;

  if (!cache) {
    el.innerHTML = `<div class="ev">${eventTabsHtml(currentEventKey)}${errorStateHtml(t('Failed to load event data.'), loadRefusal)}</div>`;
    centreCurrentTab(el);
    wireRetry(el, reload);
    return;
  }

  const columns = Array.isArray(cache.columns) ? cache.columns : [];
  // infoCard columns (e.g. Dark Omens' leader "Finish Reward") render as a
  // top-of-page summary box, not a matrix column — keep them out of the matrix.
  const matrixColumns = columns.filter((c) => !c.infoCard);
  // Info-card recipients come from the WIDER finish-reward window (see
  // loadFinishReward), so a day-end reward scanned after the occurrence's
  // clamped bound still attributes to the right run. Falls back to `cache`.
  const fc = finishCache || cache;
  const fcPlayers = Array.isArray(fc.players) ? fc.players : [];
  const infoCards = (Array.isArray(fc.columns) ? fc.columns : []).filter((c) => c.infoCard);
  // Dark Omens informational Essence column — only when we actually loaded it.
  const showEssence = essenceByMember !== null;
  // Gifts of the Forest: the week's store limit and Magic Seeds column.
  const forest = seedsById ? cache.forest : null;
  const showSeeds = !!forest;
  const chestPlayers = Array.isArray(cache.players) ? cache.players : [];
  // Gifts of the Forest: a member who sent Magic Seeds but bought no Forest
  // Chest took part too — a row of their own, no chests.
  const listed = new Set(chestPlayers.map((p) => p.memberId));
  const seedOnly = forest
    ? asList(forest.seeds).filter((s) => s.sent > 0 && !listed.has(s.memberId))
      .map((s) => ({ memberId: s.memberId, memberName: s.name || '', counts: {}, countableChests: 0, countablePoints: 0 }))
    : [];
  const players = seedOnly.length ? [...chestPlayers, ...seedOnly] : chestPlayers;
  // Who took part: the server's count of members with chests, plus those.
  const participantCount = (cache.uniqueParticipants || 0) + seedOnly.length;
  // Alias the backend's countable chest total (used for cells, rank, the
  // "total" sort, and the Avg/Participant summary).
  players.forEach((p) => { p._ctotal = p.countableChests || 0; });
  const ranked = rankPlayers(players);
  // One run on screen and the game's own points for it: one table — the
  // game's ranking with each member's chests beside it (combinedRows), no
  // separate standings card and none of the site's chest points.
  const hasScores = SCORES_EVENT_KEYS.has(currentEventKey);
  const win = periodWindow();
  const gameRows = asList(gameStandings?.standings);
  const gameRun = !hasScores && win.from && win.to && gameStandings?.run && gameRows.some((r) => r.points > 0)
    ? gameStandings.run : null;
  const merged = gameRun ? combinedRows(ranked, gameRows) : null;
  // A scored event (Ancients, Olympus, Ragnarok, Dark Omens) with scores for
  // the run on screen: its scores card is the tab's one table, the run's
  // chests beside each member (tinman-scores.js); it tells the tiles its
  // participants and points. All time, or a run without scores: the chests.
  const scoresMerged = hasScores && scoresAvailable && occSel !== 'all' && scoresDateForSelection() !== 'all';
  const countableCols = matrixColumns.filter((c) => c.countInTotal !== false);
  /** The event has chests of its own to count (Armageddon and Shadow Invasion have none). */
  const hasChests = matrixColumns.length > 0;
  const totalTitle = t('Sum of: {columns}', { columns: countableCols.map((c) => tGame(c.label)).join(', ') || '—' });
  // The site's chest points say nothing when the run's chests are worth none
  // in this clan: a 0 on every row. Then the chest table drops its Points
  // column and the tile, and ranks by chests. Gifts of the Forest never shows
  // them: it scores nothing in the game, and its tab is what members bought
  // and sent, not points (the user, Dec 19 2026). An event's own points (a
  // scores card, the game's ranking) are another matter and stay.
  const chestPointsShown = !forest && !(hasChests && (cache.totalChests || 0) > 0 && (cache.totalPoints || 0) === 0);
  // Gifts of the Forest has one chest, so a Total column would only repeat
  // its Forest Chest column (the user, Dec 19 2026): none.
  const totalShown = !forest;
  // The chest table without its Points column sorts by the Total instead, and
  // without a Total by the chest column. Only that table: the game's ranking
  // always has its Points (the event's own) and a Chests column (key 'total').
  // Worked out per paint, never written back into `sort`: it used to be, and
  // a run whose chests score nothing then turned a click on the ranking's
  // Points back into a sort by chests (the user, Dec 23 2026).
  let viewSort = sort;
  if (!merged && !chestPointsShown && viewSort.key === 'points') viewSort = { key: 'total', dir: 'desc' };
  if (!merged && !totalShown && viewSort.key === 'total' && countableCols[0]) viewSort = { key: `col:${countableCols[0].key}`, dir: viewSort.dir };
  shownSort = viewSort;
  const th = (key, labelHtml, className = '', title = '') => sortableThHtml({
    key, labelHtml, sortState: viewSort, title,
    className: [className, viewSort.key === key ? 'is-sorted' : ''].filter(Boolean).join(' '),
  });

  const all = merged ? sortedCombined(merged, matrixColumns, viewSort) : sortedForDisplay(ranked, matrixColumns, viewSort);
  const total = all.length;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (page > totalPages) page = totalPages;
  const start = (page - 1) * PAGE_SIZE;
  const pageRows = all.slice(start, start + PAGE_SIZE);

  // ── timeframe controls ──
  // Occurrence selector for feed-driven events; otherwise the fixed
  // Weekly/Monthly/Yearly/All selector (verbatim from resources-totals).
  const controlsHtml = occurrences.length
    ? occurrenceControlsHtml()
    : fixedControlsHtml();

  // ── stat cards ──
  // "Total from the table below" = sum of the countable Total column, so
  // Avg/Participant matches what the table shows (lower than grand total
  // for Ancients, where Vault + Golden Guardian don't count as participation).
  const tableTotal = players.reduce((s, p) => s + (p._ctotal || 0), 0);
  const avgPer = participantCount > 0
    ? Math.round((tableTotal / participantCount) * 10) / 10
    : 0;
  // A stat tile (kit: .ui-tile + .ui-stat-label / .ui-big / .ui-sub). `label`
  // and `sub` are HTML; `lead` marks the event's own headline (gold edge).
  const stat = (label, value, { sub = '', lead = false, title = '', key = '' } = {}) => `<div class="ui-tile ev-stat${lead ? ' is-lead' : ''}"${title ? ` title="${esc(title)}"` : ''}${key ? ` data-ev-stat="${key}"` : ''}>
      <span class="ui-stat-label">${label}</span>
      <span class="ui-big">${value}</span>
      ${sub ? `<span class="ui-sub">${sub}</span>` : ''}
    </div>`;
  // Optional lead tile, e.g. Ancients "Vaults Taken Down" — every leveled
  // (vault) chest is one vault kill, so sum the level-card chest counts.
  const vaultsCard = cache.levelSummaryLabel
    ? stat(esc(tGame(cache.levelSummaryLabel)), (Array.isArray(cache.levelCard) ? cache.levelCard.reduce((s, l) => s + (l.chests || 0), 0) : 0).toLocaleString(), { lead: true })
    : '';
  // Info-card lead boxes for rarely-awarded chests (e.g. Dark Omens' leader
  // "Finish Reward"): show who received it in this timeframe, not a column.
  const finishCards = infoCards.map((ic) => {
    const recips = fcPlayers
      .filter((p) => (p.counts[ic.key] || 0) > 0)
      .map((p) => ({ name: p.memberName || '—', count: p.counts[ic.key] || 0 }))
      .sort((a, b) => b.count - a.count);
    const totalCount = recips.reduce((s, r) => s + r.count, 0);
    const chestsLabel = tn(totalCount, '{n} chest', '{n} chests');
    let value;   // hero — the chest count is what matters
    let sub;     // secondary — who received them
    let cardTitle;
    if (!recips.length) {
      value = '—';
      sub = t('Not awarded');
      cardTitle = t('Not awarded in this timeframe');
    } else if (recips.length === 1) {
      value = chestsLabel;
      sub = esc(playerName(recips[0].name));
      cardTitle = `${playerName(recips[0].name)} — ${chestsLabel}`;
    } else {
      value = chestsLabel;
      sub = `${esc(playerName(recips[0].name))} +${recips.length - 1}`;
      cardTitle = recips.map((r) => `${playerName(r.name)}: ${r.count}`).join(' · ');
    }
    // The chest's own picture where the art has it; the trophy otherwise.
    const cardLabel = ic.chestName && chestIconUrl(ic.chestName)
      ? chestLabelHtml(ic.chestName, esc(tGame(ic.label)), { size: 22 })
      : `🏆 ${esc(tGame(ic.label))}`;
    return stat(cardLabel, value, { sub, lead: true, title: cardTitle });
  }).join('');
  // ── catalog-vs-data mismatches ──
  // A rule that resolves to nothing renders as a column of zeros, which is
  // indistinguishable from a week nobody played — that is exactly how the
  // Ragnarok/Jörmungandr rename went unnoticed. Say so out loud instead.
  // A plain notice box (kit notesHtml): what doesn't match, said as facts.
  const configErrors = asList(cache.configErrors);
  const configWarnHtml = configErrors.length
    ? notesHtml([
      `<strong class="ev-config-title">${t("⚠ This event's chest list doesn't match the data")}</strong>`,
      ...configErrors.map((e) => {
        if (e.kind === 'source') {
          return t('Source filter <code>{declared}</code> matches no chest source, so the rule using it is switched off.', { declared: esc(e.declared) });
        }
        if (e.resolvedTo) {
          return t('<code>{declared}</code> is a stale spelling of <strong>{resolved}</strong> — the chests below <em>are</em> counted, but the catalog entry should be corrected.', { declared: esc(e.declared), resolved: esc(e.resolvedTo) });
        }
        return t('<code>{declared}</code> matches no chest, so its column reads 0. Either the name is wrong or the chest has never been scanned.', { declared: esc(e.declared) });
      }),
    ])
    : '';

  // Triumphal only: who held a Gold Pass in the cycle on screen, as the game
  // reported it (the API sends it only for that event). A cycle from before the
  // game history starts has no answer, so no count rather than a zero.
  // The count is of the clan as it is now, out of its members — the same
  // figure as Analytics' "Gold Pass now" / "last cycle". Holders are not a
  // subset of the participants (a pass holder may not have collected a Union
  // Chest yet), so "of N participants" read as 105 of 73. Rows of players who
  // have left still carry their badge.
  const goldPassIds = new Set(Array.isArray(cache.goldPass?.memberIds) ? cache.goldPass.memberIds : []);
  const rosterIds = new Set(activeMembers.map((m) => m.id));
  const goldPassHeld = rosterIds.size > 0 ? [...goldPassIds].filter((id) => rosterIds.has(id)).length : goldPassIds.size;
  const goldPassCard = cache.goldPass && cache.goldPass.basis !== 'none'
    ? stat(t('Gold Pass'), goldPassHeld.toLocaleString(), {
      sub: rosterIds.size > 0 ? tn(rosterIds.size, 'of {n} member', 'of {n} members') : '',
      title: cache.goldPass.basis === 'partial'
        ? t('Members the game showed with the Gold Pass in this cycle — only from part way in, when this site started reading it')
        : t('Members the game showed with the Gold Pass at some point in this cycle'),
    })
    : '';
  const goldPassTitle = t('Gold Pass in the cycle shown, as the game reported it');

  // Gifts of the Forest: who bought every Forest Chest the store sells in the
  // week, and the clan's Magic Seeds, both out of the members on the roster
  // now. Judged (all bought, all sent) only for one of the game's runs.
  const seedsShort = [];
  let forestCards = '';
  if (forest) {
    const onRoster = (id) => rosterIds.size === 0 || rosterIds.has(id);
    const limit = forest.chestLimit;
    const boughtAll = players.filter((p) => onRoster(p.memberId) && (p._ctotal || 0) >= limit).length;
    const rosterSub = rosterIds.size > 0 ? tn(rosterIds.size, 'of {n} member', 'of {n} members') : '';
    const seedRows = asList(forest.seeds);
    const seedsTotal = seedRows.reduce((s, r) => s + (r.sent || 0), 0);
    const judgedRows = seedRows.filter((r) => onRoster(r.memberId) && r.full != null);
    const sentAll = judgedRows.filter((r) => r.sent >= r.full).length;
    if (forest.judged) {
      // Short: below their week's full amount, or none sent at all (a member
      // whose research isn't read has no amount to judge, but none is none).
      const nameOf = new Map(activeMembers.map((m) => [m.id, m.name]));
      for (const r of seedRows) {
        if (!rosterIds.has(r.memberId)) continue;
        if (r.full != null ? r.sent < r.full : r.sent <= 0) seedsShort.push({ ...r, name: nameOf.get(r.memberId) || '' });
      }
      seedsShort.sort((a, b) => (a.sent - b.sent) || a.name.localeCompare(b.name));
    }
    forestCards = `${forest.judged
      ? stat(esc(t('Bought all {n}', { n: limit })), boughtAll.toLocaleString(), {
        sub: rosterSub, lead: true,
        title: t('Members who bought all {n} the {store} sells in a week', { n: limit, store: tGame('Seasonal store') }),
      })
      : ''}
      ${stat(esc(tGame('Magic Seeds')), esc(formatResourceCompact(SEEDS_SLUG, seedsTotal)), {
        sub: forest.judged && judgedRows.length ? esc(t('{n} of {total} sent all', { n: sentAll, total: judgedRows.length })) : '',
        title: t('{resource} the members sent the clan: {amount}', { resource: tGame('Magic Seeds'), amount: formatResourceAmount(SEEDS_SLUG, seedsTotal) }),
      })}`;
  }

  const totalPoints = merged ? gameRows.reduce((sum, r) => sum + (r.points || 0), 0) : (cache.totalPoints || 0);
  const statCards = `
    ${configWarnHtml}
    <div class="ev-stats">
      ${finishCards}
      ${vaultsCard}
      ${goldPassCard}
      ${forestCards}
      ${hasChests ? stat(t('Total Chests'), (cache.totalChests || 0).toLocaleString()) : ''}
      ${stat(t('Participants'), scoresMerged ? '—' : (merged ? merged.length : participantCount).toLocaleString(), { key: 'participants' })}
      ${scoresMerged || merged || chestPointsShown ? stat(t('Total Points'), scoresMerged ? '—' : bigPoints(totalPoints), { key: 'points', title: scoresMerged ? '' : totalPoints.toLocaleString() }) : ''}
      ${hasChests ? stat(t('Avg / Participant'), avgPer.toLocaleString()) : ''}
    </div>`;

  // ── optional level-distribution card (vaults) ──
  let levelCardHtml = '';
  if (cache.showLevelCard && Array.isArray(cache.levelCard) && cache.levelCard.length) {
    const levelHeader = cache.levelCardLabel ? tGame(cache.levelCardLabel) : tGame('Vault');
    const rows = cache.levelCard
      .map(
        (r) => `<tr>
          <td data-label="${esc(levelHeader)}" data-role="primary"><span class="mrow-name">${esc(tGame(r.label))}</span><span class="mrow-sub">${tn(r.participants || 0, '{n} player', '{n} players')}</span></td>
          <td data-label="${t('Players')}" class="col-num" data-role="hidden">${(r.participants || 0).toLocaleString()}</td>
          <td data-label="${t('Chests')}" class="col-num" data-role="metric">${(r.chests || 0).toLocaleString()}</td>
        </tr>`,
      )
      .join('');
    levelCardHtml = `
      <section class="ev-section" aria-labelledby="ev-levels-title">
        <h2 class="ev-section-title" id="ev-levels-title">${t('By level')}</h2>
        <div class="ui-table-card">
          <table class="table-responsive ui-table events-level-table">
            <colgroup><col class="col-level"><col class="col-num"><col class="col-num"></colgroup>
            <thead><tr><th>${esc(levelHeader)}</th><th class="num">${t('Players')}</th><th class="num">${t('Chests')}</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </section>`;
  }

  // ── per-player matrix ──
  // Merged (gameRun): the game's ranking in the Tin Man card's table
  // (rankedCardHtml) — Rank, Player, Points, Place (a run read from the
  // journal), the change against the run before (once the run is over),
  // Chests. Otherwise the chest table below.
  const showPlace = !!gameRun?.fromJournal;
  const showChange = !!gameRun && showsRunChange(gameRun);
  const colGroup = `<colgroup>
    <col class="col-caret"><col class="col-rank"><col class="col-member">
    ${matrixColumns.map(() => '<col class="col-num">').join('')}
    ${showEssence ? '<col class="col-num">' : ''}
    ${showSeeds ? '<col class="col-num">' : ''}
    ${totalShown ? '<col class="col-num">' : ''}${chestPointsShown ? '<col class="col-num">' : ''}
  </colgroup>`;

  const unresolvedTitle = (c) =>
    c.unresolvedReason === 'source'
      ? t('{column}: its source filter matches nothing, so this column is a config error, not a result.', { column: tGame(c.label) })
      : t("{column}: no chest in the database matches this column's name, so its zeros are a config error, not a result.", { column: tGame(c.label) });

  const headCols = matrixColumns
    .map((c) => {
      const key = `col:${c.key}`;
      const title = c.unresolved ? unresolvedTitle(c) : tGame(c.label);
      const mark = c.unresolved ? '<span class="events-unresolved-mark">!</span>' : '';
      return th(key, `${esc(tGame(c.label))}${mark}`, 'num', title);
    })
    .join('');

  // Informational Essence column header (Dark Omens only). Not a point column —
  // the title spells that out so nobody mistakes it for participation.
  const essenceHead = showEssence
    ? th('essence', t('Essence'), 'num', t('{resource} donated (from Resources) — informational, not counted in Points', { resource: tGame('Omen Essence') }))
    : '';

  // Gifts of the Forest's Magic Seeds column: what each member sent the clan
  // in the window, ✓ when it is all the week gives at their guards level.
  const seedsLabel = tGame('Magic Seeds');
  const seedsHead = showSeeds
    ? th('seeds', esc(seedsLabel), 'num', t("{resource} sent to the clan, from its ledger; ✓ all the week gives at the member's guards level", { resource: seedsLabel }))
    : '';
  // On a phone the seeds are the row's metric (a Forest Chest scores no
  // points in SK7, so Points would read 0 on every row); Points folds away.
  const seedsCellHtml = (memberId) => {
    const s = seedsById.get(memberId);
    const sent = s?.sent || 0;
    if (sent <= 0) return `<td data-label="${esc(seedsLabel)}" class="col-num ev-seeds-cell" data-role="metric"><span class="events-zero">—</span></td>`;
    const full = forest.judged && s.full != null ? s.full : null;
    const all = full != null && sent >= full;
    const title = full != null
      ? t('{sent} of {full}', { sent: formatResourceAmount(SEEDS_SLUG, sent), full: formatResourceAmount(SEEDS_SLUG, full) })
      : formatResourceAmount(SEEDS_SLUG, sent);
    const mark = all ? ` <span class="ev-seeds-all" aria-label="${esc(t('all sent'))}">✓</span>` : '';
    return `<td data-label="${esc(seedsLabel)}" class="col-num ev-seeds-cell" data-role="metric" title="${esc(title)}">${esc(formatResourceCompact(SEEDS_SLUG, sent))}${mark}</td>`;
  };

  const colspan = matrixColumns.length + 3 + (totalShown ? 1 : 0) + (chestPointsShown ? 1 : 0) + (showEssence ? 1 : 0) + (showSeeds ? 1 : 0);
  // One member's chest cells, a column each.
  const cellsFor = (row) => matrixColumns
            .map((c) => {
              const v = row.counts[c.key] || 0;
              // Unmarked: on mobile these per-chest-type columns are exactly
              // what the compact-row engine reveals in the tap-to-expand
              // panel (the richer native drill-down below is desktop-only).
              if (v <= 0) {
                // An unresolved column is always 0. Show "?" rather than the
                // em-dash so it can't be read as "this player earned none".
                const zero = c.unresolved
                  ? `<span class="events-unresolved" title="${esc(unresolvedTitle(c))}">?</span>`
                  : '<span class="events-zero">—</span>';
                return `<td data-label="${esc(tGame(c.label))}" class="col-num">${zero}</td>`;
              }
              // Aggregated columns (e.g. Dark Omens' Minor/Major/Epic) carry a
              // per-chest split — surface it as a hover tooltip so the combined
              // number stays explainable without expanding the row.
              const tip = columnBreakdownTip(c, row);
              // Gifts of the Forest: out of what the store sells in a week.
              const limit = forest?.judged ? `<span class="ev-of-limit">/${forest.chestLimit}</span>` : '';
              const cell = tip
                ? `<span class="events-combined" title="${esc(tip)}">${v.toLocaleString()}</span>`
                : `${v.toLocaleString()}${limit}`;
              return `<td data-label="${esc(tGame(c.label))}" class="col-num">${cell}</td>`;
            })
            .join('');
  const none = '<span class="events-zero">—</span>';
  const nameHtml = (row) => nameWithGoldPassHtml(
    row.memberId != null ? memberLink(row.memberId, row.memberName) : esc(playerName(row.memberName) || t('Unknown player')),
    goldPassIds.has(row.memberId) ? 'current' : null, goldPassTitle,
  );
  // A row of the game's ranking: rank, points, place, change, the run's chests.
  const chestsOfRow = (row) => matrixColumns.reduce((n, c) => n + (row.counts[c.key] || 0), 0);
  const chestSplit = (row) => matrixColumns.filter((c) => (row.counts[c.key] || 0) > 0)
    .map((c) => `${tGame(c.label)}: ${row.counts[c.key].toLocaleString()}`).join(' · ');
  const rankedRowHtml = (row) => {
    const g = row.game;
    const scored = (g?.points || 0) > 0;
    const place = scored ? placeText(g) : '';
    const change = scored && showChange ? runChangeHtml(g, gameRun, { compact: true }) : '';
    const chests = chestsOfRow(row);
    // The phone's line under the name: place, a real change, chests.
    const sub = [
      place ? esc(place) : '',
      scored && showChange && g.previousRunPoints ? runChangeHtml(g, gameRun) : '',
      hasChests ? esc(tn(chests, '{n} chest', '{n} chests')) : '',
    ].filter(Boolean).join(' · ');
    // Only a member on the roster opens the chest drill-down, and only where there are chests.
    const drill = row.memberId != null && hasChests;
    return `<tr class="${drill ? 'events-row' : ''}${youRowClass({ memberId: row.memberId })}"${drill ? ` data-member-id="${row.memberId}" data-member-name="${esc(row.memberName)}"` : ''}>
      <td data-role="lead">${scored && g.rank ? g.rank : none}</td>
      <td data-role="primary">${eventPersonHtml(row.memberId, row.memberName, nameHtml(row), sub)}</td>
      <td class="num" data-role="metric" data-label="${t('Points')}"${scored ? ` title="${g.points.toLocaleString()}"` : ''}>${scored ? `<strong>${formatCompact(g.points)}</strong>` : none}</td>
      ${showPlace ? `<td class="num" data-label="${t('Place')}">${place ? esc(place) : none}</td>` : ''}
      ${showChange ? `<td class="num" data-label="${t('Change')}">${change || none}</td>` : ''}
      ${hasChests ? `<td class="num" data-label="${t('Chests')}"${chests ? ` title="${esc(chestSplit(row))}"` : ''}>${chests ? chests.toLocaleString() : none}</td>` : ''}
    </tr>`;
  };
  // The ranking as the scored events show theirs (the Tin Man card): card
  // header with the "From the game" badge — the explanation in its tooltip —
  // the run on the hint line, then the table.
  const rankedCardHtml = () => {
    const changeTitle = showChange && gameRun.previousRun?.startsAt
      ? t('The change is against the run of {date}.', { date: formatDate(gameRun.previousRun.startsAt).slice(0, 10) })
      : '';
    const rows = pageRows.length
      ? pageRows.map(rankedRowHtml).join('')
      : `<tr><td colspan="${3 + (showPlace ? 1 : 0) + (showChange ? 1 : 0) + (hasChests ? 1 : 0)}" class="empty-state-cell">${t('No participation in this timeframe.')}</td></tr>`;
    return `
    <div class="card tinman-card">
      <div class="card-header">
        <div class="events-title">
          <h2>${t('{event} scores', { event: esc(tGame(cache.name)) })} <span class="tinman-game-badge" title="${esc(rankingCopy(gameRun))}">${t('From the game')}</span></h2>
          <span class="card-header-hint">${runStatusHtml(gameRun)} · <span title="${esc(formatDate(gameRun.readAt))}">${esc(t('Read {time}', { time: formatRelativeTime(gameRun.readAt) }))}</span></span>
        </div>
      </div>
      ${gameRun.partial ? `<p class="muted-copy tinman-note">${esc(t('In a normal kingdom the game lists only the top 1,000 of each group, so members below that show only their chests.'))}</p>` : ''}
      ${readEarlyMinutes(gameRun) ? `<p class="muted-copy tinman-note">${esc(tn(readEarlyMinutes(gameRun), 'Last read {n} minute before this run ended: points scored after that are not in.', 'Last read {n} minutes before this run ended: points scored after that are not in.'))}</p>` : ''}
      <div class="card-body">
        <div class="events-scroll">
          <table class="table-responsive tinman-table ev-ranked-table">
            <colgroup><col class="col-rank"><col class="col-member"><col class="col-num">${showPlace ? '<col class="col-place">' : ''}${showChange ? '<col class="col-num">' : ''}${hasChests ? '<col class="col-chests">' : ''}</colgroup>
            <thead><tr>
              ${th('rank', t('Rank'))}
              ${th('name', t('Player'))}
              ${th('points', t('Points'), 'num', t("The event's own points, from the game"))}
              ${showPlace ? `<th scope="col" class="num">${t('Place')}</th>` : ''}
              ${showChange ? `<th scope="col" class="num" title="${esc(changeTitle)}">${t('Change')}</th>` : ''}
              ${hasChests ? th('total', t('Chests'), 'num', t('Chests collected in the run')) : ''}
            </tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
        ${pagination}
      </div>
    </div>`;
  };
  const classicRowHtml = (row) => {
          const cells = cellsFor(row);
          let essenceCell = '';
          if (showEssence) {
            const ev = essenceByMember.get(row.memberId) || 0;
            essenceCell = ev <= 0
              ? `<td data-label="${t('Essence')}" class="col-num"><span class="events-zero">—</span></td>`
              : `<td data-label="${t('Essence')}" class="col-num" title="${esc(formatResourceAmount(ESSENCE_SLUG, ev))}">${esc(formatResourceCompact(ESSENCE_SLUG, ev))}</td>`;
          }
          const seedsCell = showSeeds ? seedsCellHtml(row.memberId) : '';
          return `<tr class="events-row${youRowClass({ memberId: row.memberId })}" data-member-id="${row.memberId ?? ''}" data-member-name="${esc(row.memberName)}">
            <td class="caret-col" data-role="hidden"><span class="caret">▸</span></td>
            <td data-label="${t('Rank')}" data-role="lead">${row._rank}</td>
            <td data-label="${t('Player')}" data-role="primary">${eventPersonHtml(row.memberId, row.memberName, nameWithGoldPassHtml(memberLink(row.memberId, row.memberName), goldPassIds.has(row.memberId) ? 'current' : null, goldPassTitle), tn(row._ctotal || 0, '{n} chest', '{n} chests'))}</td>
            ${cells}
            ${essenceCell}
            ${seedsCell}
            ${totalShown ? `<td data-label="${t('Total')}" class="col-num" data-role="${chestPointsShown || showSeeds ? 'hidden' : 'metric'}">${(row._ctotal || 0).toLocaleString()}</td>` : ''}
            ${chestPointsShown ? `<td data-label="${t('Points')}" class="col-num" data-role="${showSeeds ? 'hidden' : 'metric'}">${(row.countablePoints || 0).toLocaleString()}</td>` : ''}
          </tr>`;
  };
  const body = pageRows.length === 0
    ? `<tr><td colspan="${colspan}" class="empty-state-cell">${t('No participation in this timeframe.')}</td></tr>`
    : pageRows.map((row) => classicRowHtml(row)).join('');

  const pagination = total > PAGE_SIZE
    ? `<div class="pagination">
        <button class="btn btn-tight" data-events-page="prev" ${page <= 1 ? 'disabled' : ''}>${t('← Prev')}</button>
        <span class="pagination-info">${t('Page {page} of {pages}', { page, pages: totalPages })} · ${tn(total, '{n} participant', '{n} participants', { n: total })}</span>
        <button class="btn btn-tight" data-events-page="next" ${page >= totalPages ? 'disabled' : ''}>${t('Next →')}</button>
      </div>`
    : '';

  // ── did-not-participate: active members with no chests in this event/window ──
  const participantIds = new Set((merged || chestPlayers).map((p) => p.memberId));
  const nonParticipants = activeMembers.filter((m) => !participantIds.has(m.id));
  const npBody = nonParticipants.length
    ? `<div class="events-np-list">${nonParticipants
        .map((m) => `<span class="events-np-item">${memberLink(m.id, m.name)}</span>`)
        .join('')}</div>`
    : `<p class="empty-state">${t('Every active member participated.')}</p>`;
  // Collapsed by default; data-section-key keeps its open state stable across
  // re-renders, and nonParticipantsOpen preserves it across in-place repaints.
  // Gifts of the Forest: not participating is buying none in the store.
  const npTitle = forest
    ? t('Bought no {chest} ({count})', { chest: tGame('Forest Chest'), count: nonParticipants.length })
    : t('Did not participate ({count})', { count: nonParticipants.length });
  // …and who sent less than the week's Magic Seeds (one run on screen only).
  const seedsShortHtml = forest?.judged ? `
    <details class="card card-collapsible" data-section-key="events-seeds-short"${seedsShortOpen ? ' open' : ''}>
      <summary class="card-header"><h2>${t('{resource} not all sent ({count})', { resource: esc(seedsLabel), count: seedsShort.length })}</h2></summary>
      <div class="card-body">${seedsShort.length
        ? `<div class="events-np-list">${seedsShort.map((r) => `<span class="events-np-item">${memberLink(r.memberId, r.name)}<span class="ev-np-note">${r.sent <= 0
          ? esc(t('none'))
          : r.full != null
            ? esc(t('{sent} of {full}', { sent: formatResourceCompact(SEEDS_SLUG, r.sent), full: formatResourceCompact(SEEDS_SLUG, r.full) }))
            : esc(formatResourceCompact(SEEDS_SLUG, r.sent))}</span></span>`).join('')}</div>`
        : `<p class="empty-state">${t('Every active member sent all of theirs.')}</p>`}</div>
    </details>` : '';
  const nonParticipantsHtml = `
    <details class="card card-collapsible" data-section-key="events-nonparticipants"${nonParticipantsOpen ? ' open' : ''}>
      <summary class="card-header"><h2>${npTitle}</h2></summary>
      <div class="card-body">${npBody}</div>
    </details>${seedsShortHtml}`;

  // An epic event's run on screen without the game's ranking: the game ranks
  // nobody until the run ends (its Clan members tab answers every member at
  // 0), and the ranking is read from the journal then — say when, or that it
  // hasn't been yet, above the chests (the user, Dec 21 2026: "no ranking
  // points on Shadow Invasion?" while its run was live). A ranking read with
  // none of the clan in it (a normal kingdom's groups list their top 1,000:
  // CWB's Doomsday of Dec 20) says that instead.
  const epicRun = !hasScores && !merged && win.from && win.to && gameStandings?.run?.rankedAtEnd ? gameStandings.run : null;
  const awaitedNote = !epicRun ? '' : epicRun.live && epicRun.endsAt
    ? t("The game's ranking for this run is read when it ends, in {time}.", { time: timeLeftUntil(epicRun.endsAt) })
    : epicRun.fromJournal
      ? t("None of the clan's members is in the game's ranking for this run.")
      : t("The game's ranking for this run hasn't been read yet.");

  // An event without chests (Armageddon, Shadow Invasion) and no ranking from
  // the game for the window: nothing to list — say why, in one sentence.
  const participantsHtml = !hasChests && !merged
    ? emptyHtml(t("No ranking from the game for this run: an epic event's ranking is read from the game when it ends."))
    : merged
    ? `
    ${eventSeriesCardHtml()}
    ${levelCardHtml}
    ${rankedCardHtml()}
    ${nonParticipantsHtml}`
    : `
    ${eventSeriesCardHtml()}
    ${levelCardHtml}
    <section class="ev-section" aria-labelledby="ev-players-title">
      <h2 class="ev-section-title" id="ev-players-title">${t('Participants ({count})', { count: participantCount })}</h2>
      ${awaitedNote ? `<p class="ui-copy">${esc(awaitedNote)}</p>` : ''}
      <div class="ui-table-card">
        <table class="table-responsive ui-table events-table">
          ${colGroup}
          <thead><tr>
            <th class="caret-col"></th>
            ${th('rank', t('Rank'))}
            ${th('name', t('Player'))}
            ${headCols}
            ${essenceHead}
            ${seedsHead}
            ${totalShown ? th('total', t('Total'), 'num', totalTitle) : ''}
            ${chestPointsShown ? th('points', t('Points'), 'num') : ''}
          </tr></thead>
          <tbody>${body}</tbody>
        </table>
        ${pagination}
      </div>
    </section>
    ${nonParticipantsHtml}`;

  // Events with their own scores split the page: Scores (the card plus Ancients'
  // "Below target") and Participants (everything chest-based), one choice of
  // two — the kit's segmented control — so neither has to be scrolled past.
  // The scores card is the game's per-summon / per-day view of the run
  // (data/event-scores.ts), so a scores event has no separate game card.
  const hasVaults = currentEventKey === VAULTS_EVENT_KEY;
  // The run chart and (Ancients) the By-level card stay above the scores
  // table; "Below target" and "Did not participate" fold under it.
  const scoresPanel = `${eventSeriesCardHtml()}${levelCardHtml}<div class="tinman-mount"></div><div class="tinman-below-mount"></div><div class="tinman-idle-mount"></div>`;
  // One table for the run — the scores with chests, else the chests — and
  // Ancients' Vaults and Hits beside it.
  const mainView = scoresMerged ? 'scores' : 'participants';
  eventsView = hasVaults && (eventsView === 'vaults' || eventsView === 'hits') ? eventsView : mainView;
  const viewItems = [
    // Dark Omens' scores card holds all three of its rankings (Essence,
    // Damage, Restoration of Balance) since Dec 2026.
    scoresMerged
      ? { value: 'scores', label: t('Scores') }
      : { value: 'participants', label: t('Participants ({count})', { count: participantCount }) },
    ...(hasVaults ? [{ value: 'vaults', label: t('Vaults ({count})', { count: vaultsCount(vaultsData) }) }] : []),
    ...(hasVaults ? [{ value: 'hits', label: t('Hits ({count})', { count: hitPlayersCount(hitsData) }) }] : []),
  ];
  const viewsHtml = hasScores
    ? `${viewItems.length > 1 ? `<div class="ev-views">${segHtml({ label: t('Show'), items: viewItems, current: eventsView, attr: 'ev-view' })}</div>` : ''}
      <div class="ev-panel" data-ev-panel="${mainView}"${eventsView === mainView ? '' : ' hidden'}>${scoresMerged ? scoresPanel : participantsHtml}</div>
      ${hasVaults ? `<div class="ev-panel ev-vaults" data-ev-panel="vaults"${eventsView === 'vaults' ? '' : ' hidden'}></div>` : ''}
      ${hasVaults ? `<div class="ev-panel ev-hits" data-ev-panel="hits"${eventsView === 'hits' ? '' : ' hidden'}></div>` : ''}`
    : `${merged ? '' : '<div class="game-standings-mount"></div>'}${participantsHtml}`;

  // The event's own name and line, with the timeframe control beside them;
  // the page title above stays the shell's ("Events").
  const desc = tGame(cache.description) || '';
  const planned = plannedRun(scoresMerged);
  el.innerHTML = `<div class="ev">
    ${eventTabsHtml(currentEventKey)}
    <section class="ev-head" aria-labelledby="ev-name">
      <div class="ev-title">
        <h2 class="ev-name" id="ev-name">${esc(tGame(cache.name))}</h2>
        ${desc ? `<p class="ui-copy">${esc(desc)}</p>` : ''}
      </div>
      <div class="ev-when">${controlsHtml}</div>
    </section>
    ${statCards}
    ${planned ? '<div class="tinman-plan-mount"></div>' : ''}
    ${viewsHtml}
  </div>`;

  centreCurrentTab(el);
  wire(el);
  wireViews(el);
  // Not merged (All time, or a window the game has no points for): the newest
  // run's standings card, while it has points — a run of zeros says nothing.
  if (!hasScores && !merged && gameRows.some((r) => r.points > 0)) mountGameStandings(el.querySelector('.game-standings-mount'), gameStandings);
  if (planned) mountPlannedTargets(el.querySelector('.tinman-plan-mount'), planned).catch(() => { /* signed out: the shell handles it */ });
  if (hasVaults) mountVaults(el.querySelector('.ev-vaults'), { data: vaultsData, members: activeMembers, to: periodWindow().to });
  if (hasVaults) mountHits(el.querySelector('.ev-hits'), { data: hitsData, members: activeMembers, to: periodWindow().to });
  if (scoresMerged) {
    // The tiles take the run's participants and points from the scores.
    const setStat = (key, value) => {
      const tile = el.querySelector(`[data-ev-stat="${key}"]`);
      const big = tile?.querySelector('.ui-big');
      if (!big) return;
      big.textContent = key === 'points' ? bigPoints(value) : value.toLocaleString();
      tile.title = key === 'points' ? value.toLocaleString() : '';
    };
    mountTinmanScores(el.querySelector('.tinman-mount'), {
      event: currentEventKey,
      date: scoresDateForSelection(),
      belowEl: el.querySelector('.tinman-below-mount'),
      idleEl: el.querySelector('.tinman-idle-mount'),
      members: activeMembers,
      chests: {
        columns: matrixColumns.map((c) => ({ key: c.key, label: c.label })),
        // Every chest of the run, Vault and Golden Guardian included: what the
        // member collected, not the participation count of the chest table.
        byMember: new Map(players.filter((pl) => pl.memberId != null).map((pl) => [pl.memberId, {
          name: pl.memberName,
          counts: pl.counts || {},
          total: matrixColumns.reduce((n, c) => n + ((pl.counts || {})[c.key] || 0), 0),
        }])),
      },
      onSummary: (sum) => {
        setStat('participants', sum.participants);
        setStat('points', sum.points);
      },
    })
      .catch(() => { /* the card reports its own load failure */ });
  }
}

/**
 * Ancients, on the newest run: the run whose targets are set ahead — the one on
 * while it has no scores yet (they start on its second day, and the scores
 * card has its own Targets), else the next one.
 */
function plannedRun(hasScoresCard) {
  if (currentEventKey !== 'ancients' || occSel !== 0 || !occurrences.length) return null;
  const now = occurrences[0];
  const run = now.isCurrent && !hasScoresCard ? now : nextRun;
  return run?.scoresDate ? { date: run.scoresDate, label: run.label, next: run !== now } : null;
}

// Which run's pasted scores to show: the selected occurrence's scoresDate,
// 'all' when the aggregate view is on (scores are per run), or null — the
// newest run — when the calendar feed is down and there are no occurrences.
function scoresDateForSelection() {
  if (!occurrences.length) return null;
  if (occSel === 'all') return 'all';
  const occ = occurrences[occSel] || occurrences[0];
  return occ?.scoresDate || null;
}

function wire(el) {
  // Remember the non-participants section's open state across in-place
  // repaints (timeframe/sort/pagination don't go through the router).
  const np = el.querySelector('details[data-section-key="events-nonparticipants"]');
  if (np) np.addEventListener('toggle', () => { nonParticipantsOpen = np.open; });
  const short = el.querySelector('details[data-section-key="events-seeds-short"]');
  if (short) short.addEventListener('toggle', () => { seedsShortOpen = short.open; });

  // Expandable participant rows — click anywhere on a row (except the member
  // link) to drill into exactly which chests that member collected.
  el.querySelectorAll('tr.events-row').forEach((row) => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('a')) return;  // let the member link navigate
      // On phones the compact-row engine reveals this member's per-chest-type
      // counts in a clean inline panel; the wide native drill-down table below
      // overflows the viewport, so it stays desktop-only.
      if (window.matchMedia('(max-width: 640px)').matches) return;
      toggleParticipantRow(row);
    });
  });

  el.querySelectorAll('th.sortable').forEach((th) => {
    if (th.closest('.ev-vaults') || th.closest('.ev-hits')) return;  // the Vaults and Hits views sort their own tables
    th.addEventListener('click', () => {
      const key = th.dataset.sortKey;
      // Toggle what the table on screen is sorted by.
      sort = shownSort.key === key
        ? { key, dir: shownSort.dir === 'asc' ? 'desc' : 'asc' }
        // Name/rank default ascending; numeric/date columns descending.
        : { key, dir: (key === 'name' || key === 'rank') ? 'asc' : 'desc' };
      page = 1;
      paint();
    });
  });

  el.querySelectorAll('[data-events-page]').forEach((btn) => {
    btn.addEventListener('click', () => {
      page += btn.dataset.eventsPage === 'next' ? 1 : -1;
      if (page < 1) page = 1;
      paint();
    });
  });

  // The fixed Week / Month / Year / All scrubber (events with no schedule).
  if (!occurrences.length) {
    wirePeriodScrubber(el, {
      onPeriod: async (p) => {
        period = p;
        periodOffset = 0;
        page = 1;
        await reload();
      },
      onStep: async (delta) => {  // +1 = earlier
        periodOffset = Math.max(0, periodOffset + delta);
        page = 1;
        await reload();
      },
    });
  }

  // Occurrence selector: ← older (index+1), → newer (index-1); newest-first.
  // From "All time" the arrows drop back into the list — → newest, ← oldest.
  el.querySelectorAll('[data-occ-nav]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const next = btn.dataset.occNav === 'next';
      if (occSel === 'all') {
        occSel = next ? 0 : occurrences.length - 1;
      } else {
        occSel += next ? -1 : 1;
        if (occSel < 0) occSel = 0;
        if (occSel > occurrences.length - 1) occSel = occurrences.length - 1;
      }
      page = 1;
      await reload();
    });
  });

  // One run | All time (the kit's segmented control): All time aggregates
  // every run; One run goes back to the newest.
  el.querySelectorAll('[data-ev-occ]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const want = btn.dataset.evOcc === 'all' ? 'all' : 0;
      if ((want === 'all') === (occSel === 'all')) return;
      occSel = want;
      page = 1;
      await reload();
    });
  });
}

// Scores | Participants: show one panel, remember the pick (reload() reuses it
// for the next run, falling back to Participants on a run with no scores).
function wireViews(el) {
  el.querySelectorAll('[data-ev-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.evView;
      if (key === eventsView) return;
      eventsView = key;
      eventsViewPick = key;
      el.querySelectorAll('[data-ev-view]').forEach((b) => {
        const on = b.dataset.evView === key;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', String(on));
      });
      el.querySelectorAll('[data-ev-panel]').forEach((p) => { p.hidden = p.dataset.evPanel !== key; });
    });
  });
}

// Expand/collapse a participant row to show that member's chest breakdown for
// the current event + timeframe (grouped by chest name + source), mirroring
// the chest-detail drill-down. One row open at a time.
async function toggleParticipantRow(row) {
  const tbody = row.parentElement;
  if (!tbody) return;
  const caret = row.querySelector('.caret');

  if (row.classList.contains('expanded')) {
    const next = row.nextElementSibling;
    if (next && next.classList.contains('events-detail-row')) next.remove();
    row.classList.remove('expanded');
    if (caret) caret.textContent = '▸';
    return;
  }

  // Collapse any other open row first.
  tbody.querySelectorAll('tr.events-detail-row').forEach((el) => el.remove());
  tbody.querySelectorAll('tr.events-row.expanded').forEach((el) => {
    el.classList.remove('expanded');
    const c = el.querySelector('.caret');
    if (c) c.textContent = '▸';
  });

  row.classList.add('expanded');
  if (caret) caret.textContent = '▾';

  const memberId = row.dataset.memberId || '';
  const memberName = row.dataset.memberName || '';
  const detail = document.createElement('tr');
  detail.className = 'events-detail-row';
  detail.innerHTML = `<td colspan="${row.cells.length}"><div class="events-detail-inner">${t('Loading…')}</div></td>`;
  row.after(detail);

  const { from, to } = periodWindow();
  const qs = new URLSearchParams();
  if (from) qs.set('from', from);
  if (to) qs.set('to', to);

  let resp;
  try {
    // The chests' pictures (loadGameArt never rejects).
    [resp] = await Promise.all([
      api(`/events/${encodeURIComponent(currentEventKey)}/member/${encodeURIComponent(memberId)}?${qs}`),
      loadGameArt(),
    ]);
  } catch {
    resp = null;
  }
  const inner = detail.querySelector('.events-detail-inner');
  if (!inner) return;
  const rows = resp && Array.isArray(resp.rows) ? resp.rows : [];
  if (!rows.length) {
    inner.innerHTML = `<div class="empty-state"><p>${t('No chests in this timeframe.')}</p></div>`;
    return;
  }
  const bodyHtml = rows
    .map((r) => `<tr>
      <td>${chestLabelHtml(r.chestName, `<a class="member-link" href="${chestHash(r.chestName, 'all')}">${esc(tGame(r.chestName))}</a>`, { size: 20, source: r.source })}</td>
      <td>${r.source ? sourceLink(r.source) : '—'}</td>
      <td class="num">${(r.chests || 0).toLocaleString()}</td>
      <td class="num">${(r.points || 0).toLocaleString()}</td>
      <td class="history-date">${r.lastSeen ? formatDate(r.lastSeen) : '—'}</td>
    </tr>`)
    .join('');
  inner.innerHTML = `
    <div class="chest-history-header">${t('What {name} collected', { name: esc(playerName(memberName)) })}</div>
    <table class="chest-history-table">
      <thead><tr><th>${t('Chest')}</th><th>${t('Source')}</th><th class="num">${t('Count')}</th><th class="num">${t('Points')}</th><th>${t('Last received')}</th></tr></thead>
      <tbody>${bodyHtml}</tbody>
    </table>`;
}

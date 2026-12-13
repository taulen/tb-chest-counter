// Might page — clan power tracking.
//
// Three cards, top to bottom:
//   1. Clan total might over time (with the headcount behind each point, so a
//      jump from recruiting is distinguishable from a jump from growth).
//   2. Interactive comparison: pick any number of members, see their curves on
//      one chart, optionally shaded with the event windows that ran in the same
//      period so you can see what a Trials week actually did to people's might.
//      The shading and the tooltip's event lines come from the same resolved
//      spans (eventBandSpans) — a band always names itself on hover.
//   3. Ranking table — current might and its change.
//
// Data comes from /api/might: every scan records each member's might and hero
// level as the game reports them (game-protocol/member-sync.ts); older days
// are the daily snapshots the retired screenshot reader took. Nothing here
// touches ChestTracker data.
//
// INTERACTION RULE: nothing on this page re-renders the whole page. Ticking a
// member fetches that one member's series and redraws one canvas (unticking
// fetches nothing); changing the timeframe redraws two; filtering the member
// list touches no network at all. The first
// version rebuilt every card on every click, which threw away scroll position
// and flashed the page — full re-render happens only on genuine navigation.

import { api } from '../lib/api.js';
import { $, esc, formatDate, formatDateShort, formatGameDayShort, memberLink } from '../lib/ui.js';
import { readToken } from '../lib/theme.js';
import { describeChart, clearChartTable } from '../lib/chart-a11y.js';
import { guardsCellHtml, nameWithGoldPassHtml } from '../lib/guards-format.js';
import { t, tn, tGame, playerName, playerNameIncludes } from '../lib/i18n.js';
import { sortableThHtml } from '../lib/sort-headers.js';
import {
  mightWindowButtonsHtml, mightDeltaTitle, getMightWindow, setMightWindow, mightWindowParams, mightDeltaQuery,
} from '../lib/might-window.js';
import { youRowAttr } from '../lib/state.js';

// Charts tracked individually so a redraw destroys only the one it replaces —
// Chart.js snapshots colours at construction, so they're rebuilt (not restyled)
// on themechange, same as analytics.js.
const charts = { totals: null, compare: null, member: null, ingots: null };

function destroyChart(key) {
  try { charts[key]?.destroy(); } catch (_) { /* already destroyed */ }
  charts[key] = null;
}

function destroyAllCharts() {
  for (const key of Object.keys(charts)) destroyChart(key);
}

/** Points behind the member-page chart, kept for a theme redraw. That chart is
 *  mounted by members.js, so it exists without this page's `state`. */
let memberChartPoints = null;

document.addEventListener('themechange', () => {
  // Handled before the state guard below: the member card is the one chart in
  // here that can be on screen while the Might page itself was never rendered.
  if (memberChartPoints && $('#memberMightChart')) drawMemberMightChart(memberChartPoints);
  if (!state) return;
  destroyChart('totals');
  destroyChart('compare');
  drawTotalsChart();
  drawCompareChart();
});

// ─── Page state ───────────────────────────────────────────────

/**
 * Windows for the member-page chart, which shares a header line with the trend
 * pill and so needs shorter labels than the clan charts above. `0` is the
 * member's whole history.
 *
 * It used to have no selector and no window at all — it asked for everything,
 * which was fine while might tracking was days old and would quietly become a
 * multi-year line. 30 days is the default because that's the horizon a clan
 * actually acts on; the rest are there for the long view.
 */
const MEMBER_WINDOW_OPTIONS = [
  { days: 1, label: t('24h') },
  { days: 7, label: t('7d') },
  { days: 30, label: t('30d') },
  { days: 90, label: t('90d') },
  { days: 0, label: t('All') },
];
let memberWindowDays = 30;
/** Set once the operator clicks a window themselves — see buildMemberMightCard. */
let memberWindowExplicit = false;

/** Members pre-selected on first open. */
const DEFAULT_SELECTION = 5;

/** The page's one timeframe — the selector in the top card drives every card:
 *  the stats, both charts, the event bands and the ranking's Change column.
 *  Shared with the Members page through lib/might-window.js. */
let windowId = getMightWindow();
/** Rolling span the charts draw for the selected window. */
const windowDays = () => mightWindowParams(windowId).days;
let selectedIds = [];
/** memberId → colour slot, held for as long as the member stays ticked. A
 *  line's colour used to be its index in the selection, so unticking one
 *  member repainted every line after it. New picks take the lowest free slot. */
const colorSlots = new Map();
/** Fetched series for the current window, by memberId. Unticking keeps the
 *  entry, so ticking the same member again costs no request. */
let seriesCache = { days: 0, byId: new Map() };
let showEvents = true;
let memberFilter = '';

/** Fetched data + the host element, so surgical updates can find their targets. */
let state = null;
let hostEl = null;

function chartTokens() {
  return {
    grid: readToken('--chart-grid'),
    tick: readToken('--chart-tick'),
    tooltipBg: readToken('--chart-tooltip-bg'),
    tooltipText: readToken('--chart-tooltip-text'),
    tooltipBorder: readToken('--chart-tooltip-border'),
    accentGold: readToken('--accent-gold'),
    // Second series on the member chart (hero level). Blue against the gold is
    // the widest-separating pair the theme offers — ΔE 33+ under protanopia and
    // tritanopia in both light and dark, where two warm hues would collapse.
    accentBlue: readToken('--accent-blue'),
    valueLabel: readToken('--chart-value-label'),
  };
}

/**
 * Line colours for the comparison chart.
 *
 * Deliberately a fixed hue ramp rather than the theme's bar tokens: those are
 * tuned as single-series fills and only give four distinguishable options,
 * while this chart needs up to a dozen lines telling apart at a glance. Hues
 * are spread unevenly (not a flat 360/n) to keep adjacent entries apart, and
 * the fixed 65% lightness / 70% saturation reads on both the light parchment
 * and the OLED background.
 */
const SERIES_HUES = [42, 205, 145, 320, 265, 15, 175, 95, 240, 350, 60, 285];
function seriesColor(i, alpha = 1) {
  if (i < SERIES_HUES.length) return `hsla(${SERIES_HUES[i]}, 70%, 65%, ${alpha})`;
  // Past the hand-picked twelve: golden-angle hues, alternating lighter and
  // darker, so line 13 never reuses line 1's colour. Fewer of these are
  // pairwise distinct, but the ticked row in the list still says which is which.
  const hue = Math.round((SERIES_HUES[0] + i * 137.508) % 360);
  return `hsla(${hue}, 70%, ${i % 2 === 0 ? 55 : 75}%, ${alpha})`;
}

function formatMight(n) {
  if (n === null || n === undefined) return '—';
  return Number(n).toLocaleString('en-US');
}

/** Compact form for axis ticks: 1.2B / 340M / 12M. */
function formatMightShort(n) {
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(abs >= 1e10 ? 0 : 1)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(abs >= 1e7 ? 0 : 1)}M`;
  if (abs >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(n);
}

function formatDelta(delta) {
  if (delta === null || delta === undefined) return { text: '—', cls: 'progress-flat', arrow: '' };
  if (delta === 0) return { text: '±0', cls: 'progress-flat', arrow: '—' };
  if (delta > 0) return { text: `+${formatMight(delta)}`, cls: 'progress-up', arrow: '▲' };
  return { text: formatMight(delta), cls: 'progress-down', arrow: '▼' };
}

/**
 * Members with a reading, strongest first.
 *
 * /might/overview returns the roster in name order (it's built from
 * getAllMembers, which is `ORDER BY name`), so "Top 5" and the default
 * selection have to sort here — slicing the raw array gave the first five
 * members alphabetically, which looked like the feature was picking at random.
 */
function rankedRows() {
  const rows = state?.overview?.rows ?? [];
  return rows.filter((r) => r.might !== null).sort((a, b) => b.might - a.might);
}

// ─── Fetching ─────────────────────────────────────────────────

/** Replace the selection wholesale (first open, Top N, Clear): slots restart
 *  from the first colour in the given order. */
function setSelection(ids) {
  selectedIds = [...ids];
  colorSlots.clear();
  selectedIds.forEach((id, i) => colorSlots.set(id, i));
}

function toggleSelected(id) {
  if (selectedIds.includes(id)) {
    selectedIds = selectedIds.filter((x) => x !== id);
    colorSlots.delete(id);
    return;
  }
  const used = new Set(colorSlots.values());
  let slot = 0;
  while (used.has(slot)) slot++;
  colorSlots.set(id, slot);
  selectedIds = [...selectedIds, id];
}

const memberColor = (id) => seriesColor(colorSlots.get(id) ?? 0);

/**
 * Fetch the series of every selected member not cached yet — on a toggle,
 * that's just the member ticked. Resolves false when the window changed while
 * the request was out: that response belongs to the old window and is dropped.
 */
async function loadMissingSeries() {
  const days = windowDays();
  if (seriesCache.days !== days) seriesCache = { days, byId: new Map() };
  const cache = seriesCache;
  const missing = selectedIds.filter((id) => !cache.byId.has(id));
  if (missing.length === 0) return true;
  const res = await api(`/might/compare?memberIds=${missing.join(',')}&days=${days}`)
    .catch(() => ({ series: [] }));
  if (cache !== seriesCache) return false;
  for (const s of Array.isArray(res?.series) ? res.series : []) cache.byId.set(s.memberId, s);
  // A member with no readings in the window comes back absent; remember that
  // too, or every redraw would ask again.
  for (const id of missing) if (!cache.byId.has(id)) cache.byId.set(id, null);
  return true;
}

/** Selected members' series in ranking order — the legend reads like the list. */
function selectedSeries() {
  const selected = new Set(selectedIds);
  return rankedRows()
    .filter((r) => selected.has(r.memberId))
    .map((r) => seriesCache.byId.get(r.memberId))
    .filter((s) => s && s.points.length > 0);
}

function fetchOverview() {
  return api(`/might/overview?${mightDeltaQuery(windowId)}`);
}

function fetchEvents() {
  if (!showEvents) return Promise.resolve({ windows: [] });
  return api(`/might/events?days=${windowDays()}`).catch(() => ({ windows: [] }));
}

// ─── Full render (navigation only) ────────────────────────────

export async function renderMight(el) {
  hostEl = el;
  windowId = getMightWindow();
  // Destroy before the innerHTML swap: replacing the markup removes the
  // canvases out from under any live Chart instances.
  destroyAllCharts();
  el.innerHTML = `<div class="card"><div class="card-body"><div class="empty-state"><p>${t('Loading might data…')}</p></div></div></div>`;

  const [overview, totals, events, guards] = await Promise.all([
    fetchOverview(),
    api(`/might/totals?days=${windowDays()}`),
    fetchEvents(),
    // Optional: a failure only leaves the Guards column out.
    api('/guards/overview').catch(() => null),
  ]);
  const guardsByMember = new Map(
    (Array.isArray(guards?.rows) ? guards.rows : []).map((r) => [r.memberId, r]),
  );

  state = {
    overview,
    guardsByMember,
    totals: Array.isArray(totals?.totals) ? totals.totals : [],
    events: Array.isArray(events?.windows) ? events.windows : [],
  };

  const rows = Array.isArray(overview?.rows) ? overview.rows : [];
  const ranked = rankedRows();

  // Drop ids that no longer resolve (member removed, clan switched).
  const valid = new Set(rows.map((r) => r.memberId));
  for (const id of selectedIds) if (!valid.has(id)) toggleSelected(id);
  // Default to the strongest few so the chart says something on first open.
  // Only when nothing is selected, so it never fights the user's own picks.
  if (selectedIds.length === 0 && ranked.length > 0) {
    setSelection(ranked.slice(0, DEFAULT_SELECTION).map((r) => r.memberId));
  }

  if (ranked.length === 0) {
    el.innerHTML = renderEmptyState();
    return;
  }

  // A fresh visit refetches: readings may have landed since the cache filled.
  seriesCache = { days: 0, byId: new Map() };
  await loadMissingSeries();

  el.innerHTML = `
    ${renderHeaderCard()}
    ${renderTotalsCard()}
    ${renderCompareCard()}
    <div id="mightTableHost">${renderTableCard(rows, guardsByMember)}</div>
  `;

  drawTotalsChart();
  drawCompareChart();
  wireControls(el);
}

function renderEmptyState() {
  return `<div class="card">
    <div class="card-header"><h2>${t('Member Might')}</h2></div>
    <div class="card-body card-body-padded">
      <div class="empty-state">
        <p>${t('No might history yet.')}</p>
        <p class="muted-copy">${t('Every scan records each member\'s might from the game, so the first readings land with the next scan.')}</p>
      </div>
    </div>
  </div>`;
}

// ─── Cards ────────────────────────────────────────────────────

/** Window-dependent, so it's re-rendered in place when the timeframe changes. */
function headerStatsHtml() {
  const totals = state.totals;
  const newest = totals.length > 0 ? totals[totals.length - 1] : null;
  const oldest = totals.length > 0 ? totals[0] : null;
  const clanDelta = newest && oldest && totals.length > 1
    ? newest.totalMight - oldest.totalMight
    : null;
  const d = formatDelta(clanDelta);
  const days = state.overview?.daysCollected ?? 0;
  // Compact headlines (7.3B), the exact figure on hover and in the sub line:
  // "7,319,795,165" at the headline size spilled out of the card on phones,
  // the same reason the member Might card is compact.
  const deltaShort = clanDelta === null || clanDelta === 0 ? d.text : `${clanDelta > 0 ? '+' : ''}${formatMightShort(clanDelta)}`;

  return `<div class="stats-grid">
    <div class="stat-card">
      <div class="label">${t('Clan Might')}</div>
      <div class="value" title="${newest ? formatMight(newest.totalMight) : ''}">${newest ? formatMightShort(newest.totalMight) : '—'}</div>
      <div class="sub">${newest ? `${formatMight(newest.totalMight)} · ${tn(newest.memberCount, '{n} member counted', '{n} members counted', { n: newest.memberCount })}` : ''}</div>
    </div>
    <div class="stat-card">
      <div class="label">${t('Change over window')}</div>
      <div class="value ${d.cls}" title="${esc(d.text)}">${d.arrow} ${deltaShort}</div>
      <div class="sub">${oldest && newest && totals.length > 1 ? `${esc(oldest.gameDate)} → ${esc(newest.gameDate)}` : t('Needs two or more days')}</div>
    </div>
    <div class="stat-card">
      <div class="label">${t('Days Collected')}</div>
      <div class="value">${days.toLocaleString()}</div>
      <div class="sub">${t('one snapshot per game day')}</div>
    </div>
  </div>`;
}

function renderHeaderCard() {
  const last = state.overview?.lastCapture;
  // The page's timeframe lives here, at the top, because it drives every card
  // below — it used to sit on the totals chart and looked like that chart's alone.
  return `<div class="card">
    <div class="card-header leaderboard-header">
      <div class="events-title">
        <h2>${t('Member Might')}</h2>
        <span class="card-header-hint">
          ${last ? t('Last read {date} · game day {day}', { date: esc(formatDate(last.capturedAt)), day: esc(last.gameDate) }) : t('Never captured')}
        </span>
      </div>
      <div class="period-selector" id="mightWindow">${windowSelectorHtml()}</div>
    </div>
    <div class="card-body card-body-padded" id="mightHeaderStats">${headerStatsHtml()}</div>
  </div>`;
}

function windowSelectorHtml() {
  return mightWindowButtonsHtml(windowId, (o) => `data-might-window="${o.id}"`);
}

function renderTotalsCard() {
  return `<div class="card">
    <div class="card-header">
      <h2>${t('Clan Might Over Time')}</h2>
    </div>
    <div class="card-body card-body-padded">
      <div class="chart-container"><canvas id="mightTotalsChart"></canvas></div>
    </div>
  </div>`;
}

/**
 * The member picker: the ranking as a checklist beside the chart, one member
 * per line, scrolling on its own.
 *
 * Every member keeps its place whatever is ticked — the list never reorders
 * on a click, so the eye doesn't have to find a name again. A ticked row
 * carries its line's colour, which is what ties the list to the chart.
 *
 * It replaces a wrapping cloud of name chips: unordered to the eye, a few
 * rows of it cut off behind "Show all", and the ticked names lifted out into
 * a row of their own, so a name jumped away the moment it was clicked.
 */
function pickRowHtml(r, rank) {
  const on = selectedIds.includes(r.memberId);
  const style = on ? ` style="--series:${memberColor(r.memberId)}"` : '';
  return `<li><label class="might-pick-row${on ? ' is-on' : ''}"${style}>
    <input type="checkbox" data-might-toggle="${r.memberId}"${on ? ' checked' : ''}>
    <span class="might-pick-rank">${rank}</span>
    <span class="might-pick-name">${esc(playerName(r.name))}</span>
    <span class="might-pick-value">${formatMightShort(r.might)}</span>
  </label></li>`;
}

function pickListHtml() {
  const filter = memberFilter.trim().toLowerCase();
  const rows = rankedRows()
    .map((r, i) => ({ r, rank: i + 1 }))
    .filter(({ r }) => !filter || playerNameIncludes(r.name, filter));
  return rows.length === 0
    ? `<li class="might-pick-empty muted-copy">${t('No members match.')}</li>`
    : rows.map(({ r, rank }) => pickRowHtml(r, rank)).join('');
}

function compareChartHtml() {
  return selectedIds.length === 0
    ? `<div class="empty-state"><p>${t('Tick members in the list to compare them.')}</p></div>`
    : '<canvas id="mightCompareChart"></canvas>';
}

function renderCompareCard() {
  return `<div class="card">
    <div class="card-header leaderboard-header">
      <h2>${t('Compare Members')}</h2>
      <div class="might-compare-controls">
        <label class="might-toggle-label"
               title="${t('Shade the days a clan-calendar event was running, behind the curves. Hover any point to see which.')}">
          <input type="checkbox" id="mightShowEvents" ${showEvents ? 'checked' : ''}>
          ${t('Highlight event days')}
        </label>
        <button class="btn btn-tight" data-might-action="clear">${t('Clear')}</button>
        <button class="btn btn-tight" data-might-action="top">${t('Top {count}', { count: DEFAULT_SELECTION })}</button>
      </div>
    </div>
    <div class="card-body card-body-padded">
      <p class="muted-copy mb-12">
        ${t('Pick any members to overlay their might curves. The gold bands are days a clan-calendar event was running — hover any point to see which ones. A curve that steepens inside a band tells you that event moved the needle.')}
      </p>
      <div class="might-compare">
        ${/* Its own cell: describeChart puts the "Show data as table" fold right
              after the chart container, which would otherwise take the list's column. */''}
        <div class="might-compare-plot">
          <div class="chart-container might-compare-chart" id="mightCompareHost">${compareChartHtml()}</div>
        </div>
        <div class="might-picker">
          <input type="search" id="mightMemberFilter" class="input"
                 placeholder="${t('Filter members…')}" aria-label="${t('Filter members…')}" value="${esc(memberFilter)}">
          <ul class="might-pick-list" id="mightPickList" aria-label="${t('Members')}">${pickListHtml()}</ul>
        </div>
      </div>
    </div>
  </div>`;
}

/** Ranking table sort. Rank is the might rank whatever the sort, so sorting by
 *  Change still shows each member's standing rather than renumbering 1..n. */
let tableSort = { key: 'might', dir: 'desc' };

/** Sort value per column; null sorts last in both directions — "no reading"
 *  isn't the same as zero. */
function tableSortValue(r, key, guardsByMember) {
  switch (key) {
    case 'name': return (r.name || '').toLowerCase();
    case 'might':
    case 'rank': return r.might;
    case 'delta': return r.delta;
    case 'guards': return guardsByMember.get(r.memberId)?.guards?.level ?? null;
    case 'hero': return r.heroLevel || null;
    case 'lastSeen': return r.lastSeen ? Date.parse(r.lastSeen) : null;
    default: return null;
  }
}

function setTableSort(key) {
  tableSort = tableSort.key === key
    ? { key, dir: tableSort.dir === 'asc' ? 'desc' : 'asc' }
    // Rank's natural order is 1 first, which is might descending.
    : { key, dir: key === 'name' || key === 'rank' ? 'asc' : 'desc' };
  const table = $('#mightTableHost');
  if (table) table.innerHTML = renderTableCard(state.overview?.rows ?? [], state.guardsByMember);
}

function renderTableCard(rows, guardsByMember = new Map()) {
  const showGuards = [...guardsByMember.values()].some((g) => g.guards);
  const byMight = [...rows].sort((a, b) => {
    if (a.might === null && b.might === null) return (a.name || '').localeCompare(b.name || '');
    if (a.might === null) return 1;
    if (b.might === null) return -1;
    return b.might - a.might;
  });
  const rankOf = new Map(byMight.map((r, i) => [r.memberId, r.might === null ? null : i + 1]));
  // Rank ascending is might descending, so it flips the sign.
  const mul = (tableSort.dir === 'desc' ? -1 : 1) * (tableSort.key === 'rank' ? -1 : 1);
  const ranked = [...byMight].sort((a, b) => {
    const va = tableSortValue(a, tableSort.key, guardsByMember);
    const vb = tableSortValue(b, tableSort.key, guardsByMember);
    if (va === null && vb === null) return 0;
    if (va === null) return 1;
    if (vb === null) return -1;
    return va < vb ? -mul : va > vb ? mul : 0;
  });
  const th = (key, label, className = '', title = '') =>
    sortableThHtml({ key, labelHtml: label, sortState: tableSort, className, title });

  // The column only appears once a hero level has actually been read, rather
  // than sitting there full of dashes.
  const showHero = rows.some((r) => r.heroLevel);

  return `<div class="card">
    <div class="card-header">
      <h2>${t('Might Ranking')}</h2>
      <span class="card-header-hint">${tn(windowDays(), 'Change measured over ~{n} days', 'Change measured over ~{n} days', { n: windowDays() })}</span>
    </div>
    <div class="card-body">
      <table class="table-responsive might-table"><colgroup>
        <col class="col-rank">
        <col class="col-member">
        <col class="col-metric">
        <col class="col-metric">
        ${showGuards ? '<col class="col-guards">' : ''}
        ${showHero ? '<col class="col-metric">' : ''}
        <col class="col-date">
      </colgroup><thead><tr>
        ${th('rank', t('Rank'))}${th('name', t('Member'))}${th('might', t('Might'), 'num')}${th('delta', t('Change'), 'num')}
        ${showGuards ? th('guards', t('Guards'), 'num', t('{guardsmen} tier from their research, as the game reports it — hover a value for when it was read', { guardsmen: tGame('Guardsmen') })) : ''}
        ${showHero ? th('hero', t('Hero Level'), 'num') : ''}
        ${th('lastSeen', t('Last Seen'))}
      </tr></thead><tbody>
        ${ranked.map((r) => {
          const d = formatDelta(r.delta);
          const g = guardsByMember.get(r.memberId);
          return `<tr${youRowAttr({ memberId: r.memberId })}>
            <td data-label="${t('Rank')}" data-role="lead">${rankOf.get(r.memberId) ?? '—'}</td>
            <td data-label="${t('Member')}" data-role="primary"><span class="mrow-name">${nameWithGoldPassHtml(memberLink(r.memberId, r.name), g?.goldPass)}</span></td>
            ${/* The reading's own game day qualifies the number, not the member, so
                  it rides on the Might cell instead of occupying a column — on a
                  daily sweep it's the same date for the whole roster, and the header
                  card already states it once. */''}
            <td data-label="${t('Might')}" data-role="metric" class="num"${r.gameDate ? ` title="${t('Read on game day {date}', { date: esc(r.gameDate) })}"` : ''}>${formatMight(r.might)}</td>
            ${/* Change, Hero Level and Last Seen stay unmarked so the mobile
                  compact-row engine reveals them in the expand panel. */''}
            <td data-label="${t('Change')}" class="num ${d.cls}" title="${esc(mightDeltaTitle(r))}">${d.arrow} ${d.text}</td>
            ${showGuards ? `<td data-label="${t('Guards')}" class="num">${guardsCellHtml(g?.guards)}</td>` : ''}
            ${showHero ? `<td data-label="${t('Hero Level')}" class="num">${r.heroLevel ? r.heroLevel.toLocaleString('en-US') : '—'}</td>` : ''}
            ${/* Date only — the time never carried information here and it wrapped
                  the whole row onto two lines. */''}
            <td data-label="${t('Last Seen')}">${formatDateShort(r.lastSeen)}</td>
          </tr>`;
        }).join('')}
      </tbody></table>
    </div>
  </div>`;
}

// ─── Charts ───────────────────────────────────────────────────

function baseLineOptions(tok, yTitle) {
  return {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { display: false },
      tooltip: {
        backgroundColor: tok.tooltipBg,
        titleColor: tok.tooltipText,
        bodyColor: tok.tooltipText,
        borderColor: tok.tooltipBorder,
        borderWidth: 1,
        callbacks: { label: (ctx) => `${ctx.dataset.label}: ${formatMight(ctx.parsed.y)}` },
      },
    },
    scales: {
      x: { ticks: { color: tok.tick, maxRotation: 0, autoSkipPadding: 16 }, grid: { color: tok.grid } },
      y: {
        title: { display: !!yTitle, text: yTitle, color: tok.tick },
        ticks: { color: tok.tick, callback: (v) => formatMightShort(v) },
        grid: { color: tok.grid },
      },
    },
  };
}

function drawTotalsChart() {
  const canvas = $('#mightTotalsChart');
  if (!canvas || !state || state.totals.length === 0) return;
  const tok = chartTokens();
  const labels = state.totals.map((d) => d.gameDate);
  const opts = baseLineOptions(tok, t('Total might'));
  // Headcount rides along in the tooltip: the same total means something very
  // different at 48 members than at 52.
  opts.plugins.tooltip.callbacks.afterBody = (items) => {
    const point = state.totals[items[0].dataIndex];
    return point ? tn(point.memberCount, '{n} member(s) counted', '{n} member(s) counted', { n: point.memberCount }) : '';
  };

  destroyChart('totals');
  charts.totals = new Chart(canvas, {
    type: 'line',
    data: {
      labels,
      datasets: [{
        label: t('Clan might'),
        data: state.totals.map((d) => d.totalMight),
        borderColor: tok.accentGold,
        backgroundColor: tok.accentGold,
        borderWidth: 2,
        pointRadius: labels.length > 60 ? 0 : 2,
        tension: 0.2,
        fill: false,
      }],
    },
    options: opts,
  });
  describeChart(charts.totals, { caption: t('Clan total might over time') });
}

function drawCompareChart() {
  destroyChart('compare');
  const host = $('#mightCompareHost');
  if (!host || !state) return;
  // Swap between canvas and empty state in place rather than re-rendering the card.
  host.innerHTML = compareChartHtml();
  const canvas = $('#mightCompareChart');
  const series = selectedSeries();
  if (!canvas || series.length === 0) {
    clearChartTable(host);
    return;
  }

  const tok = chartTokens();
  // Union of every date any selected member has a reading for, so a member who
  // joined mid-window lines up correctly instead of being shifted left.
  const allDates = [...new Set(series.flatMap((s) => s.points.map((p) => p.gameDate)))].sort();
  const datasets = series.map((s) => {
    const byDate = new Map(s.points.map((p) => [p.gameDate, p.might]));
    return {
      label: s.name,
      memberId: s.memberId,
      // null (not 0) for a missing day — spanGaps joins across it rather than
      // drawing a cliff down to zero that never happened.
      data: allDates.map((d) => (byDate.has(d) ? byDate.get(d) : null)),
      borderColor: memberColor(s.memberId),
      backgroundColor: memberColor(s.memberId),
      borderWidth: 2,
      pointRadius: allDates.length > 60 ? 0 : 2,
      tension: 0.2,
      spanGaps: true,
      fill: false,
    };
  });

  const opts = baseLineOptions(tok, t('Might'));
  // A legend click unticks the member. Chart.js's own click only hides the
  // line, leaving it ticked in the list but missing from the chart.
  opts.plugins.legend = {
    display: true,
    labels: { color: tok.tick, usePointStyle: true, boxWidth: 8 },
    onClick: (_ev, item, legend) => {
      const id = legend.chart.data.datasets[item.datasetIndex]?.memberId;
      if (id === undefined) return;
      toggleSelected(id);
      syncPickRow(id);
      drawCompareChart();
    },
    onHover: (ev) => { ev.native.target.style.cursor = 'pointer'; },
    onLeave: (ev) => { ev.native.target.style.cursor = ''; },
  };

  const spans = showEvents ? eventBandSpans(allDates, state.events) : [];
  // Name the bands on hover. Shading alone told you *that* something ran, never
  // what — which made the bands read as decoration rather than as the reason a
  // curve bends. Empty string (not an empty array) on a day with no event, so
  // Chart.js adds no blank line.
  opts.plugins.tooltip.callbacks.afterBody = (items) => {
    const lines = eventsAtIndex(spans, items[0]?.dataIndex);
    return lines.length === 0
      ? ''
      : ['', tn(lines.length, 'Event this day:', 'Events this day:'), ...lines.map((l) => `  ${l}`)];
  };

  charts.compare = new Chart(canvas, {
    type: 'line',
    data: { labels: allDates, datasets },
    options: opts,
    plugins: spans.length > 0 ? [eventBandsPlugin(spans)] : [],
  });
  describeChart(charts.compare, { caption: t('Might of the selected members over time') });
}

/**
 * Event windows resolved to x-axis category indices, ascending by start.
 *
 * The single source of truth for both the shading and the tooltip's event
 * lines, which is the point of it existing: whatever gets painted is exactly
 * what gets named, so a band can never sit under a hovered point that claims no
 * event ran. Computed once per draw rather than per frame — the plugin redraws
 * on every hover.
 *
 * `fromDay`/`toDay` arrive as game-day strings already snapped to the 17:00
 * reset (see the /might/events route), and the x axis is a list of game days,
 * so this is a string comparison rather than timestamp math. YYYY-MM-DD sorts
 * lexicographically, hence the plain `>=` / `<=` scan.
 *
 * A window overhanging either end of the chart clamps to that edge instead of
 * vanishing. One falling entirely between two sampled days (possible only where
 * the snapshot has a gap) is dropped — there is no point to attach it to, and a
 * band with nothing to hover is worse than none.
 */
function eventBandSpans(dates, windows) {
  if (!Array.isArray(windows) || windows.length === 0 || dates.length === 0) return [];
  const spans = [];
  for (const w of windows) {
    const fromDay = typeof w.fromDay === 'string' ? w.fromDay : '';
    const toDay = typeof w.toDay === 'string' ? w.toDay : '';
    if (!fromDay || !toDay) continue;
    let i0 = -1;
    let i1 = -1;
    for (let i = 0; i < dates.length; i++) {
      if (i0 < 0 && dates[i] >= fromDay) i0 = i;
      if (dates[i] <= toDay) i1 = i;
    }
    if (i0 < 0 || i1 < i0) continue;
    spans.push({ name: w.name ? tGame(w.name) : t('Event'), label: w.label || '', i0, i1 });
  }
  return spans;
}

/** Distinct events covering one x-axis index, in chart order. Two different
 *  events can overlap on a day, so this is a list, not a lookup. */
function eventsAtIndex(spans, index) {
  // An index-mode tooltip over a chart with gaps can hand back no items at all;
  // without this every span would match, since `undefined` loses both comparisons.
  if (!Number.isFinite(index)) return [];
  const seen = new Set();
  const out = [];
  for (const s of spans) {
    if (index < s.i0 || index > s.i1) continue;
    const line = s.label ? `${s.name} · ${s.label}` : s.name;
    if (seen.has(line)) continue;
    seen.add(line);
    out.push(line);
  }
  return out;
}

/**
 * Inline Chart.js plugin that shades resolved event spans behind the lines.
 *
 * Written as a plugin rather than pulling in chartjs-plugin-annotation because
 * the offline Docker image rules out fetching another library, and this needs
 * exactly one shape.
 */
function eventBandsPlugin(spans) {
  return {
    id: 'mightEventBands',
    beforeDatasetsDraw(chart) {
      if (spans.length === 0) return;
      const { ctx, chartArea, scales } = chart;
      const x = scales.x;

      ctx.save();
      for (const s of spans) {
        const left = x.getPixelForValue(s.i0);
        const right = x.getPixelForValue(s.i1);
        // A single-day event collapses to zero width; give it a visible sliver.
        const width = Math.max(3, right - left);

        ctx.fillStyle = 'hsla(42, 70%, 55%, 0.10)';
        ctx.fillRect(left, chartArea.top, width, chartArea.bottom - chartArea.top);
        ctx.fillStyle = 'hsla(42, 70%, 55%, 0.55)';
        ctx.fillRect(left, chartArea.top, 1, chartArea.bottom - chartArea.top);
      }
      ctx.restore();
    },
  };
}

// ─── Surgical updates ─────────────────────────────────────────

/** Rewrite the list, keeping its scroll position — Clear and Top N mustn't
 *  throw the reader back to the top. A filter change resets it on purpose. */
function repaintPickList({ keepScroll = true } = {}) {
  const list = $('#mightPickList');
  if (!list) return;
  const top = list.scrollTop;
  list.innerHTML = pickListHtml();
  list.scrollTop = keepScroll ? top : 0;
}

/** Restyle the one row a toggle touched, in place; its neighbours keep their
 *  colours, so nothing else in the list needs touching. */
function syncPickRow(id) {
  const input = $(`#mightPickList input[data-might-toggle="${id}"]`);
  const row = input?.closest('.might-pick-row');
  if (!row) return;
  const on = selectedIds.includes(id);
  input.checked = on;
  row.classList.toggle('is-on', on);
  if (on) row.style.setProperty('--series', memberColor(id));
  else row.style.removeProperty('--series');
}

/** Selection changed: fetch whatever isn't cached, redraw just that chart.
 *  Unticking needs no request, so the line goes at once. */
async function refreshCompare() {
  if (await loadMissingSeries()) drawCompareChart();
}

/** Timeframe changed: everything on the page is window-scoped — totals,
 *  events, series and the ranking's Change column — so all of it refetches. */
async function changeWindow(id) {
  if (id === windowId) return;
  windowId = id;
  setMightWindow(id);

  const selector = $('#mightWindow');
  if (selector) selector.innerHTML = windowSelectorHtml();

  const [totals, events, seriesCurrent, overview] = await Promise.all([
    api(`/might/totals?days=${windowDays()}`).catch(() => ({ totals: [] })),
    fetchEvents(),
    loadMissingSeries(),
    fetchOverview().catch(() => null),
  ]);
  // Another click landed while these were in flight; its own fetch will paint.
  if (id !== windowId || !seriesCurrent) return;
  state.totals = Array.isArray(totals?.totals) ? totals.totals : [];
  state.events = Array.isArray(events?.windows) ? events.windows : [];
  if (overview && Array.isArray(overview.rows)) state.overview = overview;

  const stats = $('#mightHeaderStats');
  if (stats) stats.innerHTML = headerStatsHtml();
  const table = $('#mightTableHost');
  if (table) table.innerHTML = renderTableCard(state.overview?.rows ?? [], state.guardsByMember);
  repaintPickList();
  drawTotalsChart();
  drawCompareChart();
}

function wireControls(el) {
  // Delegated to the page container, which SURVIVES an innerHTML swap — so it
  // must be attached exactly once or every render would stack another listener
  // and one checkbox click would fire repeatedly.
  if (el.dataset.mightWired !== '1') {
    el.dataset.mightWired = '1';

    el.addEventListener('click', (ev) => {
      const windowPick = ev.target.closest('button[data-might-window]')?.dataset.mightWindow;
      if (windowPick) return void changeWindow(windowPick);

      const sortKey = ev.target.closest('.might-table th[data-sort-key]')?.dataset.sortKey;
      if (sortKey) return void setTableSort(sortKey);

      const action = ev.target.closest('button[data-might-action]')?.dataset.mightAction;
      if (action === 'clear' || action === 'top') {
        setSelection(action === 'top' ? rankedRows().slice(0, DEFAULT_SELECTION).map((r) => r.memberId) : []);
        repaintPickList();
        return void refreshCompare();
      }
    });

    el.addEventListener('change', (ev) => {
      const toggle = ev.target.closest('input[data-might-toggle]');
      if (toggle) {
        const id = Number.parseInt(toggle.dataset.mightToggle, 10);
        if (!Number.isFinite(id)) return;
        toggleSelected(id);
        syncPickRow(id);
        return void refreshCompare();
      }

      if (ev.target.id !== 'mightShowEvents') return;
      showEvents = ev.target.checked === true;
      // Bands need the windows; fetch them the first time they're switched on.
      if (showEvents && state.events.length === 0) {
        fetchEvents().then((events) => {
          state.events = Array.isArray(events?.windows) ? events.windows : [];
          drawCompareChart();
        });
      } else {
        drawCompareChart();
      }
    });

    el.addEventListener('input', (ev) => {
      if (ev.target.id !== 'mightMemberFilter') return;
      memberFilter = ev.target.value;
      // The list only — no network, and the input keeps focus.
      repaintPickList({ keepScroll: false });
    });
  }
}

/**
 * Might data for one member's page: headline stat cards plus, when there's enough
 * history, a trend chart with its own window selector. The chart carries hero
 * level as a second series whenever the window holds one — see
 * drawMemberMightChart for why that shares this card instead of getting its own.
 *
 * Returns `{ statsHtml, html, draw }`. `statsHtml` holds Might / Hero Level stat
 * cards for the top strip and appears from the very FIRST capture — a single reading
 * is a perfectly good current value even though it can't be charted. `html` is the
 * chart card and is empty until there are two points, since a one-point line is
 * worse than no chart. `draw` must run after the HTML is mounted (Chart.js needs a
 * live canvas) and is a no-op when there's no chart.
 *
 * Returns null only when the member has no might data at all.
 */
export async function buildMemberMightCard(memberId) {
  const first = await fetchMemberMight(memberId, memberWindowDays);
  if (!first) return null;
  const current = first.latest ?? first.points[first.points.length - 1] ?? null;
  if (!current) return null;

  // Hero level only shows when it has actually been read — an empty card would
  // just be noise.
  // Compact headline, exact figure underneath. A stat card is min 160px wide with
  // 18px padding, so ~124px of room — and "1,310,381,155" at the 28px headline size
  // needs closer to 220px. Scaling the headline keeps it consistent with every other
  // stat card on the page while the 11px sub line carries full precision.
  const statsHtml = `
    <div class="stat-card">
      <div class="label">${t('Might')}</div>
      <div class="value" title="${formatMight(current.might)}">${formatMightShort(current.might)}</div>
      <div class="sub stat-sub-exact" title="${current.gameDate ? t('{might} · game day {date}', { might: formatMight(current.might), date: esc(current.gameDate) }) : formatMight(current.might)}">${formatMight(current.might)}${current.gameDate ? ` · ${esc(formatGameDayShort(current.gameDate))}` : ''}</div>
    </div>
    ${current.heroLevel ? `
    <div class="stat-card">
      <div class="label">${t('Hero Level')}</div>
      <div class="value">${current.heroLevel.toLocaleString('en-US')}</div>
      <div class="sub">${t('read from the game')}</div>
    </div>` : ''}`;
  const statsOnly = { statsHtml, html: '', draw: () => {} };

  // Fewer than two readings in the selected window. Two very different causes,
  // so find out which before deciding what to show: a member who simply has no
  // history yet gets no card (a one-point line is worse than no chart), while
  // one whose readings all predate the window keeps the card — otherwise the
  // window selector disappears along with it and there's no way back to a
  // wider one. Until the operator picks a window themselves, that case widens
  // silently; once they have, an explicit choice is honoured even when empty.
  let points = first.points;
  let days = memberWindowDays;
  let emptyWindow = false;
  if (points.length < 2 && days !== 0) {
    const all = await fetchMemberMight(memberId, 0);
    if (!all || all.points.length < 2) return statsOnly;
    if (memberWindowExplicit) emptyWindow = true;
    else { points = all.points; days = 0; }
  } else if (points.length < 2) {
    return statsOnly;
  }

  const html = `<div class="card" id="memberMightCard">${memberMightCardInner(points, current, days, emptyWindow)}</div>`;
  const draw = () => {
    drawMemberMightChart(points);
    wireMemberMightWindow(memberId);
    // members.js re-renders the whole member view when the operator flips a
    // history tab, which remounts this card's original HTML. If they had
    // changed the window since, that render is stale — refresh it in place.
    // Guarded on `explicit` so the silent widen above can't re-trigger itself.
    if (memberWindowExplicit && memberWindowDays !== days) {
      refreshMemberMightCard(memberId, memberWindowDays);
    }
  };
  return { statsHtml, html, draw };
}

/**
 * Gold Ingots on the member's Might tab: the current value (public in the game,
 * player record field 17) and the game day's last reading per day. Storage
 * began on 2026-11-17 (v110), so until a second day exists the card is the
 * figure and a note — a one-point line says nothing. Null when the member is
 * not linked to a game player or no value has been read.
 */
export async function buildMemberIngotsCard(memberId) {
  let res;
  try {
    res = await api(`/game/members/${memberId}/gold-ingots`);
  } catch {
    return null;
  }
  if (!res?.linked || res.current === null || res.current === undefined) return null;
  const points = Array.isArray(res.points) ? res.points : [];
  const first = points[0];
  const last = points[points.length - 1];
  const changed = points.length >= 2 ? last.goldIngots - first.goldIngots : null;
  const d = formatDelta(changed);
  const name = tGame('Gold Ingots');
  const hint = points.length >= 2
    ? t('{n} now · since {date}', { n: formatMight(res.current), date: esc(first.gameDate) })
    : t('{n} now', { n: formatMight(res.current) });

  const html = `<div class="card" id="memberIngotsCard">
    <div class="card-header">
      <h2>${esc(name)}</h2>
      <div class="might-trend">
        ${changed !== null ? `<span class="might-trend-pill ${d.cls}" title="${esc(t('{change} from {from} to {to}', { change: d.text, from: first.gameDate, to: last.gameDate }))}">
          <span class="might-trend-arrow">${d.arrow}</span><span class="might-trend-amount">${d.text}</span></span>` : ''}
        <span class="card-header-hint">${hint}</span>
      </div>
    </div>
    <div class="card-body card-body-padded">
      ${points.length >= 2
        ? '<div class="chart-container chart-container--compact"><canvas id="memberIngotsChart"></canvas></div>'
        : `<p class="muted-copy">${esc(t('One reading per game day is kept from {date}; the line appears from the second day.', { date: points[0]?.gameDate ?? '2026-11-17' }))}</p>`}
    </div>
  </div>`;

  const draw = () => {
    const canvas = $('#memberIngotsChart');
    if (!canvas || points.length < 2) return;
    const tok = chartTokens();
    const opts = baseLineOptions(tok, '');
    opts.plugins.tooltip.callbacks.label = (ctx) => `${name}: ${formatMight(ctx.parsed.y)}`;
    // Ingots are tens of thousands, not billions: the might axis's "12k" rounds
    // 11,500 and 12,000 to the same label. Whole numbers up to a million.
    opts.scales.y.ticks.callback = (v) => (Math.abs(v) >= 1e6 ? formatMightShort(v) : Number(v).toLocaleString('en-US'));
    opts.scales.y.ticks.precision = 0;
    destroyChart('ingots');
    charts.ingots = new Chart(canvas, {
      type: 'line',
      data: {
        labels: points.map((p) => p.gameDate),
        datasets: [{
          label: name,
          data: points.map((p) => p.goldIngots),
          borderColor: tok.accentGold,
          backgroundColor: tok.accentGold,
          borderWidth: 2,
          pointRadius: points.length > 60 ? 0 : 2,
          tension: 0.2,
          fill: false,
        }],
      },
      options: opts,
    });
    describeChart(charts.ingots, { caption: t("This member's Gold Ingots per game day") });
  };
  return { html, draw };
}

/** One member's history for a window. `days` of 0 asks for everything. */
async function fetchMemberMight(memberId, days) {
  try {
    const res = await api(`/might/member/${memberId}${days > 0 ? `?days=${days}` : ''}`);
    return {
      points: Array.isArray(res?.points) ? res.points : [],
      latest: res?.latest ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * Header + body of the member might card, for a given set of points. Split out
 * of buildMemberMightCard so a window change can re-render the card in place
 * instead of re-rendering the member page around it.
 *
 * `current` is the member's latest reading regardless of window (that's what
 * "now" means); the trend is measured between the ENDS OF THE WINDOW, so it
 * always describes exactly the line that's drawn.
 */
function memberMightCardInner(points, current, days, emptyWindow) {
  const oldest = points[0];
  const newest = points[points.length - 1];
  const changed = emptyWindow ? null : newest.might - oldest.might;
  const d = formatDelta(changed);

  // The trend used to be one muted grey line, which buried the number the card
  // exists to show. It's now a tinted up/down pill carrying the absolute delta
  // plus the percentage it represents — might figures are large enough that
  // "+4,467,650" alone gives no sense of scale. A flat reading gets no
  // percentage: "±0 · ±0.0%" says the same thing twice.
  const pct = changed && oldest.might > 0
    ? `${changed > 0 ? '+' : '−'}${(Math.abs(changed) / oldest.might * 100).toFixed(1)}%`
    : null;
  const trendTitle = emptyWindow
    ? t('No readings in this window')
    : t('{change} from {from} to {to}', { change: d.text, from: oldest.gameDate, to: newest.gameDate });

  // Span of what is actually drawn, not the window that was asked for. Might
  // tracking is young on most installs, so a 30-day window routinely holds four
  // days of readings — and the chart's category axis plots only the days that
  // exist, so claiming "30 days" over five points would be a plain lie.
  const spanDays = emptyWindow ? 0
    : Math.round((Date.parse(`${newest.gameDate}T00:00:00Z`) - Date.parse(`${oldest.gameDate}T00:00:00Z`)) / 86_400_000);
  const spanLabel = emptyWindow
    ? t('no readings in this window')
    : tn(spanDays, 'last {n} day', 'last {n} days', { n: spanDays });

  const windowButtons = MEMBER_WINDOW_OPTIONS
    .map((o) => `<button class="btn btn-tight ${o.days === days ? 'active' : ''}" data-member-might-days="${o.days}">${o.label}</button>`)
    .join('');

  return `
    <div class="card-header">
      <h2>${hasHeroLevel(points) ? t('Might &amp; Hero Level') : t('Might')}</h2>
      <div class="might-trend">
        <span class="might-trend-pill ${d.cls}" title="${esc(trendTitle)}">
          <span class="might-trend-arrow">${d.arrow}</span>
          <span class="might-trend-amount">${d.text}</span>
          ${pct ? `<span class="might-trend-pct">${pct}</span>` : ''}
        </span>
        <span class="card-header-hint">${t('{might} now · {span}', { might: formatMight(current.might), span: esc(spanLabel) })}</span>
        <div class="period-selector" id="memberMightWindow">${windowButtons}</div>
      </div>
    </div>
    <div class="card-body card-body-padded">
      ${emptyWindow
        ? `<div class="empty-state"><p>${t('No readings in this window. Pick a wider one.')}</p></div>`
        : `<div class="chart-container chart-container--compact${hasHeroLevel(points) ? ' chart-container--legend' : ''}"><canvas id="memberMightChart"></canvas></div>`}
    </div>`;
}

/** True when at least one reading in the window carries a hero level. */
function hasHeroLevel(points) {
  return points.some((p) => p.heroLevel !== null && p.heroLevel !== undefined);
}

/**
 * The member chart: might over time, with hero level layered on a second scale
 * when it has been read.
 *
 * Two y-scales on one plot is normally the wrong answer — it lets the reader
 * infer meaning from where the lines cross, which is an artefact of the two
 * ranges and nothing else. It is deliberate here because the alternative was a
 * second card for a series that is a handful of integers, and two things defuse
 * the usual failure: hero level is drawn STEPPED and dashed, so it reads as
 * "held this level from here to here" rather than as a slope that could track
 * the might curve, and the legend names the axis each line belongs to instead of
 * leaving the mapping to be guessed. If a third measure ever wants in, that's
 * the point to split the card rather than add a third scale.
 */
function drawMemberMightChart(points) {
  const canvas = $('#memberMightChart');
  if (!canvas) return;
  memberChartPoints = points;
  const tok = chartTokens();
  const withHero = hasHeroLevel(points);
  const opts = baseLineOptions(tok, '');

  const datasets = [{
    label: withHero ? t('Might (left)') : t('Might'),
    data: points.map((p) => p.might),
    borderColor: tok.accentGold,
    backgroundColor: tok.accentGold,
    borderWidth: 2,
    pointRadius: points.length > 60 ? 0 : 2,
    tension: 0.2,
    fill: false,
    yAxisID: 'y',
  }];

  if (withHero) {
    datasets.push({
      label: t('Hero level (right)'),
      // Missing readings stay null and are spanned, not zeroed: a day without a
      // hero level is a gap in knowledge — plotting 0 would draw a cliff down to
      // level zero and back.
      data: points.map((p) => (p.heroLevel ?? null)),
      borderColor: tok.accentBlue,
      backgroundColor: tok.accentBlue,
      borderWidth: 2,
      borderDash: [4, 3],
      pointRadius: points.length > 60 ? 0 : 2,
      stepped: true,
      spanGaps: true,
      fill: false,
      yAxisID: 'y1',
    });

    // With two series identity can't be colour-only, and with two scales the
    // reader also has to know which line is measured against which side — both
    // are carried by the dataset labels above.
    opts.plugins.legend = {
      display: true,
      position: 'top',
      align: 'end',
      labels: { color: tok.tick, boxWidth: 22, boxHeight: 2, font: { size: 11 } },
    };

    opts.scales.y1 = {
      position: 'right',
      // A hero level is a small integer, so the auto range routinely lands on
      // half-steps ("41.5"). Drop anything fractional rather than rounding, which
      // would print the same level on two adjacent ticks.
      ticks: { color: tok.tick, precision: 0, callback: (v) => (Number.isInteger(v) ? v : '') },
      // Only the might axis draws gridlines. A second grid can never line up with
      // the first, so it reads as noise the chart didn't need.
      grid: { drawOnChartArea: false },
    };

    // formatMight abbreviates and thousands-separates, which is right for might
    // and wrong for a level. Also drop the entry entirely on a day whose hero
    // level was never read, instead of showing "Hero level: —" next to a real
    // might figure.
    opts.plugins.tooltip.filter = (item) => item.parsed.y !== null && item.parsed.y !== undefined;
    opts.plugins.tooltip.callbacks.label = (ctx) => (
      ctx.dataset.yAxisID === 'y1'
        ? t('Hero level: {level}', { level: ctx.parsed.y })
        : t('Might: {might}', { might: formatMight(ctx.parsed.y) })
    );
  }

  destroyChart('member');
  charts.member = new Chart(canvas, {
    type: 'line',
    data: { labels: points.map(memberPointLabel), datasets },
    options: opts,
  });
  describeChart(charts.member, { caption: t("This member's might and hero level over time") });
}

/**
 * Axis label for one reading: per-scan readings from the game (they carry `at`)
 * show the local date and time, daily snapshots their game day. ISO, year-first.
 */
function memberPointLabel(p) {
  if (!p.at) return p.gameDate;
  const d = new Date(p.at);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Swap the card's contents for another window. One fetch, one redraw — the
 *  member page around it is left alone (see this file's INTERACTION RULE). */
async function refreshMemberMightCard(memberId, days) {
  const card = $('#memberMightCard');
  if (!card) return;
  card.classList.add('is-loading');
  const data = await fetchMemberMight(memberId, days);
  card.classList.remove('is-loading');
  if (!data) return;
  const current = data.latest ?? data.points[data.points.length - 1] ?? null;
  if (!current) return;
  const emptyWindow = data.points.length < 2;
  card.innerHTML = memberMightCardInner(data.points, current, days, emptyWindow);
  if (!emptyWindow) drawMemberMightChart(data.points);
  wireMemberMightWindow(memberId);
}

function wireMemberMightWindow(memberId) {
  // The bar is recreated by every render, so this attaches exactly one
  // listener to the live element rather than accumulating them.
  const bar = $('#memberMightWindow');
  bar?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-member-might-days]');
    if (!btn) return;
    const next = Number.parseInt(btn.dataset.memberMightDays, 10);
    if (!Number.isFinite(next) || next === memberWindowDays) return;
    memberWindowDays = next;
    memberWindowExplicit = true;
    refreshMemberMightCard(memberId, next);
  });
}

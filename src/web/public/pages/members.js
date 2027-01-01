// Members + Member Detail pages. List view with name search and
// sortable columns; per-member detail view with rank badge, weekly
// progress, chest type breakdown, and paginated chest history.

import { loadGameArt, chestLabelHtml } from '../lib/game-art.js';
import { api } from '../lib/api.js';
import {
  $, esc, formatDate, formatDateShort, formatGameDayShort, formatRelativeTime,
  memberHash, memberLink, chestHash, sourceLink, parseHashRoute,
} from '../lib/ui.js';
import { sortableThHtml } from '../lib/sort-headers.js';
import {
  guardsCellHtml, guardsTitle, goldPassBadgeHtml,
} from '../lib/guards-format.js';
import {
  computeGameWindow, periodAnchorFromOffset, periodOffsetFromAnchor, gameWeekStartOf,
  getCurrentGameDayKey,
} from '../lib/period.js';
import { renderPeriodNav } from '../lib/period-nav.js';
import {
  scaleGoalForPeriod, goalDaysForPeriod, goalStatusClassFor, goalCellContentHtml, goalCellTitle,
  pacePointsFor, paceFractionForWindow,
} from '../lib/leaderboard-render.js';
import { weeklyGoalForWindow, memberGoalForWindow } from '../lib/weekly-goal.js';
import { setPageActions } from '../lib/ui-kit.js';
import { formatCompact } from '../lib/ancient-planner.js';
import { getCurrentUser, youRowAttr } from '../lib/state.js';
import {
  formatResourceAmount, resourceIconOnly, resourceIconHtml, resourceSparklineSvg, resourceCardAmountHtml,
  directionPillHtml,
} from '../lib/resource-format.js';
import { t, tn, tGame, playerNameIncludes, playerName } from '../lib/i18n.js';
import { memberTechPanelHtml, mountMemberTechs } from './member-techs.js';
import { memberCaptainsPanelHtml, mountMemberCaptains } from './member-captains.js';
import { memberSpeedsPanelHtml, mountMemberSpeeds } from './member-speeds.js';
import { memberTitlesHtml, wireMemberTitles } from './member-titles.js';
import { memberTimelinePanelHtml, mountMemberTimeline } from './member-timeline.js';
import {
  mightWindowButtonsHtml, mightDeltaTitle, getMightWindow, setMightWindow, mightWindowParams, mightDeltaQuery,
} from '../lib/might-window.js';
import {
  getMembersView, membersViewToggleHtml, renderMembersBoard, wireMembersViewToggle, clearBoardAddress,
} from './members-board.js';

// ─── Members list ─────────────────────────────────────────────

const MEMBER_CHESTS_PAGE_SIZE = 25;
let cachedMembers = [];
// memberId → { might, delta, gameDate }. Empty when might tracking is off or
// has never captured, which is what hides the two columns.
let cachedMightByMember = new Map();
// memberId → { guards, goldPass } from /guards/overview. Empty when no research
// has been read yet, which hides the Guards column.
let cachedGuardsByMember = new Map();
let membersFilter = '';
let membersSort = { key: 'name', dir: 'asc' };
let currentMemberChestsPage = 1;
let currentMemberTriumphalsPage = 1;
let currentMemberResourcesPage = 1;
let currentMemberId = null;
// Active tab on the member detail page — 'chests' | 'triumphals' |
// 'resources'. Preserved across pagination rerenders so a Prev/Next click
// stays on the user's current tab. Resets to 'chests' when the operator
// opens a different member.
let currentMemberChestsTab = 'chests';
// The profile's open sheet (pages/member-profile.js) — 'history' | 'overview'
// | 'events' | 'might' | 'research' | 'talents' | 'captains' | 'timeline', or
// null. Kept across re-renders (a page flip or timeframe inside the sheet);
// cleared when another member is opened.
let currentMemberView = null;
// Timeframe for the member profile. Page-local, like Analytics and Events —
// lib/state.js's currentPeriod belongs to the Triumphal page.
// All Time is the default so a profile opened from a link reads the same as
// it always has.
const MEMBER_PERIODS = ['daily', 'weekly', 'monthly', 'yearly', 'all'];
let currentMemberPeriod = 'all';
// Explicit, because the obvious trick (strip a trailing "ly") turns daily
// into "dai". All Time is absent on purpose — the badge says just "Rank".
const MEMBER_RANK_LABEL = {
  daily: t('Rank · this day'), weekly: t('Rank · this week'),
  monthly: t('Rank · this month'), yearly: t('Rank · this year'),
};
const MEMBER_PERIOD_LABEL = {
  daily: t('Daily'), weekly: t('Weekly'), monthly: t('Monthly'), yearly: t('Yearly'), all: t('All'),
};
const CHEST_TYPE_LABEL = {
  common: t('common'), uncommon: t('uncommon'), rare: t('rare'), epic: t('epic'),
  legendary: t('legendary'), arena: t('arena'), event: t('event'), unknown: t('unknown'),
};
let currentMemberOffset = 0;
// The clan's goal and its earlier values (/leaderboard/goal), or null.
let memberGoalInfo = null;
// The open member's time out of the clan before their current stint
// (/members/:id `away`), so a partway joiner is judged on their own goal.
let currentMemberAway = null;
// The mounted might chart's draw callback for the member currently on screen.
// Held here (rather than only in the loader) because a tab flip re-renders the
// whole detail view — including the might card — and Chart.js needs the canvas
// redrawn against the fresh DOM. `draw` destroys the previous chart itself, so
// calling it on every render is safe.
let currentMemberMightDraw = () => {};
/** What the game says about the open member (GET /api/game/members/:id), or null when not linked. */
let currentMemberGame = null;
// The Tin Man + Event runs cards for the member on screen, and whose they are.
// They don't follow the profile's timeframe, so a timeframe change or a page
// flip reuses them for a few minutes instead of refetching.
const MEMBER_EVENTS_REUSE_MS = 5 * 60 * 1000;
let memberEventsHtml = '';
let memberEventsFor = null;
let memberEventsAt = 0;

export async function renderMembers(el) {
  // The ranking board is the default view (pages/members-board.js); the
  // roster table below is one toggle away and remembered per browser.
  if (getMembersView() === 'board') {
    await renderMembersBoard(el, { tabsHtml: membersTabsHtml('roster'), rerender: () => renderMembers(el) });
    return;
  }
  // The board's FAQ / Export / Copy and its window in the address are the
  // board's; the roster table has neither.
  setPageActions('');
  clearBoardAddress();
  cachedMembers = await api('/members');
  // Might is optional data from an opt-in feature, so it's fetched separately
  // and merged in. A failure (or the feature being off) just leaves the columns
  // out — the roster table must never break over it.
  [cachedMightByMember, cachedGuardsByMember] = await Promise.all([fetchMightMap(), fetchGuardsMap()]);
  renderMembersTable(el);
}

/**
 * memberId → { guards, goldPass, shielded, burning }. Game data, fetched separately for the
 * same reason as might: a failure leaves the column out, never the roster.
 */
async function fetchGuardsMap() {
  try {
    const res = await api('/guards/overview');
    const rows = Array.isArray(res?.rows) ? res.rows : [];
    return new Map(rows.map((r) => [r.memberId, { guards: r.guards, goldPass: r.goldPass, shielded: r.shielded, burning: r.burning }]));
  } catch {
    return new Map();
  }
}

/**
 * memberId → { might, delta, gameDate } for the active clan, or an empty map
 * when might tracking has nothing to show. Empty map = columns hidden.
 */
async function fetchMightMap() {
  try {
    const res = await api(`/might/overview?${mightDeltaQuery()}`);
    const rows = Array.isArray(res?.rows) ? res.rows : [];
    const withData = rows.filter((r) => r.might !== null);
    if (withData.length === 0) return new Map();
    return new Map(rows.map((r) => [r.memberId, r]));
  } catch {
    return new Map();
  }
}

/** Signed delta with an arrow, reusing the progress-* classes from the
 *  member-detail weekly cards so up/down colouring is consistent site-wide. */
function formatMightDelta(delta) {
  if (delta === null || delta === undefined) return { text: '—', cls: 'progress-flat', arrow: '' };
  if (delta === 0) return { text: '±0', cls: 'progress-flat', arrow: '—' };
  const abs = Math.abs(delta).toLocaleString('en-US');
  return delta > 0
    ? { text: `+${abs}`, cls: 'progress-up', arrow: '▲' }
    : { text: `-${abs}`, cls: 'progress-down', arrow: '▼' };
}

/**
 * What the map shows of a member's city, as marks after the name: 🔥 walls
 * down (burning), 🛡 shield. Glyph + words (the words for screen readers and
 * the tooltip), never colour alone. Nothing before the map was read.
 */
function cityStatusMarksHtml(g) {
  const marks = [];
  if (g?.burning === true) {
    marks.push(`<span class="city-mark is-burning" title="${esc(t('Walls down: the city is burning on the map'))}"><span aria-hidden="true">🔥</span><span class="visually-hidden">${t('Burning')}</span></span>`);
  }
  if (g?.shielded === true) {
    marks.push(`<span class="city-mark is-shielded" title="${esc(t('The city has a shield on the map'))}"><span aria-hidden="true">🛡</span><span class="visually-hidden">${t('Shielded')}</span></span>`);
  }
  return marks.join('');
}

/** The name, then the Gold Pass badge and the city marks; the NAME is what ellipsizes. */
function memberNameHtml(m, g) {
  const markers = goldPassBadgeHtml(g?.goldPass) + cityStatusMarksHtml(g);
  const name = memberLink(m.id, m.name);
  return markers ? `<span class="name-badged"><span class="name-badged-text">${name}</span>${markers}</span>` : name;
}

/**
 * Members' two views as a tab strip of links: the roster (#members) and Might
 * (#might — the might ranking, the clan's might over time and member
 * comparison; it left the main menu in Nov 2026, being the same people).
 */
export function membersTabsHtml(active) {
  const tab = (key, href, label) => `<a class="resources-tab${key === active ? ' is-active' : ''}" href="${href}"${key === active ? ' aria-current="page"' : ''}>${label}</a>`;
  return `<div class="resources-tabs view-tabs" role="navigation" aria-label="${t('Page sections')}">${tab('roster', '#members', t('Members'))}${tab('might', '#might', t('Might'))}</div>`;
}

export function renderMembersTable(el) {
  const currentUser = getCurrentUser();
  const isAdmin = currentUser?.role === 'admin' || currentUser?.role === 'superadmin';
  const showMight = cachedMightByMember.size > 0;
  const showGuards = [...cachedGuardsByMember.values()].some((g) => g.guards);
  const filterText = membersFilter.trim().toLowerCase();
  const filteredMembers = filterText
    ? cachedMembers.filter((m) => playerNameIncludes(m.name, filterText))
    : cachedMembers;
  const sortedMembers = sortMembers(filteredMembers, membersSort.key, membersSort.dir);
  const th = (key, labelHtml, className = '', title = '') =>
    sortableThHtml({ key, labelHtml, sortState: membersSort, action: 'sort-members', className, title });

  const countLabel = filterText
    ? t('{shown} of {total}', { shown: sortedMembers.length, total: cachedMembers.length })
    : `${cachedMembers.length}`;

  const mightWindow = getMightWindow();
  const mightDays = mightWindowParams(mightWindow).days;

  el.innerHTML = `${membersTabsHtml('roster')}<div class="card">
    <div class="card-header members-header">
      <h2>${t('Clan Members ({count})', { count: countLabel })}</h2>
      ${membersViewToggleHtml('table')}
      ${showMight ? `<div class="period-selector" id="membersMightWindow">${mightWindowButtonsHtml(mightWindow, (o) => `data-action="members-might-window" data-window="${o.id}"`)}</div>` : ''}
      <input
        type="text"
        id="membersFilter"
        class="input members-filter"
        placeholder="${t('Search by name...')}"
        value="${esc(membersFilter)}">
    </div>
    <div class="card-body">
    ${cachedMembers.length === 0
      ? `<div class="empty-state"><p>${t('No members yet.')}</p></div>`
      : sortedMembers.length === 0
        ? `<div class="empty-state"><p>${t('No members match your search.')}</p></div>`
        : `<table class="table-responsive members-table"><colgroup>
            <col class="col-member">
            ${showGuards ? '<col class="col-guards">' : ''}
            ${showMight ? '<col class="col-metric"><col class="col-metric">' : ''}
            <col class="col-date">
            <col class="col-date">
            ${isAdmin ? '<col class="col-actions">' : ''}
          </colgroup><thead><tr>
            ${th('name', t('Name'))}
            ${showGuards ? th('guards', t('Guards'), 'num', t('{guardsmen} tier from their research, as the game reports it — hover a value for when it was read', { guardsmen: tGame('Guardsmen') })) : ''}
            ${showMight ? `
              ${th('might', t('Might'), 'num')}
              ${th('mightDelta', t('Change'), 'num', tn(mightDays, 'Change measured over ~{n} days', 'Change measured over ~{n} days', { n: mightDays }))}
            ` : ''}
            ${th('firstSeen', t('First Seen'))}
            ${th('lastSeen', t('Last Seen'))}
            ${isAdmin ? `<th class="col-actions">${t('Actions')}</th>` : ''}
          </tr></thead><tbody>
            ${sortedMembers.map((m) => {
              const might = cachedMightByMember.get(m.id);
              const d = formatMightDelta(might?.delta);
              const g = cachedGuardsByMember.get(m.id);
              return `<tr${youRowAttr({ memberId: m.id })}>
              <td data-label="${t('Name')}" data-role="primary"><span class="mrow-name">${memberNameHtml(m, g)}</span></td>
              ${showGuards ? `<td data-label="${t('Guards')}" class="num">${guardsCellHtml(g?.guards)}</td>` : ''}
              ${showMight ? `
                <td data-label="${t('Might')}" data-role="metric" class="num">${might?.might != null ? Number(might.might).toLocaleString('en-US') : '—'}</td>
                <td data-label="${t('Change')}" class="num ${d.cls}" title="${esc(mightDeltaTitle(might))}">${d.arrow ? `<span class="progress-arrow">${d.arrow}</span> ` : ''}${d.text}</td>
              ` : ''}
              ${/* Date only, the full stamp on hover — the time wrapped nothing but
                    took 70px a column, the same call the Might ranking made. */''}
              <td data-label="${t('First Seen')}" title="${formatDate(m.firstSeen)}">${formatDateShort(m.firstSeen)}</td>
              ${/* With might present it takes over as the headline metric, so Last
                    Seen drops into the expand panel. Left unmarked (not "hidden")
                    so it stays reachable — "hidden" means shown elsewhere. */''}
              <td data-label="${t('Last Seen')}" title="${formatDate(m.lastSeen)}"${showMight ? '' : ' data-role="metric"'}>${formatDateShort(m.lastSeen)}</td>
              ${/* Remove is the Admin page's own action (app.js's delete-member):
                    a soft delete, restored from Admin → Members. GET /members
                    lists active members only, so the reload drops the row. */''}
              ${isAdmin ? `<td class="col-actions nowrap"><button class="btn btn-tight btn-danger" data-action="delete-member" data-member-id="${m.id}" data-member-name="${esc(m.name)}">${t('Remove')}</button></td>` : ''}
            </tr>`;
            }).join('')}
          </tbody></table>`}
  </div></div>`;
  wireMembersViewToggle(el, () => renderMembers(el));
}

function sortMembers(members, key, dir) {
  // Apply direction inline so tied rows return 0 and the stable sort
  // preserves the input order. Reversing afterwards flips equal items.
  const mul = dir === 'desc' ? -1 : 1;
  return [...members].sort((a, b) => {
    let av = a[key];
    let bv = b[key];
    if (key === 'name') {
      av = (av || '').toLowerCase();
      bv = (bv || '').toLowerCase();
    } else if (key === 'guards') {
      // Unknown sorts last in both directions, like might below.
      const va = cachedGuardsByMember.get(a.id)?.guards?.level;
      const vb = cachedGuardsByMember.get(b.id)?.guards?.level;
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      av = va;
      bv = vb;
    } else if (key === 'might' || key === 'mightDelta') {
      // Might lives in a side map, not on the member row. Members with no
      // reading sort last in both directions rather than colliding with 0 —
      // "no data" is not the same as "no might" or "no growth".
      const field = key === 'might' ? 'might' : 'delta';
      const raw = (m) => cachedMightByMember.get(m.id)?.[field];
      const va = raw(a);
      const vb = raw(b);
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      av = va;
      bv = vb;
    } else {
      // Date fields — compare as timestamps, treat missing as 0
      av = av ? new Date(av).getTime() : 0;
      bv = bv ? new Date(bv).getTime() : 0;
    }
    if (av < bv) return -1 * mul;
    if (av > bv) return 1 * mul;
    return 0;
  });
}

export function setMembersSort(key, rerender) {
  if (membersSort.key === key) {
    membersSort.dir = membersSort.dir === 'asc' ? 'desc' : 'asc';
  } else {
    membersSort.key = key;
    membersSort.dir = key === 'name' ? 'asc' : 'desc';
  }
  // Re-render in place using cached members so the search input keeps
  // focus and we don't waste a network call.
  if (cachedMembers.length > 0) {
    renderMembersTable($('#content'));
  } else {
    rerender('members');
  }
}

/** Timeframe picked: refetch only the might map (the roster doesn't change). */
export async function setMembersMightWindow(id) {
  if (id === getMightWindow()) return;
  setMightWindow(id);
  cachedMightByMember = await fetchMightMap();
  // A later click already won; its own fetch repaints.
  if (id !== getMightWindow()) return;
  if (cachedMembers.length > 0) renderMembersTable($('#content'));
}

/** Update the in-memory filter text and re-render the table without
 *  refetching. Called from app.js's input listener. */
export function setMembersFilter(text) {
  membersFilter = text;
  if (cachedMembers.length > 0) {
    renderMembersTable($('#content'));
  }
}

// ─── Member detail ────────────────────────────────────────────

/** pages/member-profile.js, loaded with the first profile opened. */
let memberProfileModule = null;
/** The open member read for this game week (the pinned rank), or null. */
let currentMemberWeek = null;

export async function viewMemberByName(name, navigate) {
  const data = await api(`/members/${encodeURIComponent(name)}`);
  if (data.error) { navigate('members'); return; }
  if (window.location.hash !== memberHash(data.id)) {
    window.location.hash = memberHash(data.id);
    return;
  }
  await loadAndRenderMemberDetail(data);
}

export async function viewMember(id, navigate) {
  // Compare only the PAGE part. Comparing the whole hash meant any timeframe
  // in the query string looked like the wrong route, and the redirect below
  // rewrote it away before anything could read it.
  const route = parseHashRoute();
  if (route.page !== `member/${id}`) {
    window.location.hash = memberHash(id, currentMemberPeriod,
      periodAnchorFromOffset(currentMemberPeriod, currentMemberOffset));
    return;
  }
  const requested = route.params.get('period');
  currentMemberPeriod = MEMBER_PERIODS.includes(requested) ? requested : 'all';
  currentMemberOffset = currentMemberPeriod === 'all'
    ? 0
    : periodOffsetFromAnchor(currentMemberPeriod, route.params);
  if (currentMemberId !== id) {
    // New member — reset all per-member detail state so a fresh view
    // doesn't inherit pagination / tab selection from the previous one.
    currentMemberChestsPage = 1;
    currentMemberTriumphalsPage = 1;
    currentMemberResourcesPage = 1;
    currentMemberChestsTab = 'chests';
    // No sheet carries over to the next member opened.
    currentMemberView = null;
    currentMemberId = id;
  }
  const [data, goal] = await Promise.all([
    api(`/members/${id}${memberWindowQuery()}`),
    api('/leaderboard/goal').catch(() => null),
  ]);
  memberGoalInfo = goal && !goal.error ? goal : null;
  // The member belongs to a different clan (or doesn't exist): the API
  // answers 404 with { error }. This happens to a superadmin who switches
  // the active clan while sitting on #member/<id> for the previous clan —
  // the reload keeps the hash but the id no longer resolves in the new
  // clan. Without this guard we'd render a broken profile and (worse) the
  // resources card would fetch memberId=undefined and show the whole
  // clan's resources. Bounce to the main page instead.
  if (!data || data.error) {
    currentMemberId = null;
    if (typeof navigate === 'function') navigate('dashboard');
    return;
  }
  await loadAndRenderMemberDetail(data);
}

async function loadAndRenderMemberDetail(data) {
  // The event overview is the slowest read on the profile (every event's recent
  // runs, ~1 s when the server cache is cold), so it never holds the page up:
  // it starts first and fills its slot whenever it lands.
  const eventsPending = memberEventsFor === data.id && Date.now() - memberEventsAt < MEMBER_EVENTS_REUSE_MS
    ? null
    : api(`/members/${data.id}/events`).catch(() => null);
  if (eventsPending) {
    // Keep showing this member's previous cards until the fresh ones land.
    if (memberEventsFor !== data.id) memberEventsHtml = '';
    memberEventsFor = data.id;
    memberEventsAt = Date.now();
  }
  // Fetch both chest types up front so the tab switcher is instant (no
  // per-click round-trip). Bandwidth is fine — a page of each is ≤ 25 rows.
  const [chestPage, triumphalPage] = await Promise.all([
    fetchMemberChests(data.id),
    fetchMemberTriumphals(data.id),
  ]);
  // Both resource surfaces: the donated-totals card and the Resources history tab.
  const [resourceCardHtml, resourcePage] = await Promise.all([
    buildMemberResourcesCard(data.id),
    fetchMemberResources(data.id),
  ]);
  // Might history card. Returns null when the member has fewer than two
  // readings (or the feature is off), in which case the card is simply absent.
  // Its chart needs a mounted canvas, so the draw call happens after render.
  const { buildMemberMightCard, buildMemberIngotsCard } = await import('./might.js');
  // Gold Ingots ride on the Might tab under the might chart (null when the
  // member isn't linked to a game player or nothing was read yet).
  const [mightCard, ingotsCard] = await Promise.all([
    buildMemberMightCard(data.id).catch(() => null),
    buildMemberIngotsCard(data.id).catch(() => null),
  ]);
  currentMemberMightDraw = () => {
    mightCard?.draw?.();
    ingotsCard?.draw?.();
  };
  // Inferred data — a failure drops the cards, never the profile. The game
  // profile (rank, joined, city, VIP, Gold Pass) likewise never blocks it.
  // The profile's pinned numbers read this game week (rank in the clan), so
  // unless the Statistics timeframe already is this week, it is read too.
  const weekWin = computeGameWindow('weekly', 0);
  const weekPending = currentMemberPeriod === 'weekly' && currentMemberOffset === 0
    ? Promise.resolve(data)
    : (weekWin
      ? api(`/members/${data.id}?${new URLSearchParams({ from: weekWin.from, to: weekWin.to })}`).catch(() => null)
      : Promise.resolve(null));
  const [guards, game, week, profileModule] = await Promise.all([
    api(`/guards/member/${data.id}`).catch(() => null),
    api(`/game/members/${data.id}`).catch(() => null),
    weekPending,
    import('./member-profile.js'),
    // The game's resource icons for the resource card (never rejects).
    loadGameArt(),
  ]);
  memberProfileModule = profileModule;
  currentMemberWeek = week && !week.error ? week : null;
  currentMemberGame = game && game.linked && game.player ? game : null;
  renderMemberDetail(
    data, chestPage, triumphalPage,
    resourceCardHtml, (mightCard?.html ?? '') + (ingotsCard?.html ?? ''), mightCard?.statsHtml ?? '', resourcePage,
    guards && !guards.error ? guards : null,
  );
  if (!eventsPending) return;
  const overview = await eventsPending;
  // Someone may have moved on to another profile while this was in flight.
  if (memberEventsFor !== data.id) return;
  // Failed, or aborted by navigating away: nothing to reuse, so the next
  // visit asks again.
  const failed = !overview || overview.error;
  if (failed) memberEventsFor = null;
  memberEventsHtml = failed
    ? memberEventsNoteHtml(t('Could not load this player\'s events.'))
    : (memberTinmanCardHtml(overview.tinman) + memberEventRunsCardHtml(overview.events))
      || memberEventsNoteHtml(t('No recent event runs for this player.'));
  const slot = document.getElementById('memberEventsSlot');
  if (slot) slot.innerHTML = memberEventsHtml;
}

// ─── Events on the profile ───
// The member's line from Events → Ancients' Tin Man standings, and from every
// event's recent runs. Each run links to the Events page opened on that run
// (`?run=` takes any game day inside it), where the full table is.

/** Hash for an Events tab, optionally opened on the run holding `runDay`. */
function eventRunHash(key, runDay) {
  return `#events/${encodeURIComponent(key)}${runDay ? `?run=${runDay}` : ''}`;
}

/**
 * What `?run=` opens one of the event's runs by: its game day, or for a run of
 * hours (the Seasonal Kingdom's 2-hour events, two of one event on a day) its start.
 */
function eventRunAnchor(run) {
  const hours = Date.parse(run.to) - Date.parse(run.from);
  return Number.isFinite(hours) && hours < 24 * 3600_000 ? run.from : run.runDay;
}

const LIVE_MARK = `<span class="events-occ-live">${t('· live')}</span>`;

function memberRankHtml(rank, of) {
  return rank === null
    ? '<span class="muted-copy">—</span>'
    : `#${rank}<span class="member-events-of"> / ${of}</span>`;
}

function memberTinmanCardHtml(tinman) {
  const runs = tinman?.runs || [];
  if (!runs.length || !runs.some((r) => r.rank !== null)) return '';
  const today = getCurrentGameDayKey();
  const tier = tinman.tier.toUpperCase();
  const played = runs.filter((r) => r.rank !== null);
  const best = Math.min(...played.map((r) => r.rank));
  // Each run is held to the tier of its day; name it where that isn't today's.
  const runTier = (r) => (r.tier && r.tier !== tinman.tier ? `<span class="member-events-of">${esc(r.tier.toUpperCase())}</span> ` : '');
  const rows = runs.map((r) => {
    const live = r.date >= today ? ` ${LIVE_MARK}` : '';
    const runLink = `<a class="member-link" href="${eventRunHash('ancients', r.date)}">${esc(formatGameDayShort(r.date))}</a>`;
    if (r.rank === null) {
      return `<tr>
        <td data-label="${t('Run')}" data-role="primary"><span class="mrow-name">${runLink}${live}</span><span class="mrow-sub">${t('Not on the ranking')}</span></td>
        <td data-label="${t('Points')}" class="num" data-role="metric"><span class="muted-copy">—</span></td>
        <td data-label="${t('Rank')}" class="num" data-role="hidden"><span class="muted-copy">—</span></td>
        <td data-label="${t('Summons')}" class="num">${t('{played} of {summons}', { played: 0, summons: r.summons })}</td>
        <td data-label="${t('Target')}" class="num">${r.target !== null ? `${runTier(r)}${formatCompact(r.target)}` : '—'}</td>
      </tr>`;
    }
    const goal = r.target !== null && r.target > 0 ? r.target : null;
    const title = goal !== null ? goalCellTitle(r.points, goal) : r.points.toLocaleString();
    const points = goal !== null
      ? goalCellContentHtml(r.points, goal, formatCompact(r.points))
      : formatCompact(r.points);
    return `<tr>
      <td data-label="${t('Run')}" data-role="primary"><span class="mrow-name">${runLink}${live}</span><span class="mrow-sub">${t('#{rank} of {n}', { rank: r.rank, n: r.players })}</span></td>
      <td data-label="${t('Points')}" class="num ${goal !== null ? goalStatusClassFor(r.points, goal) : ''}" data-role="metric" title="${esc(title)}">${points}</td>
      <td data-label="${t('Rank')}" class="num" data-role="hidden">${memberRankHtml(r.rank, r.players)}</td>
      <td data-label="${t('Summons')}" class="num">${t('{played} of {summons}', { played: r.played, summons: r.summons })}</td>
      <td data-label="${t('Target')}" class="num">${goal !== null ? `${runTier(r)}${formatCompact(goal)} <span class="member-events-of">${Math.round((r.points / goal) * 100)}%</span>` : '—'}</td>
    </tr>`;
  }).join('');
  const tierNote = tinman.tierAssumed
    ? t('Targets for {tier} (guards level unknown)', { tier })
    : t('Targets for {tier}', { tier });
  return `
    <div class="card">
      <div class="card-header">
        <div class="events-title">
          <h2>${t('{tinman} scores', { tinman: esc(tGame('Tin Man')) })}</h2>
          <span class="card-header-hint">${tn(played.length, 'On the ranking in {n} of the last {runs} runs', 'On the ranking in {n} of the last {runs} runs', { runs: runs.length })} · ${t('best #{rank}', { rank: best })} · ${esc(tierNote)}</span>
        </div>
        <a class="btn btn-tight" href="${eventRunHash('ancients')}">${t('All standings →')}</a>
      </div>
      <div class="card-body">
        <table class="table-responsive member-tinman-table">
          <colgroup>
            <col class="col-run">
            <col class="col-points">
            <col class="col-rank">
            <col class="col-summons">
            <col class="col-target">
          </colgroup>
          <thead><tr><th>${t('Run')}</th><th class="num">${t('Points')}</th><th class="num">${t('Rank')}</th><th class="num">${t('Summons')}</th><th class="num">${t('Target')}</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>`;
}

/** "Oct 19–23" for an occurrence; a plain game week reads "Week of 2026/10/18". */
function eventRunLabel(run) {
  return run.label ? esc(run.label) : t('Week of {date}', { date: esc(formatGameDayShort(run.runDay)) });
}

/**
 * A run's points for its Points cell. Event scores run to hundreds of
 * millions (Ragnarok), which a 110px column can't hold in full: those read
 * compact, with the exact figure in the cell's title.
 */
function eventRunPointsText(run) {
  return run.source === 'scores' && run.points >= 1_000_000 ? formatCompact(run.points) : run.points.toLocaleString();
}

/** The Points cell's tooltip for a run ranked by the event's own ranking: where the points come from, and the chests it paid out. */
function eventRunScoreTitle(run) {
  return `${t("From the event's own ranking")} · ${tn(run.chests, '{n} chest', '{n} chests')}`;
}

/**
 * The member's points over the event's recent runs, oldest on the left, scaled
 * to their own best. A run they had no chest in is a gap, not a zero bar — same
 * rule as the Events page's run-over-run chart. Runs ranked by the event's own
 * ranking (member-events.ts) are scaled to their best score, the others
 * to their best chest points: the two units never share a scale.
 */
function eventRunsSparkHtml(event) {
  const runs = [...event.runs].reverse();
  const peakOf = (source) => Math.max(1, ...runs.filter((r) => r.source === source).map((r) => r.points));
  const peaks = { scores: peakOf('scores'), chests: peakOf('chests') };
  return `<span class="member-events-spark">${runs.map((r) => {
    const scored = r.source === 'scores';
    let tip;
    if (r.rank === null) {
      tip = scored
        ? t('{run}: not on the event ranking', { run: eventRunLabel(r) })
        : t('{run}: no chests', { run: eventRunLabel(r) });
    } else {
      const vars = { run: eventRunLabel(r), points: r.points.toLocaleString(), rank: r.rank, n: r.participants };
      tip = scored
        ? t('{run}: {points} in the event ranking · #{rank} of {n}', vars)
        : t('{run}: {points} pts · #{rank} of {n}', vars);
    }
    const peak = peaks[r.source] ?? peaks.chests;
    const mark = r.rank === null
      ? '<span class="member-events-spark-gap"></span>'
      : `<span class="member-events-spark-bar${r.isCurrent ? ' is-current' : ''}" style="height: ${Math.max(8, Math.round((r.points / peak) * 100))}%"></span>`;
    return `<a class="member-events-spark-col" href="${eventRunHash(event.key, eventRunAnchor(r))}" title="${tip}" aria-label="${tip}">${mark}</a>`;
  }).join('')}</span>`;
}

function memberEventRunsCardHtml(events) {
  const list = events || [];
  const active = list.filter((e) => e.runs.some((r) => r.rank !== null));
  if (!active.length) return '';
  const idle = list.filter((e) => !active.includes(e));
  const rows = active.map((e) => {
    const latest = e.runs[0];
    const live = latest.isCurrent && e.mode !== 'cycle' ? ` ${LIVE_MARK}` : '';
    const runLink = `<a class="member-link" href="${eventRunHash(e.key, eventRunAnchor(latest))}">${eventRunLabel(latest)}</a>`;
    const played = e.runs.filter((r) => r.rank !== null).length;
    // An event with pasted scores in view counts runs on its ranking, not chests.
    const playedTitle = e.runs.some((r) => r.source === 'scores')
      ? tn(played, 'Took part in {n} of the last {runs} runs', 'Took part in {n} of the last {runs} runs', { runs: e.runs.length })
      : tn(played, 'Chests in {n} of the last {runs} runs', 'Chests in {n} of the last {runs} runs', { runs: e.runs.length });
    const pointsTitle = latest.source === 'scores'
      ? ` title="${latest.rank !== null ? `${latest.points.toLocaleString()} · ` : ''}${eventRunScoreTitle(latest)}"`
      : '';
    return `<tr>
      <td data-label="${t('Event')}" data-role="primary"><span class="mrow-name"><a class="member-link" href="${eventRunHash(e.key)}">${esc(tGame(e.name))}</a></span><span class="mrow-sub">${eventRunLabel(latest)}</span></td>
      <td data-label="${t('Latest run')}" data-role="hidden">${runLink}${live}</td>
      <td data-label="${t('Points')}" class="num" data-role="metric"${pointsTitle}>${latest.rank !== null ? eventRunPointsText(latest) : '<span class="muted-copy">—</span>'}</td>
      <td data-label="${t('Rank')}" class="num">${memberRankHtml(latest.rank, latest.participants)}</td>
      <td data-label="${t('Recent runs')}" title="${playedTitle}">${eventRunsSparkHtml(e)}</td>
    </tr>`;
  }).join('');
  // A label and a row of quiet chips. This was a sentence of bare links, which
  // got the browser's default blue underline and read as a broken paragraph
  // once the catalog grew past a few events.
  const idleHtml = idle.length
    ? `<div class="member-events-idle"><span class="member-events-idle-label">${t('No chests in recent runs')}</span>${
      idle.map((e) => `<a class="member-events-idle-chip" href="${eventRunHash(e.key)}">${esc(tGame(e.name))}</a>`).join('')
    }</div>`
    : '';
  return `
    <div class="card">
      <div class="card-header">
        <h2>${t('Event runs')}</h2>
        <span class="card-header-hint">${t('Latest run, ranked in the clan · bars are the last few runs')}</span>
      </div>
      <div class="card-body">
        <table class="table-responsive member-events-table">
          <colgroup>
            <col class="col-event">
            <col class="col-run">
            <col class="col-points">
            <col class="col-rank">
            <col class="col-trend">
          </colgroup>
          <thead><tr><th>${t('Event')}</th><th>${t('Latest run')}</th><th class="num">${t('Points')}</th><th class="num">${t('Rank')}</th><th>${t('Recent runs')}</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
        ${idleHtml}
      </div>
    </div>`;
}

// ─── Guards level on the profile ───
// The Guardsmen tier from the member's research, as the game reports it. The
// tiers themselves (G/S/E/M/C, each with when it was reached) are on the
// Research tab; the Gold Pass is a pill in the header.

/** Headline stat: the level, and its newest level-up or when it was read. */
function memberGuardsStatHtml(guards) {
  const s = guards?.summary;
  if (!s) return '';
  const up = s.lastLevelUp;
  const sub = up
    ? t('G{from} → G{to} by {date}', { from: up.from, to: up.to, date: formatGameDayShort(up.by) })
    : t('from research · read {date}', { date: formatGameDayShort(s.asOf) });
  return `
    <div class="stat-card">
      <div class="label">${t('Guards')}</div>
      <div class="value guards-stat-value">${guardsCellHtml(s)}</div>
      <div class="sub" title="${esc(guardsTitle(s))}">${esc(sub)}</div>
    </div>`;
}

/**
 * The member's Dragon level from the game (city field 26, the latest daily
 * city read) with the name they gave it; the Captains tab has the rest.
 * Absent until a city read saw a dragon.
 */
function memberDragonStatHtml(game) {
  const d = game?.city?.dragon;
  if (d?.level == null) return '';
  return `
    <div class="stat-card">
      <div class="label">${t('Dragon')}</div>
      <div class="value">${esc(String(d.level))}</div>
      ${d.name ? `<div class="sub">${esc(d.name)}</div>` : ''}
    </div>`;
}

// Per-member "Resources donated" card — one row per resource type the member
// has sent, each with its own-unit total and a weekly sparkline. Read-only, so
// visible to any clan member. Any failure silently drops the card so a member
// view never breaks over it.
async function buildMemberResourcesCard(memberId) {
  try {
    const [dailyRes, typesRes] = await Promise.all([
      api(`/resources/daily?memberId=${memberId}`),
      api('/resources/types'),
    ]);
    const daily = Array.isArray(dailyRes?.rows) ? dailyRes.rows : [];
    const types = Array.isArray(typesRes) ? typesRes : (typesRes?.types ?? []);
    const typeById = new Map(types.map((rt) => [rt.id, rt]));

    const byType = new Map();
    for (const d of daily) {
      if (d.resourceTypeId == null || !d.sent) continue;
      const cur = byType.get(d.resourceTypeId) || { sent: 0, rows: [] };
      cur.sent += d.sent;
      cur.rows.push({ date: d.date, sent: d.sent });
      byType.set(d.resourceTypeId, cur);
    }
    const rows = [...byType.entries()]
      .map(([id, v]) => ({ type: typeById.get(id), sent: v.sent, series: weeklySent(v.rows) }))
      .filter((r) => r.type && r.sent > 0)
      .sort((a, b) => b.sent - a.sent);
    if (rows.length === 0) return '';

    // Uniform card grid mirroring the Resources Overview page: one card per
    // resource type (icon+name, own-unit total, weekly sparkline). Every card
    // is identical in structure so the grid lines up cleanly regardless of how
    // wide each amount renders. These cards are informational only — unlike the
    // Overview's, they aren't clickable — so they use their own container class.
    const cards = rows.map((r) => `
      <div class="resource-member-card">
        <div class="resource-card-head">
          ${resourceIconOnly(r.type.name, r.sent)}
          <span class="resource-card-name">${esc(tGame(r.type.name))}</span>
        </div>
        ${resourceCardAmountHtml(r.type.slug, r.sent)}
        ${resourceSparklineSvg(r.series)}
      </div>`).join('');
    return `
      <div class="card">
        <div class="card-header">
          <h2>${t('Resources donated')}</h2>
          <span class="card-header-hint">${t('Each in its own unit · weekly trend')}</span>
        </div>
        <div class="card-body card-body-padded"><div class="resources-cards">${cards}</div></div>
      </div>`;
  } catch (_) {
    return '';
  }
}

// Weekly Sent totals for a compact sparkline, bucketed on the clan's week.
function weeklySent(rows) {
  const map = new Map();
  for (const r of rows) {
    const key = gameWeekStartOf(new Date(r.date + 'T00:00:00Z')).toISOString().slice(0, 10);
    map.set(key, (map.get(key) || 0) + r.sent);
  }
  return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0])).map((e) => e[1]);
}

/**
 * The selected timeframe as a query fragment, or '' for All Time.
 *
 * Half-open [from, to) straight from computeGameWindow — the server reads it
 * the same way, so a chest on a boundary lands in exactly one period here and
 * on the leaderboard.
 */
function memberWindowQuery(prefix = '?') {
  if (currentMemberPeriod === 'all') return prefix === '?' ? '' : '';
  const w = computeGameWindow(currentMemberPeriod, currentMemberOffset);
  if (!w) return '';
  const p = new URLSearchParams({ from: w.from, to: w.to });
  return `${prefix}${p.toString()}`;
}

async function fetchMemberChests(memberId) {
  const offset = (currentMemberChestsPage - 1) * MEMBER_CHESTS_PAGE_SIZE;
  const w = memberWindowQuery('&');
  return api(`/members/${memberId}/chests?limit=${MEMBER_CHESTS_PAGE_SIZE}&offset=${offset}${w}`);
}

async function fetchMemberTriumphals(memberId) {
  const offset = (currentMemberTriumphalsPage - 1) * MEMBER_CHESTS_PAGE_SIZE;
  try {
    return await api(`/members/${memberId}/triumphal-chests?limit=${MEMBER_CHESTS_PAGE_SIZE}&offset=${offset}`);
  } catch {
    return { chests: [], total: 0 };
  }
}

/**
 * One page of this member's resource ledger — the same rows the Resources
 * Admin table shows, filtered to this player and stripped of the edit column
 * (read-only, so every clan member can see it). An empty page (no rows, or a
 * failed read) is what hides the tab.
 */
async function fetchMemberResources(memberId) {
  const offset = (currentMemberResourcesPage - 1) * MEMBER_CHESTS_PAGE_SIZE;
  try {
    const res = await api(
      `/resources/transactions?memberId=${memberId}&sortBy=date&sortDir=desc`
      + `&limit=${MEMBER_CHESTS_PAGE_SIZE}&offset=${offset}`,
    );
    return { rows: Array.isArray(res?.rows) ? res.rows : [], total: res?.total ?? 0 };
  } catch {
    return { rows: [], total: 0 };
  }
}

export function changeMemberChestsPage(delta, memberId) {
  currentMemberChestsPage = Math.max(1, currentMemberChestsPage + delta);
  viewMember(memberId);
}

export function changeMemberTriumphalsPage(delta, memberId) {
  currentMemberTriumphalsPage = Math.max(1, currentMemberTriumphalsPage + delta);
  viewMember(memberId);
}

export function changeMemberResourcesPage(delta, memberId) {
  currentMemberResourcesPage = Math.max(1, currentMemberResourcesPage + delta);
  viewMember(memberId);
}

const MEMBER_PACE_MIN_ELAPSED = 0.25;

/**
 * "Am I going to be flagged?" — the member's own half of the pace question.
 *
 * The bar is progress toward the per-member goal for the selected timeframe;
 * the tick is where they would be if they were exactly on pace right now. The
 * gap between the two is the whole message, and it is a number of points, which
 * is a number of chests, which is a decision about tonight.
 *
 * Only for the period in PROGRESS. A finished week has no pace — it has a
 * result — and drawing a pro-rata tick on it would invite the reader to think
 * they still had time.
 */
function memberPaceHtml(points) {
  // Ranked points, not profile holdings — see the call site.
  if (points === null || points === undefined) return '';
  const windowGoal = scaleGoalForPeriod(
    weeklyGoalForWindow(memberGoalInfo, currentMemberPeriod, currentMemberOffset), currentMemberPeriod,
  );
  if (!windowGoal) return '';
  if (currentMemberPeriod === 'all' || currentMemberOffset !== 0) return '';
  const days = goalDaysForPeriod(currentMemberPeriod);
  if (!days) return '';
  const w = computeGameWindow(currentMemberPeriod, 0);
  if (!w) return '';

  // Their own goal and pace mark: only the time they have been in the clan,
  // as the Members board judges them. The share gone is measured on their
  // part of the window, so the tick here and the band there agree.
  const own = memberGoalForWindow(windowGoal, w, currentMemberAway);
  const goal = own.goal;
  if (!goal) return '';
  const elapsed = own.pace !== null ? Math.min(1, own.pace / goal) : (paceFractionForWindow(w) ?? 1);
  const pace = own.pace ?? pacePointsFor(goal, elapsed);
  const progress = Math.min(1, goal > 0 ? points / goal : 0);
  const statusClass = goalStatusClassFor(points, goal, { pace });
  const needed = Math.max(0, goal - points);

  const line = elapsed < MEMBER_PACE_MIN_ELAPSED
    ? tn(needed, '{n} points to go', '{n} points to go')
    : (points >= goal
      ? t('Goal met for this period.')
      : (pace !== null && points >= pace
        ? tn(needed, 'On pace — {n} points to go.', 'On pace — {n} points to go.')
        : tn(needed, 'Behind pace — {n} points to go, and at this rate you finish around {finish}.', 'Behind pace — {n} points to go, and at this rate you finish around {finish}.', { finish: Math.round(points / elapsed).toLocaleString() })));

  return `
    <div class="member-pace">
      <div class="member-pace-head">
        <span class="member-pace-line ${statusClass ? 'has-status' : ''}">${esc(line)}</span>
        <span class="member-pace-target"${own.partial ? ` title="${esc(t('Counted from joining'))}"` : ''}>${points.toLocaleString()} / ${goal.toLocaleString()}</span>
      </div>
      <div class="member-pace-track">
        <span class="member-pace-fill ${statusClass}" style="width: ${(progress * 100).toFixed(1)}%"></span>
        <span class="member-pace-tick" style="left: ${(elapsed * 100).toFixed(1)}%"
          title="${t('Where you would be if you were exactly on pace right now')}"></span>
      </div>
    </div>`;
}

// Sources under this share are OCR fragments and one-off oddities. Showing
// them manufactures drama in a list whose whole job is naming where the
// points came from.
const SOURCE_MIX_FLOOR = 0.02;

/**
 * Where this member's points actually came from.
 *
 * Answers "am I farming what I think I am". Someone who believes they run
 * crypts nightly, and finds two thirds of their points came from events, has
 * learned something no total ever tells them.
 */
function memberSourceMixHtml(mix) {
  if (!Array.isArray(mix) || mix.length === 0) return '';
  const total = mix.reduce((sum, r) => sum + r.points, 0);
  if (total <= 0) return '';

  const shown = mix.filter((r) => r.points / total >= SOURCE_MIX_FLOOR);
  const restPoints = total - shown.reduce((sum, r) => sum + r.points, 0);
  const restCount = mix.length - shown.length;

  const rows = shown.map((r) => {
    const pct = Math.round((r.points / total) * 100);
    return `<div class="type-row type-row--compact type-unknown">
      <span class="type-row-name"><span class="type-row-dot"></span>${r.source === 'Unknown' ? esc(tGame(r.source)) : sourceLink(r.source)}</span>
      <div class="type-row-bar"><span style="width: ${Math.max(1, pct)}%"></span></div>
      <span class="type-row-value">${r.points.toLocaleString()}</span>
      <span class="type-row-pct">${pct}%</span>
    </div>`;
  }).join('');

  return `
    <div class="card">
      <div class="card-header">
        <h2>${t('Where the points came from')}</h2>
        <span class="card-header-hint">${t('{total} pts in this timeframe', { total: total.toLocaleString() })}</span>
      </div>
      <div class="card-body card-body-padded">
        ${rows}
        ${restCount > 0 ? `<p class="muted-copy source-mix-rest">${tn(restCount, 'Plus {n} smaller source worth {points} pts between them.', 'Plus {n} smaller sources worth {points} pts between them.', { points: restPoints.toLocaleString() })}</p>` : ''}
      </div>
    </div>`;
}

/** Timeframe control for the member profile. */
/**
 * "340 points behind #8 Karnak · 1,120 ahead of #10 Vex".
 *
 * A rank on its own tells a member nothing they can act on. The gap is a
 * number of chests, which is a decision about tonight.
 *
 * Two cases where the obvious rendering lies. On any short window most of the
 * roster is on zero, so a member sitting there is not "ahead of #40 by 0" —
 * they are tied, and the tie is what matters. And last place has nobody below,
 * so that clause is dropped rather than printed against an absent neighbour.
 */
function memberRankGapHtml(neighbours) {
  if (!neighbours) return '';
  const parts = [];

  if (neighbours.tiedWith > 0 && neighbours.points === 0) {
    parts.push(tn(neighbours.tiedWith, 'tied with {n} other on 0', 'tied with {n} others on 0'));
  } else if (neighbours.tiedWith > 0) {
    parts.push(tn(neighbours.tiedWith, 'tied with {n} other', 'tied with {n} others'));
  }
  if (neighbours.above) {
    parts.push(tn(neighbours.above.gap, '{n} points behind #{rank} {name}', '{n} points behind #{rank} {name}', {
      rank: neighbours.above.rank, name: esc(playerName(neighbours.above.name)),
    }));
  }
  // Only worth saying when there is daylight; "0 ahead" is a tie, already said.
  if (neighbours.below && neighbours.below.gap > 0) {
    parts.push(t('{gap} ahead of #{rank} {name}', {
      gap: neighbours.below.gap.toLocaleString(), rank: neighbours.below.rank, name: esc(playerName(neighbours.below.name)),
    }));
  }
  if (parts.length === 0) return '';
  return `<p class="muted-copy member-rank-gap">${parts.join(' · ')}</p>`;
}

// ─── Consistency ───
// Every ranking in this app is a sum, and a sum pays one lucky 6,000-point
// event drop exactly what it pays five weeks of turning up. These are the
// numbers that tell the two apart — for the member, against themselves.

// Below this many days of history, "your own baseline" is not a baseline and
// the comparison sentence is withheld rather than computed from noise.
const CONSISTENCY_MIN_DAYS = 28;
const CONSISTENCY_RECENT_DAYS = 7;

/** Dense day skeleton for a member's own 90-day series. */
function denseMemberSeries(rows, fromDay, toDay) {
  const byDay = new Map((rows || []).map((r) => [r.day, r]));
  const out = [];
  const cursor = new Date(`${fromDay}T00:00:00Z`);
  const last = new Date(`${toDay}T00:00:00Z`);
  if (Number.isNaN(cursor.getTime()) || Number.isNaN(last.getTime())) return out;
  for (let guard = 0; cursor <= last && guard < 400; guard += 1) {
    const key = cursor.toISOString().slice(0, 10);
    const hit = byDay.get(key);
    out.push({ day: key, chests: hit?.chests || 0, points: hit?.points || 0 });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

/** Longest and current runs of consecutive active days, oldest-first input. */
function streaksOf(series) {
  let longest = 0;
  let run = 0;
  for (const d of series) {
    if (d.chests > 0) {
      run += 1;
      if (run > longest) longest = run;
    } else {
      run = 0;
    }
  }
  // The current streak counts back from the end. The final day is "today so
  // far" and may legitimately be empty at 9am, so an empty last day does not
  // break a streak — only an empty day before it does.
  let current = 0;
  for (let i = series.length - 1; i >= 0; i -= 1) {
    if (series[i].chests > 0) current += 1;
    else if (i < series.length - 1) break;
  }
  return { longest, current };
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * The member's own consistency: best day, streaks, and how the last week
 * compares to their own habit rather than to the clan.
 *
 * Deliberately measured against THEMSELVES. Telling somebody they are below the
 * clan average says mostly which clan they joined; telling them they are below
 * their own eight-week median is a fact about them, and it is the one that
 * moves before a member disappears.
 */
function memberConsistencyHtml(data) {
  const raw = data.dailySeries;
  if (!Array.isArray(raw) || !data.seriesFrom || !data.seriesTo) return '';
  const series = denseMemberSeries(raw, data.seriesFrom, data.seriesTo);
  if (series.length === 0) return '';

  const activeDays = series.filter((d) => d.chests > 0).length;
  if (activeDays === 0) return '';

  const { longest, current } = streaksOf(series);
  const best = series.reduce((a, d) => (d.points > a.points ? d : a), series[0]);

  // Trailing 7-day mean, for the line over the bars.
  const trailing = series.map((_, i) => {
    const from = Math.max(0, i - (CONSISTENCY_RECENT_DAYS - 1));
    const slice = series.slice(from, i + 1);
    return slice.reduce((sum, d) => sum + d.points, 0) / slice.length;
  });

  // "Your last 7 days vs your own median day" — over the eight weeks BEFORE
  // the recent window, so the thing being measured isn't inside its own
  // baseline.
  let verdict = '';
  const baseline = series.slice(0, Math.max(0, series.length - CONSISTENCY_RECENT_DAYS));
  if (baseline.length >= CONSISTENCY_MIN_DAYS) {
    const baseMedian = median(baseline.map((d) => d.points));
    const recentMean = series.slice(-CONSISTENCY_RECENT_DAYS)
      .reduce((sum, d) => sum + d.points, 0) / CONSISTENCY_RECENT_DAYS;
    if (baseMedian > 0) {
      const change = Math.round(((recentMean - baseMedian) / baseMedian) * 100);
      if (Math.abs(change) >= 15) {
        verdict = change > 0
          ? `<p class="consistency-verdict is-up">${tn(CONSISTENCY_RECENT_DAYS, 'Your last {n} days are {pct}% above your own recent median day.', 'Your last {n} days are {pct}% above your own recent median day.', { n: CONSISTENCY_RECENT_DAYS, pct: change })}</p>`
          : `<p class="consistency-verdict is-down">${tn(CONSISTENCY_RECENT_DAYS, 'Your last {n} days are {pct}% below your own recent median day.', 'Your last {n} days are {pct}% below your own recent median day.', { n: CONSISTENCY_RECENT_DAYS, pct: Math.abs(change) })}</p>`;
      } else {
        verdict = `<p class="consistency-verdict">${tn(CONSISTENCY_RECENT_DAYS, 'Your last {n} days are in line with your own recent median day.', 'Your last {n} days are in line with your own recent median day.', { n: CONSISTENCY_RECENT_DAYS })}</p>`;
      }
    }
  }

  const peak = Math.max(1, ...series.map((d) => d.points));
  const peakTrail = Math.max(1, ...trailing);
  const bars = series.map((d, i) => {
    const h = d.points > 0 ? Math.max(2, Math.round((d.points / peak) * 100)) : 0;
    const meanPct = Math.round((trailing[i] / peakTrail) * 100);
    return `<span class="consistency-col" title="${t('{day}: {points} pts', { day: d.day, points: d.points.toLocaleString() })}">
        <span class="consistency-bar" style="height: ${h}%"></span>
        <span class="consistency-mean" style="bottom: ${meanPct}%"></span>
      </span>`;
  }).join('');

  return `
    <div class="card">
      <div class="card-header">
        <h2>${t('Consistency')}</h2>
        <span class="card-header-hint">${data.seriesSinceJoin
          ? tn(series.length, '{n} game day since first seen ({date}), whatever the timeframe above', '{n} game days since first seen ({date}), whatever the timeframe above', { n: series.length, date: esc(data.seriesFrom.replace(/-/g, '/')) })
          : tn(series.length, 'Last {n} game days, whatever the timeframe above', 'Last {n} game days, whatever the timeframe above', { n: series.length })}</span>
      </div>
      <div class="card-body card-body-padded">
        <div class="stats-grid consistency-stats">
          <div class="stat-card">
            <div class="label">${t('Days active')}</div>
            <div class="value">${activeDays.toLocaleString()}<span class="stat-of"> ${t('of {count}', { count: series.length })}</span></div>
          </div>
          <div class="stat-card">
            <div class="label">${t('Current streak')}</div>
            <div class="value">${current.toLocaleString()}</div>
            <div class="sub">${t('longest {count}', { count: longest.toLocaleString() })}</div>
          </div>
          <div class="stat-card">
            <div class="label">${t('Best day')}</div>
            <div class="value">${best.points.toLocaleString()}</div>
            <div class="sub">${esc(best.day)}</div>
          </div>
        </div>
        ${verdict}
        <div class="consistency-chart" role="img" aria-label="${tn(series.length, 'Points per day over the last {n} game days', 'Points per day over the last {n} game days', { n: series.length })}">${bars}</div>
        <p class="muted-copy consistency-note">
          ${t('Bars are points per game day; the line is a {days}-day rolling average. An empty day means no chests were collected — it does not mean the scanner was down.', { days: CONSISTENCY_RECENT_DAYS })}
        </p>
      </div>
    </div>`;
}

function memberPeriodControlsHtml() {
  const buttons = MEMBER_PERIODS.map((p) =>
    `<button class="btn ${currentMemberPeriod === p ? 'active' : ''}" data-mperiod="${p}">${MEMBER_PERIOD_LABEL[p]}</button>`,
  ).join('');
  return `
    <div class="member-period-controls">
      <div class="period-selector">${buttons}</div>
      ${renderPeriodNav({
        period: currentMemberPeriod,
        offset: currentMemberOffset,
        prevAttr: 'data-mperiod-nav="prev"',
        nextAttr: 'data-mperiod-nav="next"',
        navClass: 'member-nav',
      })}
    </div>`;
}

/**
 * Re-read the profile for the current timeframe.
 *
 * Keeps the address bar in step with replaceState rather than assigning the
 * hash: assigning it re-enters the router, which would re-run viewMember and
 * refetch everything a second time.
 */
async function reloadMemberDetail() {
  const id = currentMemberId;
  if (id === null) return;
  currentMemberChestsPage = 1;
  const next = memberHash(id, currentMemberPeriod,
    periodAnchorFromOffset(currentMemberPeriod, currentMemberOffset));
  if (window.location.hash !== next) window.history.replaceState(null, '', next);
  const data = await api(`/members/${id}${memberWindowQuery()}`);
  if (!data || data.error) return;
  await loadAndRenderMemberDetail(data);
}

function wireMemberPeriodControls() {
  document.querySelectorAll('[data-mperiod]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      currentMemberPeriod = btn.dataset.mperiod;
      currentMemberOffset = 0;
      await reloadMemberDetail();
    });
  });
  document.querySelectorAll('[data-mperiod-nav]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      currentMemberOffset += btn.dataset.mperiodNav === 'next' ? -1 : 1;
      if (currentMemberOffset < 0) currentMemberOffset = 0;
      await reloadMemberDetail();
    });
  });
}

function renderMemberDetail(data, chestPage, triumphalPage = { chests: [], total: 0 }, resourceCardHtml = '', mightCardHtml = '', mightStatsHtml = '', resourcePage = { rows: [], total: 0 }, guards = null) {
  currentMemberAway = data?.away ?? null;
  const content = $('#content');
  const chests = chestPage.chests || [];
  const total = chestPage.total || 0;
  const totalPages = Math.max(1, Math.ceil(total / MEMBER_CHESTS_PAGE_SIZE));
  if (currentMemberChestsPage > totalPages) currentMemberChestsPage = totalPages;

  const triumphals = triumphalPage.chests || [];
  const triumphalTotal = triumphalPage.total || 0;
  const triumphalTotalPages = Math.max(1, Math.ceil(triumphalTotal / MEMBER_CHESTS_PAGE_SIZE));
  if (currentMemberTriumphalsPage > triumphalTotalPages) currentMemberTriumphalsPage = triumphalTotalPages;
  const hasTriumphals = triumphalTotal > 0;

  const resourceRows = resourcePage.rows || [];
  const resourceTotal = resourcePage.total || 0;
  const resourceTotalPages = Math.max(1, Math.ceil(resourceTotal / MEMBER_CHESTS_PAGE_SIZE));
  if (currentMemberResourcesPage > resourceTotalPages) currentMemberResourcesPage = resourceTotalPages;
  const hasResources = resourceTotal > 0;

  // Reset to the chests tab if the operator's saved tab choice no
  // longer applies (e.g. they were on Triumphals but the underlying
  // rows are now empty after a delete).
  if (currentMemberChestsTab === 'triumphals' && !hasTriumphals) currentMemberChestsTab = 'chests';
  if (currentMemberChestsTab === 'resources' && !hasResources) currentMemberChestsTab = 'chests';

  const paginationControls = total > MEMBER_CHESTS_PAGE_SIZE
    ? `<div class="pagination">
        <button class="btn btn-tight" data-action="member-chests-page-prev" data-member-id="${data.id}" ${currentMemberChestsPage <= 1 ? 'disabled' : ''}>${t('← Prev')}</button>
        <span class="pagination-info">${tn(total, 'Page {page} of {pages} · {n} chests', 'Page {page} of {pages} · {n} chests', { page: currentMemberChestsPage, pages: totalPages, n: total })}</span>
        <button class="btn btn-tight" data-action="member-chests-page-next" data-member-id="${data.id}" ${currentMemberChestsPage >= totalPages ? 'disabled' : ''}>${t('Next →')}</button>
      </div>`
    : '';

  const triumphalPaginationControls = triumphalTotal > MEMBER_CHESTS_PAGE_SIZE
    ? `<div class="pagination">
        <button class="btn btn-tight" data-action="member-triumphals-page-prev" data-member-id="${data.id}" ${currentMemberTriumphalsPage <= 1 ? 'disabled' : ''}>${t('← Prev')}</button>
        <span class="pagination-info">${tn(triumphalTotal, 'Page {page} of {pages} · {n} triumphal chests', 'Page {page} of {pages} · {n} triumphal chests', { page: currentMemberTriumphalsPage, pages: triumphalTotalPages, n: triumphalTotal })}</span>
        <button class="btn btn-tight" data-action="member-triumphals-page-next" data-member-id="${data.id}" ${currentMemberTriumphalsPage >= triumphalTotalPages ? 'disabled' : ''}>${t('Next →')}</button>
      </div>`
    : '';

  const resourcePaginationControls = resourceTotal > MEMBER_CHESTS_PAGE_SIZE
    ? `<div class="pagination">
        <button class="btn btn-tight" data-action="member-resources-page-prev" data-member-id="${data.id}" ${currentMemberResourcesPage <= 1 ? 'disabled' : ''}>${t('← Prev')}</button>
        <span class="pagination-info">${tn(resourceTotal, 'Page {page} of {pages} · {n} rows', 'Page {page} of {pages} · {n} rows', { page: currentMemberResourcesPage, pages: resourceTotalPages, n: resourceTotal })}</span>
        <button class="btn btn-tight" data-action="member-resources-page-next" data-member-id="${data.id}" ${currentMemberResourcesPage >= resourceTotalPages ? 'disabled' : ''}>${t('Next →')}</button>
      </div>`
    : '';

  // Rank badge — top 3 get gold/silver/bronze styling
  const rank = data.rank;
  const totalRanked = data.totalRanked;
  let rankBadge = '';
  if (rank !== null && rank !== undefined) {
    const isTop3 = rank <= 3;
    const medal = rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : '';
    rankBadge = `<div class="member-rank-badge${isTop3 ? ' top-3 rank-' + rank : ''}">
      ${medal ? `<span class="member-rank-medal">${medal}</span>` : ''}
      <span class="member-rank-label">${MEMBER_RANK_LABEL[currentMemberPeriod] || t('Rank')}</span>
      <span class="member-rank-value">#${rank}${totalRanked ? ` / ${totalRanked}` : ''}</span>
    </div>`;
  }

  // Single-day record badges: only rendered if this member is in the
  // clan's top 3 for chest count or points on a single day.
  const singleDayBadges = data.singleDayBadges || {};
  const badgeMedals = ['🥇', '🥈', '🥉'];
  const recordBadgesHtml = [
    singleDayBadges.bestChestDay ? `<span class="record-badge" title="${t('Personal record and one of the clan\'s top 3 best single days for chests')}">
      <span class="record-badge-medal">${badgeMedals[singleDayBadges.bestChestDay.rank - 1]}</span>
      <span class="record-badge-text">${tn(singleDayBadges.bestChestDay.value, '#{rank} best chest day — <strong>{n}</strong> chests on {date}', '#{rank} best chest day — <strong>{n}</strong> chests on {date}', { rank: singleDayBadges.bestChestDay.rank, date: esc(singleDayBadges.bestChestDay.date || '') })}</span>
    </span>` : '',
    singleDayBadges.bestPointDay ? `<span class="record-badge" title="${t('Personal record and one of the clan\'s top 3 best single days for points')}">
      <span class="record-badge-medal">${badgeMedals[singleDayBadges.bestPointDay.rank - 1]}</span>
      <span class="record-badge-text">${t('#{rank} best point day — <strong>{value}</strong> pts on {date}', { rank: singleDayBadges.bestPointDay.rank, value: singleDayBadges.bestPointDay.value.toLocaleString(), date: esc(singleDayBadges.bestPointDay.date || '') })}</span>
    </span>` : '',
  ].filter(Boolean).join('');

  // Build chest type breakdown card
  const totalChests = data.stats?.totalChests ?? 0;
  const totalPoints = data.stats?.totalPoints ?? 0;
  const chestsByType = data.stats?.chestsByType || {};

  // First Seen and Last Seen were two cards. They're the same kind of fact
  // about one span of time, and splitting them cost a sixth of the strip —
  // enough that a clan with might tracking pushed the last card onto a row of
  // its own (the container is 1200px, so the grid fits six 160px tracks and no
  // more). Merged: the headline is the recency that actually gets read, and
  // the sub line carries the relative time plus when the player showed up.
  const seenSub = [
    data.lastSeen ? formatRelativeTime(data.lastSeen) : '—',
    data.firstSeen ? t('first {date}', { date: formatDateShort(data.firstSeen) }) : '',
  ].filter(Boolean).join(' · ');
  const seenTitle = [
    data.lastSeen ? t('Last seen {date}', { date: formatDate(data.lastSeen) }) : t('Never seen'),
    data.firstSeen ? t('first seen {date}', { date: formatDate(data.firstSeen) }) : '',
  ].filter(Boolean).join(' · ');

  // Weekly progress
  const progress = data.progress || { thisWeek: { chests: 0, points: 0 }, lastWeek: { chests: 0, points: 0 }, chestsDelta: 0, pointsDelta: 0 };
  const formatDelta = (delta) => {
    if (delta === 0) return { text: '±0', cls: 'progress-flat' };
    if (delta > 0) return { text: `+${delta.toLocaleString()}`, cls: 'progress-up' };
    return { text: delta.toLocaleString(), cls: 'progress-down' };
  };
  const chestsDelta = formatDelta(progress.chestsDelta);
  const pointsDelta = formatDelta(progress.pointsDelta);
  const chestsArrow = progress.chestsDelta > 0 ? '▲' : progress.chestsDelta < 0 ? '▼' : '—';
  const pointsArrow = progress.pointsDelta > 0 ? '▲' : progress.pointsDelta < 0 ? '▼' : '—';

  // Order types by rarity (commonest to rarest, putting unknown last)
  const typeOrder = ['common', 'uncommon', 'rare', 'epic', 'legendary', 'arena', 'event', 'unknown'];
  const typeBreakdown = typeOrder
    .map((type) => ({ type, count: chestsByType[type] || 0 }))
    .filter((entry) => entry.count > 0);

  const breakdownHtml = typeBreakdown.length > 0
    ? typeBreakdown.map((entry) => {
        const pct = totalChests > 0 ? Math.round((entry.count / totalChests) * 100) : 0;
        return `<div class="type-row type-row--compact type-${entry.type}">
          <span class="type-row-name"><span class="type-row-dot"></span>${CHEST_TYPE_LABEL[entry.type]}</span>
          <div class="type-row-bar"><span style="width: ${pct}%"></span></div>
          <span class="type-row-value">${entry.count}</span>
          <span class="type-row-pct">${pct}%</span>
        </div>`;
      }).join('')
    : `<div class="empty-state"><p>${t('No chests yet.')}</p></div>`;

  // The Statistics sheet's top: the timeframe, its rank and records, the
  // rank gap and pace, and the totals (what the profile header used to hold).
  const statsTopHtml = `
    <div class="card">
      <div class="card-body card-body-padded">
        ${memberPeriodControlsHtml()}
        ${rankBadge ? `<div class="mb-12">${rankBadge}</div>` : ''}
        ${recordBadgesHtml ? `<div class="mb-12">${recordBadgesHtml}</div>` : ''}
        ${memberRankGapHtml(data.neighbours)}
        ${memberPaceHtml(data.neighbours ? data.neighbours.points : null)}
        <div class="stats-grid">
          <div class="stat-card">
            <div class="label">${currentMemberPeriod === 'all' ? t('Total Chests') : t('Chests')}</div>
            <div class="value">${totalChests.toLocaleString()}</div>
          </div>
          <div class="stat-card">
            <div class="label">${currentMemberPeriod === 'all' ? t('Total Points') : t('Points')}</div>
            <div class="value">${totalPoints.toLocaleString()}</div>
          </div>
          <div class="stat-card">
            <div class="label">${t('Seen')}</div>
            <div class="value member-detail-date" title="${esc(seenTitle)}">${formatDateShort(data.lastSeen)}</div>
            <div class="sub stat-sub-tight" title="${esc(seenTitle)}">${esc(seenSub)}</div>
          </div>
          ${/* Might + Hero Level from the daily member-list capture. Absent
                entirely when might tracking has never run for this clan. */''}
          ${mightStatsHtml}
          ${memberGuardsStatHtml(guards)}
          ${memberDragonStatHtml(currentMemberGame)}
        </div>
      </div>
    </div>`;

  // Might: the might chart, then the resources the member donated.
  const mightPanelHtml = `
    ${mightCardHtml}
    ${resourceCardHtml}`;

  // Filled in place when the (slow) event overview lands — see
  // loadAndRenderMemberDetail.
  const eventsPanelHtml = `<div id="memberEventsSlot">${memberEventsHtml || memberEventsNoteHtml(t('Loading…'))}</div>`;

  const overviewPanelHtml = `
    ${memberConsistencyHtml(data)}

    ${memberSourceMixHtml(data.sourceMix)}

    <div class="two-col-grid">
      <div class="card">
        <div class="card-header">
          <h2>${t('Weekly Progress')}</h2>
          <span class="card-header-hint">${t('This game week vs last, whatever the timeframe above')}</span>
        </div>
        <div class="card-body card-body-padded">
          <div class="progress-grid">
            <div class="progress-card">
              <div class="progress-label">${t('Chests this week')}</div>
              <div class="progress-value">${progress.thisWeek.chests.toLocaleString()}</div>
              <div class="progress-delta ${chestsDelta.cls}">
                <span class="progress-arrow">${chestsArrow}</span>
                ${chestsDelta.text}
                <span class="progress-vs">${t('vs {count}', { count: progress.lastWeek.chests.toLocaleString() })}</span>
              </div>
            </div>
            <div class="progress-card">
              <div class="progress-label">${t('Points this week')}</div>
              <div class="progress-value">${progress.thisWeek.points.toLocaleString()}</div>
              <div class="progress-delta ${pointsDelta.cls}">
                <span class="progress-arrow">${pointsArrow}</span>
                ${pointsDelta.text}
                <span class="progress-vs">${t('vs {count}', { count: progress.lastWeek.points.toLocaleString() })}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header"><h2>${t('Chest Type Breakdown')}</h2></div>
        <div class="card-body card-body-padded">
          <div class="type-breakdown-list">
            ${breakdownHtml}
          </div>
        </div>
      </div>
    </div>`;

  const historyCardHtml = (() => {
      // All three tab tables are width-locked (table-layout: fixed +
      // colgroup, per the leaderboard/members pattern): paging swaps the
      // whole tbody, so without it every page recomputed its columns from
      // its own longest cell and Prev/Next made the table jump.
      const chestsRows = chests.length > 0
        ? `<table class="table-responsive member-chests-table">
            <colgroup>
              <col class="col-chest">
              <col class="col-type">
              <col class="col-source">
              <col class="col-points">
              <col class="col-date">
            </colgroup>
            <thead><tr><th>${t('Chest')}</th><th>${t('Type')}</th><th>${t('Source')}</th><th class="num">${t('Points')}</th><th>${t('Received')}</th></tr></thead><tbody>
            ${chests.map((c) => `<tr>
              <td data-label="${t('Chest')}" data-role="primary"><span class="mrow-name">${chestLabelHtml(c.chestName, `<a class="member-link" href="${chestHash(c.chestName, 'all')}">${esc(tGame(c.chestName))}</a>`, { source: c.chestSource })}</span><span class="mrow-sub">${formatDate(c.effectiveAt)}</span></td>
              <td data-label="${t('Type')}"><span class="chest-type ${c.chestType}">${CHEST_TYPE_LABEL[c.chestType] ?? c.chestType}</span></td>
              <td data-label="${t('Source')}">${sourceLink(c.chestSource)}</td>
              <td data-label="${t('Points')}" class="num" data-role="metric">${c.pointValue}</td>
              <td data-label="${t('Received')}" data-role="hidden">${formatDate(c.effectiveAt)}</td>
            </tr>`).join('')}
          </tbody></table>${paginationControls}`
        : `<div class="empty-state"><p>${t('No chests.')}</p></div>`;

      const triumphalRows = triumphals.length > 0
        ? `<table class="table-responsive member-triumphals-table">
            <colgroup>
              <col class="col-chest">
              <col class="col-source">
              <col class="col-date">
            </colgroup>
            <thead><tr><th>${t('Chest')}</th><th>${t('Source')}</th><th>${t('Received')}</th></tr></thead><tbody>
            ${triumphals.map((c) => `<tr>
              <td data-label="${t('Chest')}" data-role="primary"><span class="mrow-name">${chestLabelHtml(c.chestName, esc(tGame(c.chestName)), { source: c.chestSource })}</span><span class="mrow-sub">${esc(tGame(c.chestSource))}</span></td>
              <td data-label="${t('Source')}" data-role="hidden">${esc(tGame(c.chestSource))}</td>
              <td data-label="${t('Received')}" data-role="metric">${formatDate(c.effectiveAt)}</td>
            </tr>`).join('')}
          </tbody></table>${triumphalPaginationControls}`
        : `<div class="empty-state"><p>${t('No triumphal chests.')}</p></div>`;

      // Resource ledger — this member's rows from the Clan Capital history,
      // same columns as the Resources Admin table minus Member (implied) and
      // the Edit action (editing stays on the Resources page, which is
      // admin-gated; this view is read-only for everyone).
      const resourceTableRows = resourceRows.length > 0
        ? `<table class="table-responsive member-resources-table">
            <colgroup>
              <col class="col-resource">
              <col class="col-direction">
              <col class="col-amount">
              <col class="col-date">
            </colgroup>
            <thead><tr><th>${t('Resource')}</th><th>${t('Direction')}</th><th class="num">${t('Amount')}</th><th>${t('Date')}</th></tr></thead><tbody>
            ${resourceRows.map((tx) => `<tr>
              <td data-label="${t('Resource')}" data-role="primary"><span class="mrow-name">${resourceIconHtml(tx.resourceTypeSlug, tx.resourceTypeName, tx.amount)}</span><span class="mrow-sub">${esc(formatGameDayShort(tx.transactionDate))}</span></td>
              <td data-label="${t('Direction')}">${directionPillHtml(tx.direction)}</td>
              <td data-label="${t('Amount')}" class="num" data-role="metric">${esc(formatResourceAmount(tx.resourceTypeSlug, tx.amount))}</td>
              <td data-label="${t('Date')}" data-role="hidden">${esc(formatGameDayShort(tx.transactionDate))}</td>
            </tr>`).join('')}
          </tbody></table>${resourcePaginationControls}`
        : `<div class="empty-state"><p>${t('No resources.')}</p></div>`;

      // When the member has neither triumphal nor resource rows, fall back to
      // the unadorned "Chest History" card so the page doesn't show a
      // pointless single-tab switcher. Once either exists we switch to the
      // same tabbed layout used by the session-detail page, with the
      // operator's active tab preserved across pagination rerenders via
      // currentMemberChestsTab.
      if (!hasTriumphals && !hasResources) {
        return `<div class="card">
          <div class="card-header"><h2>${t('Chest History')}</h2></div>
          <div class="card-body">${chestsRows}</div>
        </div>`;
      }

      const tabs = [
        { key: 'chests', label: t('Chests ({count})', { count: total }), body: chestsRows },
        ...(hasTriumphals ? [{ key: 'triumphals', label: t('Triumphal Chests ({count})', { count: triumphalTotal }), body: triumphalRows }] : []),
        ...(hasResources ? [{ key: 'resources', label: t('Resources ({count})', { count: resourceTotal }), body: resourceTableRows }] : []),
      ];
      return `<div class="card" id="memberChestsCard">
        <div class="card-header leaderboard-header">
          <div class="period-selector" id="memberChestsTabs">
            ${tabs.map((tab) => `<button class="btn ${currentMemberChestsTab === tab.key ? 'active' : ''}" data-member-tab="${tab.key}">${tab.label}</button>`).join('')}
          </div>
        </div>
        <div class="card-body">
          ${tabs.map((tab) => `<div data-member-panel="${tab.key}" class="${currentMemberChestsTab === tab.key ? '' : 'is-hidden'}">${tab.body}</div>`).join('')}
        </div>
      </div>`;
    })();

  // The profile (pages/member-profile.js): who they are, this week's numbers
  // and what happened, by game day. Every older panel is a sheet behind
  // "Everything else", so nothing it showed before is lost.
  const profile = memberProfileModule;
  const game = currentMemberGame;
  const sheets = [
    { key: 'history', label: t('Chest history'), hint: t('Every chest, triumphal chest and resource row'), html: historyCardHtml },
    { key: 'overview', label: t('Statistics'), hint: t('Totals, records, pace, consistency and sources'), html: `${statsTopHtml}${overviewPanelHtml}` },
    { key: 'events', label: t('Events'), hint: t('Tin Man and recent event runs'), html: eventsPanelHtml },
    ...(mightPanelHtml.trim() ? [{ key: 'might', label: t('Might and resources'), hint: t('Might over time, Gold Ingots, resources sent'), html: mightPanelHtml }] : []),
    // Read from the game: only for members linked to a game player.
    ...(game ? [
      { key: 'research', label: t('Research'), hint: '', html: memberTechPanelHtml('research') },
      { key: 'talents', label: t('Talents'), hint: '', html: memberTechPanelHtml('talent') },
      { key: 'captains', label: t('Captains'), hint: t('Captains, gear, artifacts, Hall of Fame and the Dragon'), html: memberCaptainsPanelHtml() },
      { key: 'speeds', label: t('City bonuses'), hint: t('Speeds, production, army, crypts and more: where they come from and how they moved'), html: memberSpeedsPanelHtml() },
    ] : []),
    // Everything recorded about the member, newest first (member-timeline.js).
    { key: 'timeline', label: t('Timeline'), hint: t('Everything recorded, newest first'), html: memberTimelinePanelHtml() },
  ];
  const week = currentMemberWeek;
  // This week's goal for THIS member: only the time they have been in the clan.
  const weekGoal = memberGoalForWindow(weeklyGoalForWindow(memberGoalInfo, 'weekly', 0), computeGameWindow('weekly', 0), currentMemberAway);
  content.innerHTML = profile.profilePageHtml({
    backHtml: `<button class="btn btn-sm" data-action="member-back">${t('← Back')}</button>`,
    identity: profile.identityHtml({ name: playerName(data.name), game, titlesHtml: memberTitlesHtml(game?.titles) }),
    pins: profile.pinsHtml({
      progress: week?.neighbours
        ? { ...progress, thisWeek: { ...progress.thisWeek, points: week.neighbours.points } }
        : progress,
      goal: weekGoal.goal,
      goalPartial: weekGoal.partial,
      week,
      player: game?.player,
      guardsHtml: guards?.summary ? guardsCellHtml(guards.summary) : '',
    }),
    // What their city is doing (research, upgrades, training, forge): a member linked to a game player.
    now: game ? profile.nowSlotHtml() : '',
    more: profile.moreListHtml(sheets),
    sheets,
  });
  const page = content.querySelector('.mp-page');
  wireMemberTitles(page, game?.titles);
  // The might chart is sized from its box, which a closed sheet doesn't have,
  // so it is drawn the first time its sheet opens. Once per render: draw()
  // also wires the card's window buttons, and a second call would stack them.
  let mightDrawn = false;
  const mountTechs = (key) => {
    if (key === 'research' || key === 'talents') {
      mountMemberTechs(page, data.id, key === 'research' ? 'research' : 'talent', game?.tiers ?? null);
    }
    if (key === 'captains') mountMemberCaptains(page, data.id);
    if (key === 'speeds') mountMemberSpeeds(page, data.id);
    if (key === 'timeline') mountMemberTimeline(page, data.id);
  };
  profile.mountProfile(page, {
    memberId: data.id,
    name: playerName(data.name),
    dailySeries: data.dailySeries,
    reopen: sheets.some((s) => s.key === currentMemberView) ? currentMemberView : null,
    onSheet: (key) => {
      currentMemberView = key;
      if (key === 'might' && !mightDrawn) {
        mightDrawn = true;
        currentMemberMightDraw();
      }
      mountTechs(key);
    },
  });

  // Wire up the tab switcher — mirrors the pattern in sessions.js.
  // Flipping tabs is purely client-side: every dataset is already in
  // module scope, so no round-trip is needed — just re-render.
  if (hasTriumphals || hasResources) {
    const tabBar = content.querySelector('#memberChestsTabs');
    tabBar?.addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-member-tab]');
      if (!btn) return;
      const next = btn.dataset.memberTab;
      if (next === currentMemberChestsTab) return;
      currentMemberChestsTab = next;
      renderMemberDetail(
        data, chestPage, triumphalPage,
        resourceCardHtml, mightCardHtml, mightStatsHtml, resourcePage, guards,
      );
    });
  }

  // The Statistics sheet's timeframe buttons. A sheet open before this
  // re-render was reopened by mountProfile, which also drew the might chart.
  wireMemberPeriodControls();
}

/** A one-line card for the Events tab while it loads, or when it has nothing. */
function memberEventsNoteHtml(text) {
  return `<div class="card"><div class="card-body card-body-padded"><div class="empty-state"><p>${text}</p></div></div></div>`;
}

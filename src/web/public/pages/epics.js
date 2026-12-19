// Epics — the epic watch (docs/kingdom-epics.md).
//
// Every epic in the clan's kingdom from the moment the kingdom chat announces
// it: where it stands, how much of its health is left and what that leaves to
// earn — the points, the chests still to drop and where the next one drops —
// read from the game every 30 seconds between scans. Whether it is being hit
// right now (its health moved within LIVE_HIT_MS) and when it runs out.
//
// History keeps every epic that went, a game day at a time: killed, ran
// out, or never seen on the map, with when it was last seen and at what health.
//
//   #epics           On the map   GET /api/kingdom/epics (repainted every 30 s)
//   #epics/history   History      GET /api/kingdom/epics/history?offset=N

import { api } from '../lib/api.js';
import { esc, formatRelativeTime, formatDateShort, reapplyDetailsState } from '../lib/ui.js';
import { t, tn, tGame } from '../lib/i18n.js';
import { loadGameArt, epicIconUrl } from '../lib/game-art.js';
import { compactNumber, formatSeconds } from '../lib/reward-format.js';
import {
  subTabsHtml, centreCurrentSubTab, statTilesHtml, statTileHtml, tableCardHtml, emptyHtml, notesHtml,
  errorStateHtml, wireRetry, segHtml, periodScrubberHtml, refusalText, foldHtml,
} from '../lib/ui-kit.js';
import { computeGameWindow } from '../lib/period.js';
import { getGameDayRolloverUtcHour } from '../lib/state.js';

const PAGE_SIZE = 25;
/** How far back History steps (the server's HISTORY_DAYS). */
const HISTORY_DAYS = 60;
/** The page repaints as often as the server reads the map (EPIC_TICK_MS). */
const REFRESH_MS = 30_000;
/** How long after the server's read is due the page asks: the read itself takes a few seconds. */
const AFTER_READ_MS = 5_000;
/** Health that moved within this long: "Being hit" (four reads). */
const LIVE_HIT_MS = 2 * 60_000;
/** Chest steps drawn on the health bar up to this many chests (Doomtree's 375 would be a solid band). */
const MAX_NOTCHES = 40;
/** The pin before a location (stroke icon, like the nav's). */
const PIN = '<svg class="epic-pin" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>';

// History opens on today's game day; the arrows step back from it.
// Fewest stacks first: what most players hit an epic for (the user, Dec 19 2026).
const state = { kind: 'all', sort: 'stacks', page: 1, offset: 0, histKind: 'all', histPage: 1, foldPage: 1 };
let timer = null;
let onVisible = null;
/** Bumped by every render: a refresh still in flight from an earlier one never paints. */
let renderGen = 0;

function stopTimer() {
  if (timer) clearTimeout(timer);
  timer = null;
  if (onVisible) document.removeEventListener('visibilitychange', onVisible);
  onVisible = null;
}

/**
 * When to ask again: a few seconds after the server's next read of the
 * kingdom is due (its last read + REFRESH_MS), so a killed epic leaves the
 * page within seconds of the read that saw it go, not up to a minute later
 * (the user, Dec 19 2026: it stayed until a reload). A read that is late
 * is looked for again shortly; reads that have stopped (a restart, until
 * the clan's next scan) are asked for at the usual pace.
 */
function nextRefreshIn(data) {
  if (!data || !Number.isFinite(data.lastReadAt) || !Number.isFinite(data.now)) return REFRESH_MS;
  const due = data.lastReadAt + REFRESH_MS + AFTER_READ_MS - data.now;
  if (due > REFRESH_MS + AFTER_READ_MS) return REFRESH_MS;
  if (due >= 2_000) return due;
  if (due > -REFRESH_MS) return AFTER_READ_MS;
  return REFRESH_MS;
}

// ── Words and numbers ───────────────────────────────────────────────────────

/** "Today 10:41", "Yesterday 18:42", else "2026/12/17 18:42" — the viewer's clock. */
function when(ms) {
  if (!ms) return '—';
  const d = new Date(ms);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  const day = (x) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;
  const now = new Date();
  if (day(d) === day(now)) return t('Today {time}', { time });
  if (day(d) === day(new Date(now.getTime() - 86_400_000))) return t('Yesterday {time}', { time });
  return `${formatDateShort(new Date(ms).toISOString())} ${time}`;
}

/** The epic's name as the game writes it, with its boss when another epic has the same name. */
function kindLabel(kinds, staticId) {
  const k = kinds?.[staticId];
  if (!k?.name) return t('Epic {id}', { id: staticId });
  return k.boss ? `${tGame(k.name)} (${tGame(k.boss)})` : tGame(k.name);
}

const pct = (h) => `${(h * 100).toFixed(1)}%`;

function iconHtml(e, kinds, size = 36) {
  const url = epicIconUrl(e.staticId);
  const label = kindLabel(kinds, e.staticId);
  return url
    ? `<img class="epic-icon" src="${esc(url)}" alt="" width="${size}" height="${size}" loading="lazy">`
    : `<span class="epic-icon is-empty" aria-hidden="true">${esc(label.trim()[0] ?? '?')}</span>`;
}

/** The location as a button that copies it the way the game writes one (K:1071 X:629 Y:633). */
function coordsHtml(e) {
  const text = `K:${e.realm} X:${e.x} Y:${e.y}`;
  return `<button type="button" class="epic-coords" data-epic-copy="${esc(text)}" title="${esc(t('Copy {location}', { location: text }))}">${PIN}<span class="epic-coords-text">${e.realm}:${e.x}:${e.y}</span></button>`;
}

/** The epic: its picture, name and location. */
function epicCellHtml(e, kinds) {
  return `<span class="epic-who">${iconHtml(e, kinds)}<span class="epic-who-text"><span class="epic-name">${esc(kindLabel(kinds, e.staticId))}</span><span class="epic-where">${coordsHtml(e)}</span></span></span>`;
}

/** Health left: what a hit can still earn (or the share alone), a bar with the chest steps and the next one marked. */
function healthHtml(e, kinds) {
  if (e.health === null) return `<span class="muted-copy">${esc(t('Not read yet'))}</span>`;
  const icon = kinds?.[e.staticId]?.pointsIcon;
  const amount = e.points
    ? `${icon ? `<img class="epic-item" src="${esc(icon)}" alt="" width="18" height="18" loading="lazy">` : ''}<b>${esc(compactNumber(e.pointsLeft ?? 0))}</b><span class="ui-big-of"> / ${esc(compactNumber(e.points))}</span>`
    : `<span class="muted-copy">${esc(t('Health'))}</span>`;
  const notches = e.chests && e.chests > 1 && e.chests <= MAX_NOTCHES
    ? Array.from({ length: e.chests - 1 }, (_, i) => `<span class="epic-notch" style="--x:${(((i + 1) / e.chests) * 100).toFixed(2)}%"></span>`).join('')
    : '';
  const next = e.nextChestAt !== null && e.nextChestAt > 0 ? `<span class="ui-bar-tick is-goal" style="--x:${(e.nextChestAt * 100).toFixed(2)}%"></span>` : '';
  return `<div class="epic-health">
      <div class="epic-health-top"><span class="epic-amount">${amount}</span><span class="epic-pct">${esc(pct(e.health))}</span></div>
      <div class="ui-bar epic-bar" role="img" aria-label="${esc(t('{pct} of its health left', { pct: pct(e.health) }))}"><div class="ui-bar-fill" style="--w:${(e.health * 100).toFixed(2)}%"></div>${notches}${next}</div>
    </div>`;
}

/** A stack's share of its units, whole percent as the Discord alert says it; "<1%" for a sliver. */
function stackShare(share) {
  return share > 0 && share < 0.005 ? '<1%' : `${Math.round(share * 100)}%`;
}

/**
 * Stacks left of those it started with; one that lost stacks is marked ▼ with
 * the count in words. Once hit, how much the next stack to go has left —
 * how near the next one is (the Discord stack alert can go out on it).
 */
function stacksHtml(e) {
  if (e.stacksAlive === null) return '—';
  const of = e.stacksTotal ? `<span class="ui-big-of"> / ${e.stacksTotal}</span>` : '';
  const lost = e.stacksTotal ? e.stacksTotal - e.stacksAlive : 0;
  const next = e.nextStack !== null && e.nextStack !== undefined && e.nextStack < 0.995 && e.stacksAlive > 0
    ? `<span class="epic-cell-sub" title="${esc(t('The next stack to go has {pct} of its units left', { pct: stackShare(e.nextStack) }))}">${esc(t('next stack at {pct}', { pct: stackShare(e.nextStack) }))}</span>`
    : '';
  if (lost <= 0) return `${e.stacksAlive}${of}${next}`;
  const words = tn(lost, '{n} stack lost', '{n} stacks lost');
  return `<span class="epic-stacks-lost" title="${esc(words)}"><span aria-hidden="true">▼ </span>${e.stacksAlive}</span>${of}<span class="visually-hidden"> (${esc(words)})</span>${next}`;
}

/**
 * Chests still to drop, and where the next one drops: "next at 14.3M" and
 * "2.9M to go" on lines of their own, so a narrow column never strands
 * "to go" (the user, Dec 19 2026).
 */
function chestsHtml(e, kinds) {
  if (!e.chests) return '<span class="muted-copy">—</span>';
  const icon = kinds?.[e.staticId]?.chestIcon;
  const img = icon ? `<img class="epic-item" src="${esc(icon)}" alt="" width="18" height="18" loading="lazy">` : '';
  if (e.chestsLeft === null) return `${img}<b>${e.chests}</b>`;
  let sub = [];
  if (e.nextChestAt !== null && e.health !== null) {
    sub = e.points
      ? [
        t('next at {amount}', { amount: compactNumber(e.nextChestAt * e.points) }),
        t('{gap} to go', { gap: compactNumber(Math.max(0, (e.pointsLeft ?? 0) - e.nextChestAt * e.points)) }),
      ]
      : [t('next at {pct}', { pct: pct(e.nextChestAt) })];
  }
  return `<span class="epic-chests">${img}<b>${e.chestsLeft}</b><span class="ui-big-of"> / ${e.chests}</span></span>${sub.map((line) => `<span class="epic-cell-sub">${esc(line)}</span>`).join('')}`;
}

/** Whether it is being hit: the health moved at the last reads, or when it last did. */
function activityHtml(e, now) {
  if (!e.checkedAt) return `<span class="muted-copy">${esc(t('Not read yet'))}</span>`;
  let hit;
  if (e.changedAt && now - e.changedAt < LIVE_HIT_MS) hit = `<span class="epic-live"><span class="epic-live-dot" aria-hidden="true">●</span> ${esc(t('Being hit'))}</span>`;
  else if (e.changedAt) hit = esc(t('Last hit {ago}', { ago: formatRelativeTime(e.changedAt) }));
  else hit = `<span class="muted-copy">${esc(t('No hit seen'))}</span>`;
  return `${hit}<span class="epic-cell-sub">${esc(t('read {ago}', { ago: formatRelativeTime(e.checkedAt) }))}</span>`;
}

function appearedHtml(e, now) {
  const at = e.createdAt ?? e.postedAt;
  // endsAt: the game's expiry, or its kind's usual early end (an event's epics — Doomtree stays 2 hours).
  const end = e.endsAt ?? e.expiresAt;
  const left = end && end > now ? formatSeconds((end - now) / 1000) : '';
  const ends = left ? (e.endsEstimated ? t('ends in about {time}', { time: left }) : t('ends in {time}', { time: left })) : '';
  return `${esc(when(at))}${ends ? `<span class="epic-cell-sub">${esc(ends)}</span>` : ''}`;
}

/** How an epic went, glyph + words: killed, gone early (its event ended), ran out, never seen. */
function goneMark(e) {
  if (e.goneReason === 'killed') return { glyph: '<span class="epic-mark is-down" aria-hidden="true">✓</span>', words: t('Killed') };
  if (e.goneReason === 'early') return { glyph: '<span class="epic-mark is-early" aria-hidden="true">◷</span>', words: t('Gone early') };
  if (e.goneReason === 'expired') return { glyph: '<span class="epic-mark is-out" aria-hidden="true">⌛</span>', words: t('Ran out') };
  return { glyph: '<span class="epic-mark is-unseen" aria-hidden="true">—</span>', words: t('Never seen on the map') };
}

// ── Filters, sort, pages ────────────────────────────────────────────────────

/** Kind filter chips with counts, the most first; `current` 'all' or a label. */
function kindChipsHtml(epics, kinds, current, attr) {
  const counts = new Map();
  for (const e of epics) {
    const label = kindLabel(kinds, e.staticId);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  // The chosen kind keeps its chip, at 0, once none of it is left (its last
  // one killed while watching): a filter is never on without showing.
  if (current !== 'all' && !counts.has(current)) counts.set(current, 0);
  if (counts.size < 2 && current === 'all') return '';
  const chips = [['all', t('All'), epics.length], ...[...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([l, n]) => [l, l, n])];
  return `<div class="epic-chips" role="group" aria-label="${esc(t('Show'))}">
      ${chips.map(([key, label, n]) => `<button type="button" class="ui-chip${key === current ? ' is-active' : ''}" aria-pressed="${key === current}" data-${attr}="${esc(key)}">${esc(label)} <span class="ui-chip-n">${n}</span></button>`).join('')}
    </div>`;
}

function filtered(epics, kinds, kind) {
  return kind === 'all' ? epics : epics.filter((e) => kindLabel(kinds, e.staticId) === kind);
}

const SORTS = ['stacks', 'health', 'new', 'ends', 'hit'];

function sorted(epics) {
  const health = (e) => (e.health === null ? 2 : e.health);
  // The share of its stacks still standing (3 of 4 before 7 of 8), then the
  // one whose next stack is nearest gone, then health.
  const stacks = (e) => (e.stacksAlive !== null && e.stacksTotal ? e.stacksAlive / e.stacksTotal : 2);
  const next = (e) => e.nextStack ?? 2;
  const by = {
    stacks: (a, b) => stacks(a) - stacks(b) || next(a) - next(b) || health(a) - health(b),
    health: (a, b) => health(a) - health(b),
    new: (a, b) => b.postedAt - a.postedAt,
    ends: (a, b) => (a.endsAt ?? a.expiresAt ?? Infinity) - (b.endsAt ?? b.expiresAt ?? Infinity),
    hit: (a, b) => (b.changedAt ?? 0) - (a.changedAt ?? 0),
  }[state.sort] ?? (() => 0);
  return [...epics].sort((a, b) => by(a, b) || a.postedAt - b.postedAt || a.id - b.id);
}

function paginationHtml(page, pages, attr) {
  if (pages <= 1) return '';
  return `<div class="pagination">
      <button class="btn btn-tight" data-${attr}="prev" ${page <= 1 ? 'disabled' : ''}>${t('← Prev')}</button>
      <span class="pagination-info">${t('Page {page} of {pages}', { page, pages })}</span>
      <button class="btn btn-tight" data-${attr}="next" ${page >= pages ? 'disabled' : ''}>${t('Next →')}</button>
    </div>`;
}

// ── On the map ──────────────────────────────────────────────────────────────

function mapTableHtml(list, kinds, now) {
  const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  if (state.page > pages) state.page = pages;
  const rows = sorted(list).slice((state.page - 1) * PAGE_SIZE, state.page * PAGE_SIZE).map((e) => `<tr>
      <td data-label="${esc(t('Epic'))}" data-role="primary">${epicCellHtml(e, kinds)}</td>
      <td data-label="${esc(t('Points left'))}" data-role="metric" class="epic-col-health">${healthHtml(e, kinds)}</td>
      <td data-label="${esc(t('Stacks'))}" class="col-num epic-stacks">${stacksHtml(e)}</td>
      <td data-label="${esc(t('Chests left'))}">${chestsHtml(e, kinds)}</td>
      <td data-label="${esc(t('Appeared'))}" class="col-date">${appearedHtml(e, now)}</td>
      <td data-label="${esc(t('Activity'))}">${activityHtml(e, now)}</td>
    </tr>`).join('');
  return `<table class="table-responsive ui-table epics-table">
      <colgroup><col class="epic-col-who"><col class="epic-col-health"><col class="epic-col-stacks"><col class="epic-col-chests"><col class="epic-col-when"><col class="epic-col-act"></colgroup>
      <thead><tr>
        <th scope="col">${esc(t('Epic'))}</th><th scope="col">${esc(t('Points left'))}</th><th scope="col" class="num">${esc(t('Stacks'))}</th>
        <th scope="col">${esc(t('Chests left'))}</th><th scope="col" class="col-date">${esc(t('Appeared'))}</th><th scope="col">${esc(t('Activity'))}</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>${paginationHtml(state.page, pages, 'epics-page')}`;
}

function mapHtml(data) {
  if (!data.realm) return emptyHtml(t('The clan’s kingdom is not known yet: the next scan reads it.'));
  const now = data.now;
  const epics = data.epics ?? [];
  const gone = data.gone ?? [];
  const kinds = data.kinds ?? {};
  const read = epics.filter((e) => e.chestsLeft !== null && e.chests);
  const chestsLeft = read.reduce((s, e) => s + e.chestsLeft, 0);
  const chestsAll = read.reduce((s, e) => s + e.chests, 0);
  const taken = gone.filter((e) => e.goneReason === 'killed').length;
  const early = gone.filter((e) => e.goneReason === 'early').length;
  const ranOut = gone.filter((e) => e.goneReason === 'expired').length;
  const beingHit = epics.filter((e) => e.changedAt && now - e.changedAt < LIVE_HIT_MS).length;
  const lostStacks = epics.filter((e) => e.stacksAlive !== null && e.stacksTotal && e.stacksAlive < e.stacksTotal).length;
  const fresh = data.lastReadAt && now - data.lastReadAt < 3 * 60_000;
  const tiles = statTilesHtml([
    statTileHtml({ label: t('Lost stacks'), value: lostStacks.toLocaleString(), sub: t('fewer stacks than they started with') }),
    statTileHtml({ label: t('Being hit'), value: beingHit.toLocaleString(), sub: t('health moved in the last 2 minutes') }),
    statTileHtml({ label: t('Chests left'), value: `${chestsLeft.toLocaleString()}<span class="ui-big-of"> / ${chestsAll.toLocaleString()}</span>`, sub: tn(read.length, 'in {n} epic read', 'in {n} epics read') }),
    // Killed or ran out: one never seen on the map went at a time nobody knows (History lists those).
    statTileHtml({ label: t('Gone since the reset'), value: (taken + early + ranOut).toLocaleString(), sub: t('{killed} killed · {early} gone early · {out} ran out', { killed: taken, early, out: ranOut }), href: '#epics/history', attrs: 'data-epics-today' }),
    statTileHtml({
      label: t('Last read'),
      value: esc(data.lastReadAt ? formatRelativeTime(data.lastReadAt) : '—'),
      sub: fresh ? t('every 30 seconds') : t('again at the next scan'),
    }),
  ], 'epics-tiles');
  // Nothing standing: no chips to show a filter, so none applies.
  if (!epics.length) state.kind = 'all';
  const list = filtered(epics, kinds, state.kind);
  const tools = `<div class="ui-toolbar epic-tools">
      ${kindChipsHtml(epics, kinds, state.kind, 'epic-kind')}
      ${segHtml({ label: t('Sort'), current: state.sort, attr: 'epic-sort', items: [
        { value: 'stacks', label: t('Fewest stacks') },
        { value: 'health', label: t('Least health') },
        { value: 'new', label: t('Newest') },
        { value: 'ends', label: t('Ending soonest') },
        { value: 'hit', label: t('Last hit') },
      ] })}
    </div>`;
  const body = !epics.length
    ? emptyHtml(t('No epic stands in the kingdom right now.'))
    : list.length ? mapTableHtml(list, kinds, now) : emptyHtml(t('No epic of this kind stands right now.'));
  const card = tableCardHtml({
    title: esc(t('On the map')),
    hint: esc(t('Kingdom {k}', { k: data.realm })),
    before: epics.length ? tools : '',
    body,
  });
  // The kind chips choose what is gone too (the user, Dec 19 2026).
  const seenGone = filtered(gone.filter((e) => e.goneReason !== 'unseen'), kinds, state.kind);
  const goneFold = seenGone.length
    ? foldHtml({ key: 'epics-gone-today', title: `${esc(t('Gone since the reset'))} <span class="ui-chip-n">${seenGone.length}</span>`, body: historyTableHtml(seenGone, kinds, state.foldPage, 'epics-fpage') })
    : '';
  const notes = notesHtml([
    esc(t('Every epic the game announces in the kingdom chat is listed the moment it appears, and read from the map every 30 seconds while the scanner account is signed in.')),
    esc(t('Health is what is left of the epic’s army. A chest drops each time it loses another share of it (the marks on the bar); the points are what hits can still earn.')),
    esc(t('A location copies as the game writes it, for the map search.')),
  ]);
  // On a phone the list comes first (the first useful row on the first screen): style.css orders .epics-tiles after it.
  return `<div class="epics">${tiles}${card}${goneFold}${notes}</div>`;
}

// ── History ─────────────────────────────────────────────────────────────────

function historyTableHtml(list, kinds, page, pageAttr = 'epics-hpage') {
  const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  const p = Math.min(page, pages);
  const rows = [...list].sort((a, b) => (b.goneAt ?? 0) - (a.goneAt ?? 0)).slice((p - 1) * PAGE_SIZE, p * PAGE_SIZE).map((e) => {
    const mark = goneMark(e);
    const born = e.createdAt ?? e.postedAt;
    // Never seen: when it went is unknown (only when we found it gone), so no time and no lifetime.
    const unseen = e.goneReason === 'unseen';
    const lived = !unseen && e.goneAt && born ? formatSeconds((e.goneAt - born) / 1000) : '—';
    const last = e.checkedAt
      ? `${esc(when(e.checkedAt))}<span class="epic-cell-sub">${esc(t('{pct} health · {stacks} stacks', { pct: e.health !== null ? pct(e.health) : '—', stacks: e.stacksAlive ?? '—' }))}</span>`
      : '<span class="muted-copy">—</span>';
    return `<tr>
      <td data-label="${esc(t('Epic'))}" data-role="primary">${epicCellHtml(e, kinds)}</td>
      <td data-label="${esc(t('Gone'))}" data-role="metric">${mark.glyph} <span class="epic-gone-words">${esc(mark.words)}</span>${unseen ? '' : `<span class="epic-cell-sub">${esc(when(e.goneAt))}</span>`}</td>
      <td data-label="${esc(t('Last seen'))}">${last}</td>
      <td data-label="${esc(t('Appeared'))}" class="col-date">${esc(when(born))}</td>
      <td data-label="${esc(t('Lived'))}" class="col-num">${esc(lived)}</td>
    </tr>`;
  }).join('');
  return `<table class="table-responsive ui-table epics-history-table">
      <colgroup><col class="epic-col-who"><col class="epic-col-gone"><col class="epic-col-last"><col class="epic-col-when"><col class="epic-col-lived"></colgroup>
      <thead><tr>
        <th scope="col">${esc(t('Epic'))}</th><th scope="col">${esc(t('Gone'))}</th><th scope="col">${esc(t('Last seen'))}</th>
        <th scope="col" class="col-date">${esc(t('Appeared'))}</th><th scope="col" class="num">${esc(t('Lived'))}</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>${paginationHtml(p, pages, pageAttr)}`;
}

function historyHtml(data) {
  const rolloverHr = getGameDayRolloverUtcHour();
  const scrubber = periodScrubberHtml({
    periods: ['daily'], period: 'daily', offset: state.offset, rolloverHr, weekStart: 'sunday',
    win: computeGameWindow('daily', state.offset, rolloverHr),
  });
  if (!data.realm) return `<div class="epics">${scrubber}${emptyHtml(t('The clan’s kingdom is not known yet: the next scan reads it.'))}</div>`;
  const epics = data.epics ?? [];
  const kinds = data.kinds ?? {};
  const taken = epics.filter((e) => e.goneReason === 'killed');
  const early = epics.filter((e) => e.goneReason === 'early');
  const ranOut = epics.filter((e) => e.goneReason === 'expired');
  const unseen = epics.filter((e) => e.goneReason === 'unseen');
  // A killed epic dropped every chest; one that went early or ran out, what it had lost by its last read.
  const dropped = taken.reduce((s, e) => s + (e.chests ?? 0), 0)
    + [...early, ...ranOut].reduce((s, e) => s + (e.chests && e.chestsLeft !== null ? e.chests - e.chestsLeft : 0), 0);
  const tiles = statTilesHtml([
    statTileHtml({ label: t('Killed'), value: taken.length.toLocaleString() }),
    statTileHtml({ label: t('Gone early'), value: early.length.toLocaleString(), sub: t('its event ended') }),
    statTileHtml({ label: t('Ran out'), value: ranOut.length.toLocaleString() }),
    statTileHtml({ label: t('Never seen on the map'), value: unseen.length.toLocaleString(), sub: t('gone before the watch read it') }),
    statTileHtml({ label: t('Chests dropped'), value: dropped.toLocaleString(), sub: t('by the epics that went') }),
  ]);
  const list = filtered(epics, kinds, state.histKind);
  const card = tableCardHtml({
    title: esc(t('Gone this game day')),
    hint: esc(t('Kingdom {k}', { k: data.realm })),
    before: kindChipsHtml(epics, kinds, state.histKind, 'epic-hkind'),
    body: epics.length ? historyTableHtml(list, kinds, state.histPage) : emptyHtml(t('No epic went this game day.')),
  });
  const notes = notesHtml([
    esc(t('Killed: gone from the map with a quarter of its health or less left at its last read. Gone early: gone before its time with more left — its event ended (some Seasonal Kingdom epics stay only 2 hours). Ran out: gone at the end of its time.')),
    esc(t('Never seen on the map: announced in the kingdom chat, but gone before it could be read.')),
    esc(t('Last seen is the last read of it, every 30 seconds while the scanner account is signed in — it went between that read and the next.')),
  ]);
  return `<div class="epics">${scrubber}${tiles}${card}${notes}</div>`;
}

// ── The page ────────────────────────────────────────────────────────────────

/**
 * Paint Epics into `content`; `sub` is 'history' for History, anything else
 * On the map. On the map repaints itself after each of the server's reads
 * (nextRefreshIn) while it is on screen and the tab is visible, and at once
 * when the tab comes back: a browser counts a tab under another window (the
 * game) as hidden, and showing what it had then was the stale list.
 */
export async function renderEpics(content, sub = '') {
  stopTimer();
  const gen = ++renderGen;
  const view = sub === 'history' ? 'history' : 'map';
  const tabs = (count) => subTabsHtml({
    label: t('Epics'),
    current: view,
    items: [
      { key: 'map', label: t('On the map'), href: '#epics', count },
      { key: 'history', label: t('History'), href: '#epics/history' },
    ],
  });
  content.innerHTML = `${tabs(null)}<div data-epics-body><p class="ui-empty">${esc(t('Loading…'))}</p></div>`;
  centreCurrentSubTab(content.querySelector('.ui-subtabs'));
  await loadGameArt().catch(() => {});
  const bodyEl = () => content.querySelector('[data-epics-body]');
  let data = null;

  const fetchData = async () => {
    const path = view === 'map' ? '/kingdom/epics' : `/kingdom/epics/history?offset=${state.offset}`;
    try {
      return await api(path);
    } catch (err) {
      return { error: String(err?.message ?? err) };
    }
  };

  const paint = () => {
    const el = bodyEl();
    if (!el) return;
    if (!data || !Array.isArray(data.epics)) {
      el.innerHTML = errorStateHtml(t('The epics could not be loaded.'), refusalText(data));
      wireRetry(el, () => { void load(); });
      return;
    }
    if (view === 'map') {
      const strip = content.querySelector('.ui-subtabs');
      if (strip) strip.outerHTML = tabs(data.realm ? data.epics.length : null);
    }
    el.innerHTML = view === 'map' ? mapHtml(data) : historyHtml(data);
    // A repaint (a chip, a sort, a page, the refresh) keeps the folds as the user left them.
    reapplyDetailsState(el);
  };

  const load = async () => {
    data = await fetchData();
    paint();
  };

  // One delegated listener on the page body: chips, sort, pages, copy, the day scrubber.
  const el = bodyEl();
  el.addEventListener('click', async (ev) => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target) return;
    const copy = target.closest('[data-epic-copy]');
    if (copy) {
      ev.preventDefault();
      ev.stopPropagation();
      try {
        await navigator.clipboard.writeText(copy.dataset.epicCopy);
        const text = copy.querySelector('.epic-coords-text');
        if (text) {
          const was = text.textContent;
          text.textContent = t('Copied');
          setTimeout(() => { text.textContent = was; }, 1500);
        }
      } catch { /* the clipboard refused: nothing to say */ }
      return;
    }
    const b = target.closest('button');
    if (!b || b.disabled) return;
    if (b.dataset.epicKind) { state.kind = b.dataset.epicKind; state.page = 1; state.foldPage = 1; paint(); return; }
    if (b.dataset.epicHkind) { state.histKind = b.dataset.epicHkind; state.histPage = 1; paint(); return; }
    if (b.dataset.epicSort && SORTS.includes(b.dataset.epicSort)) { state.sort = b.dataset.epicSort; state.page = 1; paint(); return; }
    if (b.dataset.epicsPage) { state.page = Math.max(1, state.page + (b.dataset.epicsPage === 'next' ? 1 : -1)); paint(); return; }
    if (b.dataset.epicsHpage) { state.histPage = Math.max(1, state.histPage + (b.dataset.epicsHpage === 'next' ? 1 : -1)); paint(); return; }
    if (b.dataset.epicsFpage) { state.foldPage = Math.max(1, state.foldPage + (b.dataset.epicsFpage === 'next' ? 1 : -1)); paint(); return; }
    // The day scrubber (periodScrubberHtml, drawn with each paint): +1 = a day earlier.
    if (b.dataset.uiStep && view === 'history') {
      state.offset = Math.min(HISTORY_DAYS, Math.max(0, state.offset + Number(b.dataset.uiStep)));
      state.histPage = 1;
      await load();
    }
  });

  await load();

  if (view === 'map' && gen === renderGen) {
    const onPage = () => gen === renderGen && location.hash.startsWith('#epics') && !location.hash.startsWith('#epics/');
    const schedule = (from) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { void tick(); }, nextRefreshIn(from));
    };
    const tick = async () => {
      timer = null;
      if (!onPage()) { if (gen === renderGen) stopTimer(); return; }
      // Hidden: nothing until it shows again (onVisible).
      if (document.visibilityState !== 'visible') return;
      const next = await fetchData();
      if (!onPage()) return;
      if (next && Array.isArray(next.epics)) {
        data = next;
        paint();
      }
      schedule(next);
    };
    onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (timer) clearTimeout(timer);
      void tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    schedule(data);
  }
}

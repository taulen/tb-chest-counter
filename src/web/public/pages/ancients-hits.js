// Events → Ancients → Hits: who of the clan hit the Tin Man at 4 stacks, and
// who didn't.
//
// The Tin Man starts with 4 stacks of monsters and drops to 3, 2, 1 as its
// health goes. Some clans require hitting it while it has all 4: waiting for
// fewer gives one player more rewards at the clan's cost. Every report shared
// in the clan chat, in a private message to the scanner account or in a chat
// picked under Clans → In-game is opened on the game's journal and kept
// (docs/battle-reports.md); GET /api/tinman/hits?from=&to= serves the window's
// hits. The rule is fixed: hit it while it has all 4 stacks.
//
// One hit at 4 stacks is enough (the user, Jan 2 2027): a member is ✗ only when
// every hit they shared was below it, and hits below it are not counted
// against anyone else. One row per member: a mark per Tin Man level, their hits
// at 4 stacks, their best hit, their last; ✗ sorts first. Members who shared no
// hit are folded under it, every single hit under that. 25 a page, sortable.
//
// He goes up a level with every kill, so a level is a summon: the chips on top
// narrow the whole view — tiles, members, no hit shared, every hit — to one.

import { api } from '../lib/api.js';
import { esc, memberLink, formatDate, formatDateShort } from '../lib/ui.js';
import { sortableThHtml } from '../lib/sort-headers.js';
import { emptyHtml, notesHtml, asList } from '../lib/ui-kit.js';
import { t, tn, playerName } from '../lib/i18n.js';
import { youRowAttr } from '../lib/state.js';

const PAGE_SIZE = 25;
/** The rule: hit the Tin Man only while it has all its stacks (battle-report.ts TINMAN_FULL_STACKS). */
const RULE = 4;
/** A mark per level in the members table up to this many: a run has at most 8 summons. */
const MAX_LEVEL_COLUMNS = 8;
/** More levels than this (All time) are a list to pick from, not chips. */
const MAX_LEVEL_CHIPS = 12;

// Opens on the members without a hit at the rule.
let memberSort = { key: 'best', dir: 'asc' };
/** The Tin Man level shown; null = all. A level the window doesn't have shows all. */
let levelPick = null;
let memberPage = 1;
let hitSort = { key: 'when', dir: 'desc' };
let hitPage = 1;
let noHitOpen = false;
let everyHitOpen = false;

/** The window's hits ({ hits, reports }), or null when they could not be read. */
export async function fetchHits(from, to) {
  const qs = new URLSearchParams();
  if (from) qs.set('from', from);
  if (to) qs.set('to', to);
  try {
    const res = await api(`/tinman/hits?${qs}`);
    return res && Array.isArray(res.hits) ? res : null;
  } catch {
    return null;
  }
}

const distinctPlayers = (hits) => new Set(hits.map((h) => h.playerId ?? h.name)).size;

/** Players who fought a shared hit (for the view's tab label). */
export function hitPlayersCount(data) {
  return data ? distinctPlayers(data.hits) : 0;
}

/** The Tin Man levels hit, lowest (the first summon) first, each with its players. */
export function hitLevels(hits) {
  const levels = [...new Set(hits.map((h) => h.level).filter((l) => l !== null))].sort((a, b) => a - b);
  return levels.map((level) => ({ level, players: distinctPlayers(hits.filter((h) => h.level === level)) }));
}

/** A new window (another run): back to the first pages. */
export function resetHitsPage() {
  memberPage = 1;
  hitPage = 1;
}

/** "Today 07:14", "Yesterday 04:12", else "2026/11/17 03:40" — the viewer's clock. */
function when(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  const day = (x) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;
  const now = new Date();
  if (day(d) === day(now)) return t('Today {time}', { time });
  if (day(d) === day(new Date(now.getTime() - 86_400_000))) return t('Yesterday {time}', { time });
  return `${formatDateShort(iso)} ${time}`;
}

const stacksWords = (n) => tn(n, '{n} stack', '{n} stacks');

const markHtml = (ok) => `<span class="hit-mark ${ok ? 'is-ok' : 'is-below'}" aria-hidden="true">${ok ? '✓' : '✗'}</span>`;

/**
 * One row per member with a hit: their hits at the rule, the most stacks they
 * hit at (overall and per level) and the last hit. One hit at the rule is
 * enough: only `best` below it matters.
 */
export function hitMembers(hits, rule = RULE) {
  const byMember = new Map();
  for (const h of hits) {
    if (!h.memberId) continue; // outside the roster: counted in a note
    let m = byMember.get(h.memberId);
    if (!m) {
      m = { memberId: h.memberId, name: h.name || '—', hits: [] };
      byMember.set(h.memberId, m);
    }
    m.hits.push(h);
  }
  return [...byMember.values()].map((m) => {
    const levels = new Map();
    for (const h of m.hits) levels.set(h.level, Math.max(levels.get(h.level) ?? 0, h.stacks));
    return {
      ...m,
      ok: m.hits.filter((h) => h.stacks >= rule).length,
      best: Math.max(...m.hits.map((h) => h.stacks)),
      levels,
      last: m.hits.map((h) => h.at).sort().at(-1),
    };
  });
}

/** "Hit at 4 stacks", or "Only hit below 4 stacks · 3 stacks" with the best they had. */
function bestWords(best, rule) {
  const stacks = stacksWords(rule);
  return best >= rule ? t('Hit at {stacks}', { stacks }) : `${t('Only hit below {stacks}', { stacks })} · ${stacksWords(best)}`;
}

function sortedMembers(rows) {
  const dir = memberSort.dir === 'asc' ? 1 : -1;
  const byName = (a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  return [...rows].sort((a, b) => {
    let d = 0;
    if (memberSort.key === 'name') d = byName(a, b) * dir;
    else if (memberSort.key === 'ok') d = (a.ok - b.ok) * dir;
    else if (memberSort.key === 'last') d = a.last.localeCompare(b.last) * dir;
    else d = (a.best - b.best) * dir;
    return d || byName(a, b);
  });
}

function sortedHits(hits) {
  const dir = hitSort.dir === 'asc' ? 1 : -1;
  return [...hits].sort((a, b) => {
    let d = 0;
    if (hitSort.key === 'name') d = (a.name || '').toLowerCase().localeCompare((b.name || '').toLowerCase()) * dir;
    else if (hitSort.key === 'stacks') d = (a.stacks - b.stacks) * dir;
    else if (hitSort.key === 'level') d = ((a.level ?? 0) - (b.level ?? 0)) * dir;
    else if (hitSort.key === 'killed') d = (a.killed - b.killed) * dir;
    else d = a.at.localeCompare(b.at) * dir;
    return d || b.at.localeCompare(a.at);
  });
}

function sharedInText(hit) {
  if (hit.sharedIn === 'private') return t('Private message');
  if (hit.sharedIn === 'group') return hit.chatName || t('Group chat');
  return t('Clan chat');
}

const pagerHtml = (attr, page, pages) => `<div class="pagination">
    <button class="btn btn-tight" ${attr}="prev" ${page <= 1 ? 'disabled' : ''}>${t('← Prev')}</button>
    <span class="pagination-info">${t('Page {page} of {pages}', { page, pages })}</span>
    <button class="btn btn-tight" ${attr}="next" ${page >= pages ? 'disabled' : ''}>${t('Next →')}</button>
  </div>`;

/**
 * Paint the Hits view into `el`.
 *   data     fetchHits() answer, or null (could not be read)
 *   members  the clan's active members (for "No hit shared")
 *   to       the window's end (ISO) — members who joined after it are left out; '' = now
 */
export function mountHits(el, { data, members, to }) {
  if (!el) return;
  const paint = () => {
    el.innerHTML = hitsHtml(data, asList(members), to);
    wire();
  };
  const pickLevel = (value) => {
    levelPick = value === '' ? null : Number(value);
    resetHitsPage();
    // The strip is drawn anew: keep where it was scrolled to, and the focus.
    const left = el.querySelector('.hits-levels')?.scrollLeft ?? 0;
    paint();
    const strip = el.querySelector('.hits-levels');
    if (strip) strip.scrollLeft = left;
    el.querySelector('[data-hits-level][aria-pressed="true"], select[data-hits-level-pick]')?.focus({ preventScroll: true });
  };
  const wire = () => {
    el.querySelectorAll('[data-hits-level]').forEach((btn) => btn.addEventListener('click', () => pickLevel(btn.dataset.hitsLevel)));
    el.querySelector('[data-hits-level-pick]')?.addEventListener('change', (e) => pickLevel(e.target.value));
    el.querySelectorAll('[data-hits-table="members"] th.sortable').forEach((th) => {
      th.addEventListener('click', () => {
        const key = th.dataset.sortKey;
        if (memberSort.key === key) memberSort.dir = memberSort.dir === 'asc' ? 'desc' : 'asc';
        else memberSort = { key, dir: key === 'name' || key === 'best' ? 'asc' : 'desc' };
        memberPage = 1;
        paint();
      });
    });
    el.querySelectorAll('[data-hits-table="hits"] th.sortable').forEach((th) => {
      th.addEventListener('click', () => {
        const key = th.dataset.sortKey;
        if (hitSort.key === key) hitSort.dir = hitSort.dir === 'asc' ? 'desc' : 'asc';
        else hitSort = { key, dir: key === 'name' || key === 'stacks' ? 'asc' : 'desc' };
        hitPage = 1;
        paint();
      });
    });
    el.querySelectorAll('[data-member-page]').forEach((btn) => btn.addEventListener('click', () => {
      memberPage = Math.max(1, memberPage + (btn.dataset.memberPage === 'next' ? 1 : -1));
      paint();
    }));
    el.querySelectorAll('[data-hit-page]').forEach((btn) => btn.addEventListener('click', () => {
      hitPage = Math.max(1, hitPage + (btn.dataset.hitPage === 'next' ? 1 : -1));
      paint();
    }));
    const noHit = el.querySelector('details[data-section-key="events-nohit"]');
    if (noHit) noHit.addEventListener('toggle', () => { noHitOpen = noHit.open; });
    const every = el.querySelector('details[data-section-key="events-everyhit"]');
    if (every) every.addEventListener('toggle', () => { everyHitOpen = every.open; });
  };
  paint();
}

/** Which Tin Man level to show, each with the players who shared a hit on it. */
function levelPickHtml(levels, current, total) {
  if (!levels.length) return '';
  const items = [
    { value: '', on: current === null, label: t('All levels'), n: total },
    ...levels.map(({ level, players }) => ({ value: level, on: current === level, label: t('Level {level}', { level }), n: players })),
  ];
  if (levels.length > MAX_LEVEL_CHIPS) {
    return `<label class="hits-level-pick">${esc(t('Tin Man level'))}
        <select class="input" data-hits-level-pick>${items.map((i) => `<option value="${i.value}"${i.on ? ' selected' : ''}>${esc(i.label)} (${i.n.toLocaleString()})</option>`).join('')}</select></label>`;
  }
  return `<div class="hits-levels" role="group" aria-label="${esc(t('Tin Man level'))}">
      ${items.map((i) => `<button type="button" class="ui-chip${i.on ? ' is-active' : ''}" aria-pressed="${i.on}" data-hits-level="${i.value}">${esc(i.label)} <span class="ui-chip-n">${i.n.toLocaleString()}</span></button>`).join('')}
    </div>`;
}

function hitsHtml(data, members, to) {
  if (!data) return emptyHtml(t('The Tin Man hits could not be loaded.'));
  const rule = RULE;
  const stacks = stacksWords(rule);
  const reports = data.reports || { waiting: 0 };
  const levels = hitLevels(data.hits);
  const level = levels.some((l) => l.level === levelPick) ? levelPick : null;
  const hits = level === null ? data.hits : data.hits.filter((h) => h.level === level);

  const notes = [
    esc(t('One hit at 4 stacks is enough: hits below it count only for a member who has none at 4.')),
    esc(t('The Tin Man goes up a level each time it is killed, so each level is a summon of its own.')),
    esc(t('Read from battle reports shared in the clan chat, sent in a private message to the scanner account, or shared in a chat picked under Clans → In-game. A hit nobody shared is not here.')),
    esc(t('The Tin Man starts with 4 stacks of monsters and drops to 3, 2 and 1 as it loses health. The stacks are the ones it had when the hit began.')),
  ];
  if (reports.waiting > 0) {
    notes.push(esc(tn(reports.waiting, '{n} shared report is still being read.', '{n} shared reports are still being read.')));
  }
  const outside = hits.filter((h) => !h.memberId).length;
  if (outside) notes.push(esc(tn(outside, '{n} hit by a player outside the clan’s roster is only in the list of every hit.', '{n} hits by players outside the clan’s roster are only in the list of every hit.')));

  const rows = hitMembers(hits, rule);
  const hitIds = new Set(rows.map((r) => r.memberId));
  const eligible = members.filter((m) => !to || !m.firstSeen || m.firstSeen < to);
  const without = eligible.filter((m) => !hitIds.has(m.id));

  if (!hits.length) return `${emptyHtml(t('No Tin Man hit was shared in this timeframe.'))}${noHitHtml(without)}${notesHtml(notes)}`;

  const atRule = rows.filter((r) => r.best >= rule).length;
  const stat = (label, value, sub = '', lead = false, glyph = '') => `<div class="ui-tile ev-stat${lead ? ' is-lead' : ''}">
      <span class="ui-stat-label">${glyph}${esc(label)}</span>
      <span class="ui-big">${value}</span>
      ${sub ? `<span class="ui-sub">${esc(sub)}</span>` : ''}
    </div>`;
  const tiles = `<div class="ev-stats">
      ${stat(t('Hit at {stacks}', { stacks }), atRule.toLocaleString(), tn(rows.length, 'of {n} member who shared a hit', 'of {n} members who shared a hit'), true, `${markHtml(true)} `)}
      ${stat(t('Only hit below {stacks}', { stacks }), (rows.length - atRule).toLocaleString(), tn(rows.length, 'of {n} member who shared a hit', 'of {n} members who shared a hit'), false, `${markHtml(false)} `)}
      ${stat(t('No hit shared'), without.length.toLocaleString(), tn(eligible.length, 'of {n} member', 'of {n} members'))}
      ${stat(t('Tin Man hits shared'), hits.length.toLocaleString(), tn(distinctPlayers(hits), 'by {n} player', 'by {n} players'))}
    </div>`;

  const columns = level === null && levels.length > 1 && levels.length <= MAX_LEVEL_COLUMNS ? levels.map((l) => l.level) : [];
  return `${levelPickHtml(levels, level, distinctPlayers(data.hits))}${tiles}${membersTableHtml(rows, rule, columns)}${noHitHtml(without)}${everyHitHtml(hits, rule)}${notesHtml(notes)}`;
}

/** One member's mark for one level; empty when they shared no hit on it. */
function levelCellHtml(m, level, rule) {
  const label = esc(t('Level {level}', { level }));
  const best = m.levels.get(level);
  if (best === undefined) return `<td data-label="${label}" class="col-level"></td>`;
  const words = esc(bestWords(best, rule));
  return `<td data-label="${label}" class="col-level" title="${words}">${markHtml(best >= rule)}<span class="visually-hidden">${words}</span></td>`;
}

/** `levels`: the levels to give a column of marks; [] when one is picked, or there are too many. */
function membersTableHtml(rows, rule, levels) {
  const stacks = stacksWords(rule);
  const th = (key, label, cls = '') => sortableThHtml({
    key, labelHtml: esc(label), sortState: memberSort,
    className: [cls, memberSort.key === key ? 'is-sorted' : ''].filter(Boolean).join(' '),
  });
  const all = sortedMembers(rows);
  const pages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
  if (memberPage > pages) memberPage = pages;
  const body = all.slice((memberPage - 1) * PAGE_SIZE, memberPage * PAGE_SIZE).map((m) => {
    const ok = m.best >= rule;
    const words = bestWords(m.best, rule);
    // Phone: the mark and its words ride under the name; hits at the rule are the metric.
    return `<tr${youRowAttr({ memberId: m.memberId })}>
      <td data-label="${esc(t('Player'))}" data-role="primary"><span class="mrow-name">${memberLink(m.memberId, m.name)}</span><span class="mrow-sub">${markHtml(ok)} ${esc(words)}</span></td>
      ${levels.map((l) => levelCellHtml(m, l, rule)).join('')}
      <td data-label="${esc(t('At {stacks}', { stacks }))}" class="col-num" data-role="metric">${m.ok.toLocaleString()}</td>
      <td data-label="${esc(t('Best hit'))}" class="col-stacks" data-role="hidden" title="${esc(words)}">${markHtml(ok)} ${esc(stacksWords(m.best))}</td>
      <td data-label="${esc(t('Last hit'))}" class="col-date" title="${esc(formatDate(m.last))}">${esc(when(m.last))}</td>
    </tr>`;
  }).join('');
  return `<section class="ev-section" aria-labelledby="ev-hits-members-title">
      <h2 class="ev-section-title" id="ev-hits-members-title">${esc(t('Members who shared a hit ({count})', { count: rows.length }))}</h2>
      <div class="ui-table-card">
        <table class="table-responsive ui-table events-hits-members${levels.length ? ' has-levels' : ''}"${levels.length ? ` style="--levels:${levels.length}"` : ''} data-hits-table="members">
          <colgroup><col class="col-member">${'<col class="col-level">'.repeat(levels.length)}<col class="col-num"><col class="col-stacks"><col class="col-date"></colgroup>
          <thead><tr>
            ${th('name', t('Player'))}
            ${levels.map((level) => `<th scope="col" class="col-level" title="${esc(t('Level {level}', { level }))}">${esc(t('Lv {level}', { level }))}</th>`).join('')}
            ${th('ok', t('At {stacks}', { stacks }), 'num')}
            ${th('best', t('Best hit'), 'col-stacks')}
            ${th('last', t('Last hit'), 'col-date')}
          </tr></thead>
          <tbody>${body || `<tr><td colspan="${4 + levels.length}">${esc(t('No member of the clan shared a hit in this timeframe.'))}</td></tr>`}</tbody>
        </table>
        ${all.length > PAGE_SIZE ? pagerHtml('data-member-page', memberPage, pages) : ''}
      </div>
    </section>`;
}

function noHitHtml(without) {
  const body = without.length
    ? `<div class="events-np-list">${without.map((m) => `<span class="events-np-item">${memberLink(m.id, m.name)}</span>`).join('')}</div>`
    : `<p class="empty-state">${esc(t('Every member shared a hit.'))}</p>`;
  return `<details class="card card-collapsible" data-section-key="events-nohit"${noHitOpen ? ' open' : ''}>
      <summary class="card-header"><h2>${esc(t('No hit shared ({count})', { count: without.length }))}</h2></summary>
      <div class="card-body">${body}</div>
    </details>`;
}

/** Every single hit, folded: the Tin Man's stacks, its level, units killed, when and where it was shared. */
function everyHitHtml(hits, rule) {
  const th = (key, label, cls = '') => sortableThHtml({
    key, labelHtml: esc(label), sortState: hitSort,
    className: [cls, hitSort.key === key ? 'is-sorted' : ''].filter(Boolean).join(' '),
  });
  const all = sortedHits(hits);
  const pages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
  if (hitPage > pages) hitPage = pages;
  const body = all.slice((hitPage - 1) * PAGE_SIZE, hitPage * PAGE_SIZE).map((h) => {
    const ok = h.stacks >= rule;
    const words = `${stacksWords(h.stacks)} · ${ok ? t('Met the rule') : t('Below the rule ({n} stacks)', { n: rule })}`;
    const cell = `${markHtml(ok)} ${esc(stacksWords(h.stacks))}<span class="visually-hidden"> · ${esc(ok ? t('Met the rule') : t('Below the rule ({n} stacks)', { n: rule }))}</span>`;
    const name = h.name ? memberLink(h.memberId, h.name) : `<span class="muted-copy">${esc(t('Unknown player'))}</span>`;
    return `<tr${youRowAttr({ memberId: h.memberId })}>
      <td data-label="${esc(t('Player'))}" data-role="primary"><span class="mrow-name">${name}</span><span class="mrow-sub">${cell}</span></td>
      <td data-label="${esc(t('Stacks'))}" class="col-stacks" data-role="hidden" title="${esc(words)}">${cell}</td>
      <td data-label="${esc(t('Tin Man level'))}" class="col-num" data-role="metric">${h.level === null ? '—' : esc(h.level.toLocaleString())}</td>
      <td data-label="${esc(t('Units killed'))}" class="col-num">${esc(h.killed.toLocaleString())}</td>
      <td data-label="${esc(t('Fought'))}" class="col-date" title="${esc(formatDate(h.at))}">${esc(when(h.at))}</td>
      <td data-label="${esc(t('Shared in'))}" class="col-shared" title="${esc(t('Shared by {name}', { name: playerName(h.sharedBy) || '—' }))}">${esc(sharedInText(h))}</td>
    </tr>`;
  }).join('');
  return `<details class="card card-collapsible" data-section-key="events-everyhit"${everyHitOpen ? ' open' : ''}>
      <summary class="card-header"><h2>${esc(t('Every hit ({count})', { count: hits.length }))}</h2></summary>
      <div class="card-body">
        <div class="events-scroll"><table class="table-responsive ui-table events-hits-table" data-hits-table="hits">
          <colgroup><col class="col-member"><col class="col-stacks"><col class="col-num"><col class="col-num"><col class="col-date"><col class="col-shared"></colgroup>
          <thead><tr>
            ${th('name', t('Player'))}
            ${th('stacks', t('Stacks'), 'col-stacks')}
            ${th('level', t('Tin Man level'), 'num')}
            ${th('killed', t('Units killed'), 'num')}
            ${th('when', t('Fought'), 'col-date')}
            <th scope="col" class="col-shared">${esc(t('Shared in'))}</th>
          </tr></thead>
          <tbody>${body}</tbody>
        </table></div>
        ${all.length > PAGE_SIZE ? pagerHtml('data-hit-page', hitPage, pages) : ''}
      </div>
    </details>`;
}

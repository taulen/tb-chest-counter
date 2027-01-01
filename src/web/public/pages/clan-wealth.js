// My Clan → Wealth (/api/game/clan/wealth, data/clan-wealth-view.ts): the
// clan's wealth against the game's own levels (T37), read at a glance —
//
//   hero     the clan's level chest, its wealth, held / climbing / sliding,
//            how much of the week it was at its milestone, and the chests' pace
//            against what pushing past it takes (a bar each);
//   ladder   the game's levels as steps, each with its Chest of Wealth and
//            decay, the clan's step marked (the milestone it is held at);
//   holds    what staying at the milestone needs, hour by hour: wealth, chests, points;
//   takes    what pushing past needs: more wealth, chests and points a day as
//            three figures, and the chests of one source alone as chest chips;
//   chart    the last month's wealth with the milestone drawn across it;
//   sources  what each source's chests add (their picture, value, share).
//
// Every explanation sits in a closed fold: the figures carry the page. The
// decay jumps tenfold at each milestone (300M, 3B…), so a clan sticks at one
// until it gains more a day than 24 hours of the decay above it. Every member
// gets a copy of each chest a clanmate collects and every copy opened adds the
// chest's wealth; the per-chest values are measured by the scanner's own
// claims (docs/game-protocol.md "Clan wealth").

import { api } from '../lib/api.js';
import { esc, formatDate, formatGameDayShort, copyTextToClipboard } from '../lib/ui.js';
import { t, tn, tGame, getLanguage } from '../lib/i18n.js';
import { loadGameArt, chestIconUrl, chestLabelHtml, itemIconHtml, rewardChipHtml } from '../lib/game-art.js';
import { readToken } from '../lib/theme.js';
import { describeChart } from '../lib/chart-a11y.js';
import {
  tileHtml, tableCardHtml, barHtml, notesHtml, foldHtml,
  emptyHtml, errorStateHtml, refusalText, wireRetry, asList,
} from '../lib/ui-kit.js';
import { sortableThHtml, initSortableHeaders } from '../lib/sort-headers.js';

const PAGE_SIZE = 25;
/** Sources shown as "one kind alone" chips. */
const KIND_CHIPS = 4;

let loaded = null;
let chart = null;
let lastData = null;
/** The sources table's page and sort (biggest share first, as the server orders it). */
const view = { page: 1, sort: { key: 'share', dir: 'desc' } };

/** Each sortable column's value; a source not measured yet has none and sorts last either way. */
const SORT_VALUE = {
  source: (s) => tGame(s.source),
  value: (s) => s.value,
  count: (s) => s.count,
  share: (s) => s.share,
  more: (s) => s.extraPerDay,
};

function sortedSources(sources) {
  const get = SORT_VALUE[view.sort.key] ?? SORT_VALUE.share;
  const sign = view.sort.dir === 'asc' ? 1 : -1;
  return [...sources].sort((a, b) => {
    const x = get(a);
    const y = get(b);
    if (x === null || x === undefined) return y === null || y === undefined ? 0 : 1;
    if (y === null || y === undefined) return -1;
    const c = typeof x === 'string' ? x.localeCompare(y) : x - y;
    return sign * c || b.count - a.count;
  });
}

const fmt = (n) => (n === null || n === undefined ? '—' : Math.round(Number(n)).toLocaleString());

/**
 * 299.9M / 10.6M / 3.06B / 556k — the exact figure goes in a title. Millions
 * keep a decimal: a clan held at 300M sits just under it (299.9M), never "300M".
 * The chat reply writes them the same (chat-commands.ts shortWealth).
 */
function short(n) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return '—';
  const a = Math.abs(n);
  const trim = (s) => s.replace(/\.0+$/, '').replace(/(\.\d*[1-9])0+$/, '$1');
  if (a >= 1e9) return `${trim((n / 1e9).toFixed(2))}B`;
  if (a >= 1e6) return `${trim((n / 1e6).toFixed(1))}M`;
  if (a >= 1e4) return `${Math.round(n / 1e3)}k`;
  return fmt(n);
}

const pct = (x) => `${Math.round(x * 100)}%`;
const strong = (s) => `<strong>${esc(s)}</strong>`;

function noteTile(text) {
  return `<div class="ui-tile span-12 clan-note">${emptyHtml(text)}</div>`;
}

export function wealthPanelHtml() {
  return '<div data-clan-wealth></div>';
}

/** Fill the Wealth panel (fetched once per My Clan render; `again` refetches). */
export async function mountWealth(root, again = false) {
  const el = root.querySelector('[data-clan-wealth]');
  if (!el) return;
  if (el.dataset.mounted && !again) return;
  el.dataset.mounted = '1';
  if (!el.innerHTML) el.innerHTML = `<div class="ui-tile span-12 clan-note"><p class="ui-sub">${t('Loading…')}</p></div>`;
  let r;
  try {
    if (again) loaded = null;
    // The Copy box's text comes in the viewer's language.
    loaded = loaded || Promise.all([api(`/game/clan/wealth?lang=${encodeURIComponent(getLanguage())}`), loadGameArt()]).then(([x]) => x);
    r = await loaded;
  } catch (err) {
    loaded = null;
    el.dataset.mounted = '';
    if (err?.name === 'AbortError') { el.innerHTML = ''; return; }
    r = null;
  }
  const why = refusalText(r);
  if (r === null || why) {
    loaded = null;
    el.dataset.mounted = '';
    el.innerHTML = `<div class="ui-tile span-12">${errorStateHtml(t("Couldn't load the clan's wealth. Try again in a minute."), why)}</div>`;
    wireRetry(el, () => mountWealth(root, true));
    return;
  }
  lastData = r;
  const draw = () => {
    el.innerHTML = wealthHtml(r);
    el.querySelectorAll('[data-wealth-page]').forEach((btn) => btn.addEventListener('click', () => {
      view.page = Number(btn.dataset.wealthPage);
      draw();
    }));
    // A header sorts by its column; again, the other way. Numbers open biggest first.
    el.querySelectorAll('.wealth-sources-table th[data-sort-key]').forEach((th) => th.addEventListener('click', () => {
      const key = th.dataset.sortKey;
      view.sort = view.sort.key === key
        ? { key, dir: view.sort.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: key === 'source' ? 'asc' : 'desc' };
      view.page = 1;
      draw();
    }));
    initSortableHeaders(el);
    el.querySelector('[data-wealth-copy]')?.addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      await copyTextToClipboard(r.chatText);
      btn.textContent = `✓ ${t('Copied')}`;
      setTimeout(() => { if (btn.isConnected) btn.textContent = t('Copy'); }, 1800);
    });
    // A phone's ladder scrolls sideways: open it on the clan's own step.
    const ladder = el.querySelector('.wealth-ladder');
    const here = ladder?.querySelector('.wealth-step.is-here');
    if (ladder && here && ladder.scrollWidth > ladder.clientWidth) {
      ladder.scrollLeft = Math.max(0, here.offsetLeft - (ladder.clientWidth - here.clientWidth) / 2);
    }
    drawChart(el, r);
  };
  draw();
}

export function resetWealth() {
  loaded = null;
  lastData = null;
  view.page = 1;
  view.sort = { key: 'share', dir: 'desc' };
  destroyChart();
}

// Chart.js keeps its colours from construction: a theme change redraws it.
document.addEventListener('themechange', () => {
  const el = document.querySelector('[data-clan-wealth]');
  if (el && lastData && el.querySelector('[data-wealth-chart]')) drawChart(el, lastData);
});

function wealthHtml(r) {
  const levels = asList(r.levels);
  if (!levels.length) return noteTile(t("The game's wealth levels haven't been read yet. They come with the game's data after the next restart."));
  const g = r.gauge;
  if (!g) return noteTile(t("The clan's wealth hasn't been read from the game yet. The next scan reads it."));
  const chests = new Map(asList(r.rewardChests).map((c) => [c.id, c]));
  return `<div class="clan-stack">
    ${heroHtml(g, levels, chests, r)}
    ${ladderHtml(g, levels, chests)}
    ${holdsHtml(g, r.days)}
    ${takesHtml(g, asList(r.sources), r.days)}
    ${copyHtml(r)}
    ${chartTileHtml(asList(r.history), r.days)}
    ${sourcesHtml(asList(r.sources), g, r)}
  </div>`;
}

/**
 * The level the clan is at: its milestone, the one the badge names. A clan
 * held at 300M dips just under it between pushes (299.9M), where the game's
 * own window says "> 30M"; the hero's chest and the ladder's "Now" stay on
 * the 300M it is held at. Away from a milestone it is the threshold reached.
 */
const levelHere = (levels, g) => Math.max(0, levels.findIndex((l) => l.from === g.milestone));

/** The Chest of Wealth a level adds (its newest reward chest), or null. */
function levelChest(levels, i, chests) {
  const items = asList(levels[i]?.items);
  return items.length ? chests.get(items[items.length - 1]) ?? null : null;
}

function chestTile(chest, size) {
  return itemIconHtml(chest?.iconUrl ?? null, { size, quality: chest?.quality ?? 0, name: chest?.name ? tGame(chest.name) : '' });
}

// ─── Hero: where the clan is and its pace ────────────────────────────────

function stateBadgeHtml(g) {
  const days = g.daysTo !== null ? Math.max(1, Math.round(g.daysTo)) : null;
  if (g.state === 'climbing') {
    return `<span class="wealth-state is-climbing"><span aria-hidden="true">▲</span> ${esc(g.next ? t('Climbing to {next}', { next: short(g.next) }) : t('Climbing'))}</span>
      ${days !== null && g.next ? `<span class="wealth-state-when">${esc(tn(days, '≈ {n} day to {next}', '≈ {n} days to {next}', { n: days, next: short(g.next) }))}</span>` : ''}`;
  }
  if (g.state === 'sliding') {
    return `<span class="wealth-state is-sliding"><span aria-hidden="true">▼</span> ${esc(t('Sliding back to {m}', { m: short(g.milestone) }))}</span>
      ${days !== null ? `<span class="wealth-state-when">${esc(tn(days, '≈ {n} day back to {m}', '≈ {n} days back to {m}', { n: days, m: short(g.milestone) }))}</span>` : ''}`;
  }
  if (g.state === 'held') return `<span class="wealth-state is-held"><span aria-hidden="true">●</span> ${esc(t('Held at {m}', { m: short(g.milestone) }))}</span>`;
  return '';
}

/** One bar with its label and figure over it (HTML). */
function paceRowHtml(label, figure, bar) {
  return `<div class="wealth-pace-row">
      <div class="wealth-pace-head"><span>${label}</span><span>${figure}</span></div>
      ${barHtml({ ...bar, cls: 'wealth-bar' })}
    </div>`;
}

/** A change with its sign: +1.2M / −700k. */
const signed = (n) => `${n < 0 ? '−' : '+'}${short(Math.abs(n))}`;

function heroHtml(g, levels, chests, r) {
  const chest = levelChest(levels, levelHere(levels, g), chests);
  // Whether the clan holds its level is how long it was there, not its average
  // pace: what a busy evening adds above the level burns off within minutes.
  const held = g.hold && g.hold.shareAt !== null
    ? paceRowHtml(t('At {m} or above', { m: strong(short(g.milestone)) }),
      tn(r.days, '{pct} of the last {n} day', '{pct} of the last {n} days', { n: r.days, pct: strong(pct(g.hold.shareAt)) }),
      { points: g.hold.shareAt, max: 1 })
    : '';
  const pace = g.gainPerDay === null
    ? `<p class="ui-sub">${esc(t('No pace yet: it needs the last week’s chests and at least one measured chest value.'))}</p>`
    : `<div class="wealth-pace">
        <div class="wealth-pace-head">
          <span>${g.typicalPerDay !== null
    ? t('Chests add {n} on a typical day, {avg} on average', { n: strong(short(g.typicalPerDay)), avg: strong(short(g.gainPerDay)) })
    : t('Chests add {n} a day', { n: strong(short(g.gainPerDay)) })}</span>
          ${g.netPerDay !== null ? `<span>${t('Wealth over the last day: {n}', { n: strong(signed(g.netPerDay)) })}</span>` : ''}
        </div>
        ${held}
        ${paceRowHtml(t('Pushing past {m} takes {n} a day', { m: esc(short(g.milestone)), n: strong(short(g.needPerDay)) }),
    t('{pct} of what it takes', { pct: strong(pct(g.gainPerDay / g.needPerDay)) }),
    { points: g.gainPerDay, goal: g.needPerDay, band: g.gainPerDay >= g.needPerDay ? 'ok' : null })}
      </div>`;
  return `<section class="ui-tile span-12 wealth-hero" aria-labelledby="wealthHeroValue">
    <div class="wealth-hero-top">
      ${chestTile(chest, 76)}
      <div class="wealth-hero-main">
        <div class="ui-stat-label">${esc(t('Clan wealth'))}</div>
        <div class="wealth-hero-value" id="wealthHeroValue" title="${esc(fmt(g.wealth))}">${esc(short(g.wealth))}</div>
        <div class="wealth-hero-state">${stateBadgeHtml(g)}</div>
      </div>
    </div>
    ${pace}
    ${foldHtml({ key: 'clan-wealth-how', title: esc(t('How this works')), inset: true, body: howHtml(g, levels, r) })}
  </section>`;
}

function howHtml(g, levels, r) {
  const at = levels.findIndex((l) => l.from === g.milestone);
  const lvl = levels[at];
  const below = at > 0 ? levels[at - 1] : null;
  const lines = [
    below
      ? t('Above {from} the game takes {hour} an hour ({day} a day); below it, {lower} an hour. The clan pushes past {m} only while it adds more than {day} a day.', {
        m: short(g.milestone), from: fmt(lvl.fasterFrom), hour: short(lvl.decayPerHour), day: short(g.needPerDay), lower: short(below.decayPerHour),
      })
      : t('The game takes {hour} an hour ({day} a day). The clan’s wealth grows only while it adds more than that.', { hour: short(lvl.decayPerHour), day: short(g.needPerDay) }),
  ];
  if (g.hold) {
    lines.push(t('Holding {m} takes {hour} every hour, day and night. What comes in above {from} burns off at {fast} an hour, so a busy evening can’t make up for a quiet night.', {
      m: short(g.milestone), hour: short(g.hold.perHour), from: fmt(lvl.fasterFrom), fast: short(lvl.decayPerHour),
    }));
    if (g.typicalPerDay !== null) lines.push(t('A typical day is the middle one of the last {n} days: a big event day lifts the average, not the typical day.', { n: r.days }));
  }
  if (g.gainPerDay !== null && g.members) {
    lines.push(t('The chests’ pace: the last {n} days’ chests, each at its measured wealth, opened by all {members} members ({pct} of the chests measured so far).', {
      n: r.days, members: g.members, pct: pct(r.measuredShare ?? 0),
    }));
  }
  lines.push(t('Each level’s faster decay starts 10,000 points above its threshold.'));
  lines.push(t('The game doesn’t send what a chest adds. The scanner reads the clan’s wealth right before and after it opens a few chests of one kind, and takes the value most readings agree on: a reading can lose a second of decay, or catch another member opening chests at the same moment.'));
  lines.push(t('Wealth {wealth}, read from the game {date}', { wealth: fmt(g.wealth), date: formatDate(g.readAt) }));
  return notesHtml(lines.map(esc));
}

// ─── Ladder: the game's levels ───────────────────────────────────────────

function ladderHtml(g, levels, chests) {
  const here = levelHere(levels, g);
  const steps = levels.map((l, i) => {
    if (i === 0) return '';
    const state = i < here ? 'is-past' : i === here ? 'is-here' : i === here + 1 ? 'is-next' : 'is-future';
    const title = t('From {from}: {hour} an hour, {day} a day', { from: fmt(l.from), hour: `−${fmt(l.decayPerHour)}`, day: `−${fmt(l.decayPerHour * 24)}` });
    return `<li class="wealth-step ${state}" title="${esc(title)}">
      ${chestTile(levelChest(levels, i, chests), 48)}
      <span class="wealth-step-from">${esc(short(l.from))}</span>
      <span class="wealth-step-decay">−${esc(t('{n}/h', { n: short(l.decayPerHour) }))}</span>
      ${i === here ? `<span class="wealth-step-tag">${esc(t('Now'))}</span>` : ''}
    </li>`;
  }).join('');
  return tileHtml('wealth-ladder', esc(t('Wealth levels')), `<ol class="wealth-ladder">${steps}</ol>`, { span: 12 });
}

// ─── What pushing past takes ─────────────────────────────────────────────

function figureHtml(value, label, sub = '') {
  return `<div class="wealth-fig">
    <span class="wealth-fig-n">${esc(value)}</span>
    <span class="wealth-fig-label">${esc(label)}</span>
    ${sub ? `<span class="wealth-fig-sub">${esc(sub)}</span>` : ''}
  </div>`;
}

/** What staying at the milestone takes, hour by hour, next to the last week's; left out once the chests beat the decay above it. */
function holdsHtml(g, days) {
  if (!g.hold || g.gainPerDay === null || !g.gapPerDay) return '';
  const p = g.points;
  const chests = g.hold.chestsPerDay;
  const figures = [
    figureHtml(short(g.hold.perHour), t('wealth needed every hour'), t('{n} a day, day and night', { n: short(g.hold.perDay) })),
    chests !== null
      ? figureHtml(fmt(Math.ceil(chests / 24)), t('chests needed every hour'), tn(days, 'last {n} day: {now} an hour on average', 'last {n} days: {now} an hour on average', { n: days, now: fmt(g.chestsPerDay / 24) }))
      : '',
    p && g.hold.pointsPerMemberWeek !== null
      ? figureHtml(fmt(g.hold.pointsPerMemberWeek), t('points needed per member a week'), pointsSub(p, days))
      : '',
  ].join('');
  return tileHtml('wealth-holds', esc(t('What holding {m} takes', { m: short(g.milestone) })), `<div class="wealth-figures">${figures}</div>
    <p class="ui-sub wealth-holds-note">${esc(t('Only if it comes in evenly: what a busy hour adds above {m} burns off ten times as fast.', { m: short(g.milestone) }))}</p>`, { span: 12 });
}

/** The last week's points per member, with the clan's weekly goal when it has one. */
function pointsSub(p, days) {
  return p.weeklyGoal
    ? tn(days, 'last {n} day: {now} · weekly goal {goal}', 'last {n} days: {now} · weekly goal {goal}', { n: days, now: fmt(p.perMemberWeek), goal: fmt(p.weeklyGoal) })
    : tn(days, 'last {n} day: {now}', 'last {n} days: {now}', { n: days, now: fmt(p.perMemberWeek) });
}

function takesHtml(g, sources, days) {
  if (g.gainPerDay === null) return '';
  const title = esc(t('What pushing past {m} takes', { m: short(g.milestone) }));
  if (!g.gapPerDay) {
    return tileHtml('wealth-takes', title, `<p class="wealth-takes-done"><span aria-hidden="true">✓</span> ${esc(t('The chests already add more than the decay above {m} takes.', { m: short(g.milestone) }))}</p>`, { span: 12 });
  }
  const p = g.points;
  const figures = [
    figureHtml(`+${short(g.gapPerDay)}`, t('more wealth a day')),
    g.extraChestsPerDay !== null
      ? figureHtml(`+${fmt(g.extraChestsPerDay)}`, t('more chests a day'), tn(days, 'last {n} day: {now} a day', 'last {n} days: {now} a day', { n: days, now: fmt(g.chestsPerDay) }))
      : '',
    p && p.neededPerMemberWeek !== null
      ? figureHtml(fmt(p.neededPerMemberWeek), t('points needed per member a week'), pointsSub(p, days))
      : '',
  ].join('');
  const kinds = sources.filter((s) => s.value !== null && s.extraPerDay !== null).slice(0, KIND_CHIPS);
  const chips = kinds.map((s) => rewardChipHtml(
    // The chest's own icon on its quality grade's colour, as the game draws it.
    { name: tGame(s.source), iconUrl: s.topChestIcon || chestIconUrl(s.topChest, s.source), quality: s.topChestQuality || 0 },
    `+${fmt(Math.ceil(s.extraPerDay))}`,
    { size: 60, sub: t('{n} each', { n: fmt(s.value) }), label: `${tGame(s.source)}: +${fmt(Math.ceil(s.extraPerDay))}`, cls: 'wealth-kind' },
  )).join('');
  const lines = [];
  if (g.extraChestsPerDay !== null) {
    lines.push(t('Pushing past {m} takes {gap} more a day: about {chests} more chests a day at this week’s mix, each worth {per} with every member’s copy opened.', {
      m: short(g.milestone), gap: short(g.gapPerDay), chests: fmt(g.extraChestsPerDay), per: short(g.perChestFound),
    }));
  }
  if (p && p.neededPerDay !== null) {
    lines.push(p.neededPerMemberWeek !== null && p.perMemberWeek !== null
      ? t('In chest points it takes about {need} a day, {needMember} per member a week. The last week: {now} a day, {nowMember} per member a week.', {
        need: fmt(p.neededPerDay), needMember: fmt(p.neededPerMemberWeek), now: fmt(p.perDay), nowMember: fmt(p.perMemberWeek),
      })
      : t('In chest points it takes about {need} a day. The last week: {now} a day.', { need: fmt(p.neededPerDay), now: fmt(p.perDay) }));
  }
  lines.push(t('More a day: chests of that source alone, each opened by every member, that would close the gap.'));
  return tileHtml('wealth-takes', title, `
    <div class="wealth-figures">${figures}</div>
    ${chips ? `<div class="wealth-kinds-head ui-stat-label">${esc(t('Or from one source alone, a day'))}</div><div class="wealth-kinds">${chips}</div>` : ''}
    ${foldHtml({ key: 'clan-wealth-takes-how', title: esc(t('How these are counted')), inset: true, body: notesHtml(lines.map(esc)) })}
  `, { span: 12 });
}

// ─── For the game chat ───────────────────────────────────────────────────

/** The `wealth` chat command's reply, to copy into the game's chat (text only). */
function copyHtml(r) {
  if (!r.chatText) return '';
  return tileHtml('wealth-copy', esc(t('For the game chat')), `
    <pre class="wealth-copy-text">${esc(r.chatText)}</pre>
    <div class="wealth-copy-actions">
      <button type="button" class="btn btn-primary" data-wealth-copy>${esc(t('Copy'))}</button>
      ${r.chatCommand ? `<span class="ui-sub">${esc(t('Members can also message the scanner account “wealth” in the game.'))}</span>` : ''}
    </div>`, { span: 12 });
}

// ─── The last month ──────────────────────────────────────────────────────

function chartTileHtml(history, days) {
  if (history.length < 2) return '';
  return tileHtml('wealth-chart', esc(tn(30, 'Wealth, the last {n} day', 'Wealth, the last {n} days', { n: 30 })),
    '<div class="chart-container wealth-chart"><canvas data-wealth-chart></canvas></div>', { span: 12 });
}

function destroyChart() {
  try { chart?.destroy(); } catch (_) { /* already gone */ }
  chart = null;
}

/** Dashed milestone lines across the plot, each labelled at its left end. */
function milestonesPlugin(values, line, label) {
  return {
    id: 'wealthMilestones',
    afterDatasetsDraw(c) {
      const { ctx, chartArea, scales: { y } } = c;
      for (const v of values) {
        if (v < y.min || v > y.max) continue;
        const py = y.getPixelForValue(v);
        ctx.save();
        ctx.setLineDash([6, 4]);
        ctx.strokeStyle = line;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(chartArea.left, py);
        ctx.lineTo(chartArea.right, py);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = label;
        ctx.font = '600 11px Inter, system-ui, sans-serif';
        ctx.textBaseline = 'bottom';
        ctx.fillText(short(v), chartArea.left + 6, py - 4);
        ctx.restore();
      }
    },
  };
}

function drawChart(el, r) {
  const canvas = el.querySelector('[data-wealth-chart]');
  destroyChart();
  if (!canvas || typeof window.Chart !== 'function') return;
  const history = asList(r.history);
  const values = history.map((d) => d.wealth);
  const milestones = asList(r.levels).map((l) => l.from).filter((v) => v > 0);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  // The milestone the clan is at belongs in the picture even when it sits just above it.
  const m = r.gauge?.milestone ?? 0;
  // Suggested, not fixed: Chart.js then rounds the axis to tidy ticks.
  const yMin = Math.min(lo, m || lo) * 0.98;
  const yMax = Math.max(hi, m || hi) * 1.02;
  const tok = {
    grid: readToken('--chart-grid'),
    tick: readToken('--chart-tick'),
    tooltipBg: readToken('--chart-tooltip-bg'),
    tooltipText: readToken('--chart-tooltip-text'),
    tooltipBorder: readToken('--chart-tooltip-border'),
    gold: readToken('--accent-gold'),
    goldFill: readToken('--accent-gold-bg-strong'),
    muted: readToken('--text-secondary'),
  };
  chart = new window.Chart(canvas, {
    type: 'line',
    data: {
      labels: history.map((d) => formatGameDayShort(d.gameDate)),
      datasets: [{
        label: t('Clan wealth'),
        data: values,
        borderColor: tok.gold,
        backgroundColor: tok.goldFill,
        borderWidth: 2,
        pointRadius: 0,
        pointHoverRadius: 5,
        pointHitRadius: 12,
        tension: 0.25,
        fill: 'start',
      }],
    },
    options: {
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
          displayColors: false,
          callbacks: { label: (ctx) => fmt(ctx.parsed.y) },
        },
      },
      scales: {
        x: { ticks: { color: tok.tick, maxRotation: 0, autoSkipPadding: 16 }, grid: { display: false } },
        y: {
          suggestedMin: yMin,
          suggestedMax: yMax,
          ticks: { color: tok.tick, callback: (v) => short(v), maxTicksLimit: 6, includeBounds: false },
          grid: { color: tok.grid },
        },
      },
    },
    plugins: [milestonesPlugin(milestones, tok.muted, tok.muted)],
  });
  describeChart(chart, { caption: t('Clan wealth over time'), format: (v) => fmt(v) });
}

// ─── Sources ─────────────────────────────────────────────────────────────

function sourcesHtml(sources, g, r) {
  if (!sources.length) {
    return tableCardHtml({ title: esc(t('Where the wealth comes from')), body: emptyHtml(t('No chests recorded in the last week.')) });
  }
  const pages = Math.max(1, Math.ceil(sources.length / PAGE_SIZE));
  view.page = Math.min(Math.max(1, view.page), pages);
  const first = (view.page - 1) * PAGE_SIZE;
  const top = Math.max(...sources.map((s) => s.share ?? 0), 0.0001);
  const rows = sortedSources(sources).slice(first, first + PAGE_SIZE).map((s) => {
    const kinds = s.measuredKinds < s.kinds ? t('{m} of its {k} chests measured', { m: s.measuredKinds, k: s.kinds }) : '';
    const name = tGame(s.source);
    return `<tr>
      <td data-label="${esc(t('Source'))}" data-role="primary">${chestLabelHtml(s.topChest, `<span class="mrow-name">${esc(name)}</span>`, { size: 28, source: s.source, name })}</td>
      <td data-label="${esc(t('Wealth per opening'))}" data-role="metric" class="num"${kinds ? ` title="${esc(kinds)}"` : ''}>${s.value === null
        ? `<span class="ui-sub" title="${esc(t('Measured the next time the scanner opens one'))}">${esc(t('measuring'))}</span>`
        : `${fmt(s.value)}${kinds ? '<span class="wealth-partial" aria-hidden="true">*</span>' : ''}`}</td>
      <td data-label="${esc(t('Chests'))}" class="num">${fmt(s.count)}</td>
      <td data-label="${esc(t('Share'))}" data-role="hidden" class="num">${s.share === null ? '—' : `<span class="wealth-share"><span class="wealth-share-bar" style="--w:${((s.share / top) * 100).toFixed(1)}%" aria-hidden="true"></span>${esc(pct(s.share))}</span>`}</td>
      <td data-label="${esc(t('More a day'))}" class="num">${s.extraPerDay === null || g.gapPerDay === 0 ? '—' : fmt(Math.ceil(s.extraPerDay))}</td>
    </tr>`;
  }).join('');
  const members = g.members ?? 0;
  const notes = [
    members
      ? t('Every member gets a copy of each chest a clanmate collects, and every copy opened adds its wealth: with {n} members, one chest found adds up to {n}× its wealth.', { n: members })
      : t('Every member gets a copy of each chest a clanmate collects, and every copy opened adds its wealth.'),
    t('More a day: chests of that source alone, each opened by every member, that would close the gap.'),
    t('A source drops several different chests (a crypt level has a dozen or more); each is measured on its own.'),
  ];
  if (sources.some((s) => s.value !== null && s.measuredKinds < s.kinds)) {
    notes.push(t('* Not all of the source’s chests are measured yet: the others count at the measured ones’ value.'));
  }
  const pagination = pages > 1 ? `<div class="pagination">
      <button class="btn btn-tight" type="button" data-wealth-page="${view.page - 1}" ${view.page <= 1 ? 'disabled' : ''}>${t('← Prev')}</button>
      <span class="pagination-info">${t('Page {page} of {pages}', { page: view.page, pages })}</span>
      <button class="btn btn-tight" type="button" data-wealth-page="${view.page + 1}" ${view.page >= pages ? 'disabled' : ''}>${t('Next →')}</button>
    </div>` : '';
  const hint = r.measuredShare === null
    ? tn(r.days, 'the last {n} day', 'the last {n} days', { n: r.days })
    : t('the last {n} days · {pct} of the chests measured', { n: r.days, pct: pct(r.measuredShare) });
  return tableCardHtml({
    title: esc(t('Where the wealth comes from')),
    hint: esc(hint),
    body: `<table class="table-responsive ui-table wealth-sources-table">
        <colgroup><col class="col-source"><col class="col-value"><col class="col-n"><col class="col-share"><col class="col-more"></colgroup>
        <thead><tr>
          ${sortableThHtml({ key: 'source', labelHtml: esc(t('Source')), sortState: view.sort })}
          ${sortableThHtml({ key: 'value', labelHtml: esc(t('Wealth per opening')), sortState: view.sort, className: 'num' })}
          ${sortableThHtml({ key: 'count', labelHtml: esc(t('Chests')), sortState: view.sort, className: 'num' })}
          ${sortableThHtml({ key: 'share', labelHtml: esc(t('Share')), sortState: view.sort, className: 'num' })}
          ${sortableThHtml({ key: 'more', labelHtml: esc(t('More a day')), sortState: view.sort, className: 'num' })}
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>`,
    foot: `${pagination}<div class="ui-card-pad">${foldHtml({ key: 'clan-wealth-sources-how', title: esc(t('About these numbers')), inset: true, body: notesHtml(notes.map(esc)) })}</div>`,
  });
}

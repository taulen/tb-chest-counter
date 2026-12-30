// My Clan → Wealth (/api/game/clan/wealth, data/clan-wealth-view.ts): the
// clan's wealth against the game's own levels (T37) — the milestone it sits
// at, its pace over the last week against what climbing away takes, the same
// gap in chests and in chest points — and what each source's chests add.
//
// The decay jumps tenfold at each milestone (300M, 3B…), so a clan sticks at
// one until it gains more a day than 24 hours of the decay above it. Every
// member gets a copy of each chest a clanmate collects and every copy opened
// adds the chest's wealth; the per-chest values are measured by the scanner's
// own claims (docs/game-protocol.md "Clan wealth").

import { api } from '../lib/api.js';
import { esc, formatDate } from '../lib/ui.js';
import { t, tn, tGame } from '../lib/i18n.js';
import {
  tileHtml, statTileHtml, statTilesHtml, tableCardHtml, barHtml, notesHtml, foldHtml,
  emptyHtml, errorStateHtml, refusalText, wireRetry, asList,
} from '../lib/ui-kit.js';

const PAGE_SIZE = 25;

let loaded = null;
const view = { page: 1 };

const fmt = (n) => (n === null || n === undefined ? '—' : Math.round(Number(n)).toLocaleString());

/** 300M / 10.6M / 3.06B / 556k — the exact figure goes in a title. */
function short(n) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return '—';
  const a = Math.abs(n);
  const trim = (s) => s.replace(/\.0+$/, '').replace(/(\.\d*[1-9])0+$/, '$1');
  if (a >= 1e9) return `${trim((n / 1e9).toFixed(2))}B`;
  if (a >= 1e6) return `${trim((n / 1e6).toFixed(a >= 1e8 ? 0 : 1))}M`;
  if (a >= 1e4) return `${Math.round(n / 1e3)}k`;
  return fmt(n);
}

const pct = (x) => `${Math.round(x * 100)}%`;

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
    loaded = loaded || api('/game/clan/wealth');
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
  const draw = () => {
    el.innerHTML = wealthHtml(r);
    el.querySelectorAll('[data-wealth-page]').forEach((btn) => btn.addEventListener('click', () => {
      view.page = Number(btn.dataset.wealthPage);
      draw();
    }));
  };
  draw();
}

export function resetWealth() {
  loaded = null;
  view.page = 1;
}

function wealthHtml(r) {
  const levels = asList(r.levels);
  if (!levels.length) return noteTile(t("The game's wealth levels haven't been read yet. They come with the game's data after the next restart."));
  const g = r.gauge;
  if (!g) return noteTile(t("The clan's wealth hasn't been read from the game yet. The next scan reads it."));
  return `<div class="clan-stack">
    ${statsHtml(g, r.days)}
    ${gaugeHtml(g, levels, r.days, r.measuredShare)}
    ${sourcesHtml(asList(r.sources), g, r)}
    ${levelsHtml(levels, g)}
  </div>`;
}

function stateText(g) {
  if (g.state === 'climbing') return g.next ? t('Climbing to {next}', { next: short(g.next) }) : t('Climbing');
  if (g.state === 'sliding') return t('Sliding back');
  if (g.state === 'held') return t('Held here');
  return '';
}

function statsHtml(g, days) {
  return statTilesHtml([
    statTileHtml({ label: t('Milestone'), value: short(g.milestone), title: fmt(g.milestone), sub: stateText(g) }),
    statTileHtml({
      label: t('Chests add a day'),
      value: short(g.gainPerDay),
      title: fmt(g.gainPerDay),
      sub: tn(days, 'the last day, every member opening', 'the last {n} days, every member opening', { n: days }),
    }),
    statTileHtml({ label: t('Needed a day'), value: short(g.needPerDay), title: fmt(g.needPerDay), sub: t('to climb away from {m}', { m: short(g.milestone) }) }),
    statTileHtml({ label: t('Decay now'), value: `−${short(g.decayPerHour)}`, title: fmt(g.decayPerHour), sub: t('an hour') }),
  ], 'wealth-stats');
}

function gaugeHtml(g, levels, days, measuredShare) {
  const at = levels.findIndex((l) => l.from === g.milestone);
  const lvl = levels[at];
  const below = at > 0 ? levels[at - 1] : null;
  const lines = [];
  lines.push(below
    ? t('Above {from} the game takes {hour} an hour ({day} a day); below it, {lower} an hour. The clan climbs away only while it adds more than {day} a day.', {
      from: fmt(lvl.fasterFrom), hour: short(lvl.decayPerHour), day: short(g.needPerDay), lower: short(below.decayPerHour),
    })
    : t('The game takes {hour} an hour ({day} a day). The clan climbs only while it adds more than that.', { hour: short(lvl.decayPerHour), day: short(g.needPerDay) }));
  if (g.gainPerDay !== null && g.members) {
    lines.push(t('The chests’ pace: the last {n} days’ chests, each at its measured wealth, opened by all {members} members ({pct} of the chests measured so far).', {
      n: days, members: g.members, pct: pct(measuredShare ?? 0),
    }));
  }
  if (g.state === 'held') lines.push(t('At this pace the clan stays at {m}.', { m: short(g.milestone) }));
  if (g.state === 'climbing' && g.next && g.daysTo !== null) {
    lines.push(tn(Math.max(1, Math.round(g.daysTo)), 'At this pace the clan reaches {next} in about {n} day.', 'At this pace the clan reaches {next} in about {n} days.', { next: short(g.next), n: Math.max(1, Math.round(g.daysTo)) }));
  }
  if (g.state === 'sliding' && g.daysTo !== null) {
    lines.push(tn(Math.max(1, Math.round(g.daysTo)), 'At this pace the clan is back at {m} in about {n} day.', 'At this pace the clan is back at {m} in about {n} days.', { m: short(g.milestone), n: Math.max(1, Math.round(g.daysTo)) }));
  }
  if (g.gapPerDay > 0 && g.extraChestsPerDay !== null) {
    lines.push(t('Climbing away takes {gap} more a day: about {chests} more chests a day at this week’s mix, each worth {per} with every member’s copy opened.', {
      gap: short(g.gapPerDay), chests: fmt(g.extraChestsPerDay), per: short(g.perChestFound),
    }));
  }
  const p = g.points;
  if (p && p.neededPerDay !== null) {
    lines.push(p.neededPerMemberWeek !== null && p.perMemberWeek !== null
      ? t('In chest points it takes about {need} a day, {needMember} per member a week. The last week: {now} a day, {nowMember} per member a week.', {
        need: fmt(p.neededPerDay), needMember: fmt(p.neededPerMemberWeek), now: fmt(p.perDay), nowMember: fmt(p.perMemberWeek),
      })
      : t('In chest points it takes about {need} a day. The last week: {now} a day.', { need: fmt(p.neededPerDay), now: fmt(p.perDay) }));
    if (p.weeklyGoal) lines.push(t('The clan’s weekly goal is {goal} points per member.', { goal: fmt(p.weeklyGoal) }));
  }
  const share = g.gainPerDay !== null && g.needPerDay ? g.gainPerDay / g.needPerDay : null;
  const body = g.gainPerDay === null
    ? emptyHtml(t('No pace yet: it needs the last week’s chests and at least one measured chest value.'))
    : `<div class="wealth-gauge">
        ${barHtml({ points: g.gainPerDay, goal: g.needPerDay, band: share >= 1 ? 'ok' : null, cls: 'wealth-bar' })}
        <p class="wealth-gauge-line"><strong>${esc(t('{gain} of {need} a day', { gain: short(g.gainPerDay), need: short(g.needPerDay) }))}</strong>
          <span class="ui-sub">${esc(pct(share))}</span></p>
      </div>
      ${notesHtml(lines.map(esc))}
      <p class="ui-sub" title="${esc(formatDate(g.readAt))}">${esc(t('Wealth {wealth}, read from the game {date}', { wealth: fmt(g.wealth), date: formatDate(g.readAt) }))}</p>`;
  return tileHtml('wealth-gauge', esc(t('Climbing away from {m}', { m: short(g.milestone) })), body, { span: 12 });
}

function sourcesHtml(sources, g, r) {
  if (!sources.length) {
    return tableCardHtml({ title: esc(t('Where the wealth comes from')), body: emptyHtml(t('No chests recorded in the last week.')) });
  }
  const pages = Math.max(1, Math.ceil(sources.length / PAGE_SIZE));
  view.page = Math.min(Math.max(1, view.page), pages);
  const first = (view.page - 1) * PAGE_SIZE;
  const rows = sources.slice(first, first + PAGE_SIZE).map((s) => {
    const kinds = s.measuredKinds < s.kinds ? t('{m} of {k} chest kinds measured', { m: s.measuredKinds, k: s.kinds }) : '';
    return `<tr>
      <td data-label="${esc(t('Source'))}" data-role="primary"><span class="mrow-name">${esc(tGame(s.source))}</span></td>
      <td data-label="${esc(t('Wealth per opening'))}" data-role="metric" class="num"${kinds ? ` title="${esc(kinds)}"` : ''}>${s.value === null
        ? `<span class="ui-sub" title="${esc(t('Measured the next time the scanner opens one'))}">${esc(t('measuring'))}</span>`
        : `${fmt(s.value)}${kinds ? '<span class="wealth-partial" aria-hidden="true">*</span>' : ''}`}</td>
      <td data-label="${esc(t('Chests'))}" class="num">${fmt(s.count)}</td>
      <td data-label="${esc(t('Share'))}" data-role="hidden" class="num">${s.share === null ? '—' : esc(pct(s.share))}</td>
      <td data-label="${esc(t('More a day'))}" class="num">${s.extraPerDay === null || g.gapPerDay === 0 ? '—' : fmt(Math.ceil(s.extraPerDay))}</td>
    </tr>`;
  }).join('');
  const members = g.members ?? 0;
  const before = notesHtml([
    esc(members
      ? t('Every member gets a copy of each chest a clanmate collects, and every copy opened adds its wealth: with {n} members, one chest found adds up to {n}× its wealth.', { n: members })
      : t('Every member gets a copy of each chest a clanmate collects, and every copy opened adds its wealth.')),
    esc(t('More a day: chests of that source alone, each opened by every member, that would close the gap.')),
    ...(sources.some((s) => s.value !== null && s.measuredKinds < s.kinds)
      ? [esc(t('* Some of the source’s chest kinds aren’t measured yet: they count at the measured ones’ value.'))]
      : []),
  ]);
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
    before,
    body: `<table class="table-responsive ui-table wealth-sources-table">
        <colgroup><col class="col-source"><col class="col-value"><col class="col-n"><col class="col-share"><col class="col-more"></colgroup>
        <thead><tr><th>${t('Source')}</th><th class="num">${t('Wealth per opening')}</th><th class="num">${t('Chests')}</th><th class="num">${t('Share')}</th><th class="num">${t('More a day')}</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`,
    foot: pagination,
  });
}

function levelsHtml(levels, g) {
  // The clan's level as the game's own window marks it: the highest threshold
  // reached (299.9M is "> 30M"; its decay changes 10,000 above that).
  const at = levels.reduce((n, l, i) => (g.wealth >= l.from ? i : n), 0);
  const rows = levels.map((l, i) => {
    const own = i === at;
    return `<tr class="${own ? 'is-own' : ''}">
      <td data-label="${esc(t('Clan wealth'))}" data-role="primary"><span class="mrow-name" title="${esc(fmt(l.from))}">&gt; ${esc(short(l.from))}</span></td>
      <td data-label="${esc(t('Decay an hour'))}" data-role="metric" class="num" title="${esc(fmt(l.decayPerHour))}">−${esc(short(l.decayPerHour))}</td>
      <td data-label="${esc(t('A day'))}" class="num" title="${esc(fmt(l.decayPerHour * 24))}">−${esc(short(l.decayPerHour * 24))}</td>
      <td data-label="${esc(t('Reward chests'))}" class="num">${fmt(l.chests)}</td>
    </tr>`;
  }).join('');
  const body = `<table class="table-responsive ui-table wealth-levels-table">
      <colgroup><col class="col-from"><col class="col-n"><col class="col-n"><col class="col-n"></colgroup>
      <thead><tr><th>${t('Clan wealth')}</th><th class="num">${t('Decay an hour')}</th><th class="num">${t('A day')}</th><th class="num">${t('Reward chests')}</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    ${notesHtml([
      esc(t('Each level’s faster decay starts 10,000 points above its threshold.')),
      esc(t('The game doesn’t send what a chest adds. The scanner reads the clan’s wealth right before and after it opens a few chests of one kind, and takes the value most readings agree on: a reading can lose a second of decay, or catch another member opening chests at the same moment.')),
    ])}`;
  return foldHtml({ key: 'clan-wealth-levels', title: esc(t('Wealth levels and how this is measured')), body });
}

// My Clan → Buildings (#clan/buildings): the clan's buildings on the World
// Map as the game's own Buildings tab lists them, read every scan
// (/api/game/clan/buildings, game-protocol/clan-buildings.ts):
//
//   notices   what is on fire, a Fort in Conflagration, a shield — plain facts
//             with their time, never alerts (docs/design-standard.md);
//   Capital   level, where, shield / fire, the garrison;
//   Forts     one row each: level, where, state, garrison;
//   Production  University, Timber Harvesting, Foundry, Masons, Temple: what
//             is in each warehouse (and the change since the day before),
//             the production mode it reaches, how long it lasts, what it
//             makes — with the game's own "Production modes" table folded
//             under it;
//   Altar     (Seasonal Kingdoms) the Forest Essence left, the bonus now and
//             when it runs dry, with its bonus tiers;
//   Recent changes  built, level-ups, gone, fire, Conflagration, shields.
//
// Game words (building names, items, "In the Warehouse", "Production per
// hour", "Conflagration", the Altar's bonus lines) go through tGame.

import { api } from '../lib/api.js';
import { esc, formatDate } from '../lib/ui.js';
import { t, tn, tGame } from '../lib/i18n.js';
import { loadGameArt, resourceIconUrl } from '../lib/game-art.js';
import { tableCardHtml, emptyHtml, errorStateHtml, refusalText, wireRetry, asList, foldHtml, notesHtml, tileHtml } from '../lib/ui-kit.js';

const PRODUCTION = ['university', 'timber', 'foundry', 'masons', 'temple'];
const EVENTS_SHOWN = 60;

const fmt = (n) => (n === null || n === undefined ? '—' : Number(n).toLocaleString());

/** 24.50B / 297.9M / 5.59M — the exact figure goes in the title. */
function compact(n) {
  if (n === null || n === undefined) return '—';
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(abs >= 1e8 ? 0 : 2)}M`;
  if (abs >= 1e4) return `${Math.round(n / 1e3)}k`;
  return Number(n).toLocaleString();
}

/** A round threshold as the game writes it: 4M, 60M, 100M (compact without ".00"). */
const round = (n) => compact(n).replace(/\.0+(?=[BMk]$)/, '');

/** Unix seconds → the site's date and time. */
const at = (sec) => (sec ? formatDate(new Date(sec * 1000).toISOString()) : '—');

const coords = (o) => (o.x !== null && o.y !== null ? `X:${o.x} Y:${o.y}` : '—');

function iconImg(url, size = 28) {
  return url ? `<img class="cb-icon" src="${esc(url)}" alt="" width="${size}" height="${size}" loading="lazy" decoding="async">` : '';
}

function itemHtml(item, text) {
  const url = item?.iconUrl || (item?.name ? resourceIconUrl(item.name) : null);
  return `<span class="cb-item"${item?.name ? ` title="${esc(tGame(item.name))}"` : ''}>${iconImg(url, 20)}<span>${text}</span></span>`;
}

/** Icon + the game's name; `sub` (HTML) under the name — coordinates in the change log. */
function buildingCell(o, sub = '') {
  const name = `<span class="mrow-name">${esc(tGame(o.name))}</span>`;
  return `<span class="cb-cell">${iconImg(o.iconUrl)}${sub ? `<span class="cb-cell-text">${name}<span class="ui-sub">${sub}</span></span>` : name}</span>`;
}

/** The building's state as pills: glyph + words, never colour alone. */
function stateHtml(o) {
  const pills = [];
  if (o.onFire) pills.push(`<span class="game-fact-pill is-burning"><span aria-hidden="true">🔥</span> ${t('Burning')}</span>`);
  if (o.conflagration) {
    pills.push(`<span class="game-fact-pill is-burning" title="${esc(t('Until {time}', { time: at(o.conflagrationUntil) }))}"><span aria-hidden="true">🔥</span> ${esc(tGame('Conflagration'))}</span>`);
  }
  if (o.shielded) {
    pills.push(`<span class="game-fact-pill is-shielded"${o.shieldEnd ? ` title="${esc(t('Until {time}', { time: at(o.shieldEnd) }))}"` : ''}><span aria-hidden="true">🛡</span> ${t('Shielded')}</span>`);
  }
  if (o.guests) pills.push(`<span class="game-fact-pill">${esc(tn(o.guests, '{n} march stationed', '{n} marches stationed', { n: o.guests }))}</span>`);
  return pills.length ? `<span class="cb-pills">${pills.join('')}</span>` : '<span class="ui-sub">—</span>';
}

function garrisonHtml(o) {
  const units = asList(o.garrison);
  if (!units.length) return '—';
  return `<span class="cb-garrison">${units.map((u) => `<span class="cb-unit"${u.name ? ` title="${esc(tGame(u.name))}"` : ''}>${iconImg(u.iconUrl, 20)}${esc(fmt(u.count))}</span>`).join('')}</span>`;
}

// ─── Notices ─────────────────────────────────────────────────────────────

function noticesHtml(objects) {
  const lines = [];
  for (const o of objects) {
    const where = { name: esc(tGame(o.name)), x: o.x ?? '?', y: o.y ?? '?' };
    if (o.onFire) lines.push(`<span aria-hidden="true">🔥</span> ${t('{name} at X:{x} Y:{y} is burning.', where)}`);
    if (o.conflagration) {
      lines.push(`<span aria-hidden="true">🔥</span> ${t('{name} at X:{x} Y:{y} is in {state} until {time}.', { ...where, state: esc(tGame('Conflagration')), time: esc(at(o.conflagrationUntil)) })}`);
    }
    if (o.shielded) {
      lines.push(`<span aria-hidden="true">🛡</span> ${o.shieldEnd
        ? t('{name} has a shield until {time}.', { name: where.name, time: esc(at(o.shieldEnd)) })
        : t('{name} has a shield.', { name: where.name })}`);
    }
  }
  return lines.length ? notesHtml(lines) : '';
}

// ─── Capital and Forts ───────────────────────────────────────────────────

function capitalHtml(o) {
  const facts = [
    `<span class="game-fact-pill is-rank">${t('Level {n}', { n: o.level ?? '?' })}</span>`,
    `<span class="game-fact-pill">${t('Capital K:{k} X:{x} Y:{y}', { k: o.realm ?? '?', x: o.x ?? '?', y: o.y ?? '?' })}</span>`,
  ];
  const garrison = asList(o.garrison).length
    ? `<p class="cb-line"><span class="cb-label">${t('Garrison')}</span> ${garrisonHtml(o)}</p>`
    : '';
  return tileHtml('cb-capital', esc(tGame(o.name)), `
      <div class="cb-head">
        ${iconImg(o.iconUrl, 56)}
        <div class="cb-head-main">
          <div class="game-facts">${facts.join('')}</div>
          ${o.onFire || o.shielded || o.guests ? stateHtml(o) : ''}
        </div>
      </div>
      ${garrison}`, { span: 12 });
}

function fortsHtml(forts) {
  if (!forts.length) return '';
  const rows = forts.map((o) => `<tr>
      <td data-label="${esc(t('Building'))}" data-role="primary">${buildingCell(o)}</td>
      <td data-label="${esc(t('Level'))}" data-role="metric" class="num">${fmt(o.level)}</td>
      <td data-label="${esc(t('Coordinates'))}">${esc(coords(o))}</td>
      <td data-label="${esc(t('Status'))}">${stateHtml(o)}</td>
      <td data-label="${esc(t('Garrison'))}">${garrisonHtml(o)}</td>
    </tr>`).join('');
  return tableCardHtml({
    title: esc(tGame('Clan Forts')),
    hint: esc(tn(forts.length, '{n} Fort', '{n} Forts', { n: forts.length })),
    body: `<table class="table-responsive ui-table cb-forts-table">
        <colgroup><col class="col-building"><col class="col-level"><col class="col-coords"><col class="col-state"><col class="col-garrison"></colgroup>
        <thead><tr><th>${t('Building')}</th><th class="num">${t('Level')}</th><th>${t('Coordinates')}</th><th>${t('Status')}</th><th>${t('Garrison')}</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`,
  });
}

// ─── Production ──────────────────────────────────────────────────────────

function changeHtml(m) {
  if (m.previousStock === null || m.previousStock === undefined) return '<span class="ui-sub">—</span>';
  const d = m.stock - m.previousStock;
  const cls = d > 0 ? 'is-up' : d < 0 ? 'is-down' : '';
  const glyph = d > 0 ? '▲' : d < 0 ? '▼' : '±';
  return `<span class="cb-change ${cls}" title="${esc(fmt(d))}"><span aria-hidden="true">${glyph}</span> ${esc(compact(Math.abs(d)))}</span>`;
}

function lastsHtml(m) {
  if (m.daysLeft === null || m.daysLeft === undefined) return '—';
  const days = Math.floor(m.daysLeft);
  if (days < 1) return esc(t('under a day'));
  return esc(tn(days, 'about {n} day', 'about {n} days', { n: days.toLocaleString() }));
}

function productionHtml(buildings) {
  if (!buildings.length) return '';
  const rows = buildings.map((o) => {
    const m = o.mine;
    if (!m) {
      return `<tr>
        <td data-label="${esc(t('Building'))}" data-role="primary">${buildingCell(o)}</td>
        <td data-label="${esc(t('Level'))}" data-role="metric" class="num">${fmt(o.level)}</td>
        <td data-label="${esc(tGame('In the Warehouse'))}" colspan="4"><span class="ui-sub">—</span></td>
        <td data-label="${esc(t('Coordinates'))}" data-role="hidden">${esc(coords(o))}</td>
      </tr>`;
    }
    return `<tr>
      <td data-label="${esc(t('Building'))}" data-role="primary">${buildingCell(o)}</td>
      <td data-label="${esc(t('Level'))}" class="num">${fmt(o.level)}</td>
      <td data-label="${esc(tGame('In the Warehouse'))}" data-role="metric" class="num" title="${esc(fmt(m.stock))}">${itemHtml(m.consumes, esc(compact(m.stock)))}</td>
      <td data-label="${esc(t('Change since the day before'))}" class="num">${changeHtml(m)}</td>
      <td data-label="${esc(t('Production mode'))}" class="num">${esc(t('{n} of {total}', { n: m.mode, total: m.modes }))}</td>
      <td data-label="${esc(tGame('Production per hour'))}" class="num" title="${esc(t('Uses {n} an hour', { n: fmt(m.consumePerHour) }))}">${itemHtml(m.produces, esc(fmt(m.producePerHour)))}</td>
      <td data-label="${esc(t('Stock lasts'))}" class="num">${lastsHtml(m)}</td>
    </tr>`;
  }).join('');
  const readAt = buildings.map((o) => o.mine?.stockAt).filter(Boolean).sort().pop();
  return tableCardHtml({
    title: esc(t('Production buildings')),
    hint: readAt ? esc(t('read from the game {date}', { date: at(readAt) })) : '',
    body: `<table class="table-responsive ui-table cb-mines-table">
        <colgroup><col class="col-building"><col class="col-level"><col class="col-stock"><col class="col-change"><col class="col-mode"><col class="col-make"><col class="col-lasts"></colgroup>
        <thead><tr>
          <th>${t('Building')}</th><th class="num">${t('Level')}</th><th class="num">${esc(tGame('In the Warehouse'))}</th>
          <th class="num">${t('Change since the day before')}</th><th class="num">${t('Production mode')}</th>
          <th class="num">${esc(tGame('Production per hour'))}</th><th class="num">${t('Stock lasts')}</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>`,
    foot: modesFoldHtml(buildings),
  });
}

/** The game's own "Production modes" table, one per building kind at its highest level. */
function modesFoldHtml(buildings) {
  const shown = new Map();
  for (const o of buildings) {
    if (!o.mine) continue;
    const had = shown.get(o.kind);
    if (!had || (o.level ?? 0) > (had.level ?? 0)) shown.set(o.kind, o);
  }
  if (!shown.size) return '';
  const tables = PRODUCTION.filter((k) => shown.has(k)).map((k) => {
    const o = shown.get(k);
    const m = o.mine;
    // Every mode of a building uses the same amount an hour: said once, not a column.
    const uses = [...new Set(asList(m.table).map((row) => row.consumePerHour))];
    return `<div class="cb-modes">
      <h3 class="cb-modes-title">${buildingCell(o)} <span class="ui-sub">${esc(t('Level {n}', { n: o.level ?? '?' }))}</span></h3>
      ${uses.length === 1 ? `<p class="cb-line"><span class="cb-label">${esc(tGame('Consumption per hour'))}</span> ${itemHtml(m.consumes, esc(fmt(uses[0])))}</p>` : ''}
      <div class="cb-table-scroll"><table class="ui-table cb-modes-table">
        <colgroup><col class="col-n"><col><col>${uses.length === 1 ? '' : '<col>'}</colgroup>
        <thead><tr><th class="num">#</th><th class="num">${esc(tGame('In the Warehouse'))}</th><th class="num">${esc(tGame('Production per hour'))}</th>${uses.length === 1 ? '' : `<th class="num">${esc(tGame('Consumption per hour'))}</th>`}</tr></thead>
        <tbody>${asList(m.table).map((row, i) => `<tr${i + 1 === m.mode ? ' class="is-own"' : ''}>
          <td class="num">${i + 1}</td>
          <td class="num" title="${esc(fmt(row.from))}">${itemHtml(m.consumes, esc(round(row.from)))}</td>
          <td class="num">${itemHtml(m.produces, esc(fmt(row.producePerHour)))}</td>
          ${uses.length === 1 ? '' : `<td class="num">${itemHtml(m.consumes, esc(fmt(row.consumePerHour)))}</td>`}
        </tr>`).join('')}</tbody>
      </table></div>
    </div>`;
  }).join('');
  return `<div class="cb-fold">${foldHtml({
    key: 'clan-buildings-modes',
    title: esc(tGame('Production modes')),
    body: `<p class="ui-sub">${esc(t('The more a building holds, the higher its mode. Members send resources to it in the game.'))}</p><div class="cb-modes-grid">${tables}</div>`,
    inset: true,
  })}</div>`;
}

// ─── Altar ───────────────────────────────────────────────────────────────

function bonusText(lines) {
  return asList(lines).map((l) => `${esc(tGame(l.label))} ${l.pct ? `+${l.pct}%` : `+${fmt(l.flat)}`}`).join(' · ');
}

function altarHtml(o) {
  const a = o.altar;
  if (!a) {
    return tileHtml('cb-altar', esc(tGame(o.name)), `<div class="cb-head">${iconImg(o.iconUrl, 56)}<div class="cb-head-main"><div class="game-facts"><span class="game-fact-pill is-rank">${t('Level {n}', { n: o.level ?? '?' })}</span><span class="game-fact-pill">${esc(coords(o))}</span></div></div></div>`, { span: 12 });
  }
  const facts = [
    `<span class="game-fact-pill is-rank">${t('Level {n}', { n: o.level ?? '?' })}</span>`,
    `<span class="game-fact-pill">${esc(coords(o))}</span>`,
  ];
  const lines = [
    `<p class="cb-line"><span class="cb-label">${esc(tGame('In the Warehouse'))}</span> ${a.stock === null ? '—' : itemHtml(a.consumes, `<strong title="${esc(fmt(a.stock))}">${esc(fmt(a.stock))}</strong>`)}</p>`,
    `<p class="cb-line"><span class="cb-label">${esc(tGame('Bonus'))}</span> ${a.tier ? `${bonusText(a.bonus)} <span class="ui-sub">${esc(t('{n} of {total}', { n: a.tier, total: a.tiers }))}</span>` : esc(t('None'))}</p>`,
    a.dryAt ? `<p class="cb-line"><span class="cb-label">${esc(t('Runs dry'))}</span> ${esc(at(a.dryAt))}</p>` : '',
  ].join('');
  const table = `<div class="cb-table-scroll"><table class="ui-table cb-altar-table">
      <colgroup><col class="col-n"><col class="col-from"><col class="col-use"><col></colgroup>
      <thead><tr><th class="num">#</th><th class="num">${esc(tGame('In the Warehouse'))}</th><th class="num">${esc(tGame('Consumption per hour'))}</th><th>${esc(tGame('Bonus'))}</th></tr></thead>
      <tbody>${asList(a.table).map((row, i) => `<tr${i + 1 === a.tier ? ' class="is-own"' : ''}>
        <td class="num">${i + 1}</td>
        <td class="num">${itemHtml(a.consumes, esc(fmt(row.from)))}</td>
        <td class="num">${itemHtml(a.consumes, esc(fmt(row.consumePerHour)))}</td>
        <td>${bonusText(row.bonus) || '—'}</td>
      </tr>`).join('')}</tbody>
    </table></div>`;
  return tileHtml('cb-altar', esc(tGame(o.name)), `
      <div class="cb-head">
        ${iconImg(o.iconUrl, 56)}
        <div class="cb-head-main">
          <div class="game-facts">${facts.join('')}</div>
          ${lines}
        </div>
      </div>
      ${foldHtml({ key: 'clan-buildings-altar', title: esc(tGame('Bonus')), body: table, inset: true })}`, { span: 12 });
}

// ─── Recent changes ──────────────────────────────────────────────────────

function eventText(e) {
  switch (e.event) {
    case 'built': return t('Built (level {n})', { n: e.level ?? '?' });
    case 'level': return t('Reached level {n}', { n: e.level ?? '?' });
    case 'gone': return t('No longer on the map');
    case 'fire': return `<span aria-hidden="true">🔥</span> ${t('Burning')}`;
    case 'fire_out': return t('The fire went out');
    case 'conflagration': return `<span aria-hidden="true">🔥</span> ${t('{state} until {time}', { state: esc(tGame('Conflagration')), time: esc(at(e.untilAt)) })}`;
    case 'shield': return `<span aria-hidden="true">🛡</span> ${e.untilAt ? t('Shield up until {time}', { time: esc(at(e.untilAt)) }) : t('Shield up')}`;
    case 'shield_off': return t('Shield down');
    default: return esc(e.event);
  }
}

function eventsHtml(events, byId) {
  const rows = events.slice(0, EVENTS_SHOWN);
  const body = rows.length
    ? `<table class="table-responsive ui-table cb-events-table">
        <colgroup><col class="col-date"><col class="col-building"><col class="col-what"></colgroup>
        <thead><tr><th>${t('Date')}</th><th>${t('Building')}</th><th>${t('Change')}</th></tr></thead>
        <tbody>${rows.map((e) => {
          const o = byId.get(e.objectId);
          return `<tr>
            <td data-label="${esc(t('Date'))}">${esc(formatDate(e.at))}</td>
            <td data-label="${esc(t('Building'))}" data-role="primary">${buildingCell({ name: e.name, iconUrl: o?.iconUrl ?? null }, e.x !== null && e.x !== undefined ? esc(coords(e)) : '')}</td>
            <td data-label="${esc(t('Change'))}" data-role="metric">${eventText(e)}</td>
          </tr>`;
        }).join('')}</tbody>
      </table>`
    : emptyHtml(t('No changes since the buildings were first read. New ones show here with the scan that saw them.'));
  return tableCardHtml({ title: t('Recent changes'), body });
}

// ─── The panel ───────────────────────────────────────────────────────────

let loaded = null;

/** The Buildings panel HTML holder (pages/clan.js). */
export function buildingsPanelHtml() {
  return '<div data-clan-buildings></div>';
}

/** Fill the Buildings panel (fetched once per My Clan render; `again` refetches). */
export async function mountBuildings(root, again = false) {
  const el = root.querySelector('[data-clan-buildings]');
  if (!el) return;
  if (el.dataset.mounted && !again) return;
  el.dataset.mounted = '1';
  if (!el.innerHTML) el.innerHTML = `<div class="ui-tile span-12 clan-note"><p class="ui-sub">${t('Loading…')}</p></div>`;
  let r;
  try {
    if (again) loaded = null;
    loaded = loaded || Promise.all([api('/game/clan/buildings'), loadGameArt()]).then(([x]) => x);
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
    el.innerHTML = `<div class="ui-tile span-12">${errorStateHtml(t("Couldn't load the clan's buildings. Try again in a minute."), why)}</div>`;
    wireRetry(el, () => mountBuildings(root, true));
    return;
  }
  const objects = asList(r.objects);
  if (!objects.length) {
    el.innerHTML = `<div class="ui-tile span-12 clan-note">${emptyHtml(t("The clan's buildings haven't been read from the game yet. The next scan reads them."))}</div>`;
    return;
  }
  const byKind = (k) => objects.filter((o) => o.kind === k);
  const capital = byKind('capital')[0];
  const altar = byKind('altar')[0];
  const production = PRODUCTION.flatMap(byKind);
  el.innerHTML = `<div class="clan-stack">
      ${noticesHtml(objects)}
      ${capital ? capitalHtml(capital) : ''}
      ${altar ? altarHtml(altar) : ''}
      ${productionHtml(production)}
      ${fortsHtml(byKind('fort'))}
      ${eventsHtml(asList(r.events), new Map(objects.map((o) => [o.objectId, o])))}
    </div>`;
}

/** A new My Clan render starts from a fresh read. */
export function resetBuildings() {
  loaded = null;
}

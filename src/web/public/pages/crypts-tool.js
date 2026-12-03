// Tools → Crypts: what a full Crypt exploration costs in Tar, and how much
// more efficiency the next step down takes (docs/crypts.md).
//
// The Crypts are the game's own (GET /api/tools/crypts: health, steps and Tar
// per level, read every patch); lib/crypt-tar.js does the sums. The numbers
// are what the exploring captain has, laid out like the game's lines: Crypt
// exploration efficiency for every Crypt plus the Common / Rare / Epic one,
// and the same for the exploration cost — they add up.
//
// A reader linked to a game player starts from the last scan: the city's part
// (research, titles, VIP, the clan's research), the captain with the most
// Crypt bonuses (Carter: his level, stars, gear, gems, enchantments) and the
// best Crypt artifact as last seen. "Reset to the scan" brings those back;
// typed numbers are only remembered for a reader without a scan.

import { api } from '../lib/api.js';
import { esc, formatDate, formatRelativeTime } from '../lib/ui.js';
import { t, tn, tGame } from '../lib/i18n.js';
import { asList, errorStateHtml, foldHtml, notesHtml, refusalText, segHtml, wireRetry } from '../lib/ui-kit.js';
import { cryptSigils, cryptTar, nextCryptStep } from '../lib/crypt-tar.js';

/** Per-browser conveniences only. */
const FAMILY_KEY = 'tbcc.crypts.family.v1';
const TYPED_KEY = 'tbcc.crypts.typed.v1';

const FAMILIES = ['common', 'rare', 'epic', 'tartaros'];
const FAMILY_LABEL = { common: () => t('Common'), rare: () => t('Rare'), epic: () => t('Epic'), tartaros: () => t('Tartaros') };
/** The grid's columns: every Crypt, then each kind's own line. */
const SCOPES = [() => t('All Crypts'), FAMILY_LABEL.common, FAMILY_LABEL.rare, FAMILY_LABEL.epic];

let cr = null;

function load(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v;
  } catch {
    return fallback;
  }
}
function save(key, value) {
  try { localStorage.setItem(key, String(value)); } catch { /* not remembered, still works */ }
}

const num = (v) => Math.round(v).toLocaleString();
const pct = (v) => `${(Math.round(v * 10) / 10).toLocaleString()}%`;
/** [every Crypt, Common, Rare, Epic, Tartaros] — the grid shows the first four; nothing is aimed at Tartaros alone today. */
const zeros = () => ({ eff: [0, 0, 0, 0, 0], cost: [0, 0, 0, 0, 0] });

/** The estimate's lines added up into the grid's eight numbers. */
function scanValues(est) {
  if (!est) return null;
  const out = zeros();
  const parts = [est.city, est.captain?.parts.level, est.captain?.parts.stars, est.captain?.parts.gear, est.captain?.parts.inserts, est.artifact?.bonus];
  for (const p of parts) {
    if (!p) continue;
    for (let i = 0; i < 5; i++) {
      out.eff[i] += Number(p.eff?.[i]) || 0;
      out.cost[i] += Number(p.cost?.[i]) || 0;
    }
  }
  for (let i = 0; i < 5; i++) {
    out.eff[i] = Math.round(out.eff[i] * 100) / 100;
    out.cost[i] = Math.round(out.cost[i] * 100) / 100;
  }
  return out;
}

function typedValues() {
  try {
    const v = JSON.parse(load(TYPED_KEY, 'null'));
    if (v && Array.isArray(v.eff) && Array.isArray(v.cost)) {
      const five = (arr) => [0, 1, 2, 3, 4].map((i) => Number(arr[i]) || 0);
      return { eff: five(v.eff), cost: five(v.cost) };
    }
  } catch { /* nothing typed */ }
  return null;
}

const sameValues = (a, b) => !!a && !!b && a.eff.every((v, i) => v === b.eff[i]) && a.cost.every((v, i) => v === b.cost[i]);

function apply(data) {
  cr.players = asList(data?.players);
  cr.player = data?.player ?? null;
  cr.scan = scanValues(cr.player?.estimate);
  cr.values = cr.scan ? structuredClone(cr.scan) : (typedValues() ?? zeros());
}

export async function renderCryptsTool(mount) {
  mount.innerHTML = `<p class="muted-copy">${esc(t('Loading…'))}</p>`;
  let data = null;
  try {
    data = await api('/tools/crypts');
  } catch (err) {
    if (err?.name === 'UnauthenticatedError' || err?.name === 'AbortError') throw err;
    data = null;
  }
  const families = asList(data?.families).filter((f) => asList(f.levels).length);
  if (!families.length) {
    mount.innerHTML = errorStateHtml(t("Couldn't load the Crypts."), refusalText(data));
    wireRetry(mount, () => renderCryptsTool(mount));
    return;
  }
  const saved = load(FAMILY_KEY, 'common');
  cr = { families, family: families.some((f) => f.family === saved) ? saved : families[0].family };
  apply(data);
  mount.innerHTML = `
    <div class="crypts-tool">
      <section class="ui-tile tool-tile cr-setup" aria-labelledby="cr-setup-title">
        <div class="ui-tile-head">
          <h2 class="ui-tile-title" id="cr-setup-title">${esc(t('Your Crypt captain'))}</h2>
          <span class="ui-sub">${esc(t("Efficiency and exploration cost, as the exploring captain's Statistics list them"))}</span>
        </div>
        <div class="cr-who" data-cr-who></div>
        <div class="cr-grid" data-cr-grid></div>
        <div data-cr-sources></div>
      </section>
      <section class="ui-tile tool-tile cr-result" aria-labelledby="cr-result-title">
        <div class="ui-tile-head">
          <h2 class="ui-tile-title" id="cr-result-title">${esc(t('Tar for a full exploration'))}</h2>
          <span class="ui-sub">${esc(t('With the Bonus button (+10%), and the next step down'))}</span>
        </div>
        <div data-cr-kinds></div>
        <p class="cr-total" data-cr-total></p>
        <div class="tool-tile-table" data-cr-table></div>
      </section>
      ${notesHtml([
        esc(t("The Bonus button sends the Crypt's most Tar at once and explores 10% more; the Tar it doesn't need comes back.")),
        esc(t('The game rounds the Tar up to whole steps, so one percent short of a step costs the whole step.')),
        esc(t('Every efficiency line that reaches a Crypt adds up: the one for all Crypts plus the Common, Rare or Epic one.')),
        esc(t('Epic Crypts are counted in whole steps of two strikes; not yet checked on an Epic exploration.')),
        esc(t('Tartaros Crypts get only the lines for all Crypts: no Common, Rare or Epic efficiency or cost reduction reaches them.')),
        esc(t('A full Tartaros Crypt pays the same Olympian Sigils whatever the Lava Oil (they come by the health explored), so the best level is the one with the most Sigils per Lava Oil. Not yet checked on a Tartaros exploration.')),
      ])}
    </div>`;
  paintAll(mount);
  wire(mount);
}

function paintAll(root) {
  paintWho(root);
  paintGrid(root);
  paintSources(root);
  paintFamily(root);
  paintTable(root);
}

/** Whose numbers, when the scan read them, and the way back to them. */
function paintWho(root) {
  const el = root.querySelector('[data-cr-who]');
  const who = cr.player;
  if (!who) {
    el.innerHTML = `<p class="cr-who-note">${esc(t("Type your Crypt captain's numbers in. An account linked to a game player starts from its last scan."))}</p>`;
    return;
  }
  const name = cr.players.length > 1
    ? `<select class="input cr-pick" data-cr-player aria-label="${esc(t('Player'))}">${cr.players.map((p) => `<option value="${p.playerId}"${p.playerId === who.playerId ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select>`
    : `<strong class="cr-who-name">${esc(who.name)}</strong>`;
  const est = who.estimate;
  if (!est) {
    el.innerHTML = `${name}<span class="cr-who-read">${esc(t('Not read from the game yet. It is read once a day.'))}</span>`;
    return;
  }
  const state = sameValues(cr.values, cr.scan)
    ? `<span class="cr-who-state">✓ ${esc(t('From the scan'))}</span>`
    : `<button type="button" class="btn btn-sm" data-cr-reset>↺ ${esc(t('Reset to the scan'))}</button>`;
  el.innerHTML = `${name}<span class="cr-who-read" title="${esc(formatDate(est.readAt))}">${esc(t('read {when}', { when: formatRelativeTime(est.readAt) }))}</span>${state}`;
}

/** The eight numbers, laid out like the game's lines. */
function paintGrid(root) {
  const el = root.querySelector('[data-cr-grid]');
  const row = (what, label, hint) => `
    <div class="cr-row">
      <span class="cr-row-label">${esc(label)}${hint ? `<small>${esc(hint)}</small>` : ''}</span>
      ${SCOPES.map((scope, i) => `
        <label class="cr-cell">
          <span class="cr-cell-label">${esc(i === 0 ? t('All') : scope())}</span>
          <span class="cr-input"><input type="number" class="input" inputmode="decimal" step="any" data-cr-in="${what}" data-i="${i}" value="${cr.values[what][i]}" aria-label="${esc(`${label}: ${scope()}`)}"><span aria-hidden="true">%</span></span>
        </label>`).join('')}
    </div>`;
  // "(%)": a phone hides each box's own % sign.
  el.innerHTML = row('eff', `${t('Efficiency')} (%)`, '') + row('cost', `${t('Exploration cost')} (%)`, t('negative: −44 is 44% cheaper'));
}

/** Where the scan's numbers come from, line by line. */
function paintSources(root) {
  const el = root.querySelector('[data-cr-sources]');
  const est = cr.player?.estimate;
  if (!est) {
    el.innerHTML = '';
    return;
  }
  const cells = (arr) => arr.slice(0, SCOPES.length).map((v) => `<td class="num">${v ? pct(v) : '—'}</td>`).join('');
  const lines = [];
  lines.push([t('City: research, titles, VIP, clan'), est.city.eff]);
  const c = est.captain;
  if (c) {
    lines.push([`${tGame(c.name)} · ${t('Level {n}', { n: c.level })}`, c.parts.level.eff]);
    lines.push([`${tGame(c.name)} · ${c.stars}★`, c.parts.stars.eff]);
    lines.push([`${tGame(c.name)} · ${t('Gear')}`, c.parts.gear.eff]);
    lines.push([`${tGame(c.name)} · ${t('Gems and enchantments')}`, c.parts.inserts.eff]);
  }
  const a = est.artifact;
  if (a) {
    const seen = a.inLineup ? t('in the line-up') : t('last seen {date}', { date: String(a.lastSeen).slice(0, 10) });
    lines.push([`${tGame(a.name)} · ${t('Level {n}', { n: a.level })} · ★${a.star} (${seen})`, a.bonus.eff]);
  }
  const body = `
    <div class="cr-sources-wrap">
      <table class="ui-table cr-sources-table">
        <thead><tr><th>${esc(t('Efficiency'))}</th>${SCOPES.map((s) => `<th class="num">${esc(s())}</th>`).join('')}</tr></thead>
        <tbody>
          ${lines.map(([label, arr]) => `<tr><th scope="row">${esc(label)}</th>${cells(arr)}</tr>`).join('')}
          <tr class="cr-sources-cost"><th scope="row">${esc(t('Exploration cost'))}</th>${cells(est.city.cost)}</tr>
        </tbody>
      </table>
    </div>
    <p class="cr-sources-note">${esc(c
      ? t('The captain with the most Crypt bonuses, wearing your best Crypt artifact. An artifact on a benched captain is only seen while it is in the line-up: check the numbers against the game.')
      : t('No captain with Crypt bonuses was found: check the numbers against the game.'))}</p>`;
  el.innerHTML = foldHtml({ key: 'crypts-sources', title: esc(t('Where the numbers come from')), body, inset: true });
}

function paintFamily(root) {
  root.querySelector('[data-cr-kinds]').innerHTML = segHtml({
    label: t('Kind of Crypt'),
    items: cr.families.map((f) => ({ value: f.family, label: FAMILY_LABEL[f.family]() })),
    current: cr.family,
    attr: 'cr-family',
  });
}

function paintTable(root) {
  const fam = cr.families.find((f) => f.family === cr.family) ?? cr.families[0];
  const i = FAMILIES.indexOf(fam.family) + 1;
  const eff = (Number(cr.values.eff[0]) || 0) + (Number(cr.values.eff[i]) || 0);
  const cost = (Number(cr.values.cost[0]) || 0) + (Number(cr.values.cost[i]) || 0);
  const tar = tGame(fam.tar);
  const withSigils = fam.levels.some((l) => l.sigils);
  const rows = fam.levels.map(({ level, spec, sigils }) => {
    const now = cryptTar(spec, eff, cost);
    const next = nextCryptStep(spec, eff, cost);
    const paid = sigils ? cryptSigils(spec, sigils) : 0;
    return { level, now, next, paid, perK: paid && now.tar ? (paid * 1000) / now.tar : 0 };
  });
  const best = withSigils ? rows.reduce((a, r) => (r.perK > (a?.perK ?? 0) ? r : a), null) : null;
  const body = rows.map(({ level, now, next, paid, perK }) => {
    const marches = now.marches > 1 ? `<span class="mrow-sub">${esc(tn(now.marches, '{n} march', '{n} marches'))}</span>` : '';
    const nextCell = next
      ? `<span class="cr-next">${esc(pct(next.eff))}</span><span class="mrow-sub">${esc(t('+{pct} more', { pct: pct(next.eff - eff) }))}</span>`
      : `<span class="mrow-sub">${esc(t('One step already'))}</span>`;
    const isBest = best && best.level === level;
    const sigilCell = withSigils
      ? `<td data-role="metric" class="num" data-label="${esc(t('Olympian Sigils per 1,000'))}"><span class="cr-perk">${isBest ? '★ ' : ''}${esc((Math.round(perK * 10) / 10).toLocaleString())}</span><span class="mrow-sub">${esc(t('{n} a Crypt', { n: num(paid) }))}</span>${isBest ? `<span class="cr-best">${esc(t('Most Sigils per Lava Oil'))}</span>` : ''}</td>`
      : '';
    return `
      <tr${isBest ? ' class="is-best"' : ''}>
        <td data-role="lead">${esc(t('Level {n}', { n: level }))}</td>
        <td data-role="primary" class="num"><span class="cr-tar">${esc(num(now.tar))}</span>${marches}</td>
        ${sigilCell}
        <td${withSigils ? '' : ' data-role="metric"'} data-label="${esc(t('Next step'))}" class="num">${nextCell}</td>
        <td class="num" data-label="${esc(t('Saves'))}">${next ? esc(num(now.tar - next.tar)) : '—'}</td>
      </tr>`;
  }).join('');
  root.querySelector('[data-cr-table]').innerHTML = `
    <table class="table-responsive ui-table cr-table${withSigils ? ' has-sigils' : ''}">
      <colgroup><col class="cr-col-level"><col class="cr-col-tar">${withSigils ? '<col class="cr-col-sigils">' : ''}<col class="cr-col-next"><col class="cr-col-saves"></colgroup>
      <thead><tr>
        <th>${esc(t('Crypt'))}</th>
        <th class="num">${esc(tar)}</th>
        ${withSigils ? `<th class="num">${esc(t('Olympian Sigils per 1,000'))}</th>` : ''}
        <th class="num">${esc(t('Next step'))}</th>
        <th class="num">${esc(t('Saves'))}</th>
      </tr></thead>
      <tbody>${body}</tbody>
    </table>`;
  root.querySelector('[data-cr-total]').textContent = t('{kind}: {eff} efficiency, {cost} cost', { kind: FAMILY_LABEL[fam.family](), eff: pct(eff), cost: pct(cost) });
}

function wire(root) {
  root.addEventListener('input', (e) => {
    const what = e.target.dataset?.crIn;
    if (!what) return;
    const i = Number(e.target.dataset.i);
    const v = Number(e.target.value);
    cr.values[what][i] = Number.isFinite(v) ? Math.max(-100, Math.min(100000, v)) : 0;
    if (!cr.scan) save(TYPED_KEY, JSON.stringify(cr.values));
    paintWho(root);
    paintTable(root);
  });
  root.addEventListener('click', (e) => {
    const fam = e.target.closest('button[data-cr-family]');
    if (fam) {
      cr.family = fam.dataset.crFamily;
      save(FAMILY_KEY, cr.family);
      paintFamily(root);
      paintTable(root);
      return;
    }
    if (e.target.closest('[data-cr-reset]') && cr.scan) {
      cr.values = structuredClone(cr.scan);
      paintWho(root);
      paintGrid(root);
      paintTable(root);
    }
  });
  root.addEventListener('change', async (e) => {
    if (!e.target.matches('[data-cr-player]')) return;
    const picked = await api(`/tools/crypts?player=${encodeURIComponent(e.target.value)}`).catch(() => null);
    if (!picked?.player) return;
    apply(picked);
    paintAll(root);
  });
}

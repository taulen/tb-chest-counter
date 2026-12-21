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
//
// The Sigil planner's "Sigils you still need" starts from the game too: the
// reader's last Trial of Tartaros personal goal at their Guardsmen tier, less
// the Sigils they have in the running stage — followed every few minutes
// while it runs (GET /api/tools/crypts/tartaros; data/tartaros-goal.ts).
//
// Levels the reader's research doesn't open yet (each Crypt's own condition,
// e.g. Level 35 needs Crypts VII) stay in the table, dimmed and "Locked", and
// no recommendation uses them: not the ★, the closest step, or the planner.

import { api } from '../lib/api.js';
import { esc, formatDate, formatRelativeTime } from '../lib/ui.js';
import { t, tn, tGame, playerName } from '../lib/i18n.js';
import { asList, barHtml, errorStateHtml, foldHtml, notesHtml, refusalText, statTileHtml, statTilesHtml, wireRetry } from '../lib/ui-kit.js';
import { gameArtUrl, loadGameArt } from '../lib/game-art.js';
import { cheapestMix, cryptSigils, cryptTar, nextCryptStep } from '../lib/crypt-tar.js';
import { formatCompact } from '../lib/ancient-planner.js';

/** Per-browser conveniences only. */
const FAMILY_KEY = 'tbcc.crypts.family.v1';
const TYPED_KEY = 'tbcc.crypts.typed.v1';
const NEED_KEY = 'tbcc.crypts.sigils-needed.v1';

const FAMILIES = ['common', 'rare', 'epic', 'tartaros'];
const FAMILY_LABEL = { common: () => t('Common'), rare: () => t('Rare'), epic: () => t('Epic'), tartaros: () => t('Tartaros') };
/** The grid's columns: every Crypt, then each kind's own line. */
const SCOPES = [() => t('All Crypts'), FAMILY_LABEL.common, FAMILY_LABEL.rare, FAMILY_LABEL.epic];

let cr = null;
/** While a Trial of Tartaros runs, the page asks for its Sigils this often (the server reads them every ~10 minutes). */
const FOLLOW_MS = 3 * 60_000;
let followTimer = null;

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

/** One of the game's pictures, or nothing while the art isn't there (never a stand-in). */
function art(name, cls, alt = '') {
  const url = gameArtUrl(name);
  return url ? `<img class="${cls}" src="${esc(url)}" alt="${esc(alt)}" loading="lazy" decoding="async">` : '';
}

const sameValues = (a, b) => !!a && !!b && a.eff.every((v, i) => v === b.eff[i]) && a.cost.every((v, i) => v === b.cost[i]);

function apply(data) {
  cr.players = asList(data?.players);
  cr.player = data?.player ?? null;
  cr.sigilIcon = data?.sigilIcon ?? null;
  // Per kind, the levels the reader's research doesn't open yet; none known = every level open.
  const locked = cr.player?.locks?.locked ?? null;
  cr.locked = Object.fromEntries(FAMILIES.map((f) => [f, new Set(asList(locked?.[f]).map(Number))]));
  cr.scan = scanValues(cr.player?.estimate);
  cr.values = cr.scan ? structuredClone(cr.scan) : (typedValues() ?? zeros());
  // With the game's goal, a typed number lasts the visit; without it, it's remembered.
  cr.needTyped = cr.player?.tartaros ? null : Math.max(0, Math.floor(Number(load(NEED_KEY, '0')) || 0));
}

/** The Sigils the planner plans for: the number typed, else the game's count down to the last personal goal. */
function needNow() {
  if (cr.needTyped !== null) return cr.needTyped;
  return Math.max(0, cr.player?.tartaros?.need ?? 0);
}

/** While the reader's Trial of Tartaros runs: their Sigils again every FOLLOW_MS, while the page is open and seen. */
function followTartaros(root) {
  if (followTimer) clearInterval(followTimer);
  followTimer = null;
  if (!cr.player?.tartaros?.live) return;
  followTimer = setInterval(async () => {
    if (!root.isConnected || !cr?.player?.tartaros?.live) {
      clearInterval(followTimer);
      followTimer = null;
      return;
    }
    if (document.visibilityState !== 'visible') return;
    const playerId = cr.player.playerId;
    const got = await api(`/tools/crypts/tartaros?player=${encodeURIComponent(playerId)}`).catch(() => null);
    if (!got || !root.isConnected || cr.player?.playerId !== playerId) return;
    cr.player.tartaros = got.tartaros ?? null;
    paintTable(root);
  }, FOLLOW_MS);
}

export async function renderCryptsTool(mount) {
  mount.innerHTML = `<p class="muted-copy">${esc(t('Loading…'))}</p>`;
  let data = null;
  try {
    // The game's pictures ride along; the page works without them.
    [data] = await Promise.all([api('/tools/crypts'), loadGameArt().catch(() => null)]);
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
  cr = { families, family: families.some((f) => f.family === saved) ? saved : families[0].family, needTyped: null };
  apply(data);
  mount.innerHTML = `
    <div class="crypts-tool">
      <section class="ui-tile tool-tile cr-setup" aria-labelledby="cr-setup-title">
        <div class="ui-tile-head">
          <h2 class="ui-tile-title" id="cr-setup-title">${esc(t('Your Crypt captain'))}</h2>
          <span class="ui-sub">${esc(t('Your efficiency for each kind of Crypt'))}</span>
        </div>
        <div class="cr-who" data-cr-who></div>
        <div data-cr-hero></div>
        <ul class="cr-kind-cards" data-cr-kind-cards></ul>
        ${foldHtml({
          key: 'crypts-adjust',
          title: esc(t('Adjust the numbers')),
          // Open when there is no scan to start from: the boxes are the way in.
          open: !cr.scan,
          inset: true,
          body: `<p class="cr-adjust-note">${esc(t("Efficiency and exploration cost, as the exploring captain's Statistics list them"))}</p><div class="cr-grid" data-cr-grid></div>`,
        })}
        <div data-cr-sources></div>
      </section>
      <section class="ui-tile tool-tile cr-result" aria-labelledby="cr-result-title">
        <div class="ui-tile-head">
          <h2 class="ui-tile-title" id="cr-result-title">${esc(t('How much Tar will I use?'))}</h2>
          <span class="ui-sub">${esc(t('With the Bonus button (+10%), and the next step down'))}</span>
        </div>
        <div class="cr-kinds" data-cr-kinds></div>
        <div class="cr-banner" data-cr-banner></div>
        <div data-cr-stats></div>
        <div class="tool-tile-table" data-cr-table></div>
      </section>
      <section class="ui-tile tool-tile cr-planner" data-cr-planner hidden></section>
      ${foldHtml({
        key: 'crypts-how',
        title: esc(t('How it works')),
        body: notesHtml([
          esc(t("The Bonus button sends the Crypt's most Tar at once and explores 10% more; the Tar it doesn't need comes back.")),
          esc(t('The game rounds the Tar up to whole steps, so one percent short of a step costs the whole step.')),
          esc(t('Every efficiency line that reaches a Crypt adds up: the one for all Crypts plus the Common, Rare or Epic one.')),
          esc(t('Every Crypt is counted in whole strikes, Epic ones too (half of the step their window shows).')),
          esc(t('Tartaros Crypts get only the lines for all Crypts: no Common, Rare or Epic efficiency or cost reduction reaches them.')),
          esc(t('A full Tartaros Crypt pays the same Olympian Sigils whatever the Lava Oil (they come by the health explored), so the best level is the one with the most Sigils per Lava Oil.')),
        ]),
      })}
    </div>`;
  paintAll(mount);
  wire(mount);
  followTartaros(mount);
}

function paintAll(root) {
  paintWho(root);
  paintHero(root);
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
    ? `<select class="input cr-pick" data-cr-player aria-label="${esc(t('Player'))}">${cr.players.map((p) => `<option value="${p.playerId}"${p.playerId === who.playerId ? ' selected' : ''}>${esc(playerName(p.name))}</option>`).join('')}</select>`
    : `<strong class="cr-who-name">${esc(playerName(who.name))}</strong>`;
  const est = who.estimate;
  if (!est) {
    el.innerHTML = `${name}<span class="cr-who-read">${esc(t('Not read from the game yet. It is read at every scan.'))}</span>`;
    return;
  }
  const state = sameValues(cr.values, cr.scan)
    ? `<span class="cr-who-state">✓ ${esc(t('From the scan'))}</span>`
    : `<button type="button" class="btn btn-sm" data-cr-reset>↺ ${esc(t('Reset to the scan'))}</button>`;
  el.innerHTML = `${name}<span class="cr-who-read" title="${esc(formatDate(est.readAt))}">${esc(t('read {when}', { when: formatRelativeTime(est.readAt) }))}</span>${state}`;
}

/** The Crypt captain the estimate went with: his portrait, level, stars, and the artifact he's taken to wear. */
function paintHero(root) {
  const el = root.querySelector('[data-cr-hero]');
  const est = cr.player?.estimate;
  const c = est?.captain;
  if (!c) {
    el.innerHTML = '';
    return;
  }
  const a = est.artifact;
  el.innerHTML = `
    <div class="cr-hero">
      ${art(c.icon, 'cr-hero-portrait')}
      <div class="cr-hero-text">
        <strong>${esc(tGame(c.name))}</strong>
        <span class="cr-hero-meta">${esc(t('Level {n}', { n: c.level }))}${c.stars ? ` · <span class="cr-hero-stars" aria-label="${c.stars}★">${'★'.repeat(Math.min(c.stars, 10))}</span>` : ''}</span>
      </div>
      ${a ? `<div class="cr-hero-art">
        ${art(a.icon, 'cr-hero-art-icon')}
        <div><strong>${esc(tGame(a.name))}</strong><span>${esc(t('Level {n}', { n: a.level }))} · ★${a.star}</span>${a.inLineup ? '' : `<small class="cr-hero-art-seen">${esc(t('last seen {date}', { date: String(a.lastSeen).slice(0, 10) }))}</small>`}</div>
      </div>` : ''}
    </div>`;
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

/** A kind's totals: the lines for every Crypt plus its own. */
function totalsFor(family) {
  const i = FAMILIES.indexOf(family) + 1;
  return {
    eff: (Number(cr.values.eff[0]) || 0) + (Number(cr.values.eff[i]) || 0),
    cost: (Number(cr.values.cost[0]) || 0) + (Number(cr.values.cost[i]) || 0),
  };
}

/**
 * The headline: the reader's total efficiency and cost for each kind of
 * Crypt, as big cards with the Crypt's picture — the sums nobody should have
 * to do in their head. A card picks that kind for the table below.
 */
function paintKindCards(root) {
  root.querySelector('[data-cr-kind-cards]').innerHTML = cr.families.map((f) => {
    const { eff, cost } = totalsFor(f.family);
    const on = f.family === cr.family;
    return `
      <li>
        <button type="button" class="cr-kind-card${on ? ' is-active' : ''}" aria-pressed="${on}" data-cr-family="${esc(f.family)}">
          <span class="cr-kind-head">${art(f.icon, 'cr-kind-art')}<span class="cr-kind-name">${esc(FAMILY_LABEL[f.family]())}</span></span>
          <span class="cr-kind-eff">${esc(pct(eff))}</span>
          <span class="cr-kind-sub">${esc(t('efficiency · {cost} cost', { cost: pct(cost) }))}</span>
        </button>
      </li>`;
  }).join('');
}

/** The kinds of Crypt, each with its Tar's picture (the kit's segmented control, which takes no pictures). */
function paintFamily(root) {
  paintKindCards(root);
  root.querySelector('[data-cr-kinds]').innerHTML = `
    <div class="ui-seg" role="group" aria-label="${esc(t('Kind of Crypt'))}">
      ${cr.families.map((f) => {
        const on = f.family === cr.family;
        return `<button type="button" class="ui-seg-btn${on ? ' is-active' : ''}" aria-pressed="${on}" data-cr-family="${esc(f.family)}">${art(f.tarIcon, 'cr-seg-icon')}${esc(FAMILY_LABEL[f.family]())}</button>`;
      }).join('')}
    </div>`;
}

function paintTable(root) {
  const fam = cr.families.find((f) => f.family === cr.family) ?? cr.families[0];
  const i = FAMILIES.indexOf(fam.family) + 1;
  const eff = (Number(cr.values.eff[0]) || 0) + (Number(cr.values.eff[i]) || 0);
  const cost = (Number(cr.values.cost[0]) || 0) + (Number(cr.values.cost[i]) || 0);
  const tar = tGame(fam.tar);
  const withSigils = fam.levels.some((l) => l.sigils);
  const closed = cr.locked?.[fam.family] ?? new Set();
  const rows = fam.levels.map(({ level, spec, sigils }) => {
    const now = cryptTar(spec, eff, cost);
    const next = nextCryptStep(spec, eff, cost);
    const paid = sigils ? cryptSigils(spec, sigils) : 0;
    return { level, now, next, paid, perK: paid && now.tar ? (paid * 1000) / now.tar : 0, locked: closed.has(level) };
  });
  // Every recommendation picks from the levels the reader can explore.
  const open = rows.filter((r) => !r.locked);
  const best = withSigils ? open.reduce((a, r) => (r.perK > (a?.perK ?? 0) ? r : a), null) : null;
  paintBanner(root, fam, eff, cost, open, best);
  paintPlanner(root, fam, rows, eff, best);
  const body = rows.map(({ level, now, next, paid, locked }) => {
    const marches = now.marches > 1 ? `<span class="mrow-sub">${esc(tn(now.marches, '{n} march', '{n} marches'))}</span>` : '';
    const nextCell = next
      ? `<span class="cr-next">${esc(pct(next.eff))}</span><span class="mrow-sub">${esc(t('+{pct} more', { pct: pct(next.eff - eff) }))}</span>`
      : `<span class="mrow-sub">${esc(t('As cheap as it gets'))}</span>`;
    const isBest = best && best.level === level;
    const sigilCell = withSigils
      ? `<td data-role="metric" class="num" data-label="${esc(t('Olympian Sigils a Crypt'))}"><span class="cr-perk">${isBest ? '★ ' : ''}${esc(num(paid))}</span>${isBest ? `<span class="cr-best">${esc(t('Most Sigils per Lava Oil'))}</span>` : ''}</td>`
      : '';
    const lockTag = locked ? `<span class="mrow-sub cr-locked">🔒 ${esc(t('Locked'))}</span>` : '';
    return `
      <tr${isBest ? ' class="is-best"' : locked ? ' class="is-locked"' : ''}>
        <td data-role="lead">${esc(t('Level {n}', { n: level }))}${lockTag}</td>
        <td data-role="primary" class="num"><span class="cr-tar">${esc(num(now.tar))}</span>${marches}</td>
        ${sigilCell}
        <td${withSigils ? '' : ' data-role="metric"'} data-label="${esc(t('Next step'))}" class="num">${nextCell}</td>
        <td class="num" data-label="${esc(t('Next cost'))}">${next
          ? `<span class="cr-next-cost">${esc(num(next.tar))}</span><span class="mrow-sub">${esc(t('saves {n}', { n: num(now.tar - next.tar) }))}</span>`
          : '—'}</td>
      </tr>`;
  }).join('');
  root.querySelector('[data-cr-table]').innerHTML = `
    <table class="table-responsive ui-table cr-table${withSigils ? ' has-sigils' : ''}">
      <colgroup><col class="cr-col-level"><col class="cr-col-tar">${withSigils ? '<col class="cr-col-sigils">' : ''}<col class="cr-col-next"><col class="cr-col-saves"></colgroup>
      <thead><tr>
        <th>${esc(t('Crypt'))}</th>
        <th class="num"><span class="cr-th">${art(fam.tarIcon, 'cr-th-icon')}${esc(tar)}</span></th>
        ${withSigils ? `<th class="num"><span class="cr-th">${art(cr.sigilIcon, 'cr-th-icon')}${esc(t('Olympian Sigils a Crypt'))}</span></th>` : ''}
        <th class="num">${esc(t('Next step'))}</th>
        <th class="num">${esc(t('Next cost'))}</th>
      </tr></thead>
      <tbody>${body}</tbody>
    </table>`;
}

/**
 * The kind of Crypt as the map draws it, the reader's totals for it, and the
 * two things worth knowing first: the cheapest step down (the least
 * efficiency for any level to cost a step less) and, for Tartaros, the level
 * with the most Olympian Sigils per Lava Oil — both among the levels the
 * reader can explore (`rows` holds only those).
 */
function paintBanner(root, fam, eff, cost, rows, best) {
  const tar = tGame(fam.tar);
  root.querySelector('[data-cr-banner]').innerHTML = `
    ${art(fam.icon, 'cr-banner-art')}
    <div class="cr-banner-text">
      <h3 class="cr-banner-title">${esc(FAMILY_LABEL[fam.family]())}</h3>
      <span class="cr-banner-line">${art(fam.tarIcon, 'cr-banner-tar')}${esc(tar)} · ${esc(t('{eff} efficiency, {cost} cost', { eff: pct(eff), cost: pct(cost) }))}</span>
    </div>`;
  const tiles = [];
  const closest = rows.filter((r) => r.next).reduce((a, r) => {
    const gap = r.next.eff - eff;
    const aGap = a ? a.next.eff - eff : Infinity;
    return gap < aGap || (gap === aGap && r.now.tar - r.next.tar > a.now.tar - a.next.tar) ? r : a;
  }, null);
  if (closest) {
    tiles.push(statTileHtml({
      label: t('Closest next step'),
      value: esc(`+${pct(closest.next.eff - eff)}`),
      sub: t('Level {n} · saves {tar}', { n: closest.level, tar: `${num(closest.now.tar - closest.next.tar)} ${tar}` }),
    }));
  }
  if (best && best.perK) {
    tiles.push(statTileHtml({
      label: t('Most Sigils per Lava Oil'),
      value: esc(t('Level {n}', { n: best.level })),
      sub: t('{n} Olympian Sigils per 1,000 Lava Oil', { n: (Math.round(best.perK * 10) / 10).toLocaleString() }),
    }));
  }
  root.querySelector('[data-cr-stats]').innerHTML = statTilesHtml(tiles, 'cr-stats');
}

/**
 * Tartaros only: the Olympian Sigil planner. The answer first — with a
 * target, the cheapest mix of whole Crypts across the levels (lib/crypt-tar.js
 * cheapestMix: 14,500 Sigils = 1 × Level 35 + 2 × Level 10, not 5 × Level 25),
 * without one the thriftiest level — then a card per level for that level
 * alone (Crypts, Oil, a bar of Oil per Sigil).
 *
 * The gold card is the table's ★, the level with the most Sigils per Lava Oil
 * (`top`), never the one-level plan with the least Oil in total: whole-Crypt
 * rounding can hand that to Level 10 (2,519 Crypts for 402,900 Sigils, 1.26M
 * Oil) only because 29 × Level 35 overshoots by 11,220 Sigils the reader keeps
 * (1.29M) — while the cheapest mix is 28 × Level 35 + 20 × Level 10.
 *
 * Only the levels the reader's research opens: a Level 35 they can't explore
 * is no plan (it was, until Dec 21 2026). The locked ones are named under the
 * cards.
 */
function paintPlanner(root, fam, rows, eff, top) {
  const el = root.querySelector('[data-cr-planner]');
  const usable = rows.filter((r) => r.paid && r.now.tar && !r.locked);
  const lockedOut = rows.filter((r) => r.paid && r.locked);
  if (!usable.length) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  if (!el.dataset.ready) {
    // Built once, so the box keeps its focus while the plan under it repaints.
    el.dataset.ready = '1';
    el.innerHTML = `
      <div class="ui-tile-head">
        <h2 class="ui-tile-title">${esc(t('Olympian Sigil planner'))}</h2>
        <span class="ui-sub">${esc(t('Which level gets you there on the least Lava Oil'))}</span>
      </div>
      <label class="cr-need">
        <span class="cr-need-label">${art(cr.sigilIcon, 'cr-need-icon')}${esc(t('Sigils you still need'))}</span>
        <input type="number" class="input" min="0" step="1" inputmode="numeric" data-cr-need value="${needNow() || ''}" placeholder="0">
      </label>
      <p class="cr-need-from" data-cr-need-from hidden></p>
      <div class="cr-plan" data-cr-plan></div>`;
  }
  const tar = tGame(fam.tar);
  const need = needNow();
  paintNeedFrom(el, need);
  const plan = usable.map((r) => {
    const crypts = need ? Math.ceil(need / r.paid) : 0;
    return { ...r, perSigil: r.now.tar / r.paid, crypts, oil: crypts * r.now.tar };
  });
  const most = Math.max(...plan.map((r) => r.perSigil));
  const best = plan.find((r) => r.level === top?.level) ?? plan.reduce((a, r) => (r.perSigil < a.perSigil ? r : a));
  const two = (v) => (Math.round(v * 100) / 100).toLocaleString();
  const oilIcon = art(fam.tarIcon, 'cr-plan-oil-icon');

  // With a target: the cheapest MIX of whole Crypts (mixing levels often
  // beats repeating one: 14,500 = 1 × Level 35 + 2 × Level 10).
  const mix = need ? cheapestMix(plan.map((r) => ({ level: r.level, sigils: r.paid, oil: r.now.tar })), need) : null;
  const saved = mix ? best.oil - mix.oil : 0;
  const hero = mix
    ? `
    <div class="cr-plan-hero">
      ${art(fam.icon, 'cr-plan-hero-art')}
      <div class="cr-plan-hero-text">
        <span class="ui-stat-label">${esc(t('Cheapest way'))}</span>
        <span class="cr-plan-mix">${mix.counts.map((c) => `<span class="cr-plan-mix-part"><strong>${esc(`${c.n}×`)}</strong> ${esc(t('Level {n}', { n: c.level }))}</span>`).join('<span class="cr-plan-plus">+</span>')}</span>
        <span class="cr-plan-hero-line"><strong>${esc(tn(mix.crypts, '{n} Crypt', '{n} Crypts'))}</strong><span class="cr-plan-dot">·</span>${oilIcon}<strong title="${esc(num(mix.oil))}">${esc(formatCompact(mix.oil))}</strong> ${esc(tar)}</span>
        ${saved > 0
          ? `<span class="cr-plan-hero-sub">${esc(t('{oil} less Lava Oil than only Level {n}', { oil: num(saved), n: best.level }))}</span>`
          : `<span class="cr-plan-hero-sub">${esc(t('{n} Lava Oil per Sigil', { n: two(best.perSigil) }))}</span>`}
      </div>
    </div>`
    : `
    <div class="cr-plan-hero">
      ${art(fam.icon, 'cr-plan-hero-art')}
      <div class="cr-plan-hero-text">
        <span class="ui-stat-label">${esc(t('Best level'))}</span>
        <span class="cr-plan-hero-level">${esc(t('Level {n}', { n: best.level }))}</span>
        <span class="cr-plan-hero-line">${esc(t('Type the Sigils you still need to see the Crypts and Lava Oil.'))}</span>
        <span class="cr-plan-hero-sub">${esc(t('{n} Lava Oil per Sigil', { n: two(best.perSigil) }))}</span>
      </div>
    </div>`;
  const cards = plan.map((r) => {
    const isBest = r.level === best.level;
    const tags = [
      isBest ? `<span class="cr-tag is-gold" title="${esc(t('Most Sigils per Lava Oil'))}">★ ${esc(t('Best level'))}</span>` : '',
    ].join('');
    const hover = t('Level {n}: {oil} Lava Oil and {sigils} Olympian Sigils a Crypt', { n: r.level, oil: num(r.now.tar), sigils: num(r.paid) });
    const main = need
      ? `<span class="cr-plan-big">${esc(num(r.crypts))}</span>
         <span class="cr-plan-unit">${esc(tn(r.crypts, '{n} Crypt', '{n} Crypts').replace(/^[\d.,\s\u00a0]+/, ''))}</span>
         <span class="cr-plan-oil">${oilIcon}<span title="${esc(num(r.oil))}">${esc(formatCompact(r.oil))}</span></span>`
      : `<span class="cr-plan-big">${esc(two(r.perSigil))}</span>
         <span class="cr-plan-unit">${esc(t('Lava Oil per Sigil'))}</span>`;
    return `
      <li class="cr-plan-card${isBest ? ' is-best' : ''}" title="${esc(hover)}">
        <span class="cr-plan-level">${esc(t('Level {n}', { n: r.level }))}</span>
        ${main}
        ${barHtml({ points: r.perSigil, max: most, cls: 'cr-oil-bar' })}
        ${need ? `<span class="cr-plan-per">${esc(t('{n} Lava Oil per Sigil', { n: two(r.perSigil) }))}</span>` : ''}
        ${tags ? `<span class="cr-plan-tags">${tags}</span>` : ''}
      </li>`;
  }).join('');
  root.querySelector('[data-cr-plan]').innerHTML = `
    ${hero}
    <ul class="cr-plan-cards">${cards}</ul>
    <p class="cr-plan-small">${esc(t('Whole Crypts with the Bonus button, at the efficiency above ({eff}). The cards: one level only.', { eff: pct(eff) }))}</p>
    ${lockedOut.length
      ? `<p class="cr-plan-small cr-plan-locked">🔒 ${esc(t('Left out, your research does not open them yet: {levels}', { levels: lockedOut.map((r) => t('Level {n}', { n: r.level })).join(', ') }))}</p>`
      : ''}`;
}

/**
 * Under the Sigils box, where its number comes from: the reader's last
 * personal goal at their Guardsmen tier and, while a Trial of Tartaros runs,
 * the Sigils they have in it as last read. The box follows the game until the
 * reader types; "Reset to the scan" brings the game's number back.
 */
function paintNeedFrom(el, need) {
  const box = el.querySelector('[data-cr-need]');
  const from = el.querySelector('[data-cr-need-from]');
  const goal = cr.player?.tartaros ?? null;
  if (cr.needTyped === null && document.activeElement !== box && Number(box.value || 0) !== need) box.value = need || '';
  from.hidden = !goal;
  if (!goal) {
    from.innerHTML = '';
    return;
  }
  const parts = [esc(t('Last personal goal at G{level}: {goal}', { level: goal.guardsLevel, goal: num(goal.goal) }))];
  if (goal.live) {
    parts.push(esc(t('{points} so far', { points: num(goal.points) })));
    if (goal.readAt) parts.push(`<span title="${esc(formatDate(goal.readAt))}">${esc(t('read {when}', { when: formatRelativeTime(goal.readAt) }))}</span>`);
  }
  const fromGame = cr.needTyped === null || cr.needTyped === goal.need;
  const state = fromGame
    ? `<span class="cr-who-state">✓ ${esc(t('From the scan'))}</span>`
    : `<button type="button" class="btn btn-sm" data-cr-need-reset>↺ ${esc(t('Reset to the scan'))}</button>`;
  from.innerHTML = `<span class="cr-need-goal">${parts.join('<span class="cr-plan-dot">·</span>')}</span>${state}`;
}

function wire(root) {
  root.addEventListener('input', (e) => {
    if (e.target.matches('[data-cr-need]')) {
      cr.needTyped = Math.max(0, Math.floor(Number(e.target.value) || 0));
      if (!cr.player?.tartaros) save(NEED_KEY, cr.needTyped);
      paintTable(root);
      return;
    }
    const what = e.target.dataset?.crIn;
    if (!what) return;
    const i = Number(e.target.dataset.i);
    const v = Number(e.target.value);
    cr.values[what][i] = Number.isFinite(v) ? Math.max(-100, Math.min(100000, v)) : 0;
    if (!cr.scan) save(TYPED_KEY, JSON.stringify(cr.values));
    paintWho(root);
    paintKindCards(root);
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
    if (e.target.closest('[data-cr-need-reset]')) {
      cr.needTyped = null;
      paintTable(root);
      return;
    }
    if (e.target.closest('[data-cr-reset]') && cr.scan) {
      cr.values = structuredClone(cr.scan);
      paintWho(root);
      paintGrid(root);
      paintKindCards(root);
      paintTable(root);
    }
  });
  root.addEventListener('change', async (e) => {
    if (!e.target.matches('[data-cr-player]')) return;
    const picked = await api(`/tools/crypts?player=${encodeURIComponent(e.target.value)}`).catch(() => null);
    if (!picked?.player) return;
    apply(picked);
    paintAll(root);
    followTartaros(root);
  });
}

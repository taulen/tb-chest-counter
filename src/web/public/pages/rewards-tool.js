// Tools → Rewards: share a clan reward pot (Dragon Coins, clan fragments) over
// the players of one event run, in proportion to their score. A replica of
// totalcalculator.org/rewards.php, with the clan's own scores filled in instead
// of typed as name>score lines.
//
// Where the scores come from, per event:
//  - Olympus: the cumulative clan ranking on Events → Olympus, read from the
//    game, as it stood after the picked day (the latest, unless told otherwise).
//  - Dark Omens: Omen Essence donated in the run's window (resource tracking,
//    the same numbers as the Essence column on Events → Dark Omens), or the
//    Spoils of Dread damage ranking on Events → Dark Omens, read from the game.
// Runs pasted by hand before the game was read keep their pasted rankings.
//
// The pots fill themselves: what the clan won in the run — the Dragon Coins and
// clan fragment the game credits to the treasury at its end — is read from the
// Clan Capital ledger (/resources/clan-winnings). A number typed over it stays
// until another run is picked; a run the ledger doesn't reach is typed by hand.
//
// Anyone can be left out (an alt, a leader who takes no share); their part is
// spread over everyone else by score. Players the roster no longer lists start
// left out — a reward can only be sent to someone in the clan. Who is left out
// is remembered per clan in this browser. The arithmetic: lib/rewards-split.js.
//
// The inputs and the results render separately: typing a pot repaints only the
// results, so the box being typed in is never replaced.

import { api } from '../lib/api.js';
import { esc, memberLink, copyTextToClipboard, formatDate } from '../lib/ui.js';
import { getCurrentUser, youRowClass } from '../lib/state.js';
import { t, tn, tGame } from '../lib/i18n.js';
import { loadGameArt } from '../lib/game-art.js';
import { resourceIconOnly } from '../lib/resource-format.js';
import { formatCompact } from '../lib/ancient-planner.js';
import { distributeRewards, distributeMixedRewards, scoreAfterDay, parsePot } from '../lib/rewards-split.js';

const PAGE_SIZE = 25;
/** Runs offered in the picker, newest first. */
const MAX_RUNS = 12;
const PREFS_KEY = 'tbcc.rewards.prefs.v1';
const EXCLUDED_KEY = 'tbcc.rewards.excluded.v1';
const ESSENCE_SLUG = 'omen-essence';
const POTS = ['coins', 'fragments'];
/** The combined split's starting share by Essence (the members ranking leads; damage tops it up). */
const DEFAULT_MIX = 80;
/** How long after a run's end its win may still be on its way (the server's WINNINGS_AFTER_MS). */
const WIN_PENDING_MS = 4 * 3_600_000;

/**
 * What a split can be based on. `scores` bases read /event-scores/<api> (the
 * event's own ranking, read from the game); the
 * essence one reads Resources.
 */
const BASES = {
  olympus: {
    scores: 'olympus',
    label: () => t('{event} scores', { event: esc(tGame('Olympus')) }),
    column: () => t('Points'),
  },
  // Dark Omens' rankings from the game (data.game.measures): the members
  // ranking — the Omen Essence each put into the chalice, what the clan
  // usually splits by — and Spoils of Dread damage. A run pasted before the
  // game read it holds the damage ranking alone.
  members: {
    scores: 'dark-omens',
    measure: 'essence',
    label: () => t('Members ranking'),
    column: () => t('Essence'),
  },
  // Both, at a share of the pot each (the slider; distributeMixedRewards).
  mixed: {
    scores: 'dark-omens',
    mixed: ['essence', 'damage'],
    label: () => t('Members ranking + damage'),
    column: () => t('Essence'),
  },
  damage: {
    scores: 'dark-omens',
    measure: 'damage',
    label: () => t('{event} damage', { event: esc(tGame('Spoils of Dread')) }),
    column: () => t('Damage'),
  },
  essence: {
    scores: null,
    label: () => t('{resource} donated', { resource: esc(tGame('Omen Essence')) }),
    column: () => t('Essence'),
  },
};

const EVENTS = {
  olympus: { name: () => tGame('Olympus'), bases: ['olympus'] },
  'dark-omens': { name: () => tGame('Dark Omens'), bases: ['members', 'mixed', 'essence', 'damage'] },
};

/** Module state for the mounted tool — rebuilt on every page render. */
let rs = null;

// ─── Remembered per browser ───────────────────────────────────────

function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    return p && typeof p === 'object' ? p : {};
  } catch {
    return {};
  }
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ event: rs.event, basis: rs.basisByEvent, mix: rs.mix }));
  } catch { /* not remembered, still works */ }
}

function excludedKey() {
  return `${EXCLUDED_KEY}.${getCurrentUser()?.clanId ?? 0}`;
}

function loadExcluded() {
  try {
    const list = JSON.parse(localStorage.getItem(excludedKey()) || '[]');
    return new Set(Array.isArray(list) ? list.filter((k) => typeof k === 'string') : []);
  } catch {
    return new Set();
  }
}

function saveExcluded() {
  try {
    localStorage.setItem(excludedKey(), JSON.stringify([...rs.excluded]));
  } catch { /* not remembered, still works */ }
}

// ─── Mount ─────────────────────────────────────────────────────────

export async function renderRewardsTool(mount) {
  // The pot's Dragon Coins icon (never rejects; usually already in).
  await loadGameArt();
  const prefs = loadPrefs();
  const event = EVENTS[prefs.event] ? prefs.event : 'olympus';
  const basisByEvent = { olympus: 'olympus', 'dark-omens': 'members' };
  for (const [key, ev] of Object.entries(EVENTS)) {
    if (ev.bases.includes(prefs.basis?.[key])) basisByEvent[key] = prefs.basis[key];
  }
  rs = {
    event,
    basisByEvent,
    runs: [],
    runIdx: 0,
    /** Day the scores are read after; null = the latest. */
    day: null,
    /** What the picked run and basis yielded — see loadSource(). */
    source: null,
    loading: true,
    /** Member ids the roster still lists; null when that read failed. */
    activeIds: null,
    coins: 0,
    fragments: 0,
    /** What the clan won in the picked run, from the ledger — see loadWinnings(). */
    winnings: null,
    /** Pots holding the ledger's number, not one typed over it. */
    fromLedger: { coins: false, fragments: false },
    winningsToken: 0,
    /** Players left out by hand (persisted). */
    excluded: loadExcluded(),
    /** Players who left the clan, put back in by hand (this visit only). */
    includeLeft: new Set(),
    query: '',
    page: 1,
    copied: false,
    /** Bumped by every load, so a slow answer for an old pick is dropped. */
    token: 0,
    /** The combined split's share of the pot by Essence, in whole percent; damage gets the rest. */
    mix: Number.isInteger(prefs.mix) && prefs.mix >= 0 && prefs.mix <= 100 ? prefs.mix : DEFAULT_MIX,
  };

  mount.innerHTML = `
    <div class="rewards-tool">
      <div class="rewards-setup">
        <div class="ui-tile tool-tile rewards-source-card">
          <div class="ui-tile-head"><h2 class="ui-tile-title">${t('Scores')}</h2><span class="ui-sub">${t('The run whose ranking decides the split')}</span></div>
          <div class="tool-tile-body rewards-source-slot">${sourceHtml()}</div>
        </div>
        ${potsCardHtml()}
      </div>
      <div class="rewards-results" aria-live="polite"></div>
      ${howItWorksHtml()}
    </div>`;

  const root = mount.querySelector('.rewards-tool');
  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('input', onInput);
  root.addEventListener('focusout', onFocusOut);

  const members = api('/members').then(
    (res) => (Array.isArray(res) ? new Set(res.map((m) => m.id)) : null),
    (err) => {
      if (err?.name === 'UnauthenticatedError') throw err;
      return null;
    },
  );
  await loadEvent(root);
  rs.activeIds = await members;
  paintResults(root);
}

// ─── Loading ───────────────────────────────────────────────────────

const basisKey = () => rs.basisByEvent[rs.event];
const basis = () => BASES[basisKey()];
const run = () => rs.runs[rs.runIdx] ?? null;

/** The event's runs, then the picked run's scores. */
async function loadEvent(root) {
  const token = ++rs.token;
  rs.loading = true;
  rs.runs = [];
  rs.runIdx = 0;
  rs.source = null;
  rs.winnings = null;
  paintSource(root);
  paintPotsSource(root);
  paintResults(root);

  let runs = [];
  try {
    const res = await api(`/events/${encodeURIComponent(rs.event)}/occurrences`);
    runs = (Array.isArray(res?.occurrences) ? res.occurrences : []).slice(0, MAX_RUNS);
  } catch (err) {
    if (err?.name === 'UnauthenticatedError' || err?.name === 'AbortError') throw err;
  }
  // No calendar (a feed outage): the scored runs still know their dates.
  if (!runs.length) runs = await scoredRunsFallback();
  if (token !== rs.token) return;
  rs.runs = runs;
  loadWinnings(root).catch(ignoreAbort);
  await loadSource(root, token);
}

/** What the clan won in the picked run, from the Clan Capital ledger; fills the pots. */
async function loadWinnings(root) {
  const token = ++rs.winningsToken;
  const r = run();
  rs.winnings = null;
  paintPotsSource(root);
  let w = { kind: 'none' };
  if (r?.resetAt) {
    try {
      const res = await api(`/resources/clan-winnings?at=${encodeURIComponent(r.resetAt)}`);
      w = res?.winnings
        ? { kind: 'found', ...res.winnings }
        : { kind: 'missing', resetAt: r.resetAt, ledgerSince: res?.ledgerSince ?? null };
    } catch (err) {
      if (err?.name === 'UnauthenticatedError' || err?.name === 'AbortError') throw err;
      w = { kind: 'error' };
    }
  }
  if (token !== rs.winningsToken) return;
  rs.winnings = w;
  applyLedgerPots(root);
}

/** The pots as the ledger has them; a pot it can't say (several fragment kinds) is null. */
function ledgerPots() {
  const w = rs.winnings;
  if (w?.kind !== 'found') return null;
  return { coins: w.coins, fragments: w.fragments.length <= 1 ? (w.fragments[0]?.amount ?? 0) : null };
}

/** Fill the pots from the ledger; a pot still holding another run's ledger number is cleared. */
function applyLedgerPots(root) {
  const pots = ledgerPots();
  for (const key of POTS) {
    if (pots?.[key] != null) setPot(root, key, pots[key], true);
    else if (rs.fromLedger[key]) setPot(root, key, 0, false);
  }
  paintPotsSource(root);
  paintResults(root);
}

function setPot(root, key, value, fromLedger) {
  rs[key] = value;
  rs.fromLedger[key] = fromLedger;
  const input = root.querySelector(`[data-pot="${key}"]`);
  if (input) input.value = value > 0 ? value.toLocaleString() : '';
}

async function scoredRunsFallback() {
  const scoresApi = EVENTS[rs.event].bases.map((b) => BASES[b].scores).find(Boolean);
  if (!scoresApi) return [];
  try {
    const res = await api(`/event-scores/${scoresApi}`);
    return (res?.dates || []).slice(0, MAX_RUNS).map((d) => ({ label: d, scoresDate: d, from: null, to: null, isCurrent: false, estimated: false }));
  } catch (err) {
    if (err?.name === 'UnauthenticatedError' || err?.name === 'AbortError') throw err;
    return [];
  }
}

/** The picked run's scores for the picked basis. */
async function loadSource(root, token = ++rs.token) {
  rs.loading = true;
  rs.source = null;
  rs.page = 1;
  paintSource(root);
  paintResults(root);

  const r = run();
  let source;
  if (!r) source = { kind: 'no-runs' };
  else if (basis().scores) source = await loadScores(basis().scores, r, basis().measure ?? null, basis().mixed ?? null);
  else source = await loadEssence(r);
  if (token !== rs.token) return;
  rs.source = source;
  rs.loading = false;
  paintSource(root);
  paintResults(root);
}

async function loadScores(scoresApi, r, measure = null, mixed = null) {
  if (!r.scoresDate) return { kind: 'error' };
  try {
    const res = await api(`/event-scores/${scoresApi}?date=${encodeURIComponent(r.scoresDate)}`);
    if (res?.error) return { kind: 'error' };
    // A run read from the game carries its days and each player's points after
    // each day itself; a run pasted before that has its pasted days.
    const fromGame = Array.isArray(res.game?.days) && res.game.days.length > 0;
    const days = fromGame ? [...res.game.days] : (res.summons || []).map((s) => s.summon).sort((a, b) => a - b);
    if (!days.length) return { kind: 'no-scores' };
    // Several rankings at once (Dark Omens' Essence + damage): each player's
    // points after each day in every one; only a run from the game has them.
    if (mixed) {
      const have = (res.game?.measures || []).map((m) => m.key);
      if (!mixed.every((k) => have.includes(k))) return { kind: 'no-scores' };
      const players = (res.players || []).map((p) => ({
        key: p.memberId ? `m:${p.memberId}` : `n:${String(p.rawName || p.name).trim().toLowerCase()}`,
        memberId: p.memberId ?? null,
        name: p.name,
        cumulative: p.cumulative || {},
        cumulatives: Object.fromEntries(mixed.map((k) => [k, p.measures?.[k]?.cumulative || {}])),
      }));
      return { kind: 'scores', days, players, fromGame, mixed };
    }
    // One of the run's rankings (Dark Omens): from the game, that ranking; a
    // pasted run held the damage ranking only, so nothing else is in it.
    const hasMeasure = !!measure && (res.game?.measures || []).some((m) => m.key === measure);
    if (measure && !hasMeasure && (fromGame || measure !== 'damage')) return { kind: 'no-scores' };
    const players = (res.players || []).map((p) => ({
      key: p.memberId ? `m:${p.memberId}` : `n:${String(p.rawName || p.name).trim().toLowerCase()}`,
      memberId: p.memberId ?? null,
      name: p.name,
      cumulative: (hasMeasure ? p.measures?.[measure]?.cumulative : p.cumulative) || {},
    }));
    return { kind: 'scores', days, players, fromGame };
  } catch (err) {
    if (err?.name === 'UnauthenticatedError' || err?.name === 'AbortError') throw err;
    return { kind: 'error' };
  }
}

/** Omen Essence donated in the run's window — the Events → Dark Omens Essence column's numbers. */
async function loadEssence(r) {
  if (!r.from || !r.to) return { kind: 'no-window' };
  try {
    const qs = new URLSearchParams({ from: r.from.slice(0, 10), to: r.to.slice(0, 10) });
    const [typesRes, summaryRes] = await Promise.all([api('/resources/types'), api(`/resources/summary?${qs}`)]);
    const types = Array.isArray(typesRes) ? typesRes : (typesRes?.types ?? []);
    const essence = types.find((type) => type.slug === ESSENCE_SLUG);
    if (!essence) return { kind: 'no-essence', from: qs.get('from'), to: qs.get('to') };
    const byMember = new Map();
    for (const row of Array.isArray(summaryRes?.rows) ? summaryRes.rows : []) {
      if (row.resourceTypeId !== essence.id || !(row.sentAmount > 0)) continue;
      const p = byMember.get(row.memberId) ?? { key: `m:${row.memberId}`, memberId: row.memberId, name: row.memberName, score: 0 };
      p.score += row.sentAmount;
      byMember.set(row.memberId, p);
    }
    if (!byMember.size) return { kind: 'no-essence', from: qs.get('from'), to: qs.get('to') };
    return { kind: 'essence', players: [...byMember.values()], from: qs.get('from'), to: qs.get('to') };
  } catch (err) {
    if (err?.name === 'UnauthenticatedError' || err?.name === 'AbortError') throw err;
    return { kind: 'error' };
  }
}

// ─── Scores card ───────────────────────────────────────────────────

function paintSource(root) {
  const slot = root.querySelector('.rewards-source-slot');
  if (slot) slot.innerHTML = sourceHtml();
}

function chipsHtml(items, attr, active, label) {
  return `
    <div class="pb-chips rewards-chips" role="group" aria-label="${esc(label)}">
      ${items.map(([key, text]) => `<button type="button" class="pb-chip${key === active ? ' active' : ''}" ${attr}="${esc(key)}" aria-pressed="${key === active}">${text}</button>`).join('')}
    </div>`;
}

function runOptionLabel(r) {
  return [r.label, r.isCurrent ? t('· live') : '', r.estimated ? t('· est.') : ''].filter(Boolean).join(' ');
}

function sourceHtml() {
  const ev = EVENTS[rs.event];
  const eventChips = chipsHtml(Object.entries(EVENTS).map(([key, e]) => [key, esc(e.name())]), 'data-rw-event', rs.event, t('Event'));
  const basisChips = ev.bases.length > 1
    ? `<div class="rewards-field"><span class="rewards-field-label">${t('Split by')}</span>${chipsHtml(ev.bases.map((b) => [b, BASES[b].label()]), 'data-rw-basis', basisKey(), t('Split by'))}</div>`
    : '';
  const runSelect = rs.runs.length
    ? `<select id="rw-run" class="input tool-select" data-rw="run">${rs.runs.map((r, i) => `<option value="${i}" ${i === rs.runIdx ? 'selected' : ''}>${esc(runOptionLabel(r))}</option>`).join('')}</select>`
    : `<span class="tool-muted">${rs.loading ? t('Loading…') : t('No runs to pick from')}</span>`;
  const src = rs.source;
  const daySelect = src?.kind === 'scores'
    ? `<div class="tool-inline-field rewards-inline">
        <label for="rw-day">${t('Scores after')}</label>
        <select id="rw-day" class="input tool-select" data-rw="day">${src.days.map((d) => `<option value="${d}" ${d === pickedDay() ? 'selected' : ''}>${esc(t('Day {day}', { day: d }))}</option>`).join('')}</select>
      </div>`
    : '';
  // The combined split's share of the pot by each ranking.
  const mixSlider = basis().mixed
    ? `<div class="tool-slider-row rewards-mix">
        <div class="tool-slider-head">
          <label class="tool-slider-label" for="rw-mix">${t('Share of the pot by Essence')}</label>
          <span class="tool-slider-readout rewards-mix-readout">${mixReadout()}</span>
        </div>
        <div class="tool-slider-controls">
          <input type="range" class="tool-slider" id="rw-mix" min="0" max="100" step="5" value="${rs.mix}" data-rw="mix">
        </div>
      </div>`
    : '';
  return `
    ${eventChips}
    ${basisChips}
    ${mixSlider}
    <div class="tool-inline-field rewards-inline">
      <label for="rw-run">${t('Run')}</label>
      ${runSelect}
    </div>
    ${daySelect}
    <p class="muted-copy rewards-status" role="status">${statusHtml()}</p>`;
}

function mixReadout() {
  return t('<strong>{essence}%</strong> by Essence · {damage}% by damage', { essence: rs.mix, damage: 100 - rs.mix });
}

/** The day the scores are read after: the picked one, else the latest. */
function pickedDay() {
  const days = rs.source?.days || [];
  return days.includes(rs.day) ? rs.day : days[days.length - 1] ?? null;
}

function statusHtml() {
  const src = rs.source;
  if (rs.loading || !src) return t('Loading…');
  switch (src.kind) {
    case 'scores': {
      const day = pickedDay();
      const last = src.days[src.days.length - 1];
      if (src.fromGame) {
        return day === last
          ? tn(src.players.length, '{n} player in the ranking read from the game, through day {day}.', '{n} players in the ranking read from the game, through day {day}.', { day })
          : tn(src.players.length, '{n} player · scores as they stood after day {day}, read from the game.', '{n} players · scores as they stood after day {day}, read from the game.', { day });
      }
      return day === last
        ? tn(src.players.length, '{n} player in the ranking pasted after day {day}.', '{n} players in the ranking pasted after day {day}.', { day })
        : tn(src.players.length, '{n} player · scores as they stood after day {day} (day {last} is pasted too).', '{n} players · scores as they stood after day {day} (day {last} is pasted too).', { day, last });
    }
    case 'essence':
      return tn(src.players.length, '{n} member donated {resource} between {from} and {to}.', '{n} members donated {resource} between {from} and {to}.', {
        resource: esc(tGame('Omen Essence')), from: esc(src.from), to: esc(src.to),
      });
    case 'no-scores':
      return t('No scores for this run yet — they are read from the game while the event runs.');
    case 'no-essence':
      return t('Nobody donated {resource} between {from} and {to}.', { resource: esc(tGame('Omen Essence')), from: esc(src.from), to: esc(src.to) });
    case 'no-window':
      return t('The event calendar is unavailable, so this run\'s dates aren\'t known.');
    case 'no-runs':
      return t('No runs to pick from — the event calendar is unavailable and the game has no scores for this event yet.');
    default:
      return t('Could not load the scores.');
  }
}

// ─── Pots card ─────────────────────────────────────────────────────

function potsCardHtml() {
  const field = (key, label) => `
    <label class="rewards-pot">
      <span class="rewards-pot-label">${label}</span>
      <input type="text" inputmode="numeric" autocomplete="off" class="input rewards-pot-input" data-pot="${key}" placeholder="0" value="">
    </label>`;
  return `
    <div class="ui-tile tool-tile rewards-pots-card">
      <div class="ui-tile-head"><h2 class="ui-tile-title">${t('Rewards to share')}</h2><span class="ui-sub">${t('The clan\'s totals')}</span></div>
      <div class="tool-tile-body">
        <div class="rewards-pots">
          ${field('coins', `${resourceIconOnly('Dragon Coins')}${esc(tGame('Dragon Coins'))}`)}
          ${field('fragments', t('Clan fragments'))}
        </div>
        <p class="muted-copy rewards-status rewards-pots-source" role="status" hidden></p>
        <p class="tool-slider-hint">${t('Whole numbers; 7.5m and 250k work too.')}</p>
      </div>
    </div>`;
}

function paintPotsSource(root) {
  const slot = root.querySelector('.rewards-pots-source');
  if (!slot) return;
  const html = potsSourceHtml();
  slot.innerHTML = html;
  slot.hidden = !html;
}

/** Where the pots' numbers come from: the ledger, or why it has none for this run. */
function potsSourceHtml() {
  const w = rs.winnings;
  if (!w || w.kind === 'none') return '';
  if (w.kind === 'error') return t('The Clan Capital ledger could not be read.');
  if (w.kind === 'missing') {
    const endMs = Date.parse(w.resetAt);
    if (Date.now() < endMs + WIN_PENDING_MS) return t('What the clan wins is credited when the run ends and fills in after the next scan.');
    if (w.ledgerSince && endMs < Date.parse(w.ledgerSince)) {
      return t('This run ended before the Clan Capital ledger the scans keep begins ({date}).', { date: esc(formatDate(w.ledgerSince).slice(0, 10)) });
    }
    return t('Nothing the clan won in this run is in the Clan Capital ledger.');
  }
  const when = esc(formatDate(w.creditedAt).slice(0, 16));
  const items = [
    w.coins > 0 ? `${fmtInt(w.coins)} ${esc(tGame('Dragon Coins'))}` : '',
    ...w.fragments.map((f) => `${fmtInt(f.amount)} ${esc(tGame(f.name))}`),
  ].filter(Boolean);
  if (!items.length) return t('What the clan won, credited {when}, holds no {coins} or clan fragments.', { when, coins: esc(tGame('Dragon Coins')) });
  const pots = ledgerPots();
  const edited = POTS.some((key) => pots[key] != null && rs[key] !== pots[key]);
  const reset = edited ? ` <button type="button" class="btn btn-tight" data-rw-action="ledger-pots">${t('Use the ledger\'s totals')}</button>` : '';
  return `${t('From the Clan Capital ledger: {items}, credited {when}.', { items: items.join(' · '), when })}${reset}`;
}

// ─── Results ───────────────────────────────────────────────────────

/** The players with their score for the current pick, ranked; null while there are none. */
function rankedPlayers() {
  const src = rs.source;
  if (!src || (src.kind !== 'scores' && src.kind !== 'essence')) return null;
  const day = pickedDay();
  const players = src.players.map((p) => {
    const scores = src.mixed ? Object.fromEntries(src.mixed.map((k) => [k, scoreAfterDay(p.cumulatives[k], day)])) : null;
    return {
      ...p,
      // The combined split ranks by its first ranking (Essence) until the split orders it by share.
      score: scores ? scores[src.mixed[0]] : src.kind === 'scores' ? scoreAfterDay(p.cumulative, day) : p.score,
      ...(scores ? { scores } : {}),
      left: !!(p.memberId && rs.activeIds && !rs.activeIds.has(p.memberId)),
      unmatched: !p.memberId,
    };
  });
  players.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return players.map((p, i) => ({
    ...p,
    rank: i + 1,
    included: p.left ? rs.includeLeft.has(p.key) : !rs.excluded.has(p.key),
  }));
}

function currentSplit() {
  const players = rankedPlayers();
  if (!players) return null;
  const pots = { coins: rs.coins, fragments: rs.fragments };
  const mixed = rs.source?.mixed;
  if (!mixed) return distributeRewards(players, pots);
  // Essence at rs.mix percent of the pot, damage the rest; ranked by the combined share.
  const split = distributeMixedRewards(players, pots, [{ key: mixed[0], percent: rs.mix }, { key: mixed[1], percent: 100 - rs.mix }]);
  const rows = [...split.rows].sort((a, b) => b.share - a.share || b.score - a.score || a.name.localeCompare(b.name))
    .map((p, i) => ({ ...p, rank: i + 1 }));
  return { ...split, rows, scoreTotal: split.scoreTotals[mixed[0]] };
}

const fmtInt = (n) => Math.round(n).toLocaleString();
const fmtShare = (s) => `${(s * 100).toFixed(s >= 0.1 ? 1 : 2)}%`;

/**
 * The results card is built once per loaded run and then only its parts are
 * repainted, so the search box (inside it) keeps focus while typing.
 */
function paintResults(root) {
  const slot = root.querySelector('.rewards-results');
  if (!slot) return;
  const split = currentSplit();
  if (!split) {
    slot.innerHTML = '';
    return;
  }
  if (!slot.querySelector('.rewards-results-card')) slot.innerHTML = resultsShellHtml();
  const head = resultsHeadHtml(split);
  slot.querySelector('.rewards-results-hint').innerHTML = head.hint;
  slot.querySelector('.rewards-actions').innerHTML = head.actions;
  slot.querySelector('.rewards-summary-line').innerHTML = head.summary;
  slot.querySelector('.rewards-note-slot').innerHTML = head.note;
  slot.querySelector('.rewards-table-slot').innerHTML = tableAreaHtml(split);
}

function matchesQuery(p) {
  const q = rs.query.trim().toLowerCase();
  return !q || p.name.toLowerCase().includes(q);
}

function resultsShellHtml() {
  return `
    <div class="ui-tile tool-tile rewards-results-card">
      <div class="ui-tile-head rewards-results-header">
        <div class="events-title">
          <h2 class="ui-tile-title">${t('Distribution')}</h2>
          <span class="ui-sub rewards-results-hint"></span>
        </div>
        <div class="rewards-actions"></div>
      </div>
      <div class="tool-tile-body rewards-summary">
        <p class="tool-total-line rewards-summary-line"></p>
        <div class="rewards-note-slot"></div>
        <input type="search" class="input rewards-search" placeholder="${t('Find a player…')}" aria-label="${t('Find a player')}" data-rw="search" value="${esc(rs.query)}">
      </div>
      <div class="tool-tile-table rewards-table-slot"></div>
    </div>`;
}

function resultsHeadHtml(split) {
  const { rows, recipients, scoreTotal } = split;
  const leftOut = rows.filter((r) => !r.included).length;
  const anyPot = rs.coins > 0 || rs.fragments > 0;
  const handExcluded = rows.some((r) => !r.left && !r.included);
  const r = run();
  return {
    hint: [esc(EVENTS[rs.event].name()), r ? esc(r.label) : '', basis().label()].filter(Boolean).join(' · '),
    actions: `
      ${handExcluded ? `<button type="button" class="btn btn-sm" data-rw-action="include-all">${t('Include all members')}</button>` : ''}
      <button type="button" class="btn btn-sm btn-primary" data-rw-action="copy" ${anyPot && recipients ? '' : 'disabled'}>${rs.copied ? `✓ ${t('Copied')}` : t('Copy list')}</button>`,
    summary: [
      tn(recipients, '<strong>{n}</strong> player shares', '<strong>{n}</strong> players share'),
      leftOut ? tn(leftOut, '<strong>{n}</strong> left out', '<strong>{n}</strong> left out') : '',
      ...(split.scoreTotals
        ? Object.entries(split.scoreTotals).map(([k, total]) => t('{column} total <strong>{total}</strong>', { column: scoreColumn(k), total: formatCompact(total) }))
        : [t('{column} total <strong>{total}</strong>', { column: basis().column(), total: formatCompact(scoreTotal) })]),
    ].filter(Boolean).join(' · '),
    note: [
      anyPot ? '' : `<p class="muted-copy rewards-note">${t('Enter the clan\'s totals above to see what each player gets.')}</p>`,
      // A ranking nobody has points in hands its part to the other (distributeMixedRewards).
      split.parts && split.parts.length === 1 && rs.mix > 0 && rs.mix < 100
        ? `<p class="muted-copy rewards-note">${t('Only {column} has points so far, so the whole pot goes by it.', { column: scoreColumn(split.parts[0].key) })}</p>`
        : '',
    ].join(''),
  };
}

function tableAreaHtml(split) {
  const shown = split.rows.filter(matchesQuery);
  if (!shown.length) {
    return `<p class="muted-copy rewards-empty">${t('No player matches “{query}”.', { query: esc(rs.query.trim()) })}</p>`;
  }
  const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  rs.page = Math.min(Math.max(1, rs.page), pages);
  const pageRows = shown.slice((rs.page - 1) * PAGE_SIZE, rs.page * PAGE_SIZE);
  const pagination = shown.length > PAGE_SIZE
    ? `<div class="pagination">
        <button type="button" class="btn btn-tight" data-rw-page="prev" ${rs.page <= 1 ? 'disabled' : ''}>${t('← Prev')}</button>
        <span class="pagination-info">${t('Page {page} of {pages} · {players}', { page: rs.page, pages, players: tn(shown.length, '{n} player', '{n} players') })}</span>
        <button type="button" class="btn btn-tight" data-rw-page="next" ${rs.page >= pages ? 'disabled' : ''}>${t('Next →')}</button>
      </div>`
    : '';
  return `${tableHtml(pageRows)}${pagination}`;
}

/** A ranking's column name in the combined split. */
function scoreColumn(key) {
  return key === 'damage' ? t('Damage') : t('Essence');
}

function tableHtml(rows) {
  const column = basis().column();
  // The combined split shows both rankings' scores.
  const mixed = rs.source?.mixed ?? null;
  const scoreCols = mixed ? mixed.map((k) => ({ label: scoreColumn(k), of: (p) => p.scores?.[k] ?? 0 })) : [{ label: column, of: (p) => p.score }];
  const coinsLabel = esc(tGame('Dragon Coins'));
  const fragLabel = t('Clan fragments');
  const body = rows.map((p) => {
    const nameHtml = p.memberId ? memberLink(p.memberId, p.name) : `<span class="tinman-raw">${esc(p.name)}</span>`;
    const tag = p.left
      ? ` <span class="tinman-tag" title="${t('No longer on the clan roster — a reward can\'t reach them. Tick to include anyway.')}">${t('left the clan')}</span>`
      : p.unmatched
        ? ` <span class="tinman-tag" title="${t('Not matched to a clan member yet')}">${t('not matched')}</span>`
        : '';
    const amount = (v, pot) => (!p.included ? '<span class="events-zero">—</span>' : pot > 0 ? fmtInt(v) : '<span class="events-zero">·</span>');
    const share = p.included ? fmtShare(p.share) : '—';
    const sub = [`#${p.rank}`, p.included && rs.fragments > 0 ? tn(p.fragments, '{n} fragment', '{n} fragments') : '', share]
      .filter(Boolean).join(' · ');
    const label = p.included ? t('Leave out {name}', { name: esc(p.name) }) : t('Include {name}', { name: esc(p.name) });
    return `
      <tr class="${p.included ? '' : 'is-excluded'}${youRowClass({ memberId: p.memberId })}">
        <td data-role="lead" class="rewards-take"><input type="checkbox" class="rewards-check" data-rw-take="${esc(p.key)}" ${p.included ? 'checked' : ''} aria-label="${label}" title="${label}"></td>
        <td data-role="hidden">${p.rank}</td>
        <td data-role="primary"><span class="mrow-name">${nameHtml}${tag}</span><span class="mrow-sub">${sub}</span></td>
        ${scoreCols.map((c) => `<td class="num" data-label="${esc(c.label)}" title="${fmtInt(c.of(p))}">${formatCompact(c.of(p))}</td>`).join('')}
        <td class="num" data-label="${t('Share')}">${share}</td>
        <td class="num rewards-amount" data-role="metric" data-label="${coinsLabel}">${amount(p.coins, rs.coins)}</td>
        <td class="num rewards-amount" data-label="${esc(fragLabel)}">${amount(p.fragments, rs.fragments)}</td>
      </tr>`;
  }).join('');
  return `
    <table class="table-responsive ui-table rewards-table">
      <colgroup><col class="col-take"><col class="col-rank"><col class="col-member">${scoreCols.map(() => '<col class="col-score">').join('')}<col class="col-share"><col class="col-amount"><col class="col-amount"></colgroup>
      <thead><tr>
        <th><span class="visually-hidden">${t('Included')}</span></th>
        <th>${t('Rank')}</th>
        <th>${t('Player')}</th>
        ${scoreCols.map((c) => `<th class="num">${esc(c.label)}</th>`).join('')}
        <th class="num">${t('Share')}</th>
        <th class="num">${coinsLabel}</th>
        <th class="num">${esc(fragLabel)}</th>
      </tr></thead>
      <tbody>${body}</tbody>
    </table>`;
}

/** Tab-separated, header first: pastes into a sheet as columns and reads fine in chat. */
function copyText(split) {
  const cols = [rs.coins > 0, rs.fragments > 0];
  const header = [t('Player'), ...(cols[0] ? [tGame('Dragon Coins')] : []), ...(cols[1] ? [t('Clan fragments')] : [])];
  const lines = split.rows
    .filter((p) => p.included && (p.coins > 0 || p.fragments > 0))
    .map((p) => [p.name, ...(cols[0] ? [p.coins] : []), ...(cols[1] ? [p.fragments] : [])].join('\t'));
  return [header.join('\t'), ...lines].join('\n');
}

// ─── Events ────────────────────────────────────────────────────────

function onClick(e) {
  const root = e.currentTarget;
  const eventChip = e.target.closest('[data-rw-event]');
  if (eventChip) {
    if (eventChip.dataset.rwEvent === rs.event) return;
    rs.event = eventChip.dataset.rwEvent;
    rs.day = null;
    savePrefs();
    loadEvent(root).catch(ignoreAbort);
    return;
  }
  const basisChip = e.target.closest('[data-rw-basis]');
  if (basisChip) {
    if (basisChip.dataset.rwBasis === basisKey()) return;
    rs.basisByEvent[rs.event] = basisChip.dataset.rwBasis;
    rs.day = null;
    savePrefs();
    loadSource(root).catch(ignoreAbort);
    return;
  }
  const pager = e.target.closest('[data-rw-page]');
  if (pager) {
    rs.page += pager.dataset.rwPage === 'next' ? 1 : -1;
    paintResults(root);
    return;
  }
  const action = e.target.closest('[data-rw-action]')?.dataset.rwAction;
  if (action === 'ledger-pots') {
    applyLedgerPots(root);
  } else if (action === 'include-all') {
    const split = currentSplit();
    for (const p of split?.rows ?? []) rs.excluded.delete(p.key);
    saveExcluded();
    paintResults(root);
  } else if (action === 'copy') {
    const split = currentSplit();
    if (!split) return;
    copyTextToClipboard(copyText(split)).then(() => {
      rs.copied = true;
      paintResults(root);
      clearTimeout(rs.copiedTimer);
      rs.copiedTimer = setTimeout(() => {
        rs.copied = false;
        if (root.isConnected) paintResults(root);
      }, 1800);
    });
  }
}

function onChange(e) {
  const root = e.currentTarget;
  const el = e.target;
  if (el.dataset.rwTake) {
    const key = el.dataset.rwTake;
    const p = rankedPlayers()?.find((x) => x.key === key);
    if (!p) return;
    if (p.left) {
      if (el.checked) rs.includeLeft.add(key); else rs.includeLeft.delete(key);
    } else {
      if (el.checked) rs.excluded.delete(key); else rs.excluded.add(key);
      saveExcluded();
    }
    paintResults(root);
    root.querySelector(`[data-rw-take="${CSS.escape(key)}"]`)?.focus();
    return;
  }
  if (el.dataset.rw === 'run') {
    rs.runIdx = Number(el.value) || 0;
    rs.day = null;
    loadWinnings(root).catch(ignoreAbort);
    loadSource(root).catch(ignoreAbort);
  } else if (el.dataset.rw === 'day') {
    rs.day = Number(el.value);
    rs.page = 1;
    paintSource(root);
    paintResults(root);
  }
}

function onInput(e) {
  const root = e.currentTarget;
  const el = e.target;
  if (el.dataset.pot) {
    rs[el.dataset.pot] = parsePot(el.value);
    rs.fromLedger[el.dataset.pot] = false;
    paintPotsSource(root);
    paintResults(root);
  } else if (el.dataset.rw === 'mix') {
    // Only the readout and the results repaint, so the slider keeps its drag.
    rs.mix = Math.min(100, Math.max(0, Math.round(Number(el.value) || 0)));
    const readout = root.querySelector('.rewards-mix-readout');
    if (readout) readout.innerHTML = mixReadout();
    savePrefs();
    paintResults(root);
  } else if (el.dataset.rw === 'search') {
    rs.query = el.value;
    rs.page = 1;
    paintResults(root);
  }
}

/** A pot box shows the number it was read as once you leave it. */
function onFocusOut(e) {
  const el = e.target;
  if (!el.dataset?.pot) return;
  const v = rs[el.dataset.pot];
  el.value = v > 0 ? v.toLocaleString() : '';
}

function ignoreAbort(err) {
  if (err?.name === 'UnauthenticatedError' || err?.name === 'AbortError') return;
  throw err;
}

// ─── How it works ──────────────────────────────────────────────────

function howItWorksHtml() {
  return `
    <details class="ui-fold" data-section-key="tools-rewards-howto">
      <summary class="ui-fold-head"><h2 class="ui-tile-title">${t('How this works')}</h2></summary>
      <div class="ui-fold-body tool-howto">
        <ul>
          <li>${t('<strong>The pots.</strong> What the clan won in the run — the {coins} and clan fragments the game puts in the treasury when it ends — fill in from the Clan Capital ledger. Type over them to share a different amount.', { coins: esc(tGame('Dragon Coins')) })}</li>
          <li>${t('<strong>The split.</strong> Each player gets the pot × their score ÷ everyone\'s total, rounded down. The units left over go one each to the largest remainders, so the parts always add up to the pot.')}</li>
          <li>${t('<strong>Leaving someone out.</strong> Untick them: they get nothing, and their part is spread over everyone else by score. Who you leave out is remembered in this browser.')}</li>
          <li>${t('<strong>Left the clan.</strong> Players the roster no longer lists start unticked — a reward can only be sent to a member.')}</li>
          <li>${t('<strong>{olympus}.</strong> The clan ranking on Events → {olympus}, read from the game, as it stood after the day you pick. The ranking keeps growing through the run, so the last day is the whole run.', { olympus: esc(tGame('Olympus')) })}</li>
          <li>${t('<strong>{omens}.</strong> The members ranking on Events → {omens} — the {essence} each member put into the chalice, read from the game — or the {spoils} damage ranking, or both at a share of the pot each: the pot is cut by the slider, and each part is shared by its own ranking. Or the {essence} the scans saw donated.', { omens: esc(tGame('Dark Omens')), essence: esc(tGame('Omen Essence')), spoils: esc(tGame('Spoils of Dread')) })}</li>
        </ul>
        <p class="muted-copy">${t('Splits like {link}. Where a leftover fragment could go either way, it may land on a different player.', { link: `<a href="https://totalcalculator.org/rewards.php" target="_blank" rel="noopener">${t('totalcalculator.org\'s rewards page')}</a>` })}</p>
      </div>
    </details>`;
}

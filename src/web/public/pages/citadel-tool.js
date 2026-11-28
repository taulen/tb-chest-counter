// Tools → Citadel: build an army, see the fight played out for both coin flips.
//
// The rules and data live in lib/citadel-sim.js (measured from real battle
// reports; docs/citadel-simulator.md). This file is the army editor, the
// results, and the saved armies — kept per ACCOUNT on the server
// (/api/tools/citadel-presets), so they follow the player between devices.
//
// What the player fills in, and what is worked out:
//  - Strength bonus for every troop (from its card) — it drives every number.
//  - Health bonus ONLY for troops that get hit: the simulator treats a missing
//    health as untouchable and asks for it when that troop still takes a hit
//    (game01master's setup: the first striker, and the Phoenix the Bear hits).
//  - Counts are AUTOMATIC on Elven 25 and 30 (game01master's sizing, from the
//    bonuses) unless switched to Manual; elsewhere there is no sizing rule, so
//    they are typed in or come from a recommended setup.
// Bonuses change with every captain, artifact or research swap, so nothing
// ships with any; the page says when they were typed or saved. "Fill in from
// a battle report" takes them from a shared report (lib/report-picker.js:
// your own player first, or anyone's in the clan; lib/report-bonuses.js) —
// only when asked, and the page says which battle and whose army.

import { loadGameArt, troopIconHtml } from '../lib/game-art.js';
import { api, apiPut, apiDelete } from '../lib/api.js';
import { esc, notify, confirmDialog, promptDialog, choiceDialog, contentModal, copyTextToClipboard, formatRelativeTime } from '../lib/ui.js';
import { t, tn, tGame } from '../lib/i18n.js';
import { formatCompact } from '../lib/ancient-planner.js';
import {
  TROOPS,
  TROOP_GROUPS,
  DEFENDERS,
  CITADELS,
  troopById,
  citadelById,
  simulateBoth,
  citadelSearch,
  gmRoles,
  gmCounts,
  gmCountsInOrder,
  gmOrder,
  GM_CITADELS,
  bonusFamily,
  marchList,
  troopTier,
  troopUnlocked,
  troopInWindow,
  PROTECTED_GROUPS,
} from '../lib/citadel-sim.js';
import { openTroopPicker, closeTroopPicker } from '../lib/troop-picker.js';
import { searchArmy, cancelArmySearch } from '../lib/army-search.js';
import { progressHtml, paintProgress } from '../lib/search-progress.js';
import { loadArmyStarts, startsFrom, citadelExemplars } from '../lib/army-starts.js';
import { loadPlayerEconomy, lossCosts, lossCostsHtml, pricesNoteHtml, templeFactor } from '../lib/loss-costs.js';
import { suggestRows, keepSized, levelsSet, levelsLabel, setupStarts } from '../lib/troop-suggest.js';
import { withGapsFilled } from '../lib/report-bonuses.js';
import { pickBattleReport, reportChoiceLabel } from '../lib/report-picker.js';
import { NO_LEVELS, levelsHtml, applyLevelChange, saveLevelChange, loadGameLevels, withGameLevels, levelTag, levelKindLabel } from '../lib/troop-levels.js';

/** The count search runs this long after the last keystroke. */
const SEARCH_DELAY_MS = 350;

const DRAFT_KEY = 'tbcc.citadel.draft.v1';
/** Bonuses older than this get an amber "check them" nudge. */
const STALE_MS = 6 * 3600 * 1000;

const troopName = (id) => tGame(troopById(id)?.name ?? id);
// The game's own icon for the troop (lib/game-art.js), never a bundled picture.
const icon = (troopId, size, cls) => troopIconHtml(troopId, troopName(troopId), { size, cls });

const GROUP_LABELS = {
  guardsmen: t('Guardsmen'),
  specialists: t('Specialists'),
  monsters: t('Monsters'),
  mercenaries: t('Mercenaries'),
  siege: t('Siege engines'),
};
const ROLE_LABELS = {
  first: [t('1st'), t('First striker: kills the strongest stack and takes the opening hits')],
  second: [t('2nd'), t('Second striker')],
  third: [t('3rd'), t('Third striker')],
  cleanup: [t('Clean'), t('Cleanup: finishes what is left')],
  walls: [t('Walls'), t('Breaks the walls in the siege')],
  extra: [t('Extra'), t('Not part of game01master\'s template')],
};

/**
 * Proven setups: troops and starting counts only — never anyone's bonuses.
 * Each slot lists the troops that can fill it, best first. The first one the
 * account's levels allow is used; a slot nothing fits is left out (siege steps
 * down its own ladder), and a setup whose required slot can't be filled is not
 * offered. So a G8/M7 account still gets the Elven 25/30 setup, with the
 * Manticore in the Phoenix's place.
 *
 * Below M8 the Fearsome Manticore (M5) is the monster: sized with real card
 * bonuses it loses 23.5 / 116 on average at Elven 25 / 30, against 20.5 / 102.5
 * with Fire Phoenix I and 28+ / 138+ with any other monster or none. Its
 * +253% vs flying lets it take the Pegasus Rider (docs/citadel-simulator.md).
 */
const slot = (ids, count = 0, required = false) => ({ ids: Array.isArray(ids) ? ids : [ids], count, required });
const MONSTER_SLOT = ['fire-phoenix-1', 'manticore'];
const GM_TEMPLATE = [
  slot('siege-ballistae-7'),
  slot(['corax-1', 'griffin-7'], 0, true), // first striker
  slot(MONSTER_SLOT),                      // second
  slot('royal-lion-1'),                    // third
  slot('griffin-7'), slot('vulture-7'), slot('griffin-6'), slot('vulture-6'), // cleanups
];
// game01master's G9 setups: Corax II first. Its own sizing and Auto agree on them
// (the user's cards, Nov 28 2026: Elven 30 36 / 78 Corax II lost against 66 / 141
// Corax I; Elven 25 7 / 16 against 13 / 29). Offered only where Corax II is
// unlocked (the slot is required), beside the Corax I setups.
const GM_TEMPLATE_C2 = [GM_TEMPLATE[0], slot('corax-2', 0, true), ...GM_TEMPLATE.slice(2)];
const RECOMMENDED = [
  {
    id: 'rec-wyverns',
    citadelId: 'elven-15',
    name: () => t('Elven 10–15: {wyvern} + siege', { wyvern: tGame('Wyvern') }),
    slots: [slot('siege-ballistae-7'), slot('wyvern', 3, true)],
  },
  {
    id: 'rec-e20',
    citadelId: 'elven-20',
    name: (rows) => t('Elven 20: {wyvern} + {monster} + siege', {
      wyvern: tGame('Wyvern'),
      monster: troopName(rows.find(([id]) => MONSTER_SLOT.includes(id))?.[0] ?? MONSTER_SLOT[0]),
    }),
    slots: [slot('siege-ballistae-7'), slot('wyvern', 12, true), slot(MONSTER_SLOT, 1, true)],
  },
  { id: 'rec-gm-25', citadelId: 'elven-25', name: () => t('Elven {level}: game01master + cleanups', { level: 25 }), slots: GM_TEMPLATE },
  { id: 'rec-gm-30', citadelId: 'elven-30', name: () => t('Elven {level}: game01master + cleanups', { level: 30 }), slots: GM_TEMPLATE },
  { id: 'rec-gm-25-c2', citadelId: 'elven-25', name: () => t('Elven {level}: game01master + cleanups, {troop} first', { level: 25, troop: troopName('corax-2') }), slots: GM_TEMPLATE_C2 },
  { id: 'rec-gm-30-c2', citadelId: 'elven-30', name: () => t('Elven {level}: game01master + cleanups, {troop} first', { level: 30, troop: troopName('corax-2') }), slots: GM_TEMPLATE_C2 },
];

/** Module state — rebuilt on every page render. */
let cs = null;

function emptyRow(troopId, count = 0) {
  return { troopId, count, strengthPct: null, healthPct: null };
}

const isSiege = (troopId) => !!troopById(troopId)?.siegeEngine;

/**
 * One siege engine per army, always the first row: it breaks the walls before
 * anything else moves, and a second one only splits that job. Every path that
 * changes the rows runs through this; extra siege rows (an old draft or save)
 * are dropped.
 */
function normalizeRows(rows) {
  const k = rows.findIndex((r) => isSiege(r.troopId));
  if (k === -1) return rows;
  return [rows[k], ...rows.filter((r, i) => i !== k && !isSiege(r.troopId))];
}

/** First row index that may move: a pinned siege row stays on top. */
const firstMovable = () => (cs.rows.length && isSiege(cs.rows[0].troopId) ? 1 : 0);

/** The bonus boxes the player typed in themselves this visit, per row. A
 *  family link never writes into those (see onInput). */
const handTyped = new WeakMap();
function typedByHand(row) {
  let set = handTyped.get(row);
  if (!set) handTyped.set(row, (set = new Set()));
  return set;
}

/** Other rows whose troop reads the same bonuses (BONUS_FAMILIES), by index. */
function familyPeers(i, rows = cs.rows) {
  const fam = bonusFamily(rows[i]?.troopId);
  if (!fam) return [];
  return rows.map((r, k) => k).filter((k) => k !== i && bonusFamily(rows[k].troopId) === fam);
}

/** A family member's bonuses for a troop joining the army, or null when none has any. */
function familyBonuses(troopId, rows, skip = -1) {
  const fam = bonusFamily(troopId);
  if (!fam) return null;
  const peer = rows.find((r, k) => k !== skip && bonusFamily(r.troopId) === fam && (r.strengthPct !== null || r.healthPct !== null));
  return peer ? { strengthPct: peer.strengthPct, healthPct: peer.healthPct } : null;
}

const num = (v) => (Number.isFinite(v) ? v : null);

/**
 * A bonus as typed: "3658,5", "3658.5", "+3 658,5 %" or "3.658,5" all read
 * 3658.5. The LAST "." or "," is the decimal point; any before it are
 * thousands separators. Spaces and "%" are ignored. Null when it isn't a number.
 */
export function parseBonus(raw) {
  let s = String(raw ?? '').replace(/[\s  %]/g, '');
  if (!s) return null;
  const sep = Math.max(s.lastIndexOf('.'), s.lastIndexOf(','));
  if (sep >= 0) s = `${s.slice(0, sep).replace(/[.,]/g, '')}.${s.slice(sep + 1)}`;
  if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
}

/** A stored bonus for its text box, with the separator the player uses. */
function fmtBonus(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '';
  const s = String(v);
  return cs?.decimalComma ? s.replace('.', ',') : s;
}

function loadDraft() {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const d = JSON.parse(raw);
    if (!citadelById(d?.citadelId) || !Array.isArray(d.rows)) return null;
    return {
      citadelId: d.citadelId,
      rows: normalizeRows(d.rows.filter((r) => troopById(r?.troopId)).map((r) => ({
        troopId: r.troopId,
        count: Number.isInteger(r.count) && r.count >= 0 ? r.count : 0,
        strengthPct: num(r.strengthPct),
        healthPct: num(r.healthPct),
        // Bonus boxes still holding the baseline for the player's levels (lib/troop-suggest.js).
        baseline: Array.isArray(r.baseline) ? r.baseline.filter((f) => f === 'strengthPct' || f === 'healthPct') : [],
      }))),
      countMode: ['auto', 'gm', 'manual'].includes(d.countMode) ? d.countMode : 'auto',
      bonusesAt: typeof d.bonusesAt === 'string' ? d.bonusesAt : null,
      bonusesFrom: typeof d.bonusesFrom === 'string' ? d.bonusesFrom : null,
      bonusesReport: typeof d.bonusesReport === 'string' ? d.bonusesReport : null,
      decimalComma: d.decimalComma === true,
      pricePlayer: Number.isFinite(d.pricePlayer) ? d.pricePlayer : null,
    };
  } catch {
    return null;
  }
}

function saveDraft() {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({
      citadelId: cs.citadelId, rows: cs.rows, countMode: cs.countMode, bonusesAt: cs.bonusesAt, bonusesFrom: cs.bonusesFrom, bonusesReport: cs.bonusesReport, decimalComma: cs.decimalComma,
      pricePlayer: cs.pricePlayer,
    }));
  } catch { /* private mode — the draft just isn't kept */ }
}

export async function renderCitadelTool(mount) {
  // A search still running for the page before is of no use now.
  cancelArmySearch();
  // The troop pictures come from the game's art when it is extracted.
  await loadGameArt();
  closeTroopPicker();
  const draft = loadDraft();
  cs = {
    citadelId: draft?.citadelId ?? 'elven-20',
    rows: draft?.rows ?? [],
    countMode: draft?.countMode ?? 'auto',
    bonusesAt: draft?.bonusesAt ?? null,
    bonusesFrom: draft?.bonusesFrom ?? null,
    /** The battle report the bonuses were filled in from ("2026-11-07 · Elven Citadel · taulen"), or null. */
    bonusesReport: draft?.bonusesReport ?? null,
    /** Show bonuses with "," — set by what the player last typed. */
    decimalComma: draft?.decimalComma ?? false,
    presets: [],
    presetsError: false,
    /** Unlocked troop tiers, per account (server); null = any — or the linked player's, from the game. */
    levels: { ...NO_LEVELS },
    /** The account's saved levels, and the linked player's from their research (lib/troop-levels.js), once loaded. */
    accountLevels: null,
    gameLevels: null,
    selectedPreset: '',
    logOpener: 'citadel',
    /** Last count search: { key, ok, counts } — see scheduleSearch(). */
    search: null,
    /** The search running now: { key, done, total, phase } (its progress bar), or null. */
    progress: null,
    /** The viewer's own linked players and what their losses cost (lib/loss-costs.js). */
    economy: [],
    /** Whose prices: a report's own player, else the first linked one (draft keeps the pick). */
    pricePlayer: draft?.pricePlayer ?? null,
    /** That player's training discounts per kind (%), or null: the game's list prices. */
    discounts: null,
    /** The game's prices by troop id and the Temple's factors (loadPrices), once loaded. */
    prices: null,
    temple: null,
    /** A "Suggest troops for my levels" waiting for its search ({ mercCheck }), or null — see finishSuggestion. */
    suggest: null,
  };
  mount.innerHTML = `
    <div class="citadel-tool">
      <div class="citadel-top-slot"></div>
      <div class="citadel-army-slot"></div>
      <div class="citadel-results" aria-live="polite"></div>
      ${howItWorksHtml()}
    </div>`;
  const root = mount.querySelector('.citadel-tool');
  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);
  root.addEventListener('pointerdown', onDragStart);
  root.addEventListener('keydown', onDragKey);
  // What losses cost: the game's prices and the player's discounts and Temple. The
  // search re-runs once they're in (the discounts are part of its key).
  const state = cs;
  Promise.all([loadPlayerEconomy(), loadPrices()]).then(([players, priced]) => {
    if (cs !== state || !root.isConnected) return;
    cs.economy = players;
    cs.prices = priced?.prices ?? null;
    cs.temple = priced?.temple ?? null;
    pickPricePlayer();
    refresh(root);
  });
  paintAll(root);
  const [presets, levels, game] = await Promise.allSettled([api('/tools/citadel-presets'), api('/tools/citadel-levels'), loadGameLevels()]);
  for (const r of [presets, levels, game]) {
    const name = r.status === 'rejected' ? r.reason?.name : '';
    if (name === 'UnauthenticatedError' || name === 'AbortError') throw r.reason;
  }
  if (presets.status === 'fulfilled') cs.presets = presets.value?.presets ?? [];
  else cs.presetsError = true;
  if (levels.status === 'fulfilled' && levels.value?.levels) {
    cs.accountLevels = { ...levels.value.levels };
    cs.levels = { ...cs.levels, ...levels.value.levels };
  }
  // Linked here: the levels come from the player's research, as Tools → Costs does (lib/troop-levels.js).
  cs.gameLevels = game.status === 'fulfilled' ? game.value : null;
  cs.levels = withGameLevels(cs.levels, cs.gameLevels);
  paintAll(root);
}

/**
 * A recommended setup's [troopId, count] rows for the account's levels, or null
 * when a required slot can't be filled. Every slot takes its first unlocked
 * troop not already used (a first striker that stepped down to Battle Griffin
 * VII drops the Griffin VII cleanup); siege steps down its own ladder. Unlocked,
 * not "in the picker's window": a Manticore stays the right monster for an
 * account whose top level hides tier 5 from the picker.
 */
function recommendedRows(rec) {
  const used = new Set();
  const rows = [];
  for (const s of rec.slots) {
    const id = isSiege(s.ids[0]) ? siegeWithin(s.ids[0]) : s.ids.find((x) => !used.has(x) && troopUnlocked(x, cs.levels));
    if (!id) {
      if (s.required) return null;
      continue;
    }
    used.add(id);
    rows.push([id, s.count]);
  }
  return rows;
}

/** The best siege engine the levels allow, no better than `wanted`. */
const SIEGE_LADDER = ['josephine-2', 'josephine-1', 'siege-ballistae-7', 'siege-ballistae-6', 'catapult-5', 'catapult-4', 'catapult-3', 'catapult-2', 'catapult-1'];
function siegeWithin(wanted) {
  const from = Math.max(0, SIEGE_LADDER.indexOf(wanted));
  return SIEGE_LADDER.slice(from).find((id) => troopUnlocked(id, cs.levels)) ?? wanted;
}

// ─── What is filled in, what is worked out ───────────────────────

/** 'auto' (the simulator's search, any citadel), 'gm' (Elven 25/30 only) or 'manual'. */
function countMode() {
  if (cs.countMode === 'gm' && !GM_CITADELS.has(cs.citadelId)) return 'auto';
  return cs.countMode;
}

/** What the search depends on — when this changes, the counts are searched again. */
function searchKey() {
  return JSON.stringify([cs.citadelId, cs.rows.map((r) => [r.troopId, r.strengthPct, r.healthPct]), cs.discounts]);
}

/** Price for the picked own player (else the first), and take their training discounts. */
function pickPricePlayer() {
  if (!cs.economy.some((p) => p.playerId === cs.pricePlayer)) cs.pricePlayer = cs.economy[0]?.playerId ?? null;
  const p = cs.economy.find((x) => x.playerId === cs.pricePlayer);
  const d = p?.training ?? null;
  cs.discounts = d && Object.values(d).some((v) => Number.isFinite(v)) ? d : null;
}

let searchTimer = null;

let pricesLoading = null;
/**
 * What a lost troop costs, by Citadel troop id: { prices: { [troopId]: { train:
 * Silver to train a new one, revive: Gold to revive it } }, temple: the
 * Temple's factor per level } from the game's own data (battle-data.json, a
 * unit matched by name and strength). Null when it can't be loaded: the search
 * then weighs losses by base health, as before, and no costs are shown.
 */
function loadPrices() {
  if (!pricesLoading) {
    pricesLoading = (async () => {
      try {
        const data = await api('/tools/battle-data');
        const units = Object.values(data?.units ?? {});
        if (!units.length) return null;
        const byName = new Map(units.filter((u) => u.kind).map((u) => [`${String(u.name).toLowerCase()}|${u.str}`, u]));
        const prices = {};
        for (const t of TROOPS) {
          const u = byName.get(`${t.name.toLowerCase()}|${t.str}`);
          // march: what one takes of the march (leadership, dominance or authority) — Auto's tie-break.
          if (u) prices[t.id] = { train: u.train, revive: u.revive, march: u.lead ?? u.dom ?? u.auth };
        }
        return { prices, temple: data?.temple ?? null };
      } catch {
        pricesLoading = null;
        return null;
      }
    })();
  }
  return pricesLoading;
}

/**
 * Search the counts a moment after the last change, then fill them in place:
 * optimizeCounts' explore search (citadel-sim.js citadelSearch → battle-sim.js
 * optimizeArmySteps) in a Web Worker, its progress on the page
 * (lib/army-search.js). It stops on work done, not time, so a phone finds the
 * same army as a computer, only later. A change cancels it.
 */
function scheduleSearch(root) {
  clearTimeout(searchTimer);
  const key = searchKey();
  if (cs.progress && cs.progress.key !== key) {
    cancelArmySearch();
    cs.progress = null;
  }
  searchTimer = setTimeout(async () => {
    if (!cs || searchKey() !== key || !root.isConnected || cs.progress?.key === key) return;
    // Learned starts: other armies' best answers for this citadel, carried over (lib/army-starts.js).
    const [lib, priced] = await Promise.all([loadArmyStarts(), loadPrices()]);
    if (!cs || searchKey() !== key || !root.isConnected || cs.progress?.key === key) return;
    const prices = priced?.prices ?? null;
    const sized = cs.rows.map((r) => ({ ...r, healthPct: r.healthPct ?? 0 }));
    const gm = gmCounts(cs.citadelId, sized);
    const starts = [cs.rows.map((r) => r.count)];
    if (gm.some((n) => n !== null)) starts.push(gm.map((n) => (Number.isFinite(n) ? n : 0)));
    // game01master's sizing with the rows in ITS role order too, whatever order the page has them in
    // (citadel-sim.js gmOrder): from the page's order alone Auto missed 66 / 141 for 102 / 178.
    const gmo = gmCountsInOrder(cs.citadelId, sized);
    if (gmo.some((n) => n !== null)) starts.push(gmo.map((n) => (Number.isFinite(n) ? n : 0)));
    // cs.discounts: the player's training discounts per kind (guardsmen / specialists / siege, %), when the page has them.
    const params = citadelSearch({ citadelId: cs.citadelId, army: cs.rows, starts, prices, discounts: cs.discounts ?? null });
    if (params) params.starts.push(...startsFrom({ ...citadelExemplars(lib, cs.citadelId), army: params.army, enemy: params.enemy, enemySide: 'citadel', defOf: (k) => troopById(k) }));
    // A suggestion's proven setups, sized by game01master (finishSuggestion, lib/troop-suggest.js).
    if (params && cs.suggest?.starts) params.starts.push(...cs.suggest.starts.filter((s) => s.length === cs.rows.length));
    const state = cs;
    if (!params) {
      state.search = { key, ok: false, counts: cs.rows.map(() => 0) };
      refresh(root);
      return;
    }
    state.progress = { key, done: 0, total: 1, phase: 'starts' };
    paintProgress(root, state.progress);
    const res = await searchArmy(params, {
      onProgress: (p) => {
        if (state.progress?.key !== key) return;
        state.progress = { key, done: p.done, total: p.total, phase: p.phase };
        paintProgress(root, state.progress);
      },
    });
    if (cs !== state || state.progress?.key !== key) return;
    state.progress = null;
    if (!res || searchKey() !== key || !root.isConnected) return;
    cs.search = { key, ok: res.ok, counts: res.counts };
    if (cs.suggest && finishSuggestion(root, res)) return;
    refresh(root);
  }, SEARCH_DELAY_MS);
}

/**
 * Counts (searched, game01master's or typed), the bonuses still needed, and —
 * once nothing is missing — both simulated outcomes. Worked-out counts are
 * written back into the rows, so saving or switching to Manual keeps them.
 */
function analyze(root) {
  const mode = countMode();
  const roles = gmRoles(cs.citadelId, cs.rows);
  const autoRow = cs.rows.map((r, i) => (mode === 'auto') || (mode === 'gm' && roles[i] !== null && roles[i] !== 'extra'));
  const strengthMissing = [];
  const healthNeeded = new Map(); // row index → why ('first' | attacker names)
  cs.rows.forEach((r, i) => {
    if ((autoRow[i] || r.count > 0) && r.strengthPct === null) strengthMissing.push(i);
  });
  let pending = false;
  let failed = false;
  if (mode === 'gm') {
    const counts = gmCounts(cs.citadelId, cs.rows.map((r) => ({ ...r, strengthPct: r.strengthPct ?? NaN, healthPct: r.healthPct ?? NaN })));
    counts.forEach((n, i) => {
      if (autoRow[i] && Number.isFinite(n)) cs.rows[i].count = Math.max(0, n);
    });
    // game01master sizes the first striker from its health (it absorbs the opening hit).
    const first = roles.indexOf('first');
    if (first >= 0 && cs.rows[first].healthPct === null) healthNeeded.set(first, 'first');
  } else if (mode === 'auto' && cs.rows.length && !strengthMissing.length) {
    if (cs.search?.key === searchKey()) {
      cs.search.counts.forEach((n, i) => { cs.rows[i].count = n; });
      failed = !cs.search.ok;
    } else {
      pending = true;
      if (root) scheduleSearch(root);
    }
  }

  let both = null;
  if (!pending && !failed && !strengthMissing.length && !healthNeeded.size && cs.rows.some((r) => r.count > 0)) {
    both = simulateBoth({ citadelId: cs.citadelId, army: cs.rows });
    for (const res of [both.you, both.citadel]) {
      for (const s of res.army) {
        if (!s.healthUnknown || !s.wasHit) continue;
        const hitters = new Set(healthNeeded.get(s.index) || []);
        for (const k of res.strikes) if (k.side === 'citadel' && k.target === s.troopId) hitters.add(DEFENDERS[k.actor].name);
        healthNeeded.set(s.index, [...hitters]);
      }
    }
    if (healthNeeded.size) both = null;
  }
  return { mode, auto: mode !== 'manual', roles, autoRow, strengthMissing, healthNeeded, both, pending, failed };
}

function paintAll(root) {
  paintTop(root);
  const a = analyze(root);
  paintArmy(root, a);
  paintResults(root, a);
}

/** After typing: refresh the worked-out numbers and flags without replacing the input in use. */
function refresh(root) {
  const a = analyze(root);
  const focused = document.activeElement;
  cs.rows.forEach((r, i) => {
    const count = root.querySelector(`[data-row="${i}"][data-field="count"]`);
    if (count && count !== focused) count.value = a.autoRow[i] && (a.pending || a.strengthMissing.length) ? '' : String(r.count);
    const strength = root.querySelector(`[data-row="${i}"][data-field="strengthPct"]`);
    strength?.classList.toggle('is-missing', a.strengthMissing.includes(i));
    const health = root.querySelector(`[data-row="${i}"][data-field="healthPct"]`);
    // Boxes not being typed in show the stored value, with the player's separator.
    if (strength && strength !== focused) strength.value = fmtBonus(r.strengthPct);
    if (health && health !== focused) health.value = fmtBonus(r.healthPct);
    if (health) {
      health.classList.toggle('is-missing', a.healthNeeded.has(i));
      health.placeholder = healthPlaceholder(i, a);
    }
    markBaseline(strength, r, 'strengthPct', a.strengthMissing.includes(i));
    markBaseline(health, r, 'healthPct', a.healthNeeded.has(i));
    const note = root.querySelector(`[data-note-row="${i}"]`);
    if (note) note.innerHTML = troopNote(i, a);
  });
  const note = root.querySelector('.citadel-army .citadel-note');
  if (note) note.outerHTML = bonusesNoteHtml();
  paintResults(root, a);
  saveDraft();
}

/** A bonus box still holding the baseline keeps its dashed amber mark; one typed over loses it at once. */
export function markBaseline(input, row, field, missing) {
  if (!input) return;
  const on = !missing && !!row.baseline?.includes(field);
  input.classList.toggle('is-baseline', on);
  if (on) input.title = t('Typical for your levels, not yours: replace it with your own bonus.');
  else if (input.classList.contains('citadel-num')) input.removeAttribute('title');
}

function healthPlaceholder(i, a) {
  if (a.healthNeeded.has(i)) return t('needed');
  if (a.both) return t('not hit');
  return t('if hit');
}

// ─── 1 · Citadel picker + armies ─────────────────────────────────

function paintTop(root) {
  const slot = root.querySelector('.citadel-top-slot');
  if (slot) slot.innerHTML = topCardHtml();
}

function topCardHtml() {
  const kinds = [['elven', t('Elven')], ['cursed', t('Cursed')]];
  const picker = kinds.map(([kind, label]) => `
    <div class="citadel-kind" role="group" aria-label="${esc(t('{kind} citadels', { kind: label }))}">
      <span class="citadel-kind-label">${esc(label)}</span>
      ${CITADELS.filter((c) => c.kind === kind).map((c) => `
        <button type="button" class="citadel-level ${c.id === cs.citadelId ? 'is-active' : ''}" data-cit-action="citadel" data-citadel="${c.id}" aria-pressed="${c.id === cs.citadelId}">${c.level}</button>`).join('')}
    </div>`).join('');

  const saved = cs.presets.map((p) => `<option value="saved:${p.id}" ${cs.selectedPreset === `saved:${p.id}` ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  const rec = RECOMMENDED.map((r) => [r, recommendedRows(r)]).filter(([, rows]) => rows)
    .map(([r, rows]) => `<option value="rec:${r.id}" ${cs.selectedPreset === `rec:${r.id}` ? 'selected' : ''}>${esc(r.name(rows))}</option>`).join('');
  const isSaved = cs.selectedPreset.startsWith('saved:');

  const citadel = citadelById(cs.citadelId);
  const inside = [...citadel.units.map(([id, n]) => ({ id, n })), { id: 'walls', n: citadel.walls }]
    .map(({ id, n }) => `<span class="citadel-defender"><strong>${n.toLocaleString()}</strong> ${esc(tGame(DEFENDERS[id].name))}</span>`)
    .join('');

  return `
    <div class="ui-tile tool-tile citadel-top">
      <h2 class="citadel-step"><span class="citadel-step-num" aria-hidden="true">1</span>${t('Pick the citadel')}</h2>
      <div class="citadel-top-row">
        <div class="citadel-picker">${picker}</div>
        <div class="citadel-presets">
          <label class="visually-hidden" for="citadel-preset">${t('Load an army')}</label>
          <select id="citadel-preset" class="input citadel-preset-select" data-cit="preset">
            <option value="">${t('Load an army…')}</option>
            <optgroup label="${esc(t('Recommended'))}">${rec}</optgroup>
            ${cs.presets.length ? `<optgroup label="${esc(t('Your saved armies'))}">${saved}</optgroup>` : ''}
          </select>
          <button type="button" class="btn btn-sm" data-cit-action="save">${t('Save army')}</button>
          ${isSaved ? `<button type="button" class="btn btn-sm btn-ghost" data-cit-action="delete">${t('Delete')}</button>` : ''}
        </div>
      </div>
      <p class="citadel-inside"><span class="citadel-inside-label">${t('Inside')}</span>${inside}</p>
      ${levelsHtml(cs.levels, cs.gameLevels)}
      ${cs.presetsError ? `<p class="citadel-note tool-warn">${t('Your saved armies could not be loaded.')}</p>` : ''}
    </div>`;
}

// ─── 2 · Army editor ─────────────────────────────────────────────

function paintArmy(root, a) {
  const slot = root.querySelector('.citadel-army-slot');
  if (slot) slot.innerHTML = armyCardHtml(a);
}

function bonusesNoteHtml() {
  const base = t('Type each troop\'s strength bonus from its card, read with the captains you will march with; health only where it says “needed”. Bonuses change with every captain, artifact or research swap — update them before every attack.');
  // A suggestion's baseline bonuses (the user's rule: obvious, and to be replaced, by hand or from a report).
  if (cs.rows.some((r) => r.baseline?.length)) {
    return `<p class="citadel-note">${base}</p>
      <p class="citadel-note tool-warn citadel-baseline-note">⚠ ${esc(t('Marked bonuses are typical for players at your levels ({levels}), not yours: the counts are only a starting point. Replace them with your own — Fill in from a battle report, or type them from your troop cards.', { levels: levelsLabel(cs.levels) }))}</p>`;
  }
  if (!cs.bonusesAt) return `<p class="citadel-note">${base}</p>`;
  const stale = Date.now() - new Date(cs.bonusesAt).getTime() > STALE_MS;
  const when = esc(formatRelativeTime(cs.bonusesAt));
  const from = cs.bonusesReport
    ? t('Bonuses from the battle report {name}, fought {when}.', { name: esc(cs.bonusesReport), when })
    : cs.bonusesFrom
      ? t('Bonuses from the saved army “{name}”, saved {when}.', { name: esc(cs.bonusesFrom), when })
      : t('Bonuses entered {when}.', { when });
  return `<p class="citadel-note">${base} <span class="${stale ? 'tool-warn' : 'citadel-note-when'}">${stale ? '⚠ ' : ''}${from}</span></p>`;
}

function countModeHtml(a) {
  const btn = (mode, label, title) => `<button type="button" class="citadel-seg ${a.mode === mode ? 'is-active' : ''}" data-cit-action="count-mode" data-mode="${mode}" aria-pressed="${a.mode === mode}" title="${esc(title)}">${label}</button>`;
  return `
    <div class="citadel-count-mode" role="group" aria-label="${esc(t('Counts'))}">
      <span class="citadel-count-mode-label">${t('Counts')}</span>
      ${btn('auto', t('Auto'), t('The simulator searches the counts that win with the fewest losses, with a 3% safety margin on your bonuses'))}
      ${GM_CITADELS.has(cs.citadelId) ? btn('gm', 'game01master', t('Counts as game01master\'s calculator works them out (Elven 25 and 30)')) : ''}
      ${btn('manual', t('Manual'), t('You type the counts yourself'))}
    </div>`;
}

function countModeNote(a) {
  if (a.mode === 'auto') return t('Counts: searched by the simulator for the fewest losses with your troops and bonuses. Monsters and mercenaries are kept alive wherever any count can do it; guardsmen, specialists or siege take the losses instead. Wins even with every bonus 3% lower. Add or remove troops to try other setups.');
  if (a.mode === 'gm') return t('Counts: game01master\'s sizing, in the order of your rows (1st, 2nd, 3rd striker, cleanups, a siege engine for the walls).');
  return t('Counts: you type them.');
}

function armyCardHtml(a) {
  // Roles only mean something in game01master's template.
  const hasRoles = a.mode === 'gm' && a.roles.some(Boolean);
  const rows = cs.rows.map((r, i) => rowHtml(r, i, hasRoles ? a.roles[i] : undefined, a)).join('');
  return `
    <div class="ui-tile tool-tile citadel-army">
      <div class="ui-tile-head">
        <h2 class="citadel-step"><span class="citadel-step-num" aria-hidden="true">2</span>${t('Your army')}<span class="citadel-step-hint">${t('you fill this in')}</span></h2>
        ${countModeHtml(a)}
      </div>
      <div class="tool-tile-body">
        ${bonusesNoteHtml()}
        <div class="citadel-from-report">
          ${cs.rows.length ? `<button type="button" class="btn btn-sm" data-cit-action="from-report">${t('Fill in from a battle report')}</button>` : ''}
          <button type="button" class="btn btn-sm" data-cit-action="suggest">${t('Suggest troops for my levels')}</button>
        </div>
        <p class="citadel-note citadel-count-note">${countModeNote(a)}</p>
        ${cs.rows.length && !cs.rows.some((r) => troopById(r.troopId)?.siegeEngine)
          ? `<p class="citadel-note tool-warn">⚠ ${t('No siege engine in this army: the walls strike first and keep striking each round until they fall. Add one to break them before they hit.')}</p>` : ''}
        ${cs.rows.length ? `
          <div class="citadel-rows ${hasRoles ? 'has-roles' : ''}" role="list">
            <div class="citadel-row citadel-row-head" aria-hidden="true">
              <span></span>
              ${hasRoles ? `<span>${t('Role')}</span>` : ''}
              <span class="citadel-head-troop">${t('Troop')}</span>
              <span>${t('Count')}<small>${a.auto ? t('worked out') : t('you type')}</small></span>
              <span>${t('Strength %')}<small>${t('from the troop card')}</small></span>
              <span>${t('Health %')}<small>${t('only if hit')}</small></span>
              <span></span>
            </div>
            ${rows}
          </div>` : `<p class="citadel-empty muted-copy">${t('Add the troops you will send, or load a recommended army above.')}</p>`}
        <div class="citadel-add">
          <button type="button" class="btn btn-sm citadel-add-btn" data-pick="add" aria-haspopup="listbox" aria-expanded="false" aria-label="${esc(t('Add a troop'))}">${t('+ Add a troop…')}</button>
        </div>
      </div>
    </div>`;
}

function rowHtml(r, i, role, a) {
  const name = troopName(r.troopId);
  const [roleShort, roleLong] = role ? ROLE_LABELS[role] : ['', ''];
  const isAuto = a.autoRow[i];
  const countUnknown = isAuto && (a.pending || a.strengthMissing.length > 0 || r.strengthPct === null);
  // Bonuses are text boxes, not type="number": a number box hands back '' for
  // "12,5" in most browsers, and players type whichever separator they use.
  const field = (key, value, label, step, { cls = '', placeholder = '', readonly = false, title = '' } = {}) => `
    <label class="citadel-field" data-label="${esc(label)}">
      <span class="visually-hidden">${esc(t('{troop}: {field}', { troop: name, field: label }))}</span>
      <input ${key === 'count' ? `type="number" step="${step}" min="0" inputmode="numeric"` : 'type="text" inputmode="decimal" autocomplete="off" spellcheck="false"'}
        class="input citadel-num ${cls}" data-row="${i}" data-field="${key}"
        value="${key === 'count' ? (value ?? '') : esc(fmtBonus(value))}" placeholder="${esc(placeholder)}" ${readonly ? 'readonly tabindex="-1"' : ''} ${title ? `title="${esc(title)}"` : ''}>
    </label>`;
  return `
    <div class="citadel-row" role="listitem" data-row="${i}">
      ${i < firstMovable() ? `<span class="citadel-drag is-pinned" title="${esc(t('The siege engine always goes first: it breaks the walls before anything else moves.'))}" aria-hidden="true"></span>` : `<button type="button" class="citadel-drag" data-drag-row="${i}" aria-label="${esc(t('Move {troop}: drag, or use the arrow keys', { troop: name }))}" title="${esc(t('Drag to reorder'))}">⠿</button>`}
      ${role !== undefined ? `<span class="citadel-role ${role ? `is-${role}` : ''}" title="${esc(roleLong)}">${esc(roleShort)}</span>` : ''}
      <span class="citadel-troop">
        <button type="button" class="citadel-troop-btn" data-pick="${i}" aria-haspopup="listbox" aria-expanded="false" aria-label="${esc(t('{troop}: change troop', { troop: name }))}">
          ${icon(r.troopId, 36, 'citadel-icon')}
          <span class="citadel-troop-text"><span class="citadel-troop-name">${esc(name)}</span><span class="citadel-troop-note" data-note-row="${i}">${troopNote(i, a)}</span></span>
          <span class="citadel-caret" aria-hidden="true"></span>
        </button>
      </span>
      ${field('count', countUnknown ? '' : r.count, t('Count'), 1, isAuto
        ? {
          cls: 'is-auto',
          placeholder: a.pending ? '…' : '—',
          readonly: true,
          title: a.mode === 'gm'
            ? t('Worked out from your bonuses, the way game01master does it. Switch Counts to Manual to change it.')
            : t('Searched by the simulator from your bonuses. Switch Counts to Manual to change it.'),
        }
        : { placeholder: '0' })}
      ${field('strengthPct', r.strengthPct, t('Strength %'), 0.1, {
        cls: a.strengthMissing.includes(i) ? 'is-missing' : r.baseline?.includes('strengthPct') ? 'is-baseline' : '',
        placeholder: t('from card'),
        title: r.baseline?.includes('strengthPct') ? t('Typical for your levels, not yours: replace it with your own bonus.') : '',
      })}
      ${field('healthPct', r.healthPct, t('Health %'), 0.1, {
        cls: a.healthNeeded.has(i) ? 'is-missing' : r.baseline?.includes('healthPct') ? 'is-baseline' : '',
        placeholder: healthPlaceholder(i, a),
        title: r.baseline?.includes('healthPct') ? t('Typical for your levels, not yours: replace it with your own bonus.') : '',
      })}
      <span class="citadel-row-actions">
        <button type="button" class="citadel-icon-btn is-remove" data-cit-action="remove" data-row="${i}" aria-label="${esc(t('Remove {troop}', { troop: name }))}">✕</button>
      </span>
    </div>`;
}

/** Under the troop name: why an automatic count is 0. */
function troopNote(i, a) {
  const r = cs.rows[i];
  if (!r) return '';
  const notes = [];
  if (!troopUnlocked(r.troopId, cs.levels)) {
    const [kind, tier] = troopTier(r.troopId);
    notes.push(t('needs {kind} {n}', { kind: levelKindLabel(kind), n: tier }));
  }
  if (a.autoRow[i] && !a.pending && !a.strengthMissing.length && r.strengthPct !== null && r.count === 0) notes.push(t('none needed'));
  // Only the family rows that still agree with this one are linked to it.
  const linked = familyPeers(i).filter((k) => cs.rows[k].strengthPct === r.strengthPct && cs.rows[k].healthPct === r.healthPct);
  if (linked.length) notes.push(t('bonuses shared with {troops}', { troops: linked.map((k) => troopName(cs.rows[k].troopId)).join(', ') }));
  return esc(notes.join(' · '));
}

// ─── 3 · Result ──────────────────────────────────────────────────

function paintResults(root, a) {
  const el = root.querySelector('.citadel-results');
  if (!el) return;
  if (!cs.rows.length) {
    el.innerHTML = '';
    return;
  }
  const title = `<h2 class="citadel-step citadel-result-title"><span class="citadel-step-num" aria-hidden="true">3</span>${t('Result')}<span class="citadel-step-hint">${t('worked out as you type')}</span></h2>`;
  const asks = [];
  if (a.strengthMissing.length) {
    asks.push(t('Enter the strength bonus for: {troops}.', { troops: a.strengthMissing.map((i) => `<strong>${esc(troopName(cs.rows[i].troopId))}</strong>`).join(', ') }));
  }
  for (const [i, why] of a.healthNeeded) {
    const troop = `<strong>${esc(troopName(cs.rows[i].troopId))}</strong>`;
    asks.push(why === 'first'
      ? t('Enter the health bonus for {troop}: as first striker its count depends on it.', { troop })
      : t('Enter the health bonus for {troop}: it gets hit by {attackers}.', { troop, attackers: why.map((n) => esc(tGame(n))).join(', ') }));
  }
  if (asks.length) {
    el.innerHTML = `${title}
      <div class="ui-tile tool-tile citadel-waiting">
        ${asks.map((x) => `<p>${x}</p>`).join('')}
        <p class="muted-copy">${t('The result needs these from your own troop cards — they decide every number.')}</p>
      </div>`;
    return;
  }
  if (a.pending) {
    // aria-live off: the results area announces changes, and the bar moves a few hundred times.
    el.innerHTML = `${title}<div class="ui-tile tool-tile citadel-waiting" aria-live="off">${progressHtml(cs.progress)}</div>`;
    return;
  }
  if (a.failed) {
    el.innerHTML = `${title}<div class="ui-tile tool-tile citadel-waiting is-bad"><p>${t('These troops can\'t take this citadel in both coin flips, even in large numbers.')}</p>
      <p class="muted-copy">${t('Add a siege engine for the walls, or stronger troops.')}</p></div>`;
    return;
  }
  if (!a.both) {
    el.innerHTML = `${title}<div class="ui-tile tool-tile citadel-waiting"><p>${t('Enter how many of each troop you send.')}</p></div>`;
    return;
  }
  const both = a.both;
  const lostOf = (res) => res.army.reduce((x, s) => x + s.lost, 0);
  const avg = Math.round(((lostOf(both.you) + lostOf(both.citadel)) / 2) * 10) / 10;
  el.innerHTML = `<div class="citadel-result-head">${title}
      <button type="button" class="btn btn-primary citadel-march-btn" data-cit-action="march">
        <svg class="citadel-march-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
          <path d="M6 4h8M6 8h8M6 12h8"/><circle cx="2.5" cy="4" r="0.9" fill="currentColor" stroke="none"/><circle cx="2.5" cy="8" r="0.9" fill="currentColor" stroke="none"/><circle cx="2.5" cy="12" r="0.9" fill="currentColor" stroke="none"/>
        </svg>${t('March list')}</button>
    </div>
    <div class="citadel-outcomes">
      ${outcomeHtml(both.you, t('If you strike first'), 'you')}
      ${outcomeHtml(both.citadel, t('If the citadel strikes first'), 'citadel')}
    </div>
    <p class="citadel-avg muted-copy">${t('Who strikes first after the walls is a coin flip. Average: {lost}.', { lost: avg === 0 ? t('no losses') : tn(avg, '{n} troop lost', '{n} troops lost', { n: avg.toLocaleString() }) })}
      ${t('Luck (double damage, hitting two squads, a blocked strike) is not included.')}</p>
    ${cs.prices && (lostOf(both.you) || lostOf(both.citadel))
    ? pricesNoteHtml(cs.economy, cs.pricePlayer, { revived: [both.you, both.citadel].some((res) => costOf(res).gold > 0) })
    : ''}
    ${logHtml(both)}`;
}

/** What an outcome's losses cost the priced player (lib/loss-costs.js); zeros before the prices are in. */
function costOf(r) {
  if (!cs.prices) return { silver: 0, gold: 0, unpriced: 0 };
  const p = cs.economy.find((x) => x.playerId === cs.pricePlayer);
  return lossCosts(r.army.filter((s) => s.lost > 0).map((s) => {
    const def = troopById(s.troopId);
    return { lost: s.lost, protected: PROTECTED_GROUPS.has(def.group), kind: def.group, ...cs.prices[s.troopId] };
  }), { discounts: cs.discounts, temple: templeFactor(cs.temple, p?.templeLevel) });
}

function outcomeHtml(r, title, opener) {
  const lostRows = r.army.filter((s) => s.lost > 0);
  const total = lostRows.reduce((x, s) => x + s.lost, 0);
  let verdict;
  if (r.won) verdict = `<span class="citadel-tag is-win">✓ ${t('Victory')}</span>`;
  else if (r.reason === 'walls') verdict = `<span class="citadel-tag is-loss">✕ ${t('The walls hold')}</span>`;
  else verdict = `<span class="citadel-tag is-loss">✕ ${t('Defeat')}</span>`;
  const headline = total === 0
    ? `<div class="citadel-headline is-clean">${t('No losses')}</div>`
    : `<div class="citadel-headline">${tn(total, '{n} troop lost', '{n} troops lost', { n: total.toLocaleString() })}</div>`;
  const list = lostRows.map((s) => {
    const wall = s.lostInSiege > 0 ? ` <span class="muted-copy">${t('({n} to the walls)', { n: s.lostInSiege.toLocaleString() })}</span>` : '';
    return `<li>${icon(s.troopId, 22, 'citadel-icon-sm')}<span class="citadel-loss-name">${esc(troopName(s.troopId))}</span><span class="citadel-loss-num">−${s.lost.toLocaleString()}</span><span class="citadel-loss-of">${t('of {n}', { n: s.count.toLocaleString() })}</span>${wall}</li>`;
  }).join('');
  let why = '';
  if (r.reason === 'walls') why = t('Nothing you sent can bring the walls down in time. Siege engines strike before the walls.');
  else if (r.reason === 'destroyed') why = t('Your army is wiped out.');
  else if (r.reason === 'rounds') why = t('The fight does not end — something can\'t be killed.');
  const meta = r.won ? tn(r.rounds, '{n} round', '{n} rounds', { n: r.rounds }) : '';
  // The whole card picks which strike list is shown below. A stretched button
  // over the card (a <button> can't hold the heading and list themselves).
  const selected = cs.logOpener === opener;
  const pick = selected ? t('Strikes shown below') : t('Show the strikes');
  return `
    <div class="ui-tile tool-tile citadel-outcome ${r.won ? 'is-win' : 'is-loss'} ${selected ? 'is-selected' : ''}">
      <div class="citadel-outcome-head"><h3>${esc(title)}</h3>${verdict}</div>
      ${headline}
      ${list ? `<ul class="citadel-losses">${list}</ul>` : ''}
      ${lossCostsHtml(costOf(r), 'loss-costs citadel-cost')}
      ${why ? `<p class="citadel-why">${why}</p>` : ''}
      <p class="citadel-meta muted-copy">${meta ? `${meta} · ` : ''}<span class="citadel-outcome-pick-hint">${esc(pick)}${selected ? ' ↓' : ''}</span></p>
      <button type="button" class="citadel-outcome-pick" data-cit-action="log" data-opener="${opener}" aria-pressed="${selected}"
        aria-label="${esc(`${title}: ${t('Show the strikes')}`)}"></button>
    </div>`;
}

function nameOf(id, side) {
  return side === 'you' ? troopName(id) : tGame(DEFENDERS[id]?.name ?? id);
}

/** One side of a strike line: your troops get their icon, the citadel's units a plain name. */
function logUnitHtml(id, side) {
  const name = esc(nameOf(id, side));
  return side === 'you'
    ? `${icon(id, 22, 'citadel-icon-sm')}<span>${name}</span>`
    : `<span>${name}</span>`;
}

/** What the hit did, from your side of the table: your losses, or what the enemy has left. */
function logResultHtml(s) {
  if (s.side === 'citadel') {
    return s.unitsLost > 0
      ? `<span class="citadel-log-result is-loss">${t('−{n} lost', { n: s.unitsLost.toLocaleString() })}</span>`
      : `<span class="citadel-log-result is-free">${t('no loss')}</span>`;
  }
  if (s.killed) return `<span class="citadel-log-result is-kill">${s.target === 'walls' ? t('walls down') : t('destroyed')}</span>`;
  return `<span class="citadel-log-result">${t('{n} left', { n: s.unitsLeft.toLocaleString() })}</span>`;
}

function logHtml(both) {
  const r = both[cs.logOpener];
  // Group into the siege and the rounds, each headed by who opened it.
  const groups = [];
  for (const s of r.strikes) {
    const key = s.phase === 'siege' ? 'siege' : `r${s.round}`;
    let g = groups[groups.length - 1];
    if (!g || g.key !== key) {
      let title;
      if (s.phase === 'siege') title = t('Siege — breaking the walls');
      else if (s.side === 'you') title = t('Round {n} — you strike first', { n: s.round });
      else title = t('Round {n} — the citadel strikes first', { n: s.round });
      g = { key, title, items: [] };
      groups.push(g);
    }
    g.items.push(s);
  }
  const body = groups.map((g) => `
    <li class="citadel-log-group">
      <div class="citadel-log-head">${esc(g.title)}</div>
      <ol class="citadel-log-lines">
        ${g.items.map((s) => {
          const targetSide = s.side === 'you' ? 'citadel' : 'you';
          const luck = [s.double ? t('double damage') : '', s.second ? t('second squad') : '']
            .filter(Boolean).map((x) => `<span class="citadel-log-tag">${esc(x)}</span>`).join('');
          return `
            <li class="citadel-log-item is-${s.side}">
              <span class="citadel-log-actor">${logUnitHtml(s.actor, s.side)}</span>
              <span class="citadel-log-arrow" aria-label="${esc(t('hits'))}">→</span>
              <span class="citadel-log-target">${logUnitHtml(s.target, targetSide)}</span>
              <span class="citadel-log-dmg" title="${Math.round(s.damage).toLocaleString()}">${formatCompact(s.damage)}${luck}</span>
              ${logResultHtml(s)}
            </li>`;
        }).join('')}
      </ol>
    </li>`).join('');
  return `
    <details class="ui-fold citadel-log" data-section-key="tools-citadel-log">
      <summary class="ui-fold-head"><h2 class="ui-tile-title">${t('Strike by strike')}<span class="citadel-log-which">${esc(cs.logOpener === 'you' ? t('If you strike first') : t('If the citadel strikes first'))}</span></h2></summary>
      <div class="ui-fold-body">
        <div class="citadel-log-bar">
          <p class="citadel-log-legend">${t('Each line is one stack hitting another, in the order the game plays them. Red lines are the citadel hitting you; the last column is what each hit cost or left.')}</p>
        </div>
        <div class="citadel-log-cols" aria-hidden="true">
          <span>${t('Attacker')}</span><span></span><span>${t('Target')}</span><span>${t('Damage')}</span><span>${t('Result')}</span>
        </div>
        <ol class="citadel-log-list">${body}</ol>
      </div>
    </details>`;
}

function howItWorksHtml() {
  return `
    <details class="ui-fold" data-section-key="tools-citadel-howto">
      <summary class="ui-fold-head"><h2 class="ui-tile-title">${t('How this works')}</h2></summary>
      <div class="ui-fold-body tool-howto">
        <ul>
          <li>${t('<strong>Siege.</strong> Siege engines strike the walls first. Without them the walls hit you first, and keep hitting each round until they fall. Losses to the walls are final; wounds from them heal before the battle.')}</li>
          <li>${t('<strong>Battle.</strong> A coin flip decides who opens; after that the sides take turns, strongest stack first, and the side that did not act last opens the next round.')}</li>
          <li>${t('<strong>Targets.</strong> Every stack hits where it deals the most damage — features like “vs mounted” count, and a target can\'t take more than it has left. That is why counts matter: one troop too many can change a stack\'s target.')}</li>
          <li>${t('<strong>Losses.</strong> Wounds stay through the battle: a stack loses a troop for every full troop\'s health of damage it takes in total.')}</li>
          <li>${t('<strong>game01master counts</strong> (Elven 25 and 30) follow its calculator: first, second and third striker, cleanups, and a siege engine for the walls, in the order of your rows.')}</li>
        </ul>
        <p class="muted-copy">${t('Every rule was measured from real battle reports and replays them strike for strike. Sizing method: {gm} (non-commercial licence). Unit data: {wiki} and in-game cards; troop icons from the game itself.', {
          gm: '<a href="https://github.com/game01master/tb-citadel-calculator" target="_blank" rel="noopener">game01master</a>',
          wiki: '<a href="https://totalbattlewiki.com/citadels/elven/" target="_blank" rel="noopener">totalbattlewiki.com</a>',
        })}</p>
      </div>
    </details>`;
}

// ─── Events ──────────────────────────────────────────────────────

function onInput(e) {
  const el = e.target;
  if (!(el instanceof HTMLInputElement) || !el.dataset.field || el.readOnly) return;
  const row = cs.rows[Number(el.dataset.row)];
  if (!row) return;
  const raw = el.value.trim();
  if (el.dataset.field === 'count') {
    const n = Math.floor(Number(raw));
    row.count = raw === '' || !Number.isFinite(n) || n < 0 ? 0 : Math.min(n, 100_000_000);
  } else {
    const field = el.dataset.field;
    // Show numbers back with the separator the player types.
    if (/,/.test(raw)) cs.decimalComma = true;
    else if (/\./.test(raw)) cs.decimalComma = false;
    const v = parseBonus(raw);
    const before = row[field];
    row[field] = v === null ? null : Math.min(Math.max(v, -100), 1_000_000);
    // The same bonus goes to the rest of its family (Corax I and II…), as in
    // game01master — but only to boxes that agreed (or were empty) and that
    // the player hasn't typed in themselves. So a troop given its own number
    // stays put, now and after a reload (it no longer agrees).
    typedByHand(row).add(field);
    // The player's own number now: no longer the baseline.
    if (row.baseline?.length) row.baseline = row.baseline.filter((f) => f !== field);
    const root = el.closest('.citadel-tool');
    for (const k of familyPeers(Number(el.dataset.row))) {
      const peer = cs.rows[k];
      if (typedByHand(peer).has(field)) continue;
      if (peer[field] !== null && peer[field] !== before) continue;
      peer[field] = row[field];
      if (peer.baseline?.length) peer.baseline = peer.baseline.filter((f) => f !== field);
      const peerInput = root?.querySelector(`[data-row="${k}"][data-field="${field}"]`);
      if (peerInput) peerInput.value = fmtBonus(row[field]);
    }
    cs.bonusesAt = new Date().toISOString();
    cs.bonusesFrom = null;
    cs.bonusesReport = null;
  }
  refresh(el.closest('.citadel-tool'));
}

function onChange(e) {
  const el = e.target;
  const root = el.closest('.citadel-tool');
  if (el instanceof HTMLSelectElement && el.hasAttribute('data-level-player')) {
    // Another of the account's players here: their levels from their research.
    const state = cs;
    loadGameLevels(el.value).then((game) => {
      if (cs !== state || !game) return;
      cs.gameLevels = game;
      cs.levels = withGameLevels(cs.levels, game);
      paintAll(root);
      root.querySelector('[data-level-player]')?.focus();
    });
    return;
  }
  if (el instanceof HTMLSelectElement && applyLevelChange(cs.levels, el)) {
    paintAll(root);
    root.querySelector(`[data-level-kind="${el.dataset.levelKind}"]`)?.focus();
    const state = cs;
    saveLevelChange(cs.levels, cs.gameLevels, cs.accountLevels).then((saved) => { if (cs === state) cs.levels = saved; });
    return;
  }
  if (el instanceof HTMLSelectElement && el.dataset.cit === 'preset') {
    cs.selectedPreset = el.value;
    if (el.value) applyPreset(el.value);
    paintAll(root);
    return;
  }
  if (el instanceof HTMLSelectElement && el.hasAttribute('data-price-player')) {
    // Another linked player's prices: their discounts can change the counts too (the search re-runs).
    cs.pricePlayer = Number(el.value);
    pickPricePlayer();
    refresh(root);
    root.querySelector('[data-price-player]')?.focus();
    return;
  }
  if (el instanceof HTMLInputElement && el.dataset.field && !el.readOnly) {
    // Settle what onInput left: show the stored value back.
    const row = cs.rows[Number(el.dataset.row)];
    if (row) el.value = el.dataset.field === 'count' ? String(row.count ?? '') : fmtBonus(row[el.dataset.field]);
  }
}

function applyPreset(value) {
  const [kind, id] = value.split(':');
  const keep = new Map(cs.rows.map((r) => [r.troopId, r]));
  if (kind === 'rec') {
    const rec = RECOMMENDED.find((r) => r.id === id);
    const recRows = rec && recommendedRows(rec);
    if (!recRows) return;
    cs.citadelId = rec.citadelId;
    // Your own bonuses for the same troops (or their family) carry over; nothing else is filled in.
    const before = cs.rows;
    cs.rows = normalizeRows(recRows.map(([troopId, count]) => {
      const own = keep.get(troopId) ?? familyBonuses(troopId, before);
      return { ...emptyRow(troopId, count), strengthPct: own?.strengthPct ?? null, healthPct: own?.healthPct ?? null };
    }));
    cs.countMode = 'auto';
  } else if (kind === 'saved') {
    const p = cs.presets.find((x) => String(x.id) === id);
    if (!p) return;
    if (citadelById(p.data.citadelId)) cs.citadelId = p.data.citadelId;
    cs.rows = normalizeRows(p.data.rows.filter((r) => troopById(r.troopId)).map((r) => ({
      troopId: r.troopId, count: r.count, strengthPct: num(r.strengthPct), healthPct: num(r.healthPct),
    })));
    // A saved army keeps the counts it was saved with.
    cs.countMode = 'manual';
    cs.bonusesAt = p.updatedAt;
    cs.bonusesFrom = p.name;
    cs.bonusesReport = null;
  }
  saveDraft();
}

async function onClick(e) {
  const pick = e.target.closest('[data-pick]');
  if (pick) {
    openPicker(pick.closest('.citadel-tool'), pick, pick.dataset.pick === 'add' ? 'add' : Number(pick.dataset.pick));
    return;
  }
  if (e.target.closest('[data-level-reset]')) {
    // Back to the levels the game read for the player.
    const root = e.target.closest('.citadel-tool');
    cs.levels = withGameLevels(cs.levels, cs.gameLevels);
    paintAll(root);
    root.querySelector('[data-level-kind="g"]')?.focus();
    return;
  }
  const btn = e.target.closest('[data-cit-action]');
  if (!btn) return;
  const root = btn.closest('.citadel-tool');
  const action = btn.dataset.citAction;
  const i = Number(btn.dataset.row);
  if (action === 'citadel') {
    cs.citadelId = btn.dataset.citadel;
    saveDraft();
    paintAll(root);
  } else if (action === 'count-mode') {
    // Manual starts from the worked-out counts (analyze() wrote them into the rows).
    cs.countMode = ['auto', 'gm', 'manual'].includes(btn.dataset.mode) ? btn.dataset.mode : 'auto';
    saveDraft();
    paintAll(root);
  } else if (action === 'remove') {
    cs.rows.splice(i, 1);
    saveDraft();
    paintAll(root);
  } else if (action === 'log') {
    // A result card was clicked: show its strike list (and open it — that's
    // what the click asked for), keeping focus on the card.
    cs.logOpener = btn.dataset.opener === 'you' ? 'you' : 'citadel';
    paintResults(root, analyze(root));
    const again = root.querySelector('.citadel-log');
    if (again) again.open = true;
    root.querySelector(`.citadel-outcome-pick[data-opener="${cs.logOpener}"]`)?.focus();
  } else if (action === 'march') {
    openMarchList(root);
  } else if (action === 'from-report') {
    await fillFromReport(root);
  } else if (action === 'suggest') {
    await suggestForLevels(root);
  } else if (action === 'save') {
    await savePreset(root);
  } else if (action === 'delete') {
    await deletePreset(root);
  }
}

// ─── Bonuses from a battle report ───

/**
 * One troop's bonuses in a report, or its bonus family's (Phoenix I and Royal
 * Lion I read the same): the troop's own values first, a family member's for
 * what the report doesn't show of it.
 */
function reportBonusesFor(troopId, found) {
  const own = found.get(troopId) ?? null;
  const fam = bonusFamily(troopId);
  let strengthPct = own?.strengthPct ?? null;
  let healthPct = own?.healthPct ?? null;
  if (fam) {
    for (const [id, v] of found) {
      if (id === troopId || bonusFamily(id) !== fam) continue;
      if (strengthPct === null) strengthPct = v.strengthPct;
      if (healthPct === null) healthPct = v.healthPct;
    }
  }
  return strengthPct === null && healthPct === null ? null : { strengthPct, healthPct };
}

/**
 * "Suggest troops for my levels" (lib/troop-suggest.js): every line that
 * matters at the best tiers the levels unlock, sized by Auto; what it sizes
 * to 0 is dropped once the search is done (finishSuggestion). Bonuses carry
 * over from the rows on the page, else start at the baseline, marked.
 */
async function suggestForLevels(root) {
  const title = t('Suggest troops for my levels');
  if (!levelsSet(cs.levels)) {
    await notify(t('Set all four of your levels first (Guardsmen, Specialists, Monsters, Engineers, above): the suggestion uses only troops they unlock.'), title);
    root.querySelector('[data-level-kind]')?.focus();
    return;
  }
  if (cs.rows.length && !(await confirmDialog(t('Replace your army with troops suggested for {levels}? Bonuses you have for the same troops carry over.', { levels: levelsLabel(cs.levels) }), title))) return;
  // On Elven 25/30 game01master's setups (Corax II, Corax I or Griffin VII first) join the candidates and
  // start the search from game01master's own sizing: the suggestion can only match or beat them.
  let setups = GM_CITADELS.has(cs.citadelId)
    ? [GM_TEMPLATE_C2, GM_TEMPLATE].map((slots) => recommendedRows({ slots })?.map(([id]) => id)).filter(Boolean)
    : [];
  const rows = suggestRows(cs.levels, cs.rows, setups.flat());
  if (!rows?.length) return;
  // In game01master's role order (siege, first striker, monster, Royal Lion, cleanups): its Counts mode
  // takes roles from row positions, and the march list reads best that way too.
  const pool = gmOrder(rows).map((i) => rows[i]);
  const siege = pool.find((r) => isSiege(r.troopId))?.troopId;
  setups = setups.map((ids) => ids.map((id) => (isSiege(id) && siege ? siege : id)));
  const mercCheck = pool.some((r) => troopById(r.troopId)?.group === 'mercenaries');
  cs.countMode = 'auto';
  cs.search = null;
  cs.selectedPreset = '';
  // finishSuggestion runs on each search's result. With proven setups (Elven 25/30) it is two steps:
  // their troops alone first (small and quick), then every candidate starting from that answer — the
  // search keeps its best, so the suggestion never ends worse than game01master's setup (measured at
  // G8/G9 baselines: equal or 10-19% less Silver). Then mercenaries out where they'd lose any, and the
  // rows sized to 0 dropped.
  if (setups.length) {
    const inSetups = new Set(setups.flat());
    cs.rows = pool.filter((r) => inSetups.has(r.troopId));
    cs.suggest = { stage: 'setups', pool, setups, mercCheck, starts: setupStarts(cs.citadelId, cs.rows, setups) };
  } else {
    cs.rows = pool;
    cs.suggest = { stage: 'pool', mercCheck, starts: [] };
  }
  saveDraft();
  paintAll(root);
}

/**
 * A suggestion's search is done. Mercenaries stay only where they lose nothing
 * (the user's rule) — else they go and the search runs again without them; then
 * the rows sized to 0 go. Returns whether it repainted.
 */
function finishSuggestion(root, res) {
  const s = cs.suggest;
  cs.suggest = null;
  if (!s) return false;
  if (s.stage === 'setups') {
    // Step two: every candidate, starting from the setups' answer (where they could win) and game01master's sizing.
    const from = s.pool.map((r) => {
      const k = cs.rows.findIndex((x) => x.troopId === r.troopId);
      return k < 0 || !res.ok ? 0 : res.counts[k];
    });
    cs.rows = s.pool;
    cs.search = null;
    cs.suggest = { stage: 'pool', mercCheck: s.mercCheck, starts: [...(res.ok ? [from] : []), ...setupStarts(cs.citadelId, s.pool, s.setups)] };
    saveDraft();
    paintAll(root);
    return true;
  }
  if (!res.ok) return false;
  const isMerc = (r) => troopById(r.troopId)?.group === 'mercenaries';
  if (s.mercCheck && cs.rows.some((r, i) => isMerc(r) && res.counts[i] > 0)) {
    const both = simulateBoth({ citadelId: cs.citadelId, army: cs.rows.map((r, i) => ({ ...r, count: res.counts[i] })) });
    const mercLost = [both.you, both.citadel].some((f) => f.army.some((x) => x.lost > 0 && troopById(x.troopId)?.group === 'mercenaries'));
    if (mercLost) {
      const keepIdx = cs.rows.map((r, i) => (isMerc(r) ? -1 : i)).filter((i) => i >= 0);
      cs.rows = keepIdx.map((i) => cs.rows[i]);
      cs.search = null;
      // Again without them, from this answer minus its mercenaries.
      cs.suggest = { stage: 'pool', mercCheck: false, starts: [keepIdx.map((i) => res.counts[i])] };
      saveDraft();
      paintAll(root);
      return true;
    }
  }
  const kept = keepSized(cs.rows, res.counts);
  if (kept.rows.length) {
    cs.rows = normalizeRows(kept.rows);
    cs.search = { key: searchKey(), ok: true, counts: cs.rows.map((r) => r.count) };
  }
  saveDraft();
  paintAll(root);
  return true;
}

/** Pick a player and one of their battles; fill in what it shows. */
async function fillFromReport(root) {
  const title = t('Fill in from a battle report');
  const picked = await pickBattleReport({
    title,
    only: 'citadels',
    intro: t('The bonuses the game used in a battle: pick the player, then the battle. Only troops that fought in it are filled in; strength where a strike shows it, health where the troop was hit.'),
  });
  if (!picked) return;
  const { report } = picked;
  // Every troop's card: the march's effects + the army-wide part the report
  // doesn't carry, measured from a troop the battle shows (or the same army's
  // nearest battle that day — the notice says which).
  const { found, borrowed, gapsFrom } = withGapsFilled(report, picked.reports);
  let filled = 0;
  for (const row of cs.rows) {
    const v = reportBonusesFor(row.troopId, found);
    if (!v) continue;
    if (v.strengthPct !== null) row.strengthPct = v.strengthPct;
    if (v.healthPct !== null) row.healthPct = v.healthPct;
    // The report's numbers replace a suggestion's baseline.
    if (row.baseline?.length) row.baseline = row.baseline.filter((f) => v[f] === null || v[f] === undefined);
    filled++;
  }
  if (!filled) {
    await notify(t('None of the troops in your army fought in that battle, or the report doesn’t show their bonuses.'), title);
    return;
  }
  cs.bonusesAt = report.at;
  cs.bonusesFrom = null;
  // One of the viewer's own players fought it: price the losses at their discounts.
  if (cs.economy.some((p) => p.playerId === report.attacker?.playerId)) {
    cs.pricePlayer = report.attacker.playerId;
    pickPricePlayer();
  }
  cs.bonusesReport = `${reportChoiceLabel(report)}${report.attacker?.name ? ` · ${report.attacker.name}` : ''}`
    + (borrowed.length ? ` + ${tn(borrowed.length, '{n} more battle', '{n} more battles')}` : '');
  saveDraft();
  paintAll(root);
  notify([
    tn(filled, 'Filled in {n} troop from the battle report.', 'Filled in {n} troops from the battle report.'),
    ...(gapsFrom ? [t('This battle shows no troop exactly, so the part every card has beyond the report came from the battle {battle}.', { battle: reportChoiceLabel(gapsFrom) })] : []),
    ...borrowed.map((b) => t('{troops}: from the battle {battle}, which shows what this one can’t.', {
      troops: b.troopIds.map(troopName).join(', '), battle: reportChoiceLabel(b.report),
    })),
  ].join(' '), title);
}

// ─── March list: the counts in the order the game's march screen shows them ───

function openMarchList(root) {
  const a = analyze(root);
  if (!a.both) return;
  const citadel = citadelById(cs.citadelId);
  const where = `${citadel.kind === 'cursed' ? t('Cursed') : t('Elven')} ${citadel.level}`;
  const list = marchList(cs.rows);
  const winsBoth = a.both.you.won && a.both.citadel.won;
  const html = `
    <p class="muted-copy citadel-march-intro">${esc(t('In the order the game lists them when you set up the march: go down the list and type each count.'))}</p>
    ${winsBoth ? '' : `<p class="citadel-march-warn">${esc(t('This army does not win in both coin flips. Check the result before you march.'))}</p>`}
    <ol class="citadel-march">
      ${list.map((r) => `<li>
        ${icon(r.troopId, 36)}
        <span class="citadel-march-name">${esc(troopName(r.troopId))}</span>
        <span class="citadel-march-count">${r.count.toLocaleString()}</span>
      </li>`).join('')}
    </ol>
    <div class="modal-actions">
      <button type="button" class="btn btn-primary citadel-march-copy">${esc(t('Copy list'))}</button>
    </div>`;
  const modal = contentModal({ title: t('March list: {citadel}', { citadel: where }), html, className: 'citadel-march-modal' });
  if (!modal) return;
  const copy = modal.content.querySelector('.citadel-march-copy');
  copy.addEventListener('click', async () => {
    // Plain digits: the list is pasted into chats in any language.
    const text = [where, ...list.map((r) => `${troopName(r.troopId)} - ${r.count}`)].join('\n');
    await copyTextToClipboard(text);
    copy.textContent = t('Copied');
    setTimeout(() => { copy.textContent = t('Copy list'); }, 1500);
  });
}

// ─── Troop picker (lib/troop-picker.js) ───────────────────────────

const PICKER_GROUPS = TROOP_GROUPS.map((g) => [g, GROUP_LABELS[g]]);

function openPicker(root, trigger, target) {
  const current = target === 'add' ? null : cs.rows[target]?.troopId ?? null;
  const taken = new Set(cs.rows.map((r) => r.troopId));
  // One siege engine per army: once there is one, others are offered only on its own row.
  const siegeElsewhere = cs.rows.some((r, k) => k !== target && isSiege(r.troopId));
  openTroopPicker({
    trigger,
    troops: TROOPS,
    groups: PICKER_GROUPS,
    current,
    allow: (x) => !taken.has(x.id) && !(siegeElsewhere && x.siegeEngine) && troopInWindow(x.id, cs.levels),
    tagHtml: levelTag,
    onPick: (troopId) => choosePicked(root, target, troopId),
  });
}

/** Add the troop, or swap the row's troop in place. The count is kept; bonuses
 *  come from its family (BONUS_FAMILIES) — another row's, or the row's own when
 *  swapping within the family — and are cleared otherwise. */
function choosePicked(root, target, troopId) {
  if (!troopById(troopId)) return;
  let focusSel;
  if (target === 'add') {
    cs.rows = normalizeRows([...cs.rows, { ...emptyRow(troopId), ...familyBonuses(troopId, cs.rows) }]);
    focusSel = `[data-row="${cs.rows.findIndex((r) => r.troopId === troopId)}"][data-field="strengthPct"]`;
  } else {
    const row = cs.rows[target];
    if (!row) return;
    if (row.troopId !== troopId) {
      const sameFamily = bonusFamily(troopId) !== null && bonusFamily(troopId) === bonusFamily(row.troopId);
      const shared = familyBonuses(troopId, cs.rows, target);
      if (shared) Object.assign(row, shared);
      else if (!sameFamily) {
        row.strengthPct = null;
        row.healthPct = null;
      }
      row.troopId = troopId;
    }
    // A row turned into the siege engine moves to the top.
    cs.rows = normalizeRows(cs.rows);
    focusSel = `[data-pick="${cs.rows.indexOf(row)}"]`;
  }
  saveDraft();
  paintAll(root);
  root.querySelector(focusSel)?.focus();
}

// ─── Reordering: hold the handle and drop, or arrow keys on it ───

/** Hold ⠿ and drag: the row moves live under the pointer (mouse or touch);
 *  on release the new order is kept and the page repaints. */
function onDragStart(e) {
  const handle = e.target.closest('.citadel-drag');
  if (!handle || e.button > 0) return;
  const root = handle.closest('.citadel-tool');
  const list = root.querySelector('.citadel-rows');
  const row = handle.closest('.citadel-row');
  if (!list || !row) return;
  e.preventDefault();
  const pointerId = e.pointerId;
  const from = Number(row.dataset.row);
  row.classList.add('is-dragging');
  list.classList.add('is-sorting');
  // The NEIGHBOURS move, never the dragged row itself: re-inserting the element
  // under the pointer drops the browser's pointer capture mid-drag. Listening on
  // the window keeps the drag alive wherever the pointer goes.
  const move = (ev) => {
    if (ev.pointerId !== pointerId) return;
    const all = [...list.querySelectorAll('.citadel-row:not(.citadel-row-head)')];
    const others = all.filter((x) => x !== row);
    let target = others.findIndex((s) => {
      const box = s.getBoundingClientRect();
      return ev.clientY < box.top + box.height / 2;
    });
    if (target === -1) target = others.length;
    target = Math.max(target, firstMovable()); // never above the pinned siege row
    const at = all.indexOf(row);
    if (target < at) for (let k = at - 1; k >= target; k--) row.after(all[k]);
    else if (target > at) for (let k = at + 1; k <= target; k++) row.before(all[k]);
  };
  const done = (ev) => {
    if (ev.pointerId !== pointerId) return;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', done);
    window.removeEventListener('pointercancel', done);
    row.classList.remove('is-dragging');
    list.classList.remove('is-sorting');
    const order = [...list.querySelectorAll('.citadel-row:not(.citadel-row-head)')].map((el) => Number(el.dataset.row));
    if (order.some((v, k) => v !== k)) {
      cs.rows = normalizeRows(order.map((k) => cs.rows[k]));
      saveDraft();
    }
    paintAll(root);
    root.querySelector(`[data-drag-row="${order.indexOf(from)}"]`)?.focus();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', done);
  window.addEventListener('pointercancel', done);
}

/** Keyboard: ↑/↓ on a focused handle moves that row one place. */
function onDragKey(e) {
  const handle = e.target.closest?.('.citadel-drag');
  if (!handle || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
  e.preventDefault();
  const i = Number(handle.dataset.dragRow);
  const j = e.key === 'ArrowUp' ? i - 1 : i + 1;
  if (j < firstMovable() || j >= cs.rows.length) return;
  const [moved] = cs.rows.splice(i, 1);
  cs.rows.splice(j, 0, moved);
  saveDraft();
  const root = handle.closest('.citadel-tool');
  paintAll(root);
  root.querySelector(`[data-drag-row="${j}"]`)?.focus();
}

/** Saved-army names are at most this long (the server's limit). */
const PRESET_NAME_MAX = 40;

/**
 * "Name (2)", "Name (3)"… — the first one not taken. A name that already ends
 * in "(n)" counts on from its base, so saving "Name (2)" again gives "Name (3)".
 */
export function nextFreeName(name, taken) {
  const used = new Set(taken);
  const base = name.replace(/\s*\(\d+\)$/, '') || name;
  for (let n = 2; ; n++) {
    const suffix = ` (${n})`;
    const candidate = base.slice(0, PRESET_NAME_MAX - suffix.length).trimEnd() + suffix;
    if (!used.has(candidate)) return candidate;
  }
}

async function savePreset(root) {
  if (!cs.rows.length) {
    await notify(t('Add some troops first.'), t('Nothing to save'));
    return;
  }
  const current = cs.presets.find((p) => `saved:${p.id}` === cs.selectedPreset);
  const typed = await promptDialog(t('Name this army.'), {
    title: t('Save army'), defaultValue: current?.name ?? '', confirmLabel: t('Save'),
  });
  if (typed === null || !String(typed).trim()) return;
  // Normalised as the server stores it, so the clash check sees what it will see.
  let name = String(typed).trim().replace(/\s+/g, ' ');
  if (cs.presets.some((p) => p.name === name)) {
    const copy = nextFreeName(name, cs.presets.map((p) => p.name));
    const choice = await choiceDialog(
      t('An army named “{name}” is already saved. Replace it, or keep both and save this one as “{copy}”?', { name, copy }),
      [{ value: 'copy', label: t('Keep both') }, { value: 'replace', label: t('Replace') }],
      { title: t('Save army') },
    );
    if (choice === null) return;
    if (choice === 'copy') name = copy;
  }
  try {
    const res = await apiPut('/tools/citadel-presets', {
      name,
      data: {
        citadelId: cs.citadelId,
        rows: cs.rows.map((r) => ({ troopId: r.troopId, count: r.count, strengthPct: r.strengthPct, healthPct: r.healthPct })),
      },
    });
    if (res?.error) {
      await notify(res.error, t('Could not save'));
      return;
    }
    cs.presets = res.presets ?? cs.presets;
    cs.selectedPreset = `saved:${res.preset.id}`;
    cs.bonusesFrom = res.preset.name;
    cs.bonusesAt = res.preset.updatedAt;
    cs.bonusesReport = null;
    saveDraft();
    paintAll(root);
  } catch (err) {
    if (err?.name === 'UnauthenticatedError') return;
    // notify()/confirmDialog() escape their message themselves.
    await notify(t('Could not save: {error}', { error: err?.message || err }), t('Could not save'));
  }
}

async function deletePreset(root) {
  const p = cs.presets.find((x) => `saved:${x.id}` === cs.selectedPreset);
  if (!p) return;
  const ok = await confirmDialog(t('Delete the saved army “{name}”?', { name: p.name }), { title: t('Delete army'), confirmLabel: t('Delete'), danger: true });
  if (!ok) return;
  try {
    const res = await apiDelete(`/tools/citadel-presets/${p.id}`);
    if (res?.error) {
      await notify(res.error, t('Could not delete'));
      return;
    }
    cs.presets = res.presets ?? cs.presets.filter((x) => x.id !== p.id);
    cs.selectedPreset = '';
    paintTop(root);
  } catch (err) {
    if (err?.name === 'UnauthenticatedError') return;
    await notify(t('Could not delete: {error}', { error: err?.message || err }), t('Could not delete'));
  }
}

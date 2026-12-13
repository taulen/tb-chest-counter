// Tools → Monsters: any monster target the game has — Common to Epic squads,
// bosses, the Tin Man, raids, vaults, citadels — and the fight played out for
// both coin flips (docs/monster-simulator.md).
//
// Everything about the target comes from the game's own files
// (GET /api/tools/battle-data, rebuilt each patch; lib/monster-army.js); the
// fight is the engine Citadel uses (lib/battle-sim.js). What the player brings:
// troops and their bonuses, typed in, filled in from one of their shared
// battles, or SUGGESTED from their battles — every troop they sent in the last
// week, never more than they sent in one battle, sized by the count search for
// the fewest losses. The army and settings are kept in this browser.

import { loadGameArt, unitIconHtml } from '../lib/game-art.js';
import { api, apiPut, apiDelete } from '../lib/api.js';
import { esc, notify, confirmDialog, promptDialog, choiceDialog, contentModal, copyTextToClipboard, formatRelativeTime } from '../lib/ui.js';
import { errorStateHtml, wireRetry } from '../lib/ui-kit.js';
import { t, tn, tGame, playerName } from '../lib/i18n.js';
import { simulateBothArmies, EXPLORE_WORK } from '../lib/battle-sim.js';

/** Monsters' search work: 4× the explore search's default (docs/monster-simulator.md, "Learned starts"). */
const MONSTER_WORK = 4 * EXPLORE_WORK;
import { searchArmy, cancelArmySearch } from '../lib/army-search.js';
import { progressHtml, paintProgress } from '../lib/search-progress.js';
import { loadArmyStarts, startsFrom, exemplarsFor } from '../lib/army-starts.js';
import { loadPlayerEconomy, lossCosts, lossCostsHtml, pricesNoteHtml, templeFactor } from '../lib/loss-costs.js';

/**
 * A lost troop's price: a monster or mercenary its revival Gold (`revive`), a
 * normal troop the Silver to train it (`train`) less the player's training
 * discount for its kind (`discounts`, % by guardsmen / specialists / siege —
 * it differs per kind, so it changes which loss is cheaper) — or, for the few
 * the game doesn't sell (event troops), its Silver revival price, 10× the gold
 * (T9 f7). Revival discounts scale every revived troop alike and are left out.
 */
/** What one unit takes of the march: leadership, dominance (monsters) or authority (mercenaries). */
const marchOf = (def) => def?.lead ?? def?.dom ?? def?.auth ?? 0;
/** Which of the three it takes. */
const poolOf = (def) => (def?.lead ? 'lead' : def?.dom ? 'dom' : def?.auth ? 'auth' : null);

const lossPrice = (def, prot, discounts = null) => {
  if (prot) return Number.isFinite(def?.revive) && def.revive > 0 ? def.revive : def?.hp;
  const n = def?.train ?? (def?.revive ? def.revive * 10 : null);
  if (!(Number.isFinite(n) && n > 0)) return def?.hp;
  const pct = def?.train ? Number(discounts?.[def.kind]) : NaN;
  return Number.isFinite(pct) ? n * Math.max(0, 1 + pct / 100) : n;
};
import { outcomeHtml, strikeLogHtml } from '../lib/battle-result.js';
import {
  UNIT_GROUPS, PROTECTED_KINDS, unitDefs, fieldableUnits, unitLevel, targetFamilies,
  targetOfReport, hasEventMonsters, withEventBonus, bonusesFromBattle, armyFromBattles,
  targetCommand, battleCommand,
} from '../lib/monster-army.js';
import { tierUnlocked, tierInWindow, TROOPS, troopById } from '../lib/citadel-sim.js';
import { openTroopPicker, closeTroopPicker } from '../lib/troop-picker.js';
import { pickBattleReport, reportChoiceLabel, loadReportArmies } from '../lib/report-picker.js';
import { NO_LEVELS, levelsHtml, applyLevelChange, saveLevelChange, loadGameLevels, withGameLevels, levelKindLabel } from '../lib/troop-levels.js';
import { suggestRows, keepSized, levelsSet, levelsLabel } from '../lib/troop-suggest.js';
import { MARCH_POOLS, marchLimits, marchUsed } from '../lib/march-limits.js';
import { parseBonus, nextFreeName, markBaseline } from './citadel-tool.js';

const DRAFT_KEY = 'tbcc.monsters.draft.v1';
const SEARCH_DELAY_MS = 350;
/** Bonuses older than this get an amber "check them" nudge. */
const STALE_MS = 6 * 3600 * 1000;

const GROUP_LABELS = {
  guardsmen: t('Guardsmen'),
  specialists: t('Specialists'),
  monsters: t('Monsters'),
  mercenaries: t('Mercenaries'),
  siege: t('Siege engines'),
};
const TARGET_GROUP_LABELS = {
  common: t('Common squads'),
  rare: t('Rare squads'),
  heroic: t('Heroic squads'),
  legendary: t('Legendary squads'),
  epic: t('Epic squads and bosses'),
  raid: t('Raids'),
  vault: t('Vaults'),
  citadel: t('Citadels'),
  other: t('Other'),
};

/** Module state — rebuilt on every page render. */
let ms = null;

const defOf = (id) => ms?.defs.get(String(id)) ?? null;
const unitName = (id) => tGame(defOf(id)?.name ?? String(id));
const icon = (id, size, cls = '') => unitIconHtml(defOf(id), unitName(id), { size, cls });
const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];

/** "G8", "M5"…; a mercenary sharing its name with another gets its tier ("Bull Rider V" and "IX"). */
function unitTagHtml(id) {
  const d = defOf(id);
  if (!d) return '';
  const lvl = unitLevel(d);
  if (lvl) return `<span class="citadel-pop-level" title="${esc(`${levelKindLabel(lvl[0])} ${lvl[1]}`)}">${lvl[0].toUpperCase()}${lvl[1]}</span>`;
  if (ms.sameName.has(d.name) && d.tier) return `<span class="citadel-pop-level">${ROMAN[d.tier] ?? d.tier}</span>`;
  return '';
}

const num = (v) => (Number.isFinite(v) ? v : null);

function fmtBonus(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '';
  const s = String(v);
  return ms?.decimalComma ? s.replace('.', ',') : s;
}

// ─── Draft ───────────────────────────────────────────────────────

function loadDraft() {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? 'null');
    if (!d || typeof d !== 'object') return null;
    return {
      target: d.target && typeof d.target.name === 'string' ? { name: d.target.name, level: Number(d.target.level) || 0, variant: Number(d.target.variant) || 0 } : null,
      rows: Array.isArray(d.rows) ? d.rows.map((r) => ({
        unitId: String(r?.unitId ?? ''),
        count: Number.isInteger(r?.count) && r.count >= 0 ? r.count : 0,
        strengthPct: num(r?.strengthPct),
        healthPct: num(r?.healthPct),
        cap: Number.isInteger(r?.cap) && r.cap >= 0 ? r.cap : null,
        // Bonus boxes still holding the baseline for the player's levels (lib/troop-suggest.js).
        baseline: Array.isArray(r?.baseline) ? r.baseline.filter((f) => f === 'strengthPct' || f === 'healthPct') : [],
      })) : [],
      countMode: d.countMode === 'manual' ? 'manual' : 'auto',
      eventPct: num(d.eventPct),
      bonusesAt: typeof d.bonusesAt === 'string' ? d.bonusesAt : null,
      bonusesNote: typeof d.bonusesNote === 'string' ? d.bonusesNote : null,
      bonusesFrom: typeof d.bonusesFrom === 'string' ? d.bonusesFrom : null,
      marchTyped: typedLimits(d.marchTyped),
      decimalComma: d.decimalComma === true,
      suggestPlayer: Number.isFinite(Number(d.suggestPlayer)) && d.suggestPlayer !== null ? Number(d.suggestPlayer) : null,
      suggestedFrom: d.suggestedFrom && typeof d.suggestedFrom.label === 'string' && typeof d.suggestedFrom.at === 'string'
        ? { label: d.suggestedFrom.label, at: d.suggestedFrom.at, lead: typeof d.suggestedFrom.lead === 'string' ? d.suggestedFrom.lead : null, matched: d.suggestedFrom.matched !== false, epic: d.suggestedFrom.epic === true ? true : d.suggestedFrom.epic === false ? false : null }
        : null,
    };
  } catch {
    return null;
  }
}

/** Limits typed by the player, per way of leading ("captains:1", "both:3"…): { [shape]: { lead, dom, auth } }. */
function typedLimits(v) {
  const out = {};
  if (!v || typeof v !== 'object') return out;
  for (const [shape, l] of Object.entries(v)) {
    if (!/^(hero|captains|both):\d{1,2}$/.test(shape) || !l || typeof l !== 'object') continue;
    const one = {};
    for (const { key } of MARCH_POOLS) if (Number.isFinite(l[key]) && l[key] >= 0) one[key] = l[key];
    if (Object.keys(one).length) out[shape] = one;
  }
  return out;
}

function saveDraft() {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({
      target: ms.target, rows: ms.rows, countMode: ms.countMode, eventPct: ms.eventPct,
      bonusesAt: ms.bonusesAt, bonusesNote: ms.bonusesNote, bonusesFrom: ms.bonusesFrom, decimalComma: ms.decimalComma, suggestPlayer: ms.suggestPlayer, suggestedFrom: ms.suggestedFrom,
      marchTyped: ms.marchTyped,
    }));
  } catch { /* private mode: the draft just isn't kept */ }
}

// ─── Render ──────────────────────────────────────────────────────

export async function renderMonsterTool(mount) {
  closeTroopPicker();
  // A search still running for the page before is of no use now.
  cancelArmySearch();
  await loadGameArt();
  let data;
  try {
    data = await api('/tools/battle-data');
  } catch (err) {
    if (err?.name === 'UnauthenticatedError' || err?.name === 'AbortError') throw err;
    data = null;
  }
  if (!data?.units || !Array.isArray(data.targets)) {
    mount.innerHTML = errorStateHtml(t('The game\'s monster data could not be loaded.'), data?.error ?? '');
    wireRetry(mount, () => renderMonsterTool(mount));
    return;
  }
  const defs = unitDefs(data);
  const draft = loadDraft();
  const names = new Map();
  for (const d of fieldableUnits(defs)) names.set(d.name, (names.get(d.name) ?? 0) + 1);
  ms = {
    data,
    defs,
    // Citadels are Tools → Citadel's: it sizes the siege engine, the first
    // striker and the cleanups the way citadels need (game01master, proven
    // armies). Here the same engine, without that, lost thousands of T8
    // guardsmen on Elven 30 where Citadel loses 80-150 (Nov 28 2026).
    families: targetFamilies(data).filter((g) => g.group !== 'citadel'),
    troops: fieldableUnits(defs),
    sameName: new Set([...names].filter(([, n]) => n > 1).map(([n]) => n)),
    target: draft?.target ?? null,
    // `defs`, not defOf(): ms isn't set yet while this object is built.
    rows: (draft?.rows ?? []).filter((r) => defs.get(r.unitId)?.kind),
    countMode: draft?.countMode ?? 'auto',
    eventPct: draft?.eventPct ?? null,
    bonusesAt: draft?.bonusesAt ?? null,
    bonusesNote: draft?.bonusesNote ?? null,
    /** The saved army the bonuses came from (its name), or null. */
    bonusesFrom: draft?.bonusesFrom ?? null,
    /** What the player typed their march holds, per way of leading (see marchFor); the rest comes from their leaders. */
    marchTyped: draft?.marchTyped ?? {},
    decimalComma: draft?.decimalComma ?? false,
    /** The account's saved armies (/api/tools/monster-presets), and the one picked ('' = none). */
    presets: [],
    presetsError: false,
    selectedPreset: '',
    /** A "Suggest troops for my levels" waiting for its search ({ mercCheck }), or null — see finishSuggestion. */
    suggest: null,
    /** The viewer's own linked players (Suggest picks one), and which one. */
    ownPlayers: [],
    suggestPlayer: draft?.suggestPlayer ?? null,
    /** The battle the rows were suggested from ({ label, at }), shown above them; null for rows typed or filled in. */
    suggestedFrom: draft?.suggestedFrom ?? null,
    levels: { ...NO_LEVELS },
    /** The account's saved levels, and the linked player's from their research (lib/troop-levels.js), once loaded. */
    accountLevels: null,
    gameLevels: null,
    logOpener: 'enemy',
    search: null,
    /** The search running now: { key, done, total, phase } (its progress bar), or null. */
    progress: null,
    /** The viewer's own linked players and what their losses cost (lib/loss-costs.js). */
    economy: [],
    /** The Suggest player's training discounts per kind (%), or null: the game's list prices. */
    discounts: null,
  };
  if (!currentTarget()) {
    // A level a patch removed: the same target's nearest level, else the first target.
    const fam = ms.target ? familyOf(ms.target.name) : null;
    ms.target = fam ? { name: fam.name, level: nearestLevel(fam, ms.target.level), variant: 0 } : defaultTarget();
  }
  mount.innerHTML = `
    <div class="citadel-tool monster-tool">
      <div class="citadel-top-slot"></div>
      <div class="citadel-army-slot"></div>
      <div class="citadel-results" aria-live="polite"></div>
      ${howItWorksHtml()}
    </div>`;
  const root = mount.querySelector('.monster-tool');
  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);
  paintAll(root);
  const state = ms;
  const [presets, levels, game] = await Promise.allSettled([api('/tools/monster-presets'), api('/tools/citadel-levels'), loadGameLevels()]);
  for (const r of [presets, levels, game]) {
    const name = r.status === 'rejected' ? r.reason?.name : '';
    if (name === 'UnauthenticatedError' || name === 'AbortError') throw r.reason;
  }
  if (ms !== state) return;
  if (presets.status === 'fulfilled') ms.presets = presets.value?.presets ?? [];
  else ms.presetsError = true;
  if (levels.status === 'fulfilled' && levels.value?.levels) {
    ms.accountLevels = { ...levels.value.levels };
    ms.levels = { ...ms.levels, ...levels.value.levels };
  }
  // Linked here: the levels come from the player's research, as Tools → Costs does (lib/troop-levels.js).
  ms.gameLevels = game.status === 'fulfilled' ? game.value : null;
  ms.levels = withGameLevels(ms.levels, ms.gameLevels);
  if (root.isConnected) paintAll(root);
  // The viewer's own players, for Suggest's player select (several linked accounts have different armies).
  const own = await loadReportArmies();
  if (!ms || !root.isConnected) return;
  ms.ownPlayers = (own?.players ?? []).filter((p) => p.own);
  if (!ms.ownPlayers.some((p) => p.playerId === ms.suggestPlayer)) ms.suggestPlayer = ms.ownPlayers[0]?.playerId ?? null;
  const slot = root.querySelector('.monster-player-slot');
  if (slot) slot.innerHTML = playerSelectHtml();
  // What losses cost the Suggest player: their discounts change the counts (the search re-runs).
  ms.economy = await loadPlayerEconomy();
  if (!ms || !root.isConnected) return;
  takeDiscounts();
  paintAll(root);
}

/** The Suggest player's training discounts (else the first own player's), or null. */
function takeDiscounts() {
  const p = ms.economy.find((x) => x.playerId === ms.suggestPlayer) ?? ms.economy[0] ?? null;
  const d = p?.training ?? null;
  ms.discounts = d && Object.values(d).some((v) => Number.isFinite(v)) ? d : null;
}

/** What an outcome's losses cost the Suggest player (lib/loss-costs.js). */
function costOf(res) {
  const p = ms.economy.find((x) => x.playerId === ms.suggestPlayer) ?? ms.economy[0] ?? null;
  return lossCosts(res.army.filter((s) => s.lost > 0).map((s) => {
    const def = defOf(ms.rows[s.index]?.unitId ?? s.troopId);
    return { lost: s.lost, protected: PROTECTED_KINDS.has(def?.kind), kind: def?.kind, train: def?.train, revive: def?.revive };
  }), { discounts: ms.discounts, temple: templeFactor(ms.data?.temple, p?.templeLevel) });
}

/** The first Common squad's lowest level: something to look at before a choice. */
function defaultTarget() {
  const fam = ms.families[0]?.families[0];
  return fam ? { name: fam.name, level: fam.levels[0].level, variant: 0 } : null;
}

/** The family's level closest to `want`. */
function nearestLevel(fam, want) {
  return fam.levels.reduce((best, l) => (Math.abs(l.level - want) < Math.abs(best - want) ? l.level : best), fam.levels[0].level);
}

function familyOf(name) {
  for (const g of ms.families) for (const f of g.families) if (f.name === name) return f;
  return null;
}

/** The target picked (a battle-data target), or null. */
function currentTarget() {
  const f = ms?.target ? familyOf(ms.target.name) : null;
  const lvl = f?.levels.find((l) => l.level === ms.target.level);
  return lvl ? lvl.variants[Math.min(ms.target.variant ?? 0, lvl.variants.length - 1)] : null;
}

// ─── What is worked out ──────────────────────────────────────────

const enemyArmy = (target) => target.army.map(([u, n]) => ({ def: defOf(u), count: n }));
const eventOn = (target) => hasEventMonsters(target, ms.defs);
const rowDef = (r, target) => withEventBonus(defOf(r.unitId), eventOn(target) ? ms.eventPct : 0);

function searchKey(target) {
  const m = marchFor(target).limits;
  return JSON.stringify([target?.ids?.[0], ms.eventPct, ms.rows.map((r) => [r.unitId, r.strengthPct, r.healthPct, r.cap]), ms.discounts, [m.lead, m.dom, m.auth]]);
}

/** "captains:1", "hero:0", "both:3": how the target is led, which is what a march holds. */
const marchShape = (target) => (target ? `${targetCommand(target)}:${target.captains ?? 0}` : '');

/**
 * What the march holds for this target (lib/march-limits.js): each of
 * Leadership, Dominance and Authority as typed for this way of leading, else
 * from the priced player's leaders and city bonuses; null where neither says.
 * `game`: the leaders' own numbers (and who they are), or null.
 */
function marchFor(target) {
  const p = ms?.economy.find((x) => x.playerId === ms.suggestPlayer) ?? ms?.economy[0] ?? null;
  const game = target ? marchLimits(p?.march ?? null, targetCommand(target), target.captains ?? 0) : null;
  const typed = ms?.marchTyped?.[marchShape(target)] ?? {};
  const limits = {};
  for (const { key } of MARCH_POOLS) limits[key] = Number.isFinite(typed[key]) ? typed[key] : game?.[key] ?? null;
  return { limits, game, typed, player: p };
}

let searchTimer = null;
/**
 * Search the counts a moment after the last change: the explore search
 * (battle-sim.js optimizeArmySteps) in a Web Worker, its progress on the
 * page (lib/army-search.js). It stops on work done, not time, so a phone
 * finds the same army as a computer, only later. A change cancels it.
 */
function scheduleSearch(root, target) {
  clearTimeout(searchTimer);
  const key = searchKey(target);
  if (ms.progress && ms.progress.key !== key) {
    cancelArmySearch();
    ms.progress = null;
  }
  searchTimer = setTimeout(async () => {
    if (!ms || searchKey(currentTarget()) !== key || !root.isConnected || ms.progress?.key === key) return;
    // Learned starts: other armies' best answers for this target, carried over (lib/army-starts.js).
    const lib = await loadArmyStarts();
    if (!ms || searchKey(currentTarget()) !== key || !root.isConnected || ms.progress?.key === key) return;
    const prot = (r) => PROTECTED_KINDS.has(defOf(r.unitId).kind);
    const params = {
      army: ms.rows.map((r) => ({
        def: rowDef(r, target), strengthPct: r.strengthPct, healthPct: r.healthPct,
        // What a loss costs (the user's rule): a normal troop the Silver to train a new one, a monster or
        // mercenary its revival Gold (the game's own prices; never added: those two are ranked first).
        // ms.discounts: the linked player's training discounts per kind, when the page has them.
        protected: prot(r), cap: r.cap ?? undefined, weight: lossPrice(defOf(r.unitId), prot(r), ms.discounts ?? null),
        // Losses equal, the smaller march wins: the leadership, dominance or authority one unit takes.
        march: marchOf(defOf(r.unitId)), pool: poolOf(defOf(r.unitId)),
      })),
      enemy: enemyArmy(target),
      // Also from "no mercenaries or monsters at all": they join only where the rest can't win.
      starts: [ms.rows.map((r) => r.count), ms.rows.map((r) => (prot(r) ? 0 : r.cap ?? r.count))],
      // The user's rules (Nov 28 2026): losses count at the bonuses as typed — what the page shows —
      // and the 3%-weaker battles must only be won; mercenaries and monsters are judged on the worst
      // flip of all four (the weaker battles a margin): none lost either way, wherever that can be done.
      worstCase: true,
      scoreWeaker: false,
      protWeaker: true,
      // 4× Citadel's work (the user's call, Nov 28 2026): on the held-out test only more work closed the
      // mercenary gap (cases losing more mercenaries than the best known 184 → 57 of 1,715; other losses
      // ×1.148 → ×1.013), at 3.2 s typical on a desktop, 10–25 s on a phone with the progress bar.
      work: MONSTER_WORK,
      // What the march holds (marchFor): the counts never take more Leadership, Dominance or Authority.
      limits: Object.fromEntries(Object.entries(marchFor(target).limits).filter(([, v]) => Number.isFinite(v))),
    };
    const tier = Math.max(0, ...params.army.filter((r) => ['guardsmen', 'specialists', 'monsters'].includes(r.def.kind)).map((r) => r.def.tier ?? 0));
    params.starts.push(...startsFrom({
      ...exemplarsFor(lib, String(target.ids?.[0]), target.name, target.level),
      army: params.army, enemy: params.enemy, tier, defOf: (k) => defOf(k),
    }));
    const state = ms;
    state.progress = { key, done: 0, total: 1, phase: 'starts' };
    paintProgress(root, state.progress);
    const res = await searchArmy(params, {
      onProgress: (p) => {
        if (state.progress?.key !== key) return;
        state.progress = { key, done: p.done, total: p.total, phase: p.phase };
        paintProgress(root, state.progress);
      },
    });
    if (ms !== state || state.progress?.key !== key) return;
    state.progress = null;
    if (!res || searchKey(currentTarget()) !== key || !root.isConnected) return;
    ms.search = { key, ok: res.ok, counts: res.counts };
    if (ms.suggest && finishSuggestion(root, res, target)) return;
    refresh(root);
  }, SEARCH_DELAY_MS);
}

function analyze(root) {
  const target = currentTarget();
  const auto = ms.countMode === 'auto';
  const strengthMissing = [];
  ms.rows.forEach((r, i) => { if ((auto || r.count > 0) && r.strengthPct === null) strengthMissing.push(i); });
  const healthNeeded = new Map();
  let pending = false;
  let failed = false;
  if (target && auto && ms.rows.length && !strengthMissing.length) {
    if (ms.search?.key === searchKey(target)) {
      ms.search.counts.forEach((n, i) => { if (ms.rows[i]) ms.rows[i].count = n; });
      failed = !ms.search.ok;
    } else {
      pending = true;
      if (root) scheduleSearch(root, target);
    }
  }
  let both = null;
  if (target && !pending && !failed && !strengthMissing.length && ms.rows.some((r) => r.count > 0)) {
    both = simulateBothArmies({
      mine: ms.rows.map((r, index) => ({ def: rowDef(r, target), count: r.count, strengthPct: r.strengthPct, healthPct: r.healthPct, index })),
      theirs: enemyArmy(target),
    });
    for (const res of [both.you, both.enemy]) {
      for (const s of res.army) {
        if (!s.healthUnknown || !s.wasHit) continue;
        const hitters = new Set(healthNeeded.get(s.index) || []);
        for (const k of res.strikes) if (k.side !== 'you' && k.target === s.troopId) hitters.add(defOf(k.actor)?.name ?? '');
        healthNeeded.set(s.index, [...hitters].filter(Boolean));
      }
    }
    if (healthNeeded.size) both = null;
  }
  return { target, auto, strengthMissing, healthNeeded, both, pending, failed };
}

function paintAll(root) {
  root.querySelector('.citadel-top-slot').innerHTML = topCardHtml();
  const a = analyze(root);
  root.querySelector('.citadel-army-slot').innerHTML = armyCardHtml(a);
  paintResults(root, a);
}

/** After typing: the worked-out numbers and flags, without replacing the box in use. */
function refresh(root) {
  const a = analyze(root);
  const focused = document.activeElement;
  ms.rows.forEach((r, i) => {
    const count = root.querySelector(`[data-row="${i}"][data-field="count"]`);
    if (count && count !== focused) count.value = a.auto && (a.pending || a.failed || a.strengthMissing.length) ? '' : String(r.count);
    if (count && a.auto) count.placeholder = a.pending ? '…' : '—';
    const strength = root.querySelector(`[data-row="${i}"][data-field="strengthPct"]`);
    strength?.classList.toggle('is-missing', a.strengthMissing.includes(i));
    if (strength && strength !== focused) strength.value = fmtBonus(r.strengthPct);
    const health = root.querySelector(`[data-row="${i}"][data-field="healthPct"]`);
    if (health && health !== focused) health.value = fmtBonus(r.healthPct);
    if (health) {
      health.classList.toggle('is-missing', a.healthNeeded.has(i));
      health.placeholder = a.healthNeeded.has(i) ? t('needed') : a.both ? t('not hit') : t('if hit');
    }
    markBaseline(strength, r, 'strengthPct', a.strengthMissing.includes(i));
    markBaseline(health, r, 'healthPct', a.healthNeeded.has(i));
    const note = root.querySelector(`[data-note-row="${i}"]`);
    if (note) note.textContent = rowNote(i, a);
  });
  const note = root.querySelector('.monster-bonus-note');
  if (note) note.outerHTML = bonusesNoteHtml();
  const unused = root.querySelector('.monster-unused-slot');
  if (unused) unused.innerHTML = unusedHtml(a);
  const m = marchFor(a.target);
  const from = root.querySelector('.monster-march-from');
  if (from) from.innerHTML = marchFromHtml(m);
  const used = root.querySelector('.monster-march-used');
  if (used) used.innerHTML = marchUsedHtml(m, a);
  for (const { key } of MARCH_POOLS) {
    const box = root.querySelector(`[data-field="march-${key}"]`);
    if (box && box !== focused) box.value = Number.isFinite(m.limits[key]) ? m.limits[key].toLocaleString() : '';
  }
  paintResults(root, a);
  saveDraft();
}

// ─── 1 · The target ──────────────────────────────────────────────

/** Load / save / delete one of the account's saved armies (target, troops, bonuses, counts). */
function presetsHtml() {
  const saved = ms.presets.map((p) => `<option value="${p.id}" ${ms.selectedPreset === String(p.id) ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  return `
    <div class="citadel-presets monster-presets">
      <label class="visually-hidden" for="monster-preset">${t('Load an army')}</label>
      <select id="monster-preset" class="input citadel-preset-select" data-mon="preset">
        <option value="">${ms.presets.length ? t('Load an army…') : t('No saved armies yet')}</option>
        ${saved}
      </select>
      <button type="button" class="btn btn-sm" data-mon-action="save">${t('Save army')}</button>
      ${ms.selectedPreset ? `<button type="button" class="btn btn-sm btn-ghost" data-mon-action="delete">${t('Delete')}</button>` : ''}
    </div>`;
}

function topCardHtml() {
  const target = currentTarget();
  const fam = target ? familyOf(target.name) : null;
  // Two selects, so neither gets long: the type (Common, Rare, Epic…), then the target of that type.
  const group = ms.families.find((g) => g.families.includes(fam)) ?? ms.families[0];
  const types = ms.families.map((g) => `<option value="${esc(g.group)}" ${g === group ? 'selected' : ''}>${esc(TARGET_GROUP_LABELS[g.group])}</option>`).join('');
  const families = (group?.families ?? []).map((f) => `<option value="${esc(f.name)}" ${f.name === target?.name ? 'selected' : ''}>${esc(tGame(f.name))}</option>`).join('');
  const levels = (fam?.levels ?? []).map((l) => `<option value="${l.level}" ${l.level === target?.level ? 'selected' : ''}>${esc(t('Level {n}', { n: l.level }))}</option>`).join('');
  const lvl = fam?.levels.find((l) => l.level === target?.level);
  const variants = lvl && lvl.variants.length > 1
    ? `<label class="monster-target-field"><span>${t('Version')}</span>
        <select class="input" data-mon="variant">${lvl.variants.map((v, i) => `<option value="${i}" ${v === target ? 'selected' : ''}>${esc(t('Version {n}', { n: i + 1 }))} · ${esc(v.army.map(([u, n]) => `${formatCount(n)} ${tGame(defOf(u)?.name ?? '')}`).join(', '))}</option>`).join('')}</select></label>`
    : '';
  const inside = target
    ? target.army.map(([u, n]) => `<span class="citadel-defender">${icon(u, 22, 'citadel-icon-sm')}<strong>${n.toLocaleString()}</strong> ${esc(unitName(u))}</span>`).join('')
    : '';
  return `
    <div class="ui-tile tool-tile citadel-top">
      <div class="ui-tile-head monster-top-head">
        <h2 class="citadel-step"><span class="citadel-step-num" aria-hidden="true">1</span>${t('Pick the target')}</h2>
        ${presetsHtml()}
      </div>
      <div class="monster-target-row">
        <label class="monster-target-field monster-target-type"><span>${t('Type')}</span>
          <select class="input" data-mon="type">${types}</select></label>
        <label class="monster-target-field monster-target-name"><span>${t('Target')}</span>
          <select class="input" data-mon="family">${families}</select></label>
        <label class="monster-target-field"><span>${t('Level')}</span>
          <select class="input" data-mon="level">${levels}</select></label>
        ${variants}
      </div>
      ${target ? `<p class="citadel-inside"><span class="citadel-inside-label">${t('Inside')}</span>${inside}</p>
        <p class="citadel-inside monster-led"><span class="citadel-inside-label">${t('Attack')}</span>${esc(ledByText(target))}</p>` : ''}
      ${lvl && lvl.variants.length > 1 ? `<p class="citadel-note muted-copy">${t('The game keeps more than one version of this level. Pick the one whose army you see on the map.')}</p>` : ''}
      <p class="citadel-note muted-copy monster-citadel-link">${t('Citadels are in {link}: it sizes the siege engine, the first striker and the cleanups the way citadels need.', { link: `<a href="#tools/citadel">${esc(t('Citadel'))}</a>` })}</p>
      ${levelsHtml(ms.levels, ms.gameLevels)}
      ${ms.presetsError ? `<p class="citadel-note tool-warn">${t('Your saved armies could not be loaded.')}</p>` : ''}
    </div>`;
}

const formatCount = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n.toLocaleString());

/** "Led by the Hero alone" … — who may lead an attack on the target (the game's own rule). */
function ledByText(target) {
  const n = target?.captains ?? 0;
  switch (targetCommand(target)) {
    case 'hero': return t('Led by the Hero alone: no captains.');
    case 'both': return tn(n, 'Led by the Hero, with up to {n} captain.', 'Led by the Hero, with up to {n} captains.');
    case 'captains': return tn(n, 'Led by {n} captain; the Hero can\'t attack it.', 'Led by up to {n} captains; the Hero can\'t attack it.');
    default: return '';
  }
}

// ─── 2 · Your army ───────────────────────────────────────────────

function bonusesNoteHtml() {
  const base = t('Type each troop\'s strength bonus from its card, read with the captains you will march with; health only where it says “needed”. Or fill them in from one of your shared battles, or let your latest battle suggest the army.');
  // A suggestion's baseline bonuses (the user's rule: obvious, and to be replaced, by hand or from a report).
  if (ms.rows.some((r) => r.baseline?.length)) {
    return `<div class="monster-bonus-note"><p class="citadel-note">${base}</p>
      <p class="citadel-note tool-warn citadel-baseline-note">⚠ ${esc(t('Marked bonuses are typical for players at your levels ({levels}), not yours: the counts are only a starting point. Replace them with your own — Fill in from a battle report, or type them from your troop cards.', { levels: levelsLabel(ms.levels) }))}</p></div>`;
  }
  if (!ms.bonusesAt) return `<p class="citadel-note monster-bonus-note">${base}</p>`;
  const stale = Date.now() - new Date(ms.bonusesAt).getTime() > STALE_MS;
  const when = esc(formatRelativeTime(ms.bonusesAt));
  const from = ms.bonusesNote
    ? t('Bonuses from {source}, {when}.', { source: esc(ms.bonusesNote), when })
    : ms.bonusesFrom
      ? t('Bonuses from the saved army “{name}”, saved {when}.', { name: esc(ms.bonusesFrom), when })
      : t('Bonuses entered {when}.', { when });
  return `<p class="citadel-note monster-bonus-note">${base} <span class="${stale ? 'tool-warn' : 'citadel-note-when'}">${stale ? '⚠ ' : ''}${from}</span></p>`;
}

/**
 * Which battle the suggested army came from, said plainly above the rows: the
 * player's latest, with its target, day and age (⚠ once it is older than
 * STALE_MS — troops trained or lost since aren't in it).
 */
function suggestedFromHtml() {
  const s = ms?.suggestedFrom;
  if (!s || !ms.rows.length) return '';
  const stale = Date.now() - new Date(s.at).getTime() > STALE_MS;
  const off = s.matched === false;
  // An epic battle for a plan against something else, or the other way round, with a
  // strength bonus against epic monsters (65 of 203 members, Nov 28 2026): say so.
  const p = ms.economy.find((x) => x.playerId === ms.suggestPlayer);
  const cur = currentTarget();
  const epicOff = typeof s.epic === 'boolean' && cur && s.epic !== (cur.cls === EPIC_CLASS) && p?.epicStrength > 0;
  const head = off ? t('Army from your latest battle, led differently from this attack')
    : s.lead === 'hero' ? t('Army from your latest Hero-led battle')
      : s.lead === 'captains' ? t('Army from your latest captain-led battle')
        : s.lead === 'both' ? t('Army from your latest battle led by the Hero with captains')
          : t('Army from your latest battle');
  const warn = stale || off || epicOff;
  return `<p class="monster-source ${warn ? 'is-stale' : ''}" role="status">
      <span class="monster-source-head">${warn ? '⚠' : '✓'} ${head}</span>
      <span class="monster-source-what">${esc(s.label)} · ${esc(formatRelativeTime(s.at))}${stale ? ` · ${t('troops trained or lost since then are not in it')}` : ''}</span>
      ${epicOff ? `<span class="monster-source-what">${esc(t('That battle and this target aren’t the same kind (one is an epic). {player} has +{pct}% strength against epic monsters only, so these bonuses may be off by up to that much: share a report against this kind of target.', {
    player: p.name || t('Unknown player'), pct: p.epicStrength.toLocaleString(),
  }))}</span>` : ''}
    </p>`;
}

/** T7 class of Epic squads and bosses (battle-data.ts). */
const EPIC_CLASS = 5;

/** Which of the viewer's linked players Suggest reads (only when there is more than one). */
function playerSelectHtml() {
  if ((ms?.ownPlayers?.length ?? 0) < 2) return '';
  const opts = ms.ownPlayers.map((p) => `<option value="${p.playerId}" ${p.playerId === ms.suggestPlayer ? 'selected' : ''}>${esc(playerName(p.name) || t('Unknown player'))} · ${esc(tn(p.battles, '{n} battle', '{n} battles'))}</option>`).join('');
  return `<label class="monster-player-field"><span class="visually-hidden">${esc(t('Player'))}</span>
    <select class="input" data-mon="player">${opts}</select></label>`;
}

function countModeHtml() {
  const btn = (mode, label, title) => `<button type="button" class="citadel-seg ${ms.countMode === mode ? 'is-active' : ''}" data-mon-action="count-mode" data-mode="${mode}" aria-pressed="${ms.countMode === mode}" title="${esc(title)}">${label}</button>`;
  return `
    <div class="citadel-count-mode" role="group" aria-label="${esc(t('Counts'))}">
      <span class="citadel-count-mode-label">${t('Counts')}</span>
      ${btn('auto', t('Auto'), t('The simulator searches the counts that win with the fewest losses, with a 3% safety margin on your bonuses'))}
      ${btn('manual', t('Manual'), t('You type the counts yourself'))}
    </div>`;
}

/** A whole number as typed: "160,712", "160.712" and "160 712" all read 160712; null when empty. */
const parseWhole = (raw) => {
  const digits = String(raw ?? '').replace(/[^\d]/g, '');
  return digits ? Math.min(Number(digits), 1e12) : null;
};

/**
 * What the march holds (marchFor): Leadership, Dominance and Authority, each
 * typed over or from the player's leaders, where they came from, and what the
 * army takes of them.
 */
function marchHtml(target, a = null) {
  if (!target) return '';
  const m = marchFor(target);
  const fields = MARCH_POOLS.map(({ key, label }) => `
    <label class="monster-march-field"><span>${esc(tGame(label))}</span>
      <input type="text" inputmode="numeric" autocomplete="off" spellcheck="false" class="input citadel-num" data-field="march-${key}"
        value="${Number.isFinite(m.limits[key]) ? m.limits[key].toLocaleString() : ''}" placeholder="${esc(t('no limit'))}"></label>`).join('');
  return `
    <div class="monster-march" role="group" aria-label="${esc(t('Your march holds'))}">
      <span class="monster-march-head">${t('Your march holds')}</span>
      <div class="monster-march-fields">${fields}</div>
      <p class="citadel-note monster-march-from">${marchFromHtml(m)}</p>
      <p class="citadel-note monster-march-used">${marchUsedHtml(m, a)}</p>
    </div>`;
}

/** Where the march's numbers came from: typed, or the leaders and the city's bonuses. */
function marchFromHtml(m) {
  const typed = Object.keys(m.typed).length > 0;
  const reset = typed && m.game ? ` <button type="button" class="btn btn-sm btn-ghost" data-mon-action="march-reset">${t('↺ From my captains')}</button>` : '';
  if (typed) return `${esc(t('Typed by you.'))}${reset}`;
  if (!m.game) return esc(t('Type what your march holds to keep the counts sendable.'));
  const leaders = m.game.leaders.map((l) => (l.id === 1 ? t('your Hero (level {level})', { level: l.level }) : t('{captain} (level {level})', { captain: tGame(l.name ?? ''), level: l.level }))).join(', ');
  const bonus = m.player?.march?.bonus ?? {};
  const bonuses = MARCH_POOLS.map(({ field, label }) => `${tGame(label)} +${(Number(bonus[field]) || 0).toLocaleString()}%`).join(', ');
  return esc(t('From {leaders}, with your city’s bonuses: {bonuses} (research, VIP and the dragon), read {day}.', { leaders, bonuses, day: m.player?.day ?? '?' }));
}

/** "160,320 of 160,712 Leadership · …" for the counts on the page; amber past a limit. */
function marchUsedHtml(m, a = null) {
  if (a?.auto && (a.pending || a.failed)) return '';
  const rows = ms.rows.filter((r) => r.count > 0);
  if (!rows.length) return '';
  const used = marchUsed(rows.map((r) => ({ def: defOf(r.unitId), count: r.count })));
  const parts = MARCH_POOLS.filter(({ key }) => used[key] > 0 || Number.isFinite(m.limits[key])).map(({ key, label }) => {
    const over = Number.isFinite(m.limits[key]) && used[key] > m.limits[key];
    const text = Number.isFinite(m.limits[key])
      ? t('{used} of {limit} {pool}', { used: Math.round(used[key]).toLocaleString(), limit: m.limits[key].toLocaleString(), pool: tGame(label) })
      : `${Math.round(used[key]).toLocaleString()} ${tGame(label)}`;
    return over ? `<span class="tool-warn">⚠ ${esc(text)}</span>` : esc(text);
  });
  return parts.length ? `${esc(t('This army takes:'))} ${parts.join(' · ')}` : '';
}

function eventFieldHtml(target) {
  if (!target || !eventOn(target)) return '';
  return `
    <label class="monster-event-field">
      <span>${t('Extra strength against these event monsters %')}</span>
      <input type="text" inputmode="decimal" autocomplete="off" spellcheck="false" class="input citadel-num" data-field="eventPct"
        value="${esc(fmtBonus(ms.eventPct))}" placeholder="0">
      <small class="muted-copy">${t('Some events give your army extra strength against their own monsters (+450% on Epic Fenrir squads in Nov 2026). A battle against this target fills it in.')}</small>
    </label>`;
}

function unusedHtml(a) {
  if (!a.auto || a.pending || a.failed || a.strengthMissing.length) return '';
  const n = ms.rows.filter((r) => r.count === 0).length;
  return n ? `<button type="button" class="btn btn-sm btn-ghost" data-mon-action="drop-unused">${tn(n, 'Remove the troop not needed', 'Remove the {n} troops not needed')}</button>` : '';
}

function armyCardHtml(a) {
  const rows = ms.rows.map((r, i) => rowHtml(r, i, a)).join('');
  return `
    <div class="ui-tile tool-tile citadel-army">
      <div class="ui-tile-head">
        <h2 class="citadel-step"><span class="citadel-step-num" aria-hidden="true">2</span>${t('Your army')}<span class="citadel-step-hint">${t('you fill this in')}</span></h2>
        ${countModeHtml()}
      </div>
      <div class="tool-tile-body">
        ${bonusesNoteHtml()}
        ${suggestedFromHtml()}
        <div class="citadel-from-report monster-army-actions">
          <span class="monster-player-slot">${playerSelectHtml()}</span>
          <button type="button" class="btn btn-sm btn-primary" data-mon-action="suggest">${t('Suggest an army from my latest battle')}</button>
          <button type="button" class="btn btn-sm" data-mon-action="suggest-levels">${t('Suggest troops for my levels')}</button>
          <button type="button" class="btn btn-sm" data-mon-action="from-report">${t('Fill in from a battle report')}</button>
        </div>
        ${eventFieldHtml(a.target)}
        ${marchHtml(a.target, a)}
        <p class="citadel-note citadel-count-note">${a.auto
          ? t('Counts: searched by the simulator for the fewest losses with your troops and bonuses. Monsters and mercenaries are kept alive wherever any count can do it. Wins even with every bonus 3% lower. A suggested troop never goes above what your latest battle had.')
          : t('Counts: you type them.')}</p>
        ${ms.rows.length ? `
          <div class="citadel-rows" role="list">
            <div class="citadel-row citadel-row-head" aria-hidden="true">
              <span class="citadel-head-troop">${t('Troop')}</span>
              <span>${t('Count')}<small>${a.auto ? t('worked out') : t('you type')}</small></span>
              <span>${t('Strength %')}<small>${t('from the troop card')}</small></span>
              <span>${t('Health %')}<small>${t('only if hit')}</small></span>
              <span></span>
            </div>
            ${rows}
          </div>` : `<p class="citadel-empty muted-copy">${t('Add the troops you will send, or let your latest battle suggest an army.')}</p>`}
        <div class="citadel-add">
          <button type="button" class="btn btn-sm citadel-add-btn" data-pick="add" aria-haspopup="listbox" aria-expanded="false" aria-label="${esc(t('Add a troop'))}">${t('+ Add a troop…')}</button>
          <span class="monster-unused-slot">${unusedHtml(a)}</span>
        </div>
      </div>
    </div>`;
}

function rowNote(i, a) {
  const r = ms.rows[i];
  const d = defOf(r?.unitId);
  if (!d) return '';
  const notes = [];
  const lvl = unitLevel(d);
  if (lvl && !tierUnlocked(lvl, ms.levels)) notes.push(t('needs {kind} {n}', { kind: levelKindLabel(lvl[0]), n: lvl[1] }));
  if (r.cap !== null && r.cap !== undefined) notes.push(t('{n} in your latest battle', { n: r.cap.toLocaleString() }));
  if (a.auto && !a.pending && !a.failed && !a.strengthMissing.length && r.count === 0) notes.push(t('none needed'));
  return notes.join(' · ');
}

function rowHtml(r, i, a) {
  const name = unitName(r.unitId);
  const countUnknown = a.auto && (a.pending || a.failed || a.strengthMissing.length > 0 || r.strengthPct === null);
  const field = (key, value, label, { cls = '', placeholder = '', readonly = false, title = '' } = {}) => `
    <label class="citadel-field" data-label="${esc(label)}">
      <span class="visually-hidden">${esc(t('{troop}: {field}', { troop: name, field: label }))}</span>
      <input ${key === 'count' ? 'type="number" step="1" min="0" inputmode="numeric"' : 'type="text" inputmode="decimal" autocomplete="off" spellcheck="false"'}
        class="input citadel-num ${cls}" data-row="${i}" data-field="${key}"
        value="${key === 'count' ? (value ?? '') : esc(fmtBonus(value))}" placeholder="${esc(placeholder)}" ${readonly ? 'readonly tabindex="-1"' : ''} ${title ? `title="${esc(title)}"` : ''}>
    </label>`;
  const health = a.healthNeeded.has(i) ? t('needed') : a.both ? t('not hit') : t('if hit');
  return `
    <div class="citadel-row" role="listitem" data-row="${i}">
      <span class="citadel-troop">
        <button type="button" class="citadel-troop-btn" data-pick="${i}" aria-haspopup="listbox" aria-expanded="false" aria-label="${esc(t('{troop}: change troop', { troop: name }))}">
          ${icon(r.unitId, 36, 'citadel-icon')}
          <span class="citadel-troop-text"><span class="citadel-troop-name">${esc(name)}${unitTagHtml(r.unitId)}</span><span class="citadel-troop-note" data-note-row="${i}">${esc(rowNote(i, a))}</span></span>
          <span class="citadel-caret" aria-hidden="true"></span>
        </button>
      </span>
      ${field('count', countUnknown ? '' : r.count, t('Count'), a.auto
        ? { cls: 'is-auto', placeholder: a.pending ? '…' : '—', readonly: true, title: t('Searched by the simulator from your bonuses. Switch Counts to Manual to change it.') }
        : { placeholder: '0' })}
      ${field('strengthPct', r.strengthPct, t('Strength %'), {
        cls: a.strengthMissing.includes(i) ? 'is-missing' : r.baseline?.includes('strengthPct') ? 'is-baseline' : '',
        placeholder: t('from card'),
        title: r.baseline?.includes('strengthPct') ? t('Typical for your levels, not yours: replace it with your own bonus.') : '',
      })}
      ${field('healthPct', r.healthPct, t('Health %'), {
        cls: a.healthNeeded.has(i) ? 'is-missing' : r.baseline?.includes('healthPct') ? 'is-baseline' : '',
        placeholder: health,
        title: r.baseline?.includes('healthPct') ? t('Typical for your levels, not yours: replace it with your own bonus.') : '',
      })}
      <span class="citadel-row-actions">
        <button type="button" class="citadel-icon-btn is-remove" data-mon-action="remove" data-row="${i}" aria-label="${esc(t('Remove {troop}', { troop: name }))}">✕</button>
      </span>
    </div>`;
}

// ─── 3 · Result ──────────────────────────────────────────────────

const view = {
  name: (id) => unitName(id),
  icon: (id, side, size) => icon(id, size, 'citadel-icon-sm'),
  roundEnemy: (n) => t('Round {n} — the monsters strike first', { n }),
};

function paintResults(root, a) {
  const el = root.querySelector('.citadel-results');
  if (!el) return;
  if (!ms.rows.length || !a.target) {
    el.innerHTML = '';
    return;
  }
  const title = `<h2 class="citadel-step citadel-result-title"><span class="citadel-step-num" aria-hidden="true">3</span>${t('Result')}<span class="citadel-step-hint">${t('worked out as you type')}</span></h2>`;
  const asks = [];
  if (a.strengthMissing.length) {
    asks.push(t('Enter the strength bonus for: {troops}.', { troops: a.strengthMissing.map((i) => `<strong>${esc(unitName(ms.rows[i].unitId))}</strong>`).join(', ') }));
  }
  for (const [i, why] of a.healthNeeded) {
    asks.push(t('Enter the health bonus for {troop}: it gets hit by {attackers}.', {
      troop: `<strong>${esc(unitName(ms.rows[i].unitId))}</strong>`,
      attackers: why.map((n) => esc(tGame(n))).join(', '),
    }));
  }
  if (asks.length) {
    el.innerHTML = `${title}<div class="ui-tile tool-tile citadel-waiting">${asks.map((x) => `<p>${x}</p>`).join('')}
      <p class="muted-copy">${t('The result needs these from your own troop cards — they decide every number.')}</p></div>`;
    return;
  }
  if (a.pending) {
    // aria-live off: the results area announces changes, and the bar moves a few hundred times.
    el.innerHTML = `${title}<div class="ui-tile tool-tile citadel-waiting" aria-live="off">${progressHtml(ms.progress)}</div>`;
    return;
  }
  if (a.failed) {
    el.innerHTML = `${title}<div class="ui-tile tool-tile citadel-waiting is-bad">
      <p>${Object.values(marchFor(a.target).limits).some(Number.isFinite)
    ? t('These troops can’t beat {target} in one attack in both coin flips within what your march holds.', { target: `<strong>${esc(tGame(a.target.name))}</strong>` })
    : t('These troops can\'t beat {target} in one attack in both coin flips, even with all you sent.', { target: `<strong>${esc(tGame(a.target.name))}</strong>` })}</p>
      <p class="muted-copy">${a.target.cls === EPIC_CLASS || !Object.values(marchFor(a.target).limits).some(Number.isFinite)
    ? t('Epic squads and bosses are hit many times, by many players. Switch Counts to Manual to see what one attack of yours does, or size the stacks in Tools → Stacks.')
    : t('It would take stronger troops or bonuses, or leaders who lead more. Switch Counts to Manual to see what one attack of yours does.')}</p>
      <p><button type="button" class="btn btn-sm" data-mon-action="count-mode" data-mode="manual">${t('Switch to Manual')}</button></p></div>`;
    return;
  }
  if (!a.both) {
    el.innerHTML = `${title}<div class="ui-tile tool-tile citadel-waiting"><p>${t('Enter how many of each troop you send.')}</p></div>`;
    return;
  }
  const lostOf = (res) => res.army.reduce((x, s) => x + s.lost, 0);
  const avg = Math.round(((lostOf(a.both.you) + lostOf(a.both.enemy)) / 2) * 10) / 10;
  const youTitle = t('If you strike first');
  const enemyTitle = t('If the monsters strike first');
  const shown = a.both[ms.logOpener] ?? a.both.enemy;
  el.innerHTML = `<div class="citadel-result-head">${title}
      <button type="button" class="btn btn-primary citadel-march-btn" data-mon-action="march">${t('March list')}</button>
    </div>
    <div class="citadel-outcomes">
      ${outcomeHtml(a.both.you, { title: youTitle, opener: 'you', selected: ms.logOpener === 'you', view, action: 'mon-action', costs: lossCostsHtml(costOf(a.both.you)) })}
      ${outcomeHtml(a.both.enemy, { title: enemyTitle, opener: 'enemy', selected: ms.logOpener !== 'you', view, action: 'mon-action', costs: lossCostsHtml(costOf(a.both.enemy)) })}
    </div>
    <p class="citadel-avg muted-copy">${t('Who strikes first is a coin flip. Average: {lost}.', { lost: avg === 0 ? t('no losses') : tn(avg, '{n} troop lost', '{n} troops lost', { n: avg.toLocaleString() }) })}
      ${t('Luck (double damage, hitting two squads, a blocked strike) is not included.')}</p>
    ${lostOf(a.both.you) || lostOf(a.both.enemy)
    ? pricesNoteHtml(ms.economy, ms.economy.some((x) => x.playerId === ms.suggestPlayer) ? ms.suggestPlayer : ms.economy[0]?.playerId ?? null, {
      revived: [a.both.you, a.both.enemy].some((res) => costOf(res).gold > 0),
    })
    : ''}
    ${strikeLogHtml(shown, { title: ms.logOpener === 'you' ? youTitle : enemyTitle, view, sectionKey: 'tools-monsters-log' })}`;
}

function howItWorksHtml() {
  return `
    <details class="ui-fold" data-section-key="tools-monsters-howto">
      <summary class="ui-fold-head"><h2 class="ui-tile-title">${t('How this works')}</h2></summary>
      <div class="ui-fold-body tool-howto">
        <ul>
          <li>${t('<strong>The target.</strong> Every monster army and every unit\'s strength, health and “vs” features come from the game\'s own files, read again after every game patch. Monsters fight at exactly those numbers.')}</li>
          <li>${t('<strong>The fight.</strong> The same rules as Tools → Citadel, checked against over 370,000 strikes of the clan\'s shared battle reports: the strongest stack acts first, each stack hits where it deals the most damage, and wounds stay all battle.')}</li>
          <li>${t('<strong>Suggest an army.</strong> Your latest shared battle tells which troops you have now, how many, and their bonuses with the captains you marched with. Share a report before you plan. The search picks counts from that army for the fewest losses; monsters and mercenaries are kept alive wherever it can.')}</li>
          <li>${t('<strong>Suggest troops for my levels.</strong> With no battle to go by: every line at the best tiers your levels unlock and the two strongest monsters, sized by the search. Bonuses start at what is typical for your levels, marked until you replace them with your own.')}</li>
          <li>${t('<strong>Your march.</strong> Counts never take more {leadership}, {dominance} or {authority} than your march holds: the leaders this attack allows (your Hero, your strongest captains) at their levels, with your city’s bonuses (research, VIP and the dragon). Type over them if your march holds something else.', { leadership: tGame('Leadership'), dominance: tGame('Dominance'), authority: tGame('Authority') })}</li>
          <li>${t('<strong>Epic squads and bosses</strong> are not killed in one attack. Manual counts show what your attack does: what you lose, in what order, and how much of the army it kills.')}</li>
        </ul>
        <p class="muted-copy">${t('Not included: luck, the 10% less damage Corruption monsters take, and Exiles\' Grove, whose defenders don\'t fight at their listed numbers.')}</p>
      </div>
    </details>`;
}

// ─── Events ──────────────────────────────────────────────────────

function onInput(e) {
  const el = e.target;
  if (!(el instanceof HTMLInputElement) || !el.dataset.field || el.readOnly) return;
  const root = el.closest('.monster-tool');
  const raw = el.value.trim();
  if (/,/.test(raw)) ms.decimalComma = true;
  else if (/\./.test(raw)) ms.decimalComma = false;
  if (el.dataset.field === 'eventPct') {
    const v = parseBonus(raw);
    ms.eventPct = v === null ? null : Math.min(Math.max(v, 0), 1_000_000);
    refresh(root);
    return;
  }
  if (el.dataset.field.startsWith('march-')) {
    // What the march holds, typed for this way of leading; cleared, the leaders' own number is back.
    const key = el.dataset.field.slice(6);
    const shape = marchShape(currentTarget());
    const one = { ...(ms.marchTyped[shape] ?? {}) };
    const v = parseWhole(raw);
    if (v === null) delete one[key];
    else one[key] = v;
    if (Object.keys(one).length) ms.marchTyped[shape] = one;
    else delete ms.marchTyped[shape];
    refresh(root);
    return;
  }
  const row = ms.rows[Number(el.dataset.row)];
  if (!row) return;
  if (el.dataset.field === 'count') {
    const n = Math.floor(Number(raw));
    row.count = raw === '' || !Number.isFinite(n) || n < 0 ? 0 : Math.min(n, 100_000_000);
  } else {
    const v = parseBonus(raw);
    row[el.dataset.field] = v === null ? null : Math.min(Math.max(v, -100), 1_000_000);
    // The player's own number now: no longer the baseline.
    if (row.baseline?.length) row.baseline = row.baseline.filter((f) => f !== el.dataset.field);
    ms.bonusesAt = new Date().toISOString();
    ms.bonusesNote = null;
    ms.bonusesFrom = null;
  }
  refresh(root);
}

function onChange(e) {
  const el = e.target;
  const root = el.closest('.monster-tool');
  if (el instanceof HTMLSelectElement && el.hasAttribute('data-level-player')) {
    // Another of the account's players here: their levels from their research.
    const state = ms;
    loadGameLevels(el.value).then((game) => {
      if (ms !== state || !game) return;
      ms.gameLevels = game;
      ms.levels = withGameLevels(ms.levels, game);
      paintAll(root);
      root.querySelector('[data-level-player]')?.focus();
    });
    return;
  }
  if (el instanceof HTMLSelectElement && applyLevelChange(ms.levels, el)) {
    paintAll(root);
    root.querySelector(`[data-level-kind="${el.dataset.levelKind}"]`)?.focus();
    const state = ms;
    saveLevelChange(ms.levels, ms.gameLevels, ms.accountLevels).then((saved) => { if (ms === state) ms.levels = saved; });
    return;
  }
  if (el instanceof HTMLSelectElement && el.hasAttribute('data-price-player')) {
    // Another linked player's prices — the same player Suggest reads (their discounts can change the counts).
    ms.suggestPlayer = Number(el.value) || null;
    takeDiscounts();
    saveDraft();
    paintAll(root);
    root.querySelector('[data-price-player]')?.focus();
    return;
  }
  if (el instanceof HTMLSelectElement && el.dataset.mon === 'preset') {
    ms.selectedPreset = el.value;
    if (el.value) applyPreset(el.value);
    paintAll(root);
    root.querySelector('[data-mon="preset"]')?.focus();
    return;
  }
  if (el instanceof HTMLSelectElement && el.dataset.mon) {
    const which = el.dataset.mon;
    if (which === 'type') {
      // The type's first target, at the level nearest the one picked before.
      const fam = ms.families.find((g) => g.group === el.value)?.families[0];
      if (!fam) return;
      ms.target = { name: fam.name, level: nearestLevel(fam, ms.target?.level ?? fam.levels[0].level), variant: 0 };
    } else if (which === 'family') {
      const fam = familyOf(el.value);
      if (!fam) return;
      // Keep the level when the new family has it, else the nearest one.
      ms.target = { name: fam.name, level: nearestLevel(fam, ms.target?.level ?? fam.levels[0].level), variant: 0 };
    } else if (which === 'level') {
      ms.target = { ...ms.target, level: Number(el.value), variant: 0 };
    } else if (which === 'player') {
      ms.suggestPlayer = Number(el.value) || null;
      // Their training discounts price the losses (the search re-runs when they differ).
      takeDiscounts();
      saveDraft();
      paintAll(root);
      root.querySelector('[data-mon="player"]')?.focus();
      return;
    } else if (which === 'variant') {
      ms.target = { ...ms.target, variant: Number(el.value) || 0 };
    }
    saveDraft();
    paintAll(root);
    root.querySelector(`[data-mon="${which}"]`)?.focus();
    return;
  }
  if (el instanceof HTMLInputElement && el.dataset.field && !el.readOnly) {
    if (el.dataset.field === 'eventPct') el.value = fmtBonus(ms.eventPct);
    else if (el.dataset.field.startsWith('march-')) {
      const v = marchFor(currentTarget()).limits[el.dataset.field.slice(6)];
      el.value = Number.isFinite(v) ? v.toLocaleString() : '';
    } else {
      const row = ms.rows[Number(el.dataset.row)];
      if (row) el.value = el.dataset.field === 'count' ? String(row.count ?? '') : fmtBonus(row[el.dataset.field]);
    }
  }
}

async function onClick(e) {
  if (e.target.closest('[data-level-reset]')) {
    // Back to the levels the game read for the player.
    const root = e.target.closest('.monster-tool');
    ms.levels = withGameLevels(ms.levels, ms.gameLevels);
    paintAll(root);
    root.querySelector('[data-level-kind="g"]')?.focus();
    return;
  }
  const pick = e.target.closest('[data-pick]');
  if (pick) {
    openPicker(pick.closest('.monster-tool'), pick, pick.dataset.pick === 'add' ? 'add' : Number(pick.dataset.pick));
    return;
  }
  const btn = e.target.closest('[data-mon-action]');
  if (!btn) return;
  const root = btn.closest('.monster-tool');
  const action = btn.dataset.monAction;
  if (action === 'count-mode') {
    ms.countMode = btn.dataset.mode === 'manual' ? 'manual' : 'auto';
    saveDraft();
    paintAll(root);
  } else if (action === 'remove') {
    ms.rows.splice(Number(btn.dataset.row), 1);
    saveDraft();
    paintAll(root);
  } else if (action === 'drop-unused') {
    ms.rows = ms.rows.filter((r) => r.count > 0);
    saveDraft();
    paintAll(root);
  } else if (action === 'log') {
    ms.logOpener = btn.dataset.opener === 'you' ? 'you' : 'enemy';
    paintResults(root, analyze(root));
    const log = root.querySelector('.citadel-log');
    if (log) log.open = true;
    root.querySelector(`.citadel-outcome-pick[data-opener="${ms.logOpener}"]`)?.focus();
  } else if (action === 'march') {
    openMarchList(root);
  } else if (action === 'from-report') {
    await fillFromReport(root);
  } else if (action === 'suggest') {
    await suggestArmy(root, btn);
  } else if (action === 'march-reset') {
    delete ms.marchTyped[marchShape(currentTarget())];
    saveDraft();
    paintAll(root);
    root.querySelector('[data-field="march-lead"]')?.focus();
  } else if (action === 'suggest-levels') {
    await suggestForLevels(root);
  } else if (action === 'save') {
    await savePreset(root);
  } else if (action === 'delete') {
    await deletePreset(root);
  }
}

// ─── From the player's battles ───────────────────────────────────

/** Pick one battle: an empty army takes that battle's whole army and target; otherwise the rows' bonuses are filled. */
async function fillFromReport(root) {
  const title = t('Fill in from a battle report');
  const picked = await pickBattleReport({
    title,
    intro: t('The bonuses the game used in a battle: pick the player, then the battle. With no troops added yet, the battle\'s whole army and its target are taken, so you can replay it.'),
  });
  if (!picked || !ms) return;
  const { report, reports } = picked;
  const res = bonusesFromBattle(report, reports, ms.defs);
  const target = targetOfReport(ms.data, report.target?.staticId);
  let filled = 0;
  if (!ms.rows.length) {
    const sent = new Map();
    for (const tr of report.troops ?? []) {
      const id = String(tr.unit);
      if (defOf(id)?.kind) sent.set(id, (sent.get(id) ?? 0) + (tr.count || 0));
    }
    ms.suggestedFrom = null;
    ms.rows = [...sent].map(([unitId, count]) => ({
      unitId, count, strengthPct: res.found.get(unitId)?.strengthPct ?? null, healthPct: res.found.get(unitId)?.healthPct ?? null, cap: null,
    }));
    filled = ms.rows.length;
    if (target) {
      const fam = familyOf(target.name);
      const lvl = fam?.levels.find((l) => l.level === target.level);
      ms.target = { name: target.name, level: target.level, variant: Math.max(0, lvl?.variants.indexOf(target) ?? 0) };
    }
    ms.countMode = 'manual';
  } else {
    for (const row of ms.rows) {
      const v = res.found.get(row.unitId);
      if (!v) continue;
      if (v.strengthPct !== null) row.strengthPct = v.strengthPct;
      if (v.healthPct !== null) row.healthPct = v.healthPct;
      // The report's numbers replace a suggestion's baseline.
      if (row.baseline?.length) row.baseline = row.baseline.filter((f) => v[f] === null || v[f] === undefined);
      filled++;
    }
  }
  const cur = currentTarget();
  if (res.eventPct !== null && cur && target?.name === cur.name && eventOn(cur)) ms.eventPct = Math.max(0, res.eventPct);
  if (!filled) {
    await notify(t('None of the troops in your army fought in that battle, or the report doesn’t show their bonuses.'), title);
    return;
  }
  // A battle led otherwise (the Hero instead of captains, or the other way) had other bonuses.
  const ledOtherwise = cur && report.led && battleCommand(report.led) !== targetCommand(cur);
  ms.bonusesFrom = null;
  ms.bonusesAt = report.at;
  ms.bonusesNote = `${reportChoiceLabel(report)}${report.attacker?.name ? ` · ${report.attacker.name}` : ''}`;
  ms.search = null;
  saveDraft();
  paintAll(root);
  notify([
    tn(filled, 'Filled in {n} troop from the battle report.', 'Filled in {n} troops from the battle report.'),
    ...(res.gapsFrom ? [t('This battle shows no troop exactly, so the part every card has beyond the report came from the battle {battle}.', { battle: reportChoiceLabel(res.gapsFrom) })] : []),
    ...(ledOtherwise ? [t('That battle was led differently from an attack on {target}, so its bonuses may not be the ones you will have: check them.', { target: tGame(cur.name) })] : []),
  ].join(' '), title);
}

/** Every troop of the chosen player's latest battle, capped at what it had, sized by the search. */
async function suggestArmy(root, btn) {
  const title = t('Suggest an army from my latest battle');
  btn.disabled = true;
  let res = null;
  try {
    // That player's battles only: several linked accounts have different armies.
    res = ms.suggestPlayer ? await loadReportArmies(String(ms.suggestPlayer)) : await api('/tools/report-armies');
  } catch (err) {
    if (err?.name === 'UnauthenticatedError' || err?.name === 'AbortError') throw err;
  } finally {
    btn.disabled = false;
  }
  if (!ms || !root.isConnected) return;
  if (!res || !Array.isArray(res.reports)) {
    await notify(t('The battle reports could not be loaded.'), title);
    return;
  }
  if (!res.linked) {
    await notify(t('Your account isn\'t linked to a game player yet. Ask an admin for an invite code, or use “Fill in from a battle report” to pick anyone\'s battle.'), title);
    return;
  }
  const mine = res.reports.filter((r) => (ms.suggestPlayer ? r.attacker?.playerId === ms.suggestPlayer : res.players.some((p) => p.own && p.playerId === r.attacker?.playerId)));
  if (!mine.length) {
    await notify(t('No battle of yours from the last {days} days has been read yet. Share a report in the clan chat, or send it to the scanner account in a private message; it is read within a few minutes.', { days: res.windowDays ?? 7 }), title);
    return;
  }
  // The latest battle alone (the user's rule, Nov 28 2026): what the player
  // has NOW — troops of a week ago may be gone. Share a report before
  // planning. The other battles only fill what it can't show (within a day).
  // The latest battle LED THE WAY THIS TARGET IS (the user, Nov 28 2026): a
  // Rare squad's march is the Hero's, a Common squad's a captain's, and their
  // bonuses and leadership differ — so a player shares one report of each.
  // A Hero-with-captains target takes a Hero-led battle when it has no exact
  // match. With none at all, the latest battle, said so.
  const cur = currentTarget();
  const want = targetCommand(cur);
  const ledAs = (r) => battleCommand(r.led);
  const matched = mine.find((r) => ledAs(r) === want) ?? (want === 'both' ? mine.find((r) => r.led?.hero) : undefined) ?? null;
  const latest = matched ?? mine[0];
  // Gaps are filled only from battles led the same way (the same bonuses).
  const context = mine.filter((r) => ledAs(r) === ledAs(latest));
  const rows = armyFromBattles([latest], ms.defs, context);
  if (!rows.length) {
    await notify(t('Your latest battle shows no troops this page can use.'), title);
    return;
  }
  ms.rows = rows.map((r) => ({ unitId: r.unitId, count: r.cap, strengthPct: r.strengthPct, healthPct: r.healthPct, cap: r.cap }));
  if (cur && eventOn(cur) && targetOfReport(ms.data, latest.target?.staticId)?.name === cur.name) {
    const v = bonusesFromBattle(latest, context, ms.defs).eventPct;
    if (v !== null) ms.eventPct = Math.max(0, v);
  }
  ms.countMode = 'auto';
  ms.search = null;
  ms.bonusesAt = latest.at;
  ms.bonusesNote = `${reportChoiceLabel(latest)}${latest.attacker?.name ? ` · ${latest.attacker.name}` : ''}`;
  ms.bonusesFrom = null;
  ms.suggest = null;
  ms.suggestedFrom = {
    label: ms.bonusesNote, at: latest.at, lead: ledAs(latest), matched: !!matched || !cur,
    // Whether that battle was against an epic (class 5): a player's strength against epic monsters is a bonus of its own.
    epic: targetOfReport(ms.data, latest.target?.staticId)?.cls === EPIC_CLASS,
  };
  saveDraft();
  paintAll(root);
  if (cur && !matched) {
    await notify(t('{target}: {how} None of your battles of the last week was led that way, so this is your latest battle, led differently: its bonuses and how many troops you can send may not be what this attack has. Share a report of an attack led that way.', {
      target: tGame(cur.name), how: ledByText(cur),
    }), title);
  }
}

// ─── For the player's levels ─────────────────────────────────────

/** Citadel's troop ids ↔ this page's unit ids (the same game units, matched by name and strength). */
let troopMap = null;
function troopUnits() {
  if (troopMap?.defs === ms.defs) return troopMap;
  const byName = new Map(ms.troops.map((d) => [`${String(d.name).toLowerCase()}|${d.str}`, d.id]));
  const toUnit = new Map();
  const toTroop = new Map();
  for (const tr of TROOPS) {
    const id = byName.get(`${tr.name.toLowerCase()}|${tr.str}`);
    if (!id) continue;
    toUnit.set(tr.id, id);
    toTroop.set(id, tr.id);
  }
  troopMap = { defs: ms.defs, toUnit, toTroop };
  return troopMap;
}

/**
 * "Suggest troops for my levels" (lib/troop-suggest.js, as Tools → Citadel):
 * every line at the best tiers the levels unlock and the two strongest
 * monsters — no siege engines, which only matter against walls — sized by the
 * search; what it sizes to 0 is dropped (finishSuggestion). Bonuses carry over
 * from the rows on the page (the same troop or its bonus family), else start at
 * the baseline for the levels, marked. Mercenaries (the user's rule): only the
 * ones already on the page, with what the player has of them, and only where
 * they lose nothing.
 */
async function suggestForLevels(root) {
  const title = t('Suggest troops for my levels');
  if (!levelsSet(ms.levels)) {
    await notify(t('Set all four of your levels first (Guardsmen, Specialists, Monsters, Engineers, above): the suggestion uses only troops they unlock.'), title);
    root.querySelector('[data-level-kind]')?.focus();
    return;
  }
  if (ms.rows.length && !(await confirmDialog(t('Replace your army with troops suggested for {levels}? Bonuses you have for the same troops carry over.', { levels: levelsLabel(ms.levels) }), title))) return;
  const { toUnit, toTroop } = troopUnits();
  const isMerc = (r) => defOf(r.unitId)?.kind === 'mercenaries';
  const keep = ms.rows.filter((r) => !isMerc(r) && toTroop.has(r.unitId))
    .map((r) => ({ troopId: toTroop.get(r.unitId), strengthPct: r.strengthPct, healthPct: r.healthPct, baseline: r.baseline ?? [] }));
  const suggested = (suggestRows(ms.levels, keep) ?? [])
    .filter((r) => !troopById(r.troopId)?.siegeEngine && toUnit.has(r.troopId))
    .map((r) => ({ unitId: toUnit.get(r.troopId), count: 0, strengthPct: r.strengthPct, healthPct: r.healthPct, cap: null, baseline: r.baseline }));
  const mercs = ms.rows.filter(isMerc).map((r) => ({ ...r, count: 0, baseline: [] }));
  const rows = [...suggested, ...mercs];
  if (!rows.length) return;
  ms.rows = rows;
  ms.countMode = 'auto';
  ms.search = null;
  ms.selectedPreset = '';
  ms.suggestedFrom = null;
  ms.bonusesFrom = null;
  ms.suggest = { mercCheck: mercs.length > 0 };
  saveDraft();
  paintAll(root);
}

/**
 * A suggestion's search is done. Mercenaries stay only where they lose nothing
 * in either coin flip (the user's rule) — else they go and the search runs
 * again without them; then the rows sized to 0 go. Returns whether it repainted.
 */
function finishSuggestion(root, res, target) {
  const s = ms.suggest;
  ms.suggest = null;
  if (!s || !res.ok) return false;
  const isMerc = (r) => defOf(r.unitId)?.kind === 'mercenaries';
  if (s.mercCheck && ms.rows.some((r, i) => isMerc(r) && res.counts[i] > 0)) {
    const both = simulateBothArmies({
      mine: ms.rows.map((r, index) => ({ def: rowDef(r, target), count: res.counts[index], strengthPct: r.strengthPct, healthPct: r.healthPct ?? 0, index })),
      theirs: enemyArmy(target),
    });
    const mercLost = [both.you, both.enemy].some((f) => f.army.some((x) => x.lost > 0 && isMerc(ms.rows[x.index] ?? {})));
    if (mercLost) {
      ms.rows = ms.rows.filter((r) => !isMerc(r));
      ms.search = null;
      ms.suggest = { mercCheck: false };
      saveDraft();
      paintAll(root);
      return true;
    }
  }
  const kept = keepSized(ms.rows, res.counts);
  if (kept.rows.length) {
    ms.rows = kept.rows;
    ms.search = { key: searchKey(target), ok: true, counts: ms.rows.map((r) => r.count) };
  }
  saveDraft();
  paintAll(root);
  return true;
}

// ─── Saved armies (per account) ──────────────────────────────────

/** Open a saved army: its target, troops, bonuses and the counts it was saved with. */
function applyPreset(id) {
  const p = ms.presets.find((x) => String(x.id) === id);
  if (!p) return;
  const d = p.data ?? {};
  const fam = d.target ? familyOf(d.target.name) : null;
  if (fam) {
    const level = nearestLevel(fam, Number(d.target.level) || 0);
    const lvl = fam.levels.find((l) => l.level === level);
    ms.target = { name: fam.name, level, variant: Math.min(Number(d.target.variant) || 0, (lvl?.variants.length ?? 1) - 1) };
  }
  ms.rows = (Array.isArray(d.rows) ? d.rows : []).filter((r) => defOf(r.unitId)?.kind).map((r) => ({
    unitId: String(r.unitId),
    count: Number.isInteger(r.count) && r.count >= 0 ? r.count : 0,
    strengthPct: num(r.strengthPct),
    healthPct: num(r.healthPct),
    cap: Number.isInteger(r.cap) && r.cap >= 0 ? r.cap : null,
    baseline: [],
  }));
  if (Number.isFinite(d.eventPct)) ms.eventPct = d.eventPct;
  // A saved army keeps the counts it was saved with (as Tools → Citadel's).
  ms.countMode = 'manual';
  ms.search = null;
  ms.suggest = null;
  ms.suggestedFrom = null;
  ms.bonusesAt = p.updatedAt;
  ms.bonusesFrom = p.name;
  ms.bonusesNote = null;
  saveDraft();
}

async function savePreset(root) {
  if (!ms.rows.length) {
    await notify(t('Add some troops first.'), t('Nothing to save'));
    return;
  }
  const current = ms.presets.find((p) => String(p.id) === ms.selectedPreset);
  const typed = await promptDialog(t('Name this army.'), { title: t('Save army'), defaultValue: current?.name ?? '', confirmLabel: t('Save') });
  if (typed === null || !String(typed).trim() || !ms) return;
  // Normalised as the server stores it, so the clash check sees what it will see.
  let name = String(typed).trim().replace(/\s+/g, ' ');
  if (ms.presets.some((p) => p.name === name)) {
    const copy = nextFreeName(name, ms.presets.map((p) => p.name));
    const choice = await choiceDialog(
      t('An army named “{name}” is already saved. Replace it, or keep both and save this one as “{copy}”?', { name, copy }),
      [{ value: 'copy', label: t('Keep both') }, { value: 'replace', label: t('Replace') }],
      { title: t('Save army') },
    );
    if (choice === null) return;
    if (choice === 'copy') name = copy;
  }
  try {
    const res = await apiPut('/tools/monster-presets', {
      name,
      data: {
        target: { name: ms.target?.name ?? '', level: ms.target?.level ?? 0, variant: ms.target?.variant ?? 0 },
        rows: ms.rows.map((r) => ({ unitId: r.unitId, count: r.count, strengthPct: r.strengthPct, healthPct: r.healthPct, cap: r.cap ?? null })),
        eventPct: ms.eventPct ?? null,
      },
    });
    if (res?.error) {
      await notify(res.error, t('Could not save'));
      return;
    }
    if (!ms) return;
    ms.presets = res.presets ?? ms.presets;
    ms.selectedPreset = String(res.preset.id);
    ms.bonusesFrom = res.preset.name;
    ms.bonusesAt = res.preset.updatedAt;
    ms.bonusesNote = null;
    saveDraft();
    paintAll(root);
  } catch (err) {
    if (err?.name === 'UnauthenticatedError') return;
    await notify(t('Could not save: {error}', { error: err?.message || err }), t('Could not save'));
  }
}

async function deletePreset(root) {
  const p = ms.presets.find((x) => String(x.id) === ms.selectedPreset);
  if (!p) return;
  const ok = await confirmDialog(t('Delete the saved army “{name}”?', { name: p.name }), { title: t('Delete army'), confirmLabel: t('Delete'), danger: true });
  if (!ok || !ms) return;
  try {
    const res = await apiDelete(`/tools/monster-presets/${p.id}`);
    if (res?.error) {
      await notify(res.error, t('Could not delete'));
      return;
    }
    ms.presets = res.presets ?? ms.presets.filter((x) => x.id !== p.id);
    ms.selectedPreset = '';
    paintAll(root);
  } catch (err) {
    if (err?.name === 'UnauthenticatedError') return;
    await notify(t('Could not delete: {error}', { error: err?.message || err }), t('Could not delete'));
  }
}

// ─── March list ──────────────────────────────────────────────────

/** The march screen's order: mercenaries, then monsters, then the rest, each strongest first. */
function marchRows() {
  const rank = (d) => (d.kind === 'mercenaries' ? 0 : d.kind === 'monsters' ? 1 : 2);
  return ms.rows.filter((r) => r.count > 0).map((r) => ({ ...r, def: defOf(r.unitId) }))
    .sort((a, b) => rank(a.def) - rank(b.def) || b.def.str - a.def.str || a.def.unit - b.def.unit);
}

function openMarchList(root) {
  const a = analyze(root);
  if (!a.both || !a.target) return;
  const where = `${tGame(a.target.name)} · ${t('Level {n}', { n: a.target.level })}`;
  const list = marchRows();
  const winsBoth = a.both.you.won && a.both.enemy.won;
  const html = `
    <p class="muted-copy citadel-march-intro">${esc(t('In the order the game lists them when you set up the march: go down the list and type each count.'))}</p>
    ${winsBoth ? '' : `<p class="citadel-march-warn">${esc(t('This army does not win in both coin flips. Check the result before you march.'))}</p>`}
    <ol class="citadel-march">
      ${list.map((r) => `<li>${icon(r.unitId, 36)}<span class="citadel-march-name">${esc(unitName(r.unitId))}</span><span class="citadel-march-count">${r.count.toLocaleString()}</span></li>`).join('')}
    </ol>
    <div class="modal-actions"><button type="button" class="btn btn-primary citadel-march-copy">${esc(t('Copy list'))}</button></div>`;
  const modal = contentModal({ title: t('March list: {citadel}', { citadel: where }), html, className: 'citadel-march-modal' });
  if (!modal) return;
  const copy = modal.content.querySelector('.citadel-march-copy');
  copy.addEventListener('click', async () => {
    await copyTextToClipboard([where, ...list.map((r) => `${unitName(r.unitId)} - ${r.count}`)].join('\n'));
    copy.textContent = t('Copied');
    setTimeout(() => { copy.textContent = t('Copy list'); }, 1500);
  });
}

// ─── Troop picker ────────────────────────────────────────────────

function openPicker(root, trigger, target) {
  const current = target === 'add' ? null : ms.rows[target]?.unitId ?? null;
  const taken = new Set(ms.rows.map((r) => r.unitId));
  openTroopPicker({
    trigger,
    troops: ms.troops,
    groups: UNIT_GROUPS.map((g) => [g, GROUP_LABELS[g]]),
    current,
    allow: (d) => !taken.has(d.id) && tierInWindow(unitLevel(d), ms.levels),
    tagHtml: unitTagHtml,
    iconHtml: (d, size) => unitIconHtml(d, tGame(d.name), { size }),
    onPick: (unitId) => {
      if (!defOf(unitId)) return;
      if (target === 'add') ms.rows.push({ unitId, count: 0, strengthPct: null, healthPct: null, cap: null });
      else if (ms.rows[target] && ms.rows[target].unitId !== unitId) Object.assign(ms.rows[target], { unitId, strengthPct: null, healthPct: null, cap: null });
      saveDraft();
      paintAll(root);
      const i = target === 'add' ? ms.rows.length - 1 : target;
      root.querySelector(target === 'add' ? `[data-row="${i}"][data-field="strengthPct"]` : `[data-pick="${i}"]`)?.focus();
    },
  });
}

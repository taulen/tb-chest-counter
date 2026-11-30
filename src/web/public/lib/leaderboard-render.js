// Single source of truth for leaderboard rendering and goal judging. The
// public share page and Triumphal render their tables with it; the Members
// board (the signed-in ranking since the Leaderboard folded into it, Nov 20
// 2026), Analytics and the profile judge points against the goal with its
// helpers, so every surface agrees on green / amber / red. Callers pass in:
//
//  - the data (already paginated)
//  - a `playerCellHtml(entry)` callback so the auth page can render
//    clickable member links while the public page renders plain text
//  - an `actions` map of data-action attribute strings so each page
//    can route clicks to its own event handler without colliding
//
// Keep this file framework-free — it's plain HTML strings so the public
// page (no router, no shared state machine) can use it as easily as the
// auth page.

import { esc, copyTextToClipboard } from './ui.js';
import { sortableThHtml } from './sort-headers.js';
import { renderPeriodNav } from './period-nav.js';
import { formatPeriodLabel, weekLengthDays } from './period.js';
import { guardsCellHtml, guardsFromEntry, nameWithGoldPassHtml } from './guards-format.js';
import { t, tn, tGame } from './i18n.js';
import { memberGoalForWindow } from './weekly-goal.js';
import { youRowClass } from './state.js';

// Column-header hint for the two ranked metrics. The board leaves out
// end-of-event clan rewards — the placement prize the game drops on one
// account for the whole clan (1006 chests at once, on the 2026-08-24 Olympus
// close) — so a leader isn't ranked above the clan's actual best farmer for
// receiving it. Clan totals elsewhere still include them.
const EARNED_ONLY_HINT = t(
  "Chests the member collected themselves. Excludes end-of-event clan rewards, which the game hands to one account for the whole clan's placement.",
);

/**
 * Stable sort by the selected key + direction. Ties always return 0
 * so the *input* order is preserved — callers should pre-order rows by
 * the canonical (server-side) tiebreak (points DESC, chests DESC, name
 * ASC) before calling. Using `mul` inline rather than reversing
 * afterwards is critical: `.reverse()` flips equal items and scrambles
 * the displayed ranks (#13 above #12).
 */
export function sortLeaderboardEntries(entries, key, dir) {
  const mul = dir === 'desc' ? -1 : 1;
  return [...entries].sort((a, b) => {
    let av;
    let bv;
    switch (key) {
      case 'rank':
        av = a.rank;
        bv = b.rank;
        break;
      case 'name':
        av = (a.memberName || '').toLowerCase();
        bv = (b.memberName || '').toLowerCase();
        break;
      case 'chests':
        av = a.totalChests;
        bv = b.totalChests;
        break;
      case 'level':
        av = a.heroLevel;
        bv = b.heroLevel;
        break;
      case 'guards':
        av = a.guardsLevel;
        bv = b.guardsLevel;
        break;
      case 'might':
        av = a.might;
        bv = b.might;
        break;
      case 'points':
      default:
        av = a.totalPoints;
        bv = b.totalPoints;
        break;
    }
    // Might, hero level and guards level are null for anyone with no reading.
    // Those rows sink to the bottom in BOTH directions rather than
    // riding the multiplier: ascending "lowest might first" should open with
    // the smallest real reading, not with a block of members who have no
    // reading at all. Nulls keep their input order relative to each other.
    const aNull = av === null || av === undefined;
    const bNull = bv === null || bv === undefined;
    if (aNull || bNull) {
      if (aNull && bNull) return 0;
      return aNull ? 1 : -1;
    }
    if (av < bv) return -1 * mul;
    if (av > bv) return 1 * mul;
    return 0;
  });
}

// ─── Points goal ──────────────────────────────────────────────
//
// A clan stores ONE number — the weekly points target — and every other
// timeframe is derived from it here, so the daily / weekly / monthly views can
// never state goals that contradict each other. The scale is a flat daily rate
// (goal / week length) multiplied by the length of the period, which is what
// makes "am I on pace?" mean the same thing whichever tab you are looking at.
// The week is 7 days, or 6 for a clan counting Tinman to Tinman — so the same
// weekly goal is a bigger daily goal there.
//
// 'all' gets no goal at all: an all-time window has no length to scale by, so
// any number we painted against it would be arbitrary.
const GOAL_DAYS_PER_PERIOD = {
  daily: 1,
  monthly: 30,
  yearly: 365,
};

/**
 * Days a goal for `period` is priced at, or 0 when the period has no length.
 * Also the span the Analytics and Members pace bars measure against, so a
 * period's finish line is the one its goal was priced for.
 */
export function goalDaysForPeriod(period, weekStartOverride) {
  if (period === 'weekly') return weekLengthDays(weekStartOverride);
  return GOAL_DAYS_PER_PERIOD[period] || 0;
}

/**
 * The points target for one member over `period`, given the clan's weekly goal.
 * Returns null when there is no goal, or when the period has no defined length.
 * Rounded to a whole point — a target of "3571.43" is noise on a scoreboard
 * that only ever shows integers.
 */
export function scaleGoalForPeriod(weeklyGoalPoints, period, weekStartOverride) {
  if (!Number.isFinite(weeklyGoalPoints) || weeklyGoalPoints <= 0) return null;
  const days = goalDaysForPeriod(period, weekStartOverride);
  if (!days) return null;
  return Math.round((weeklyGoalPoints / weekLengthDays(weekStartOverride)) * days);
}

// Two ways to judge a number against a target, picked by what the caller passes
// as `judge` to the helpers below:
//
//  - `{ pace }` — the clan's points goal (Nov 20 2026). Green at the goal,
//    amber ("on pace") from the pace mark: the share of the goal the time so far
//    asks for (pacePointsFor). A finished window has no pace left, so pass
//    `{ pace: null }` and it is green or red. The Members board, the share
//    board, Analytics and the profile all judge the same way; there is no
//    percent setting any more (it was Clans → "Amber from %" until then).
//  - a ratio — a fixed target with no clock (Tin Man's per-summon targets):
//    amber ("close to goal") from that share of it, two-thirds by default.
//
// Deliberately NOT the 50% threshold statusClassFor() uses for the ChestTracker
// tab — that one mirrors chesttracker.com's own colouring.
const TARGET_WARN_RATIO = 0.66;

/**
 * How a number is judged: a ratio (a fixed target) or `{ pace }` (the points
 * goal, pace null once the window has ended).
 * @typedef {number | { pace: number | null | undefined }} GoalJudge
 */

/**
 * The pace mark: the points a goal asks for `fraction` of the way through its
 * window, rounded like every other figure on the boards. Null without a goal,
 * and null once the window has ended (fraction null or 1): there is no pace
 * left to be on, only the goal.
 */
export function pacePointsFor(goalPoints, fraction) {
  if (!Number.isFinite(goalPoints) || goalPoints <= 0) return null;
  if (fraction === null || fraction === undefined || !Number.isFinite(fraction) || fraction >= 1) return null;
  return Math.round(goalPoints * Math.max(0, fraction));
}

/**
 * The share of a window gone by `now` (0…1), or null when it is not running —
 * finished, not started, or All Time. The pace mark is the goal times this.
 * Measured on the window itself (`{ from, to }` from computeGameWindow), so the
 * board, Home and the share page put the mark in the same place.
 */
export function paceFractionForWindow(win, now = Date.now()) {
  if (!win) return null;
  const from = Date.parse(win.from);
  const to = Date.parse(win.to);
  if (!(to > from) || now >= to || now < from) return null;
  return (now - from) / (to - from);
}

/** The goal line for the active timeframe, e.g. "Daily goal: <strong>3,571</strong> points". */
function goalLineHtml(period, goal) {
  switch (period) {
    case 'daily': return tn(goal, 'Daily goal: <strong>{n}</strong> point', 'Daily goal: <strong>{n}</strong> points');
    case 'weekly': return tn(goal, 'Weekly goal: <strong>{n}</strong> point', 'Weekly goal: <strong>{n}</strong> points');
    case 'monthly': return tn(goal, 'Monthly goal: <strong>{n}</strong> point', 'Monthly goal: <strong>{n}</strong> points');
    case 'yearly': return tn(goal, 'Yearly goal: <strong>{n}</strong> point', 'Yearly goal: <strong>{n}</strong> points');
    default: return tn(goal, 'Goal: <strong>{n}</strong> point', 'Goal: <strong>{n}</strong> points');
  }
}

const PERIOD_LABELS = {
  daily: t('Daily'),
  weekly: t('Weekly'),
  monthly: t('Monthly'),
  yearly: t('Yearly'),
  all: t('All'),
};

/**
 * Which status bucket a number falls in against its target, or '' when there
 * is no target — so an unconfigured board carries no status marker at all for
 * the stylesheet to key on, rather than a class that paints nothing.
 *
 * `judge` is `{ pace }` for the points goal ('ok' / 'pace' / 'behind' while the
 * window runs, 'ok' / 'low' once it has ended) or a ratio for a fixed target
 * ('ok' / 'warn' / 'low') — see TARGET_WARN_RATIO.
 * @param {number | null | undefined} actualPoints
 * @param {number | null | undefined} goalPoints
 * @param {GoalJudge} [judge]
 */
export function goalStatusFor(actualPoints, goalPoints, judge = TARGET_WARN_RATIO) {
  if (!Number.isFinite(goalPoints) || goalPoints <= 0) return '';
  const points = actualPoints || 0;
  if (points >= goalPoints) return 'ok';
  if (judge && typeof judge === 'object') {
    const pace = judge.pace;
    if (pace === null || pace === undefined) return 'low';
    return points >= pace ? 'pace' : 'behind';
  }
  return points / goalPoints >= judge ? 'warn' : 'low';
}

// The stylesheet's three tints: on pace shares amber with "close", behind pace
// shares red with "below".
const STATUS_TINT = { ok: 'ok', pace: 'warn', warn: 'warn', behind: 'low', low: 'low' };

/**
 * Status class for the Points cell (the stronger tint + matched text colour).
 * @param {number | null | undefined} actualPoints
 * @param {number | null | undefined} goalPoints
 * @param {GoalJudge} [judge]
 */
export function goalStatusClassFor(actualPoints, goalPoints, judge = TARGET_WARN_RATIO) {
  const status = goalStatusFor(actualPoints, goalPoints, judge);
  return status ? `goal-cell-${STATUS_TINT[status]}` : '';
}

/**
 * Status class for the whole ROW — the same bucket, washed across every column
 * so rank and player name carry the signal too, not just the one number that
 * produced it.
 * @param {number | null | undefined} actualPoints
 * @param {number | null | undefined} goalPoints
 * @param {GoalJudge} [judge]
 */
export function goalRowClassFor(actualPoints, goalPoints, judge = TARGET_WARN_RATIO) {
  const status = goalStatusFor(actualPoints, goalPoints, judge);
  return status ? `goal-row-${STATUS_TINT[status]}` : '';
}

// The words behind the colours. A tint alone says nothing to a screen reader,
// and red against green is the pair the most common colour blindness can't
// tell apart — so every status also carries a glyph and its name.
const GOAL_STATUS_TEXT = {
  ok: { label: t('Goal reached'), spoken: t('goal reached'), glyph: '✓' },
  pace: { label: t('On pace'), spoken: t('on pace'), glyph: '◐' },
  behind: { label: t('Behind pace'), spoken: t('behind pace'), glyph: '↓' },
  warn: { label: t('Close to goal'), spoken: t('close to goal'), glyph: '◐' },
  low: { label: t('Below goal'), spoken: t('below goal'), glyph: '↓' },
};

/** "Goal reached" / "On pace" / "Behind pace" / "Close to goal" / "Below goal", else ''. */
export function goalStatusLabel(status) {
  return GOAL_STATUS_TEXT[status]?.label || '';
}

/**
 * Inner html for a goal-coloured number cell: a small glyph in front (fixed
 * width, so right-aligned numbers stay aligned), the number, then the status in
 * words for screen readers. With no goal it is just the number.
 * @param {number | null | undefined} value
 * @param {number | null | undefined} goalPoints
 * @param {string} [formatted]
 * @param {GoalJudge} [judge]
 */
export function goalCellContentHtml(value, goalPoints, formatted = (value || 0).toLocaleString(), judge = TARGET_WARN_RATIO) {
  const s = GOAL_STATUS_TEXT[goalStatusFor(value, goalPoints, judge)];
  if (!s) return formatted;
  return `<span class="goal-glyph" aria-hidden="true">${s.glyph}</span>${formatted}`
    + `<span class="visually-hidden">, ${s.spoken}</span>`;
}

/**
 * Tooltip for a goal-coloured cell, e.g. "Below goal — 4,210 of 7,143".
 * @param {number | null | undefined} value
 * @param {number | null | undefined} goalPoints
 * @param {GoalJudge} [judge]
 */
export function goalCellTitle(value, goalPoints, judge = TARGET_WARN_RATIO) {
  const s = GOAL_STATUS_TEXT[goalStatusFor(value, goalPoints, judge)];
  return s
    ? t('{status} — {value} of {goal}', { status: s.label, value: (value || 0).toLocaleString(), goal: Math.round(goalPoints).toLocaleString() })
    : '';
}

/**
 * The key under a goal-coloured table: what green, amber and red mean for the
 * window on screen. Amber only while it runs (the pace mark), since an ended
 * window has no pace left.
 */
export function goalKeyText(pacePoints) {
  return pacePoints === null || pacePoints === undefined
    ? t('✓ green at the goal · ↓ red below')
    : t('✓ green at the goal · ◐ amber on pace ({n} by now) · ↓ red behind', { n: pacePoints.toLocaleString() });
}

/**
 * Compact might, for a column narrow enough to sit beside four others:
 * 1.2B / 340M / 12M / 850k. Mirrors the Might page's axis-tick formatter — the
 * exact digits live on the Might page and on hover here (title attribute), so
 * this only has to stay readable and monotonic.
 */
export function formatMightCompact(n) {
  if (n === null || n === undefined) return '—';
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(abs >= 1e10 ? 0 : 1)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(abs >= 1e7 ? 0 : 1)}M`;
  if (abs >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(n);
}

const PERIODS = ['daily', 'weekly', 'monthly', 'yearly', 'all'];

// Defaults for the card's labels. Kept out of the parameter list: a call in a
// default value hides the parameters from tests/config/frontend-imports.test.ts.
const DEFAULT_TITLE = t('Leaderboard');
const DEFAULT_COUNT_LABEL = t('Chests');
const DEFAULT_FAQ_LABEL = t('FAQ');
const chestCountLabel = (n) => tn(n, '{n} chest', '{n} chests');

/**
 * The board's core, shared by every leaderboard surface: the line naming the
 * goal this view is judged against, the ranked table and its pagination.
 * renderLeaderboardCardHtml wraps it in the classic card; the public share page
 * and Triumphal lay it out with the UI kit. `tableClass` adds classes to the
 * <table> (the kit's .ui-table).
 */
export function leaderboardTablePartsHtml({
  countLabel = DEFAULT_COUNT_LABEL,
  countSubLabel = chestCountLabel,
  pageEntries,
  totalEntries,
  currentPage,
  totalPages,
  period,
  sortState,
  pageSize,
  playerCellHtml,
  actions,
  showMight = false,
  showGuards = false,
  goalWeeklyPoints = null,
  // The share of the window gone by now (paceFractionForWindow); null once it
  // has ended. Amber is "on pace" against it.
  paceFraction = /** @type {number | null} */ (null),
  tableClass = '',
}) {
  const periodGoal = scaleGoalForPeriod(goalWeeklyPoints, period);
  const judge = { pace: pacePointsFor(periodGoal, paceFraction) };
  const th = (key, labelHtml, className = '', title = '') =>
    sortableThHtml({ key, labelHtml, sortState, action: actions.sort, className, title });

  // Level and Might carry NO data-role on purpose: under 640px the compact-row
  // engine reveals unmarked cells in the tap-to-expand panel, which is where
  // two secondary numbers belong on a phone. Rank/Player/Points keep their
  // lead/primary/metric roles, so the collapsed row looks exactly as it did.
  const mightHeadHtml = showMight
    ? `${th('level', t('Level'), 'num', t('Hero level at the latest daily snapshot'))}
        ${th('might', t('Might'), 'num', t('Might at the latest daily snapshot'))}`
    : '';

  const mightCellsHtml = (e) => showMight
    ? `<td data-label="${t('Level')}" class="num">${e.heroLevel == null ? '—' : e.heroLevel.toLocaleString()}</td>
        <td data-label="${t('Might')}" class="num"${e.might == null ? '' : ` title="${e.might.toLocaleString()}"`}>${formatMightCompact(e.might)}</td>`
    : '';

  // Unmarked for the same reason as Level/Might: on a phone it belongs in the
  // tap-to-expand panel, not in the collapsed row.
  const guardsHeadHtml = showGuards
    ? th('guards', t('Guards'), 'num', t('{guardsmen} tier from their research, as the game reports it — hover a value for when it was read', { guardsmen: tGame('Guardsmen') }))
    : '';
  const guardsCellsHtml = (e) => showGuards
    ? `<td data-label="${t('Guards')}" class="num">${guardsCellHtml(guardsFromEntry(e))}</td>`
    : '';

  const tableHtml = pageEntries.length > 0
    ? `<table class="table-responsive leaderboard-table${tableClass ? ` ${tableClass}` : ''}"><colgroup>
        <col class="col-rank">
        <col class="col-player">
        <col class="col-num">
        <col class="col-num">
        ${showGuards ? '<col class="col-num col-guards">' : ''}
        ${showMight ? '<col class="col-num col-level"><col class="col-num">' : ''}
      </colgroup><thead><tr>
        ${th('rank', t('Rank'))}
        ${th('name', t('Player'))}
        ${th('chests', esc(countLabel), 'num', EARNED_ONLY_HINT)}
        ${th('points', t('Points'), 'num', EARNED_ONLY_HINT)}
        ${guardsHeadHtml}
        ${mightHeadHtml}
      </tr></thead><tbody>
      ${pageEntries.map((e) => `<tr class="${goalRowClassFor(e.totalPoints, periodGoal, judge)}${youRowClass({ memberId: e.memberId })}">
        <td data-label="${t('Rank')}" data-role="lead"><span class="rank rank-${e.rank}">#${e.rank}</span></td>
        <td data-label="${t('Player')}" data-role="primary"><span class="mrow-name">${nameWithGoldPassHtml(playerCellHtml(e), e.goldPass)}</span><span class="mrow-sub">${esc(countSubLabel(e.totalChests))}</span></td>
        <td data-label="${esc(countLabel)}" class="num" data-role="hidden">${e.totalChests.toLocaleString()}</td>
        <td data-label="${t('Points')}" class="num ${goalStatusClassFor(e.totalPoints, periodGoal, judge)}" data-role="metric"${periodGoal !== null ? ` title="${esc(goalCellTitle(e.totalPoints, periodGoal, judge))}"` : ''}>${goalCellContentHtml(e.totalPoints, periodGoal, undefined, judge)}</td>
        ${guardsCellsHtml(e)}
        ${mightCellsHtml(e)}
      </tr>`).join('')}
    </tbody></table>`
    : `<div class="empty-state"><p>${t('No data.')}</p></div>`;

  // Small line above the table naming the target this view is judged against.
  // It states which timeframe it is and, when the number was derived rather
  // than typed in, where it came from — otherwise a daily figure of 3,571 sat
  // next to a weekly goal of 25,000 reads as two unrelated numbers.
  const goalHintHtml = periodGoal !== null
    ? `<div class="leaderboard-goal-hint">
        <span class="goal-hint-swatch" aria-hidden="true"></span>
        <span>${goalLineHtml(period, periodGoal)}${period === 'weekly' ? '' : ` <span class="goal-hint-src">${t('(from {weekly} / week)', { weekly: goalWeeklyPoints.toLocaleString() })}</span>`}</span>
        <span class="goal-hint-src">${esc(goalKeyText(judge.pace))}</span>
      </div>`
    : '';

  const paginationControls = totalEntries > pageSize
    ? `<div class="pagination">
        <button class="btn btn-tight" data-action="${actions.pagePrev}" ${currentPage <= 1 ? 'disabled' : ''}>${t('← Prev')}</button>
        <span class="pagination-info">${t('Page {page} of {pages} · {players}', { page: currentPage, pages: totalPages, players: tn(totalEntries, '{n} player', '{n} players', { n: totalEntries }) })}</span>
        <button class="btn btn-tight" data-action="${actions.pageNext}" ${currentPage >= totalPages ? 'disabled' : ''}>${t('Next →')}</button>
      </div>`
    : '';

  return { goalHintHtml, tableHtml, paginationHtml: paginationControls };
}

/**
 * Render the full leaderboard card (header with period selector +
 * period-nav arrows, table, pagination). All state is passed in — this
 * function is pure.
 *
 * `title` and `countLabel` parametrize the card so the Triumphal Chests
 * page can reuse the exact same layout, period selector, sort UX, and
 * pagination by passing different strings ("Triumphal Chests" / "Triumphals")
 * — the auth and public Leaderboards keep their defaults.
 *
 * Two optional decorations, both off by default so the Triumphal page is
 * untouched by either:
 *
 *  - `showMight` adds the Level + Might columns. The caller decides that from
 *    the WHOLE result set rather than the current page, so the table doesn't
 *    gain and lose two columns as you page through a clan whose newest members
 *    have no snapshot yet.
 *  - `goalWeeklyPoints` colours the Points cell against the clan's target for
 *    the selected period, and prints that target above the table.
 *  - `showGuards` adds the Guards level column (from research), decided across the
 *    whole roster for the same reason as `showMight`.
 *
 * The Gold Pass marker needs no flag: it rides after the name only on rows that
 * carry one, so a page whose rows never do (Triumphal) renders as before.
 *
 * An FAQ button sits in the title row when `actions.openFaq` is set — the two
 * Leaderboards pass it, the Triumphal page doesn't (lib/leaderboard-faq.js
 * explains the main board's points, not triumphal scoring).
 */
export function renderLeaderboardCardHtml({
  title = DEFAULT_TITLE,
  countLabel = DEFAULT_COUNT_LABEL,
  // The count under the name in a phone's compact row, e.g. "1,234 chests".
  countSubLabel = chestCountLabel,
  pageEntries,
  totalEntries,
  currentPage,
  totalPages,
  period,
  offset,
  sortState,
  rolloverHr,
  pageSize,
  playerCellHtml,
  actions,
  showMight = false,
  showGuards = false,
  goalWeeklyPoints = null,
  // The share of the window gone by now, for the on-pace amber (see above).
  paceFraction = /** @type {number | null} */ (null),
  // `actions.copyData`, when set, adds a "Copy data" button beside the export
  // link; the caller owns the click and hands it to copyLeaderboardData().
  // Optional: when present, a download link for the window on screen. The
  // public share page does not pass one — that endpoint answers to an
  // unauthenticated token, and a whole-roster download is a different thing
  // from a leaderboard someone can read.
  exportHref = null,
  // FAQ button text, and whether it carries the "not opened yet" dot. The
  // public page uses both to steer first-time visitors to "how do I join".
  faqLabel = DEFAULT_FAQ_LABEL,
  faqIsNew = false,
}) {
  const { goalHintHtml, tableHtml, paginationHtml: paginationControls } = leaderboardTablePartsHtml({
    countLabel, countSubLabel, pageEntries, totalEntries, currentPage, totalPages, period,
    sortState, pageSize, playerCellHtml, actions, showMight, showGuards, goalWeeklyPoints, paceFraction,
  });

  const periodNavRow = renderPeriodNav({
    period,
    offset,
    rolloverHr,
    prevAttr: `data-action="${actions.periodPrev}"`,
    nextAttr: `data-action="${actions.periodNext}"`,
    hideOnAll: true,
    title: period,
  });

  const exportLink = exportHref
    ? `<a class="btn btn-tight leaderboard-export" href="${exportHref}" download
         title="${t('Download this timeframe as CSV')}">${t('Export CSV')}</a>`
    : '';
  const copyButton = actions.copyData && totalEntries > 0
    ? `<button type="button" class="btn btn-tight leaderboard-export" data-action="${actions.copyData}"
         title="${t('Copy every player in this timeframe as text')}">${t('Copy data')}</button>`
    : '';
  const dataActions = exportLink || copyButton
    ? `<div class="leaderboard-data-actions">${exportLink}${copyButton}</div>`
    : '';

  const faqButton = actions.openFaq
    ? `<button type="button" class="btn leaderboard-faq-btn${faqIsNew ? ' is-new' : ''}" data-action="${actions.openFaq}"
         title="${t('What each chest is worth, and how the board works')}">
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="6.4" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M6.1 6.3a1.95 1.95 0 1 1 2.7 1.8c-.52.22-.8.62-.8 1.18v.32" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><circle cx="8" cy="11.7" r=".9" fill="currentColor"/></svg>
        ${esc(faqLabel)}
      </button>`
    : '';

  const periodSelector = PERIODS.map((p) =>
    `<button class="btn ${period === p ? 'active' : ''}" data-action="${actions.setPeriod}" data-period="${p}">${PERIOD_LABELS[p]}</button>`,
  ).join('');

  return `<div class="card">
    <div class="card-header leaderboard-header">
      <div class="leaderboard-title-row"><h2>${esc(title)}</h2>${faqButton}</div>
      <div class="leaderboard-controls">
        <div class="period-selector">${periodSelector}</div>
        ${periodNavRow}
        ${dataActions}
      </div>
    </div>
    <div class="card-body">
      ${goalHintHtml}
      ${tableHtml}
      ${paginationControls}
    </div>
  </div>`;
}

/**
 * The timeframe a board view covers, as its title states it: "Weekly ·
 * 2026-11-08 → 2026-11-14", or "All Time". Used by the copied text and the
 * per-player breakdown (lib/leaderboard-breakdown.js).
 */
export function leaderboardWindowLabel(period, offset, rolloverHr) {
  const range = formatPeriodLabel(period, offset, rolloverHr);
  return period === 'all' ? range : `${PERIOD_LABELS[period]} · ${range}`;
}

// ─── Copy data ────────────────────────────────────────────────

// Status marks for the copied text, NOT the page's ✓ ◐ ↓: the in-game chat font
// draws ◐ but shows ✓ and ↓ as empty boxes (seen 2026-10-31). Full / half /
// empty circles all come from the block ◐ lives in, and still read in order.
const COPY_STATUS_GLYPH = { ok: '●', pace: '◐', warn: '◐', behind: '○', low: '○' };

/**
 * The board as plain text for the "Copy data" button: a title line naming the
 * timeframe, the goal line when there is one, then every player (not just the
 * page on screen) in the order shown — Rank, Player, Chests, Points and, with a
 * goal, the same status the row is coloured with. Level, Might and Guards are
 * left out on purpose.
 *
 * Fields are joined with " - ", not padded into columns: the in-game chat is
 * where this gets pasted, its font is proportional so padding never lined up,
 * and every pad space counted against the post's length cap.
 */
export function leaderboardCopyText({
  entries,
  period,
  offset,
  rolloverHr,
  goalWeeklyPoints,
  paceFraction = /** @type {number | null} */ (null),
  // The window on screen ({ from, to } ISO) and the time it was judged at: a
  // member who joined partway is judged on their own goal, as on the board.
  win = /** @type {{ from: string, to: string } | null} */ (null),
  now = Date.now(),
  title = DEFAULT_TITLE,
  countLabel = DEFAULT_COUNT_LABEL,
}) {
  const periodGoal = scaleGoalForPeriod(goalWeeklyPoints, period);
  const judge = { pace: pacePointsFor(periodGoal, paceFraction) };
  // The week's "a → b" range: → is an arrow like ↓, which the chat font lacks.
  const when = leaderboardWindowLabel(period, offset, rolloverHr).replace(' → ', ' - ');

  const header = [t('Rank'), t('Player'), countLabel, t('Points')];
  if (periodGoal !== null) header.push(t('Status'));
  const rows = entries.map((e) => {
    const row = [`#${e.rank}`, e.memberName || '', e.totalChests.toLocaleString(), (e.totalPoints || 0).toLocaleString()];
    if (periodGoal !== null) {
      const own = win
        ? memberGoalForWindow(periodGoal, win, e.away ?? null, paceFraction !== null ? now : null)
        : { goal: periodGoal, pace: judge.pace, inClan: true, partial: false };
      if (!own.inClan) {
        row.push(t('Not in the clan yet'));
      } else {
        const status = goalStatusFor(e.totalPoints, own.goal, { pace: own.pace });
        const text = `${COPY_STATUS_GLYPH[status]} ${GOAL_STATUS_TEXT[status].label}`;
        row.push(own.partial ? `${text} (${t('goal {n}', { n: own.goal.toLocaleString() })})` : text);
      }
    }
    return row;
  });

  // "#1 Name" reads as one field; the separator starts after it.
  const line = ([rank, name, ...rest]) => [`${rank} ${name}`, ...rest].join(' - ');

  const out = [`${title} · ${when}`];
  if (periodGoal !== null) out.push(goalLineHtml(period, periodGoal).replace(/<[^>]+>/g, ''));
  out.push(line(header), ...rows.map(line));
  return out.join('\n');
}

/** Copy the board to the clipboard and confirm on the button for a moment. */
export async function copyLeaderboardData(btn, opts) {
  await copyTextToClipboard(leaderboardCopyText(opts));
  if (!btn) return;
  btn.textContent = `✓ ${t('Copied')}`;
  clearTimeout(btn._copyTimer);
  btn._copyTimer = setTimeout(() => { btn.textContent = t('Copy data'); }, 1800);
}

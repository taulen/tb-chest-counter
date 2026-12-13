// Tiny DOM + modal utilities shared by every page module.
//
// `$` and `$$` are deliberately one-liners — they exist for brevity in
// page render code, not to add behaviour. They return null / an empty
// NodeList for missing selectors; callers should null-check or use
// optional chaining.

import { t, tn, tGame, englishOf, playerName } from './i18n.js';

export const $ =(sel) => document.querySelector(sel);
export const $$ = (sel) => document.querySelectorAll(sel);

/**
 * HTML-escape a value for safe interpolation into innerHTML body
 * content. Escapes <, >, &. null / undefined collapse to ''.
 *
 * For ATTRIBUTE values use `esc()` instead — that one also escapes
 * `"` and `'` so an OCR'd quote in a title="…" attribute doesn't
 * break out of context.
 */
export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  const div = document.createElement('div');
  div.textContent = String(str);
  return div.innerHTML;
}

/**
 * Put text on the clipboard. Falls back to execCommand where the clipboard API
 * is missing — it only exists in secure contexts, and a plain-HTTP LAN deploy
 * isn't one.
 */
export async function copyTextToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const tmp = document.createElement('textarea');
    tmp.value = text;
    document.body.appendChild(tmp);
    tmp.select();
    try { document.execCommand('copy'); } catch {}
    tmp.remove();
  }
}

/**
 * HTML-escape a value for interpolation into attribute values.
 * Escapes the same set as escapeHtml plus `"` and `'`, so a string
 * containing a quote can't close an attribute context early. Used in
 * places like `<button title="${esc(error.message)}">` where the
 * scan-failure tooltip used to truncate at the first quote.
 */
export function esc(str) {
  if (!str) return '';
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * Build a hash-route URL for the SPA's history-based navigation.
 *
 * Accepts an optional params object whose truthy values become query
 * params on the hash (e.g. `buildHash('member', { id: 7 })` →
 * `#member?id=7`). Falsy values are dropped so callers can spread an
 * unfiltered options bag.
 */
export function buildHash(page, params = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) {
      search.set(key, value);
    }
  }
  const queryString = search.toString();
  return `#${page}${queryString ? `?${queryString}` : ''}`;
}

/**
 * Inverse of buildHash. Reads `window.location.hash` and returns the
 * decoded page name + URLSearchParams. Empty hash → dashboard route.
 */
export function parseHashRoute() {
  const rawHash = window.location.hash.replace(/^#/, '');
  if (!rawHash) {
    return { page: 'dashboard', params: new URLSearchParams() };
  }
  const [pagePart, queryString = ''] = rawHash.split('?');
  return {
    page: decodeURIComponent(pagePart || 'dashboard'),
    params: new URLSearchParams(queryString),
  };
}

/**
 * Hash for the per-member detail page, optionally carrying a timeframe.
 *
 * `anchor` is an ABSOLUTE slot from periodAnchorFromOffset ({key, value}),
 * never a numeric offset — "two weeks ago" in a copied link means a different
 * fortnight tomorrow. Called with just an id everywhere a link only wants the
 * member (memberLink, the leaderboard, the podiums), which lands on the page's
 * All Time default.
 */
export function memberHash(memberId, period, anchor) {
  const params = {};
  if (period && period !== 'all') {
    params.period = period;
    if (anchor && anchor.key) params[anchor.key] = anchor.value;
  }
  return buildHash(`member/${memberId}`, params);
}

/**
 * Render a player name as a link to their detail page. If the row's
 * member id is null (OCR couldn't match a known member), the name
 * comes back as plain text — there's nothing to link to. The name shows as
 * the game spells it for this viewer (playerName).
 */
export function memberLink(memberId, memberName) {
  const safeName = esc(playerName(memberName));
  if (!memberId) return safeName;
  return `<a class="member-link" href="${memberHash(memberId)}">${safeName}</a>`;
}

/**
 * Format an ISO date string as `YYYY/MM/DD HH:MM:SS` in the viewer's
 * local timezone. Empty/null returns '-' so callers can drop it
 * straight into a table cell.
 */
export function formatDate(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hours = String(d.getHours()).padStart(2, '0');
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const seconds = String(d.getSeconds()).padStart(2, '0');
  return `${year}/${month}/${day} ${hours}:${minutes}:${seconds}`;
}

/** Like formatDate but without the time portion. */
export function formatDateShort(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}/${month}/${day}`;
}

/**
 * Format a bare game-day date string (`YYYY-MM-DD` — how resource
 * transaction dates and screenshot upload dates are stored) as
 * `YYYY/MM/DD` to match the site's date style. These are already
 * game-day dates, so — unlike formatDateShort — we must NOT round-trip
 * them through `new Date()`: its local-time getters would shift the day
 * for viewers west of UTC (e.g. `2026-07-09` → `2026/07/08`). Empty /
 * null → '-'. */
export function formatGameDayShort(dateStr) {
  if (!dateStr) return '-';
  return String(dateStr).slice(0, 10).replace(/-/g, '/');
}

/**
 * Human-readable "X minutes ago" style timestamp. Every caller passes a
 * "last seen / first seen / started" value that is semantically always
 * in the past, so a future reading is clock skew between the server
 * (which stamps the time) and the browser's Date.now() — most visible
 * on the current user's own row, whose visit was logged a beat ago.
 * Clamp negatives to 0 so skew reads "just now" instead of abruptly
 * showing the absolute timestamp while every other row stays relative.
 */
export function formatRelativeTime(iso) {
  if (!iso) return '-';
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return formatDate(iso);
  const diffSec = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (diffSec < 60) return t('just now');
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return tn(diffMin, '{n} min ago', '{n} min ago');
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return tn(diffHr, '{n}h ago', '{n}h ago');
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return tn(diffDay, '{n}d ago', '{n}d ago');
  const diffWk = Math.floor(diffDay / 7);
  if (diffWk < 5) return tn(diffWk, '{n}w ago', '{n}w ago');
  const diffMo = Math.floor(diffDay / 30);
  if (diffMo < 12) return tn(diffMo, '{n}mo ago', '{n}mo ago');
  const diffYr = Math.floor(diffDay / 365);
  return tn(diffYr, '{n}y ago', '{n}y ago');
}

/**
 * A countdown as `1h 05m 09s` / `4m 09s` — the "Next scan in …" format, in
 * the app header and on the share page alike. Rounds UP, like any countdown:
 * it reads 1s for the last second and is never "0m 00s" while time remains —
 * callers switch to their "now"/"soon" wording at zero. Negative reads as zero.
 */
export function formatCountdown(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  return hours > 0
    ? t('{hours}h {minutes}m {seconds}s', { hours, minutes: String(minutes).padStart(2, '0'), seconds: String(seconds).padStart(2, '0') })
    : t('{minutes}m {seconds}s', { minutes, seconds: String(seconds).padStart(2, '0') });
}

/**
 * Format a span between two ISO timestamps as `Xh Ym Zs`. Used for
 * scan duration displays. Returns '-' when either bound is missing or
 * the range is degenerate.
 */
export function formatDuration(startIso, endIso) {
  if (!startIso || !endIso) return '-';
  const start = new Date(startIso).getTime();
  const end = new Date(endIso).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '-';
  const totalSec = Math.round((end - start) / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  if (hours > 0) return t('{hours}h {minutes}m {seconds}s', { hours, minutes, seconds });
  if (minutes > 0) return t('{minutes}m {seconds}s', { minutes, seconds });
  return t('{seconds}s', { seconds });
}

/**
 * HTML pill rendering for a scan_sessions.trigger_source value. Manual
 * scans get the epic-rare colour; scheduled is the boring baseline.
 * Imports (CSV/JSON dumps replayed into the DB) get a muted pill so
 * they're easy to tell apart from real scans.
 */
export function formatTriggerSource(source) {
  if (source === 'manual') return `<span class="chest-type epic">${t('Manual')}</span>`;
  if (source === 'import') return `<span class="chest-type unknown">${t('Import')}</span>`;
  return `<span class="chest-type common">${t('Scheduled')}</span>`;
}

/** Hash for a per-session detail page. */
export function sessionHash(sessionId) {
  return buildHash(`session/${sessionId}`);
}

/**
 * URL-safe slug for a chest name. Mirrors the server's resolveChestName
 * — it accepts either the slug or the canonical name, so shared links
 * and the live URL bar both stay human-friendly (no %20 escapes).
 */
export function slugifyChestName(name) {
  return String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Hash for a per-chest drill-down page. Carries an optional period
 * filter (`weekly`, `monthly`, etc.) so deep-links from the analytics
 * tab preserve which window the user was looking at.
 */
export function chestHash(chestName, period) {
  const p = period && period !== 'all' ? period : '';
  const slug = slugifyChestName(chestName);
  return buildHash(`chest/${slug}`, p ? { period: p } : {});
}

/** Hash for a per-source drill-down page; same slug + period rules as chestHash. */
export function sourceHash(source, period) {
  const p = period && period !== 'all' ? period : '';
  return buildHash(`source/${slugifyChestName(source)}`, p ? { period: p } : {});
}

/**
 * A chest source as a link to its drill-down, or plain text when there is
 * none to drill into. Only for regular chest records — triumphal chests live
 * in their own table, which the source page doesn't count.
 */
export function sourceLink(source, { period = 'all', className = 'member-link' } = {}) {
  const label = esc(tGame(source));
  if (!source) return label;
  return `<a class="${className}" href="${sourceHash(source, period)}">${label}</a>`;
}

/** Format a JS Date as YYYY-MM-DD using its UTC components. Used as
 *  the canonical "game day key" — the leaderboard URL anchor, the
 *  analytics chart's x-axis labels, and the Clan Records best-day
 *  grouping all key off this. */
export function formatUtcDateKey(date) {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Today's date as YYYY-MM-DD in the VIEWER's own timezone — deliberately not a
 * game day and not UTC.
 *
 * Almost everything on this site is keyed to the game day (17:00 UTC rollover),
 * so reach for `getCurrentGameDayKey` by default. This exists for the one case
 * that genuinely isn't: reading back a relative day label ("Today",
 * "Yesterday") that the game rendered in the viewer's browser, where the only
 * date that resolves it correctly is the viewer's local calendar date. Used by
 * the resource screenshot upload; see the note there.
 */
export function localDateKey(now = new Date()) {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** True when the visitor asked their OS for less motion. Read live, not cached. */
export function prefersReducedMotion() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// ─── Dialog focus ─────────────────────────────────────────────
//
// Every overlay that behaves as a modal registers here while it is open. Before
// this, none of them moved focus in, a keyboard user could Tab straight out to
// the page behind, focus was dropped on <body> when they closed, and every
// dialog listened for Escape on its own — so one Escape closed a confirm AND the
// panel it was raised from.

const dialogStack = [];
let inertByDialogs = [];
let dialogSeq = 0;

/** Make everything except the topmost dialog (and the toasts) inert. */
function applyDialogInert() {
  for (const el of inertByDialogs) el.inert = false;
  inertByDialogs = [];
  const top = dialogStack[dialogStack.length - 1];
  if (!top) return;
  // Walk up from the dialog to <body>, silencing the siblings at each level —
  // so a second dialog in #modalRoot also silences the first one.
  for (let node = top.host; node && node !== document.body && node.parentElement; node = node.parentElement) {
    for (const sib of node.parentElement.children) {
      if (sib === node || sib.inert || sib.id === 'toastRoot' || top.keepLive.includes(sib)) continue;
      if (sib.tagName === 'SCRIPT' || sib.tagName === 'STYLE' || sib.tagName === 'LINK') continue;
      sib.inert = true;
      inertByDialogs.push(sib);
    }
  }
}

if (typeof document !== 'undefined') {
  // Capture phase, registered once at load: it runs before any dialog's own
  // handlers, and only the TOPMOST dialog hears Escape. A dialog that wants
  // Escape for itself (the login bridge forwards it to the game) passes no
  // onEscape and is left alone.
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || dialogStack.length === 0) return;
    const top = dialogStack[dialogStack.length - 1];
    if (typeof top.onEscape !== 'function') return;
    event.preventDefault();
    event.stopPropagation();
    top.onEscape();
  }, true);
}

/**
 * Hold keyboard focus inside a modal for as long as it is open.
 *
 *  - focus moves to `initial` (default: the dialog card itself) and goes back
 *    to whatever had it — or `returnTo` — when the dialog closes;
 *  - the rest of the page is `inert`, so Tab and screen readers stay inside;
 *  - Escape calls `onEscape`, for the topmost dialog only;
 *  - the card is labelled by its title (`.modal-title` or `h2`) if it has one;
 *  - `keepLive` elements stay interactive — a backdrop that closes on click.
 *
 * `host` is the element appended to the page (the overlay); `card` the
 * role="dialog" element inside it. Returns release(), to call once on close.
 */
export function holdDialogFocus(host, {
  card = host, initial = null, onEscape = null, returnTo = null, keepLive = [],
} = {}) {
  const opener = returnTo || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const title = card.querySelector('.modal-title, h2');
  if (title && !card.hasAttribute('aria-labelledby') && !card.hasAttribute('aria-label')) {
    if (!title.id) title.id = `dialog-title-${++dialogSeq}`;
    card.setAttribute('aria-labelledby', title.id);
  }
  const entry = { host, onEscape, keepLive };
  dialogStack.push(entry);
  applyDialogInert();

  const target = initial || card;
  if (target === card && !card.hasAttribute('tabindex')) card.setAttribute('tabindex', '-1');
  target.focus({ preventScroll: true });

  let released = false;
  return function release() {
    if (released) return;
    released = true;
    const i = dialogStack.indexOf(entry);
    if (i >= 0) dialogStack.splice(i, 1);
    applyDialogInert();
    // The opener may have been re-rendered away underneath us.
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  };
}

/**
 * Backing implementation for notify / confirmDialog / promptDialog.
 * Renders into #modalRoot and resolves with the user's choice:
 *  - info:    resolves to true on OK
 *  - confirm: true on confirm, false on cancel/escape/backdrop
 *  - prompt:  the input value on confirm, null on cancel/escape/backdrop
 *
 * Falls back to native `alert`/`confirm`/`prompt` if #modalRoot is
 * missing (shouldn't happen in production, but handy for setup-only
 * pages that don't include the root element).
 */
export function openModal({ title, message, type = 'info', defaultValue = null, confirmLabel = t('OK'), cancelLabel = t('Cancel'), danger = false }) {
  return new Promise((resolve) => {
    const root = document.getElementById('modalRoot');
    if (!root) {
      if (type === 'prompt') return resolve(window.prompt(message, defaultValue || ''));
      if (type === 'confirm') return resolve(window.confirm(message));
      window.alert(message);
      return resolve(true);
    }

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';

    const isPrompt = type === 'prompt';
    const isConfirm = type === 'confirm' || type === 'prompt';

    overlay.innerHTML = `
      <div class="modal-card" role="dialog" aria-modal="true">
        ${title ? `<div class="modal-title">${escapeHtml(title)}</div>` : ''}
        <div class="modal-body">${escapeHtml(message)}</div>
        ${isPrompt ? `<input type="text" class="input modal-input" value="${escapeHtml(defaultValue || '')}">` : ''}
        <div class="modal-actions">
          ${isConfirm ? `<button class="btn modal-cancel">${escapeHtml(cancelLabel)}</button>` : ''}
          <button class="btn ${danger ? 'btn-danger-solid' : 'btn-primary'} modal-confirm">${escapeHtml(confirmLabel)}</button>
        </div>
      </div>
    `;

    root.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('visible'));

    const card = overlay.querySelector('.modal-card');
    const input = overlay.querySelector('.modal-input');
    const confirmBtn = overlay.querySelector('.modal-confirm');
    const cancelBtn = overlay.querySelector('.modal-cancel');

    let release = () => {};
    const cleanup = (result) => {
      overlay.classList.remove('visible');
      setTimeout(() => overlay.remove(), 180);
      overlay.removeEventListener('keydown', onKey);
      release();
      resolve(result);
    };

    // Enter submits only from the prompt's text field. On a button it is left
    // to the button: this used to confirm on ANY Enter, so Enter on a focused
    // Cancel ran the destructive action it was meant to back out of.
    const onKey = (e) => {
      if (e.key === 'Enter' && isPrompt && e.target === input) {
        e.preventDefault();
        cleanup(input.value);
      }
    };
    overlay.addEventListener('keydown', onKey);

    confirmBtn.addEventListener('click', () => cleanup(isPrompt ? input.value : true));
    if (cancelBtn) cancelBtn.addEventListener('click', () => cleanup(isPrompt ? null : false));
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) cleanup(isPrompt ? null : false);
    });

    // A destructive confirm opens on Cancel, so a reflexive Enter backs out.
    release = holdDialogFocus(overlay, {
      card,
      initial: input || (danger && cancelBtn) || confirmBtn,
      onEscape: () => cleanup(isPrompt ? null : false),
    });
    if (input) input.select();
  });
}

/**
 * Classify a toast by its title so success/error/info get distinct
 * accent colours. Falls back to 'info' when the title is empty or
 * doesn't match a keyword.
 */
function classifyToast(title) {
  if (!title) return 'info';
  const text = String(englishOf(title)).toLowerCase();
  if (/(fail|error|invalid|not allowed|cannot|incomplete|nothing|no member|partial)/.test(text)) return 'error';
  if (/(saved|success|complete|started|deleted|merge complete)/.test(text)) return 'success';
  return 'info';
}

function ensureToastRoot() {
  let root = document.getElementById('toastRoot');
  if (!root) {
    root = document.createElement('div');
    root.id = 'toastRoot';
    root.className = 'toast-root';
    // Announced without moving focus — a toast is news, not a question.
    root.setAttribute('role', 'status');
    root.setAttribute('aria-live', 'polite');
    document.body.appendChild(root);
  }
  return root;
}

/**
 * Non-blocking toast in the bottom-right. Replaces the old `notify()`
 * modal — informational popups don't need to steal focus or block
 * interaction. Errors linger longer than success/info so the operator
 * has time to read them; click anywhere on the toast to dismiss early.
 *
 * Returns a Promise that resolves immediately (the toast lifecycle is
 * decoupled from the caller) so existing `await notify(...)` sites
 * keep working without changes.
 */
// ─── Collapsible <details> state preservation ───
//
// Pages re-render by replacing the contents of #content, which throws
// away any <details open> state the user had set. Several admin
// actions (delete a backup, save a setting) call `rerender(page)` and
// every collapsible above silently snaps shut.
//
// We track the user's explicit open/closed choice in a Map keyed by
// either `data-section-key` (explicit) or the `<summary>` text content
// (default — stable across re-renders since the headings don't move).
// Recording closes as well as opens lets us defeat an inline `open`
// attribute that would otherwise re-pop the section after a rerender
// (a card rendered `<details open>` would otherwise ignore that the user
// just collapsed it).
//
// State is scoped to the current page — switching tabs clears it, so
// expanding "Server-Side Backups" on System doesn't auto-expand a
// like-named section on a different page. `restoreDetailsState` is
// called by the page router after each render with the page id; a
// scope change drops the map.
const userDetailsState = new Map();
let detailsScope = null;

function detailsKey(d) {
  if (d.dataset.sectionKey) return `key:${d.dataset.sectionKey}`;
  const summary = d.querySelector(':scope > summary');
  if (!summary) return null;
  // Strip every digit + comma from the summary text. Counts and
  // numbered prefixes appear in many summaries across the site —
  // "Server-Side Backups (5)", "5 active player merge rules",
  // "Show recent chests (1,234)" — and they change whenever an
  // in-section action mutates the underlying data. Removing the
  // numbers altogether keeps the key stable across renders without
  // having to enumerate each variation. Multiple summaries that
  // differ only in their numeric contents would alias here, but
  // pages that need to disambiguate can set data-section-key
  // explicitly.
  const text = summary.textContent
    .replace(/[\d,]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return `summary:${text}`;
}

if (typeof document !== 'undefined') {
  document.addEventListener('toggle', (e) => {
    const d = e.target;
    if (!(d instanceof HTMLDetailsElement)) return;
    const key = detailsKey(d);
    if (!key) return;
    userDetailsState.set(key, d.open);
  }, true);
}

// ─── Screenshot evidence: hover preview + zoomable lightbox ───────────────────
// Shared by every "hover a row to see the screenshot it came from" affordance:
// OCR-missing-player-name chests, unresolved resource-import rows and first-seen
// members. Driven by a URL rather than an id so any endpoint can feed it.
//
// Markup contract: give the trigger `class="unknown-crop-hover"` and
// `data-crop-url="..."`. Add `data-crop-wide` when the image is wide and short (a
// full history row) so it gets more horizontal room than a square chest crop.
//
// Two tiers on purpose. Hover is a glance — capped by the viewport, so on a
// narrow window it can still land below 1:1. Clicking opens the lightbox, which
// is where the crop is actually *read*: it magnifies past natural size, which a
// hover panel anchored to a table row can never do.

const CROP_UNAVAILABLE = t('Screenshot no longer available (aged out of retention).');

let cropPreviewEl = null;

export function showCropPreview(url, trigger, { wide = false } = {}) {
  hideCropPreview();
  if (!url) return;
  const pop = document.createElement('div');
  pop.className = `unknown-crop-preview${wide ? ' unknown-crop-preview-wide' : ''}`;
  const img = document.createElement('img');
  // Assigned as a property, not interpolated into innerHTML, so a crafted URL
  // can't inject markup here.
  img.src = url;
  img.alt = t('Screenshot of the row this entry came from');
  // Chest batch crops were aged out by the old screenshot retention while the DB
  // row keeps pointing at them, so a hover on an old entry can 404. Say so instead of showing
  // a broken-image icon.
  img.addEventListener('error', () => {
    pop.textContent = CROP_UNAVAILABLE;
    pop.classList.add('unknown-crop-preview-empty');
    placeCropPreview(pop, trigger);
  });
  // The panel is sized in viewport units, so its real box isn't known until the
  // image has decoded and laid out. Re-place it then, or a big preview next to a
  // row near the right/bottom edge opens clipped.
  img.addEventListener('load', () => placeCropPreview(pop, trigger));
  pop.appendChild(img);
  document.body.appendChild(pop);
  cropPreviewEl = pop;
  placeCropPreview(pop, trigger);
}

/**
 * Park the panel beside its trigger, clamped to the viewport on both axes.
 * Measures the rendered panel rather than assuming a width, so the CSS caps stay
 * the single source of truth for how big a preview gets.
 */
function placeCropPreview(pop, trigger) {
  if (pop !== cropPreviewEl) return; // a later hover already replaced it
  const rect = trigger.getBoundingClientRect();
  const viewW = document.documentElement.clientWidth;
  const viewH = document.documentElement.clientHeight;
  const w = pop.offsetWidth;
  const h = pop.offsetHeight;
  const gap = 12;

  // Prefer the right of the trigger, flip to its left when that overflows, and
  // only then clamp — a preview wider than the gap has nowhere else to go.
  let left = rect.right + gap;
  if (left + w > viewW - 8) left = rect.left - gap - w;
  left = Math.min(Math.max(8, left), Math.max(8, viewW - w - 8));

  let top = rect.top;
  if (top + h > viewH - 8) top = viewH - h - 8;
  top = Math.max(8, top);

  pop.style.left = `${window.scrollX + left}px`;
  pop.style.top = `${window.scrollY + top}px`;
}

export function hideCropPreview() {
  if (cropPreviewEl) {
    cropPreviewEl.remove();
    cropPreviewEl = null;
  }
}

let cropLightbox = null;

/**
 * Full-screen zoomable view of one evidence crop. Opens scaled to fit and zooms
 * freely past 1:1 — the crops are ~1000px-wide game screenshots whose player
 * names are exactly the thing OCR couldn't read, so magnifying beyond natural
 * size is the whole point.
 */
export function openCropLightbox(url, { returnFocusTo = null } = {}) {
  if (!url) return;
  hideCropPreview();
  closeCropLightbox();

  const overlay = document.createElement('div');
  overlay.className = 'crop-lightbox';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', t('Screenshot evidence'));
  overlay.innerHTML = `
    <div class="crop-lightbox-bar" role="toolbar" aria-label="${t('Screenshot zoom')}">
      <span class="crop-lightbox-zoom" aria-live="polite">…</span>
      <button class="btn btn-tight" data-zoom="out" title="${t('Zoom out (−)')}" aria-label="${t('Zoom out')}">−</button>
      <button class="btn btn-tight" data-zoom="in" title="${t('Zoom in (+)')}" aria-label="${t('Zoom in')}">+</button>
      <button class="btn btn-tight" data-zoom="fit" title="${t('Fit to screen (0)')}">${t('Fit')}</button>
      <button class="btn btn-tight" data-zoom="one" title="${t('Actual pixel size (1)')}">1:1</button>
      <a class="btn btn-tight crop-lightbox-raw" target="_blank" rel="noopener">${t('Open original ↗')}</a>
      <button class="btn btn-tight crop-lightbox-close" title="${t('Close (Esc)')}" aria-label="${t('Close')}">✕</button>
    </div>
    <div class="crop-lightbox-stage" tabindex="-1"></div>
  `;
  const stage = overlay.querySelector('.crop-lightbox-stage');
  const zoomLabel = overlay.querySelector('.crop-lightbox-zoom');
  // Set as a property for the same reason as img.src above.
  overlay.querySelector('.crop-lightbox-raw').href = url;

  const img = document.createElement('img');
  img.alt = t('Full-size screenshot of the row this entry came from');
  img.draggable = false;
  stage.appendChild(img);

  const MIN_SCALE = 0.2;
  const MAX_SCALE = 8;
  let scale = 1;

  const fitScale = () => {
    const w = stage.clientWidth - 24;
    const h = stage.clientHeight - 24;
    if (!img.naturalWidth || !img.naturalHeight || w <= 0 || h <= 0) return 1;
    return Math.min(w / img.naturalWidth, h / img.naturalHeight);
  };

  const apply = () => {
    img.style.width = `${Math.round(img.naturalWidth * scale)}px`;
    zoomLabel.textContent = `${Math.round(scale * 100)}%`;
    stage.classList.toggle('is-pannable', img.offsetWidth > stage.clientWidth
      || img.offsetHeight > stage.clientHeight);
  };
  const setScale = (next) => {
    scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, next));
    apply();
  };

  img.addEventListener('load', () => {
    // A history row is ~1000×90: fitting it would stretch it to the full stage
    // height and turn it to mush. Cap the *opening* zoom only — the ceiling for
    // manual zooming stays high.
    setScale(Math.min(fitScale(), 3));
    stage.scrollLeft = (stage.scrollWidth - stage.clientWidth) / 2;
  });
  img.addEventListener('error', () => {
    stage.textContent = CROP_UNAVAILABLE;
    stage.classList.add('crop-lightbox-empty');
  });
  img.src = url;

  // Drag-to-pan, mouse only: touch already pans and pinch-zooms natively, and
  // hijacking it there would break both. Pointer capture keeps the drag alive
  // when the cursor runs off the stage mid-gesture.
  let panFrom = null;
  let dragged = false;
  stage.addEventListener('pointerdown', (event) => {
    if (event.pointerType !== 'mouse' || event.button !== 0) return;
    panFrom = { x: event.clientX, y: event.clientY, left: stage.scrollLeft, top: stage.scrollTop };
    dragged = false;
    stage.setPointerCapture(event.pointerId);
  });
  stage.addEventListener('pointermove', (event) => {
    if (!panFrom) return;
    const dx = event.clientX - panFrom.x;
    const dy = event.clientY - panFrom.y;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragged = true;
    stage.scrollLeft = panFrom.left - dx;
    stage.scrollTop = panFrom.top - dy;
  });
  const endPan = () => { panFrom = null; };
  stage.addEventListener('pointerup', endPan);
  stage.addEventListener('pointercancel', endPan);

  overlay.addEventListener('click', (event) => {
    const zoomBtn = event.target.closest?.('[data-zoom]');
    if (zoomBtn) {
      const mode = zoomBtn.dataset.zoom;
      if (mode === 'in') setScale(scale * 1.25);
      else if (mode === 'out') setScale(scale / 1.25);
      else setScale(mode === 'fit' ? fitScale() : 1);
      return;
    }
    if (event.target.closest?.('a')) return; // let "Open original" through
    // Releasing a pan gesture fires a click; don't read that as "dismiss".
    if (dragged) { dragged = false; return; }
    if (event.target.closest?.('.crop-lightbox-close')
      || event.target === overlay || event.target === stage) closeCropLightbox();
  });

  // Ctrl/⌘+wheel zooms; a bare wheel keeps scrolling the stage so panning a
  // zoomed-in crop still works the way every other scroll container does.
  stage.addEventListener('wheel', (event) => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    setScale(event.deltaY < 0 ? scale * 1.15 : scale / 1.15);
  }, { passive: false });

  // Capture phase + stopPropagation: the lightbox can open on top of a dialog
  // that has its own document-level Escape handler (the resource-unknowns modal),
  // and one Escape must only close the topmost layer.
  const onKey = (event) => {
    // Ctrl/⌘ combinations stay the browser's — notably Ctrl+− / Ctrl+0, which
    // collide with these shortcuts and must keep zooming the page itself.
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (!['Escape', '+', '=', '-', '_', '0', '1'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') closeCropLightbox();
    else if (event.key === '+' || event.key === '=') setScale(scale * 1.25);
    else if (event.key === '-' || event.key === '_') setScale(scale / 1.25);
    else setScale(event.key === '0' ? fitScale() : 1);
  };
  document.addEventListener('keydown', onKey, true);

  document.body.appendChild(overlay);
  // On the dialog stack for inert + focus return. Escape stays with onKey above,
  // which owns it together with the zoom shortcuts — so no onEscape here.
  // Focus goes to the stage, not the ✕ — landing on the close button makes a
  // stray Enter dismiss the thing the operator just opened; arrow keys scroll
  // the stage instead.
  const release = holdDialogFocus(overlay, { initial: stage, returnTo: returnFocusTo });
  cropLightbox = { overlay, onKey, release };
  requestAnimationFrame(() => overlay.classList.add('visible'));
}

export function closeCropLightbox() {
  if (!cropLightbox) return;
  const { overlay, onKey, release } = cropLightbox;
  cropLightbox = null;
  document.removeEventListener('keydown', onKey, true);
  overlay.classList.remove('visible');
  setTimeout(() => overlay.remove(), 180);
  release();
}

/**
 * Wire hover/focus previews and click-to-enlarge for every
 * `.unknown-crop-hover` inside `root`. Delegated, so it survives rerenders of
 * the subtree. Needed for containers outside #content (the resource modal lives
 * in #modalRoot).
 */
export function attachCropPreviews(root) {
  if (!root) return;
  const triggerFor = (event) => event.target.closest?.('.unknown-crop-hover');
  const show = (event) => {
    const trigger = triggerFor(event);
    if (!trigger) return;
    showCropPreview(trigger.dataset.cropUrl, trigger, {
      wide: trigger.dataset.cropWide !== undefined,
    });
  };
  const hide = (event) => {
    if (triggerFor(event)) hideCropPreview();
  };
  const enlarge = (event) => {
    const trigger = triggerFor(event);
    if (!trigger) return;
    event.preventDefault();
    openCropLightbox(trigger.dataset.cropUrl, { returnFocusTo: trigger });
  };
  root.addEventListener('mouseover', show);
  root.addEventListener('mouseout', hide);
  // Keyboard parity — the triggers are tabindex="0".
  root.addEventListener('focusin', show);
  root.addEventListener('focusout', hide);
  root.addEventListener('click', enlarge);
  root.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') enlarge(event);
  });
}

/**
 * Re-apply this page's open/closed choices to a part of it that drew itself
 * after the page's render: a section that loads its own data, or redraws after
 * a save (the Clans page's In-game sections). Unlike restoreDetailsState it
 * never changes the scope. Folds that share a summary ("How it works") need
 * their own data-section-key, or opening one opens them all.
 */
export function reapplyDetailsState(container) {
  if (!container) return;
  for (const d of container.querySelectorAll('details')) {
    const key = detailsKey(d);
    if (key && userDetailsState.has(key)) d.open = userDetailsState.get(key);
  }
}

export function restoreDetailsState(container, scope = null) {
  if (scope !== detailsScope) {
    userDetailsState.clear();
    detailsScope = scope;
    return;
  }
  const root = container ?? document;
  const list = root.querySelectorAll('details');
  for (const d of list) {
    const key = detailsKey(d);
    if (key && userDetailsState.has(key)) {
      d.open = userDetailsState.get(key);
    }
  }
}

export function notify(message, title = '') {
  if (typeof document === 'undefined' || !document.body) {
    if (typeof window !== 'undefined' && window.alert) window.alert(message);
    return Promise.resolve(true);
  }
  const root = ensureToastRoot();
  const kind = classifyToast(title);
  const ttl = kind === 'error' ? 6000 : 3500;

  const toast = document.createElement('div');
  toast.className = `toast toast-${kind}`;
  toast.innerHTML = `
    ${title ? `<div class="toast-title">${escapeHtml(title)}</div>` : ''}
    <div class="toast-message">${escapeHtml(message)}</div>
  `;
  root.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('visible'));

  let timer;
  const dismiss = () => {
    clearTimeout(timer);
    if (!toast.parentNode) return;
    toast.classList.remove('visible');
    setTimeout(() => toast.remove(), 200);
  };
  toast.addEventListener('click', dismiss);
  timer = setTimeout(dismiss, ttl);

  return Promise.resolve(true);
}

export function confirmDialog(message, { title = '', confirmLabel = t('Confirm'), cancelLabel = t('Cancel'), danger = false } = {}) {
  return openModal({ title, message, type: 'confirm', confirmLabel, cancelLabel, danger });
}

export function promptDialog(message, { title = '', defaultValue = '', confirmLabel = t('OK'), cancelLabel = t('Cancel') } = {}) {
  return openModal({ title, message, type: 'prompt', defaultValue, confirmLabel, cancelLabel });
}

/**
 * Modal with a <select> dropdown. Resolves to the selected option's
 * value on confirm, or null on cancel/escape/backdrop. Used by the
 * users page to force the operator to pick a destination clan when
 * demoting a superadmin (and when reassigning an orphaned member).
 *
 * Options must be an array of { value, label } pairs. The structure
 * mirrors promptDialog so the modal renders against the same shared
 * theme tokens — body + form-label + input + actions, all themed via
 * --bg-card / --text-primary / --accent-blue.
 */
export function selectDialog(message, options, {
  title = '',
  defaultValue = '',
  fieldLabel = '',
  confirmLabel = t('OK'),
  cancelLabel = t('Cancel'),
} = {}) {
  return new Promise((resolve) => {
    const root = document.getElementById('modalRoot');
    if (!root || !Array.isArray(options) || options.length === 0) {
      return resolve(null);
    }

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';

    const optionsHtml = options.map((opt) => {
      const v = String(opt.value);
      const selected = v === String(defaultValue) ? ' selected' : '';
      return `<option value="${escapeHtml(v)}"${selected}>${escapeHtml(opt.label)}</option>`;
    }).join('');

    const selectId = `modal-select-${Math.random().toString(36).slice(2, 10)}`;

    overlay.innerHTML = `
      <div class="modal-card" role="dialog" aria-modal="true">
        ${title ? `<div class="modal-title">${escapeHtml(title)}</div>` : ''}
        ${message ? `<div class="modal-body">${escapeHtml(message)}</div>` : ''}
        <div class="modal-form">
          ${fieldLabel ? `<label class="modal-form-label" for="${selectId}">${escapeHtml(fieldLabel)}</label>` : ''}
          <select id="${selectId}" class="input modal-input">${optionsHtml}</select>
        </div>
        <div class="modal-actions">
          <button class="btn modal-cancel">${escapeHtml(cancelLabel)}</button>
          <button class="btn btn-primary modal-confirm">${escapeHtml(confirmLabel)}</button>
        </div>
      </div>
    `;

    root.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('visible'));

    const card = overlay.querySelector('.modal-card');
    const select = overlay.querySelector('.modal-input');
    const confirmBtn = overlay.querySelector('.modal-confirm');
    const cancelBtn = overlay.querySelector('.modal-cancel');

    let release = () => {};
    const cleanup = (result) => {
      overlay.classList.remove('visible');
      setTimeout(() => overlay.remove(), 180);
      overlay.removeEventListener('keydown', onKey);
      release();
      resolve(result);
    };

    // Enter on the select submits; on a button it is left to the button (see
    // openModal — Enter on Cancel used to confirm).
    const onKey = (e) => {
      if (e.key === 'Enter' && e.target === select) {
        e.preventDefault();
        cleanup(select.value);
      }
    };
    overlay.addEventListener('keydown', onKey);

    confirmBtn.addEventListener('click', () => cleanup(select.value));
    cancelBtn.addEventListener('click', () => cleanup(null));
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) cleanup(null);
    });

    release = holdDialogFocus(overlay, { card, initial: select, onEscape: () => cleanup(null) });
  });
}

/**
 * Modal with several answers, one button each, plus Cancel. Resolves to the
 * chosen answer's `value`, or null on Cancel / Escape / backdrop. The LAST
 * choice is the primary button (rightmost). Used where a yes/no would hide a real third
 * option (Citadel: replace a saved army, or keep both as "Name (2)").
 *
 * @param {string} message
 * @param {{ value: string, label: string, danger?: boolean }[]} choices
 */
export function choiceDialog(message, choices, { title = '', cancelLabel = t('Cancel') } = {}) {
  return new Promise((resolve) => {
    const root = document.getElementById('modalRoot');
    if (!root || !Array.isArray(choices) || choices.length === 0) return resolve(null);

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    const buttons = choices.map((c, i) => {
      const kind = c.danger ? 'btn-danger-solid' : i === choices.length - 1 ? 'btn-primary' : '';
      return `<button class="btn ${kind} modal-choice" data-choice="${i}">${escapeHtml(c.label)}</button>`;
    }).join('');
    overlay.innerHTML = `
      <div class="modal-card" role="dialog" aria-modal="true">
        ${title ? `<div class="modal-title">${escapeHtml(title)}</div>` : ''}
        ${message ? `<div class="modal-body">${escapeHtml(message)}</div>` : ''}
        <div class="modal-actions modal-actions-wrap">
          <button class="btn modal-cancel">${escapeHtml(cancelLabel)}</button>
          ${buttons}
        </div>
      </div>
    `;

    root.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('visible'));

    const card = overlay.querySelector('.modal-card');
    let release = () => {};
    const cleanup = (result) => {
      overlay.classList.remove('visible');
      setTimeout(() => overlay.remove(), 180);
      release();
      resolve(result);
    };
    overlay.querySelectorAll('.modal-choice').forEach((btn) => {
      btn.addEventListener('click', () => cleanup(choices[Number(btn.dataset.choice)].value));
    });
    overlay.querySelector('.modal-cancel').addEventListener('click', () => cleanup(null));
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) cleanup(null);
    });
    // Opens on Cancel: none of the answers is a safe reflexive Enter.
    release = holdDialogFocus(overlay, { card, initial: overlay.querySelector('.modal-cancel'), onEscape: () => cleanup(null) });
  });
}

/**
 * Rich-content modal for read-mostly panels (e.g. the share-link analytics
 * + recovery view). Unlike openModal/confirmDialog, this renders *trusted*
 * caller-built HTML — the caller is responsible for escaping any dynamic
 * values (via escapeHtml) before passing them in.
 *
 * Returns a handle so the opener can wire up interactive controls inside the
 * body and re-render it in place:
 *   - `content`  — the .modal-content element (attach listeners here)
 *   - `setHtml(html)` — replace the body (e.g. after a recover action)
 *   - `close()`  — dismiss programmatically
 * `className` is added to the card, for a modal that needs its own layout.
 * `onClose` runs once when it closes, however it was closed.
 * Returns null if #modalRoot is missing.
 */
export function contentModal({ title = '', html = '', wide = false, className = '', onClose = null } = {}) {
  const root = document.getElementById('modalRoot');
  if (!root) return null;

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  const cardClass = ['modal-card', 'modal-card-rich', wide ? 'modal-card-wide' : '', className].filter(Boolean).join(' ');
  overlay.innerHTML = `
    <div class="${esc(cardClass)}" role="dialog" aria-modal="true">
      <div class="modal-head">
        <div class="modal-title">${escapeHtml(title)}</div>
        <button class="modal-close" type="button" aria-label="${t('Close')}">&times;</button>
      </div>
      <div class="modal-content"></div>
    </div>
  `;

  const contentEl = overlay.querySelector('.modal-content');
  contentEl.innerHTML = html;

  root.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('visible'));

  let release = () => {};
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    overlay.classList.remove('visible');
    setTimeout(() => overlay.remove(), 180);
    release();
    if (typeof onClose === 'function') onClose();
  };

  overlay.querySelector('.modal-close').addEventListener('click', close);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });

  // Focus lands on the dialog itself, so a screen reader announces its title
  // and the next Tab reaches the first control.
  release = holdDialogFocus(overlay, { card: overlay.querySelector('.modal-card'), onEscape: close });

  return {
    overlay,
    content: contentEl,
    close,
    setHtml: (h) => { contentEl.innerHTML = h; },
  };
}

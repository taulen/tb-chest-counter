// Shared resource formatting helpers.
//
// Lifted out of pages/resources.js so the Overview dashboard, the Admin
// ledger, and the member-detail resources section all format amounts,
// icons, and direction pills identically. The one non-obvious rule:
// `clan-speedup` amounts are stored in HOURS and render as `Xd Yh`.

import { esc } from './ui.js';
import { getCurrentUser } from './state.js';
import { t, tGame } from './i18n.js';
import { resourceIconUrl, timeIconUrl } from './game-art.js';
import { segLinksHtml } from './ui-kit.js';

/** The one resource counted in time; its amounts are hours. */
const CLAN_SPEEDUP = 'Clan Speedup';

/**
 * Format a resource amount for display. Speedups are stored in hours and
 * shown as days+hours; everything else is a plain grouped integer.
 */
export function formatResourceAmount(slug, amount) {
  const n = Number(amount) || 0;
  if (slug === 'clan-speedup') {
    const d = Math.floor(n / 24);
    const h = n % 24;
    if (d > 0 && h > 0) return t('{days}d {hours}h', { days: d, hours: h });
    if (d > 0) return t('{days}d', { days: d });
    return t('{hours}h', { hours: h });
  }
  return n.toLocaleString();
}

/**
 * A resource card's headline total, sized to its card. --fit is the text's
 * width counted in digits (a separator — comma, dot, space — is ~0.4 of one:
 * 0.26em against a digit's 0.65em), and style.css shrinks the font until that
 * fits the card: a phone's two-up card can't hold "2,037,150,260" at 1.35rem.
 */
export function resourceCardAmountHtml(slug, amount) {
  const text = formatResourceAmount(slug, amount);
  const fit = [...text].reduce((w, ch) => w + (/[\s.,'  ]/.test(ch) ? 0.4 : 1), 0);
  return `<div class="resource-card-amount" style="--fit:${fit.toFixed(1)}">${esc(text)}</div>`;
}

/** A short unit hint for a resource ("hrs" for speedups, else ""). */
export function resourceUnit(slug) {
  return slug === 'clan-speedup' ? 'time' : '';
}

/**
 * Compact amount for dense tables (e.g. the Totals matrix): "12.3M",
 * "1.5K", "450". Speedups keep their `Xd Yh` form (already short). Pair
 * with a title="…" carrying formatResourceAmount() for the exact value.
 */
export function formatResourceCompact(slug, amount) {
  const n = Number(amount) || 0;
  if (slug === 'clan-speedup') return formatResourceAmount(slug, n);
  if (n < 1000) return String(n);
  return new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}

/**
 * The game's own icon for a resource, by its (English) name, from the art the
 * server extracts out of the game's bundles — never an image of ours. Empty
 * when there is none yet (art not extracted, or a name the game lacks).
 * `amount`, when the icon stands beside one, picks Clan Speedup's colour: it is
 * stored in hours, and the game draws hours blue and days red.
 */
function iconImg(name, amount = null) {
  const timed = name === CLAN_SPEEDUP && amount !== null ? timeIconUrl(name, Math.abs(Number(amount) || 0) * 3600) : null;
  const url = timed ?? (name ? resourceIconUrl(name) : null);
  return url ? `<img src="${esc(url)}" class="resource-icon-img" alt="">` : '';
}

/** Inline icon + name for a resource. `slug` may be null (Unknown); `amount`: see iconImg. */
export function resourceIconHtml(slug, name, amount = null) {
  const label = esc(name != null ? tGame(name) : t('Unknown'));
  if (!slug) return label;
  // The name lives in its own span so it can truncate with an ellipsis
  // inside the fixed-width Resource column (long event names like "Torch
  // of Olympus Clan Fragment" would otherwise wrap to two lines). The
  // title carries the full name for hover.
  return `<span class="resource-type-cell">${iconImg(name, amount)}<span class="resource-type-name" title="${label}">${label}</span></span>`;
}

/**
 * Hover affordance for a row the reader left unresolved: previews the screenshot
 * row it came from, click to enlarge (lib/ui.js attachCropPreviews). data-crop-wide
 * because a history row is wide and short, so it needs more width than a chest crop.
 */
export function resourceCropHoverHtml(tx) {
  if (!tx.hasCrop) return '<span class="muted-copy">—</span>';
  return `<span class="unknown-crop-hover" data-crop-url="/api/resources/transactions/${tx.id}/crop"`
    + ` data-crop-wide tabindex="0" role="button"`
    + ` title="${t('Hover to preview the screenshot row this came from — click to enlarge')}">🖼️</span>`;
}

/** Just the icon (no label) — for compact cells/cards. Takes the resource's name; `amount`: see iconImg. */
export function resourceIconOnly(name, amount = null) {
  return iconImg(name, amount);
}

/**
 * The segmented tab control shown at the top of the Resources pages.
 * `active` is 'overview', 'totals', 'chests' or 'admin'. Links use hash
 * sub-routes so the browser back button and deep-links work.
 *
 * Overview, Totals and Chest rewards are read-only dashboards visible to every
 * clan member; the Admin tab (the ledger) is only rendered for
 * admins/superadmins so regular members never see it. The Admin page + API
 * still enforce this server-side — this is just UI hygiene.
 */
export function resourceTabsHtml(active) {
  // Resources is a tab of My Clan (Nov 2026: it left the main menu), so its
  // own sections sit under My Clan's sub-tab bar as the kit's segmented links
  // (docs/design-standard.md): real links to the existing routes, so
  // #resources/totals and #resources/admin keep working.
  const user = getCurrentUser();
  const isAdmin = user?.role === 'admin' || user?.role === 'superadmin';
  return segLinksHtml({
    label: t('Resources'),
    current: active,
    items: [
      { key: 'overview', label: t('Overview'), href: '#resources' },
      { key: 'totals', label: t('Totals'), href: '#resources/totals' },
      ...(isAdmin ? [{ key: 'admin', label: t('Admin'), href: '#resources/admin' }] : []),
    ],
  });
}

/** Sent/Took direction pill. `direction` is 1 (Sent) or -1 (Took). */
export function directionPillHtml(direction) {
  const isSent = direction === 1;
  return `<span class="resource-direction ${isSent ? 'resource-sent' : 'resource-took'}">${isSent ? t('Sent') : t('Took')}</span>`;
}

/**
 * A tiny inline-SVG sparkline (filled area + line) for a series of values.
 * Cheap enough to render many at once (card grid / member rows) without the
 * overhead of Chart.js canvases. Colors come from CSS via the .resource-spark
 * classes so it stays theme-aware.
 *
 * aria-hidden: it is decoration beside text that already states the totals
 * (a resource card, a member row), so a screen reader skips it rather than
 * announcing an unlabelled graphic.
 */
export function resourceSparklineSvg(values) {
  const vals = Array.isArray(values) ? values : [];
  if (!vals.length || vals.every((v) => v === 0)) {
    return '<svg class="resource-spark" viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true" focusable="false"></svg>';
  }
  const max = Math.max(...vals, 1);
  const n = vals.length;
  const step = n > 1 ? 100 / (n - 1) : 0;
  const pts = vals.map((v, i) => `${(i * step).toFixed(2)},${(26 - (v / max) * 24).toFixed(2)}`).join(' ');
  return `<svg class="resource-spark" viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true" focusable="false">
    <polygon class="resource-spark-area" points="0,28 ${pts} 100,28"></polygon>
    <polyline class="resource-spark-line" points="${pts}"></polyline>
  </svg>`;
}

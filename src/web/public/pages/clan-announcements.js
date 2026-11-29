// My Clan → Announcements: every clan announcement, read from the scanner
// account's own journal in the game, where each one lands — never from chat
// links (GET /api/game/clan/announcements, docs/battle-reports.md).
// Newest first; each one is its one-line headline (data/announcement-
// headline.ts: the first real line of the text, greetings skipped), the day
// and its author, with the whole text folded under it — the newest open.
// Each has the Chats page's Translate button: one announcement, on request,
// into the site language (POST /api/game/clan/announcements/translate).
// The strip over My Clan's tabs (clan.js) shows the newest one's headline.

import { api, apiPost } from '../lib/api.js';
import { esc, formatDate } from '../lib/ui.js';
import { t, getLanguage, languageName } from '../lib/i18n.js';
import { emptyHtml, errorStateHtml, notesHtml, refusalText, wireRetry } from '../lib/ui-kit.js';

/** The panel's placeholder until the tab is first opened (mountAnnouncements fills it). */
export function announcementsPanelHtml() {
  return `<div class="clan-announcements" data-clan-announcements><div class="ui-tile span-12"><p class="ui-sub">${t('Loading…')}</p></div></div>`;
}

/** "2026/11/27 16:01" in the viewer's clock. */
const when = (iso) => formatDate(iso).slice(0, 16);

/** The strip over My Clan's tabs: the newest announcement's headline, a link to the tab. '' when there is none. */
export function latestAnnouncementHtml(a) {
  if (!a?.headline) return '';
  return `<a class="ui-tile span-12 clan-ann-strip" href="#clan/announcements">
      <span class="clan-ann-label">${esc(t('Announcement'))}</span>
      <span class="clan-ann-headline">${esc(a.headline)}</span>
      <span class="clan-ann-meta">${esc(when(a.at))}${a.author ? ` · ${esc(a.author)}` : ''}</span>
    </a>`;
}

// ── Translate: on request, one announcement at a time ──────────────────────

/** `<lang>|<entryId>` → { status: loading | done | error, shown, from, text, same }. Kept while the page lives. */
const translations = new Map();
const trKey = (entryId) => `${getLanguage()}|${entryId}`;

function translateButtonHtml(a) {
  if (!/\p{L}/u.test(a.text ?? '')) return '';
  const tr = translations.get(trKey(a.entryId));
  const pressed = tr?.shown && tr.status === 'done';
  return `<div class="ann-tools"><button type="button" class="chat-translate" data-ann-translate="${esc(a.entryId)}" aria-pressed="${pressed ? 'true' : 'false'}"${tr?.status === 'loading' ? ' aria-busy="true"' : ''}>${esc(t('Translate'))}</button></div>`;
}

/** The translation, shown above the original (a long text would push it out of sight below). */
function translationHtml(entryId) {
  const tr = translations.get(trKey(entryId));
  if (!tr?.shown || tr.status === 'loading') return '';
  if (tr.status === 'error') {
    return `<p class="chat-translation is-error" role="status">${esc(t('Translation is not available right now. Try again later.'))}</p>`;
  }
  if (tr.same) {
    return `<p class="chat-translation" role="status">${esc(t('Already in {language}.', { language: languageName(tr.from ?? getLanguage()) }))}</p>`;
  }
  const from = tr.from ? t('Translated from {language}', { language: languageName(tr.from) }) : t('Translated');
  return `<div class="chat-translation" role="status"><span class="chat-tr-from">${esc(from)}</span><div class="ann-text" lang="${esc(getLanguage())}">${esc(tr.text)}</div></div>`;
}

/** Redraw one announcement's button and translation in place (focus stays on the button). */
function refreshTranslation(box, entryId) {
  const item = box.querySelector(`.ann-item[data-entry="${CSS.escape(entryId)}"]`);
  if (!item) return;
  const tr = translations.get(trKey(entryId));
  const btn = item.querySelector('[data-ann-translate]');
  if (btn) {
    btn.setAttribute('aria-pressed', tr?.shown && tr.status === 'done' ? 'true' : 'false');
    if (tr?.status === 'loading') btn.setAttribute('aria-busy', 'true');
    else btn.removeAttribute('aria-busy');
  }
  const slot = item.querySelector('[data-ann-tr]');
  if (slot) slot.innerHTML = translationHtml(entryId);
}

/** The Translate button: fetch this announcement's translation, or show / hide it. */
async function toggleTranslation(box, entryId) {
  const key = trKey(entryId);
  const tr = translations.get(key);
  if (tr?.status === 'loading') return;
  if (tr?.status === 'done') {
    tr.shown = !tr.shown;
    refreshTranslation(box, entryId);
    return;
  }
  // First click, or a retry after a failure.
  translations.set(key, { status: 'loading', shown: true });
  refreshTranslation(box, entryId);
  let next;
  try {
    const res = await apiPost('/game/clan/announcements/translate', { entryId, lang: getLanguage() });
    next = res && !res.error
      ? { status: 'done', shown: true, from: res.from ?? null, text: res.text ?? '', same: !!res.same }
      : { status: 'error', shown: true };
  } catch {
    next = { status: 'error', shown: true };
  }
  translations.set(key, next);
  refreshTranslation(box, entryId);
}

function itemHtml(a, i) {
  return `<details class="ann-item" data-entry="${esc(a.entryId)}"${i === 0 ? ' open' : ''}>
      <summary>
        <span class="ann-headline">${esc(a.headline)}</span>
        <span class="ann-meta">${esc(when(a.at))}${a.author ? ` · ${esc(a.author)}` : ''}</span>
      </summary>
      ${translateButtonHtml(a)}
      <div data-ann-tr>${translationHtml(a.entryId)}</div>
      <div class="ann-text">${esc(a.text)}</div>
    </details>`;
}

const notes = () => notesHtml([
  esc(t('Read from the game’s journal, where every clan announcement lands: a new one shows here within a few minutes.')),
  esc(t('The headline is the announcement’s first line, greetings left out.')),
]);

/** Fill the panel when the tab first shows (the element is fresh every render). */
export async function mountAnnouncements(content) {
  const box = content.querySelector('[data-clan-announcements]');
  if (!box || box.dataset.loaded) return;
  let res;
  try {
    res = await api('/game/clan/announcements');
  } catch (err) {
    if (err?.name === 'AbortError') return;
    res = null;
  }
  const why = refusalText(res);
  if (!res || why || !Array.isArray(res.announcements)) {
    box.innerHTML = `<div class="ui-tile span-12">${errorStateHtml(t("Couldn't load the announcements. Try again in a minute."), why)}</div>`;
    wireRetry(box, () => mountAnnouncements(content));
    return;
  }
  box.dataset.loaded = '1';
  const list = res.announcements;
  box.innerHTML = list.length
    ? `<div class="ui-tile span-12 ann-list">${list.map(itemHtml).join('')}</div>${notes()}`
    : `<div class="ui-tile span-12">${emptyHtml(t('No clan announcement yet.'))}</div>${notes()}`;
  box.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-ann-translate]') : null;
    if (btn && box.contains(btn)) void toggleTranslation(box, btn.dataset.annTranslate);
  });
}

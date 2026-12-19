// Who a name in an Events table is: the member's picture, as the Members board
// draws it (their account photo, else their hero's portrait, else the initial
// — /game/roster), and whether they are still in the clan (/members, the
// roster of active members). A member who has left keeps their row — they did
// take part — but reads "Left", greyed like an inactive account on the Users
// page, so the ones still in stand out.
//
// The Events page loads both once per load (loadEventPeople); the tables it
// mounts — its own, the scores cards (tinman-scores.js) and the game's
// standings (game-standings.js) — draw names with eventPersonHtml.
import { api } from './api.js';
import { esc } from './ui.js';
import { asList } from './ui-kit.js';
import { avatarHtml } from './avatar.js';
import { t } from './i18n.js';

/** memberId → avatar ({ kind, url, initial }) from /game/roster. */
let avatars = new Map();
/** Active member ids, or null when the roster couldn't be read: then nobody is marked as left. */
let onRoster = null;
/**
 * The last read, reused for a minute: stepping through runs reloads the page
 * each step. A clan switch reloads the whole app (shell.js), so a read never
 * outlives its clan.
 */
let last = { at: 0, list: [] };
const REUSE_MS = 60_000;

/**
 * Read the clan's pictures and roster for the tables to come. Returns the
 * active members (/members), which the Events page lists as non-participants.
 * Never rejects: a failed read just draws initials and marks nobody.
 */
export async function loadEventPeople() {
  if (Date.now() - last.at < REUSE_MS) return last.list;
  const [members, roster] = await Promise.all([
    api('/members').catch(() => null),
    api('/game/roster').catch(() => null),
  ]);
  const list = asList(members);
  onRoster = Array.isArray(members) ? new Set(list.map((m) => m.id)) : null;
  avatars = new Map(Object.entries(roster?.members || {}).map(([id, m]) => [Number(id), m?.avatar ?? null]));
  // A failed read is not kept: the next load tries again.
  last = onRoster ? { at: Date.now(), list } : { at: 0, list: [] };
  return list;
}

/** The member is known to have left: on no roster read, nobody is. */
export function hasLeftClan(memberId) {
  return memberId != null && onRoster !== null && !onRoster.has(memberId);
}

/**
 * A table's identity cell content: the picture, then the name (`nameHtml`,
 * already a link or escaped text) with a "Left" tag for a member no longer in
 * the clan, and the phone's summary line under it (`subHtml`, optional).
 * `name` is the plain name, for the initial when there is no picture.
 */
export function eventPersonHtml(memberId, name, nameHtml, subHtml = '') {
  const left = hasLeftClan(memberId);
  const pic = avatarHtml({ username: name, avatar: memberId != null ? avatars.get(memberId) ?? null : null }, { size: 'sm' });
  const tag = left ? `<span class="ev-left-tag" title="${esc(t('Not in the clan'))}">${esc(t('Left'))}</span>` : '';
  return `<span class="ev-person${left ? ' is-left' : ''}">${pic}<span class="ev-person-text">`
    + `<span class="ev-person-line"><span class="mrow-name">${nameHtml}</span>${tag}</span>`
    + `${subHtml ? `<span class="mrow-sub">${subHtml}</span>` : ''}</span></span>`;
}

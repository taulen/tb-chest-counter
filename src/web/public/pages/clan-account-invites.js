// Clans → "Account invites via chat": players DM the clan's scanner account a
// keyword and get a code for /join back (scheduler/chat-invites.ts,
// docs/account-invites.md). Off by default; loaded when its tab (Clans → In-game) is shown.
//
// Layout: one line on what it is, then the two settings as rows that save
// the moment they change (a switch; Off / Dry run / On), the site name as a
// sentence with an Edit link, and the fine print folded into "How it works".

import { escapeHtml, notify, formatDate, confirmDialog, memberLink, copyTextToClipboard, reapplyDetailsState } from '../lib/ui.js';
import { t, tn, playerName } from '../lib/i18n.js';
import { gameRankName } from '../lib/game-facts.js';
import { getCurrentUser, youRowAttr } from '../lib/state.js';

/**
 * The code an admin just made, per clan, so it survives the section's redraw
 * (the server never shows it again — it keeps only the hash). Lives only in
 * this page's memory: gone on reload.
 */
const madeCodes = new Map();

/** The section on the clan card's In-game tab. */
export function accountInvitesSectionHtml(clanId) {
  return `
        <section class="clan-section" id="clan-account-invites-details-${clanId}">
        <h3 class="clan-section-title">${t('Account invites via chat')}</h3>
        <div class="mt-12" id="clan-account-invites-${clanId}"><p class="muted-copy">${t('Loading…')}</p></div>
        </section>`;
}

/** Load the section when its tab is shown (the element is fresh every render, so nothing stacks). */
export function attachAccountInvites(root, clanId) {
  const section = root.querySelector(`#clan-account-invites-details-${clanId}`);
  // Only while its tab is on screen: a hidden tab panel loads nothing.
  if (section && !section.closest('[hidden]')) void loadAccountInvites(root, clanId);
}

async function loadAccountInvites(root, clanId) {
  const box = root.querySelector(`#clan-account-invites-${clanId}`);
  if (!box) return;
  try {
    const r = await fetch(`/api/clans/${clanId}/account-invites`);
    if (!r.ok) throw new Error(String(r.status));
    renderAccountInvites(root, box, clanId, await r.json());
    reapplyDetailsState(box);
  } catch {
    box.innerHTML = `<p class="warning-text">${t('Could not load the account invite settings.')}</p>`;
  }
}

/** A request's outcome, glyph + words. */
function statusText(status, reason) {
  if (status === 'sent') return `✓ ${t('Code sent')}`;
  if (status === 'pending' || status === 'sending') return `◐ ${t('Waiting to send')}`;
  if (status === 'unknown') return `? ${t('May have been sent (not resent)')}`;
  if (status === 'failed') return `✕ ${t('Could not be sent')}`;
  const why = {
    'not-member': t('not on the roster'),
    'no-player': t('not a player'),
    cooldown: t('asked again within 10 minutes'),
    duplicate: t('already waiting'),
    'chat-account-mismatch': t('chat account does not match the player'),
    channel: t('not a private chat with the scanner'),
    'sending-disabled': t('sending is off on this server'),
    'too-old': t('too old'),
    disabled: t('invites were switched off'),
  }[reason] || reason || '';
  return `– ${t('Not answered')}${why ? ` (${escapeHtml(why)})` : ''}`;
}

const WELCOME_MODES = ['off', 'dry-run', 'on'];

function welcomeModeLabel(mode) {
  return mode === 'on' ? t('On') : mode === 'dry-run' ? t('Dry run') : t('Off');
}

/** One settings row: title, one-line description, current state on the left; the control on the right. */
function settingRow({ title, desc, state = '', note = '', control }) {
  return `<div class="invite-setting">
      <div class="invite-setting-text">
        <div class="invite-setting-title">${title}</div>
        <div class="invite-setting-desc">${desc}</div>
        ${state ? `<div class="invite-setting-state">${state}</div>` : ''}
        ${note ? `<div class="invite-setting-note">${note}</div>` : ''}
      </div>
      <div class="invite-setting-control">${control}</div>
    </div>`;
}

function renderAccountInvites(root, box, clanId, data) {
  const s = data.settings;
  const isSuperAdmin = getCurrentUser()?.role === 'superadmin';
  const keywords = (data.keywords || []).map((k) => `<code>${escapeHtml(k)}</code>`).join(' ');
  const answerId = `clan-account-invites-enabled-${clanId}`;
  const welcomeLabelId = `clan-account-welcome-label-${clanId}`;

  const notices = [
    data.sendingDisabled ? t('Chat sending is switched off on this server (CHAT_SEND_DISABLED): nothing is answered.') : '',
    !data.scannerKnown ? t("The scanner account isn't known yet; it is read at the clan's next scan.") : '',
    // Our account is muted (the game's anti-spam), not the players: nothing goes out until then.
    data.chatPause ? t('The game muted the scanner account’s chat at {at}. Nothing is sent until {until}; messages wait and go out after that.', {
      at: data.chatPause.mutedAt ? formatDate(new Date(data.chatPause.mutedAt).toISOString()) : '—',
      until: formatDate(new Date(data.chatPause.until).toISOString()),
    }) : '',
  ].filter(Boolean);

  const answerState = s.enabled && s.enabledAt
    ? `<span class="invite-on">✓ ${t('On since {date}', { date: escapeHtml(formatDate(new Date(s.enabledAt).toISOString())) })}</span>`
    : `<span class="invite-off">○ ${t('Off')}</span>`;
  const linked = tn(data.linkedAccounts, '{n} linked account in this clan.', '{n} linked accounts in this clan.', { n: data.linkedAccounts });

  const answerRow = settingRow({
    title: `<label for="${answerId}">${t('Answer code requests')}</label>`,
    desc: t('A member messages the scanner account “code” in the game and gets one back.'),
    state: `${answerState} · ${linked}`,
    control: `<input type="checkbox" role="switch" class="invite-switch" id="${answerId}" ${s.enabled ? 'checked' : ''}>`,
  });

  const progress = welcomeProgressText(data.welcomeProgress, s);
  const perDay = data.welcomeLimits?.perDay ?? 3;
  const welcomeRow = settingRow({
    title: `<span id="${welcomeLabelId}">${t('Send members a welcome')}</span>`,
    desc: t('The scanner account greets each member without an account once, then everyone who joins, and tells them to message it “help” — never a code: that comes only when they ask. At most {n} a day, an hour or more apart.', { n: perDay }),
    state: progress ? escapeHtml(progress) : '',
    note: s.welcomeMode === 'on' ? '' : `⚠ ${t('Dry run lists who would get a welcome and sends nothing.')}`,
    control: `<div class="invite-segmented" role="radiogroup" aria-labelledby="${welcomeLabelId}">
        ${WELCOME_MODES.map((m) => `<button type="button" role="radio" class="invite-segmented-btn${s.welcomeMode === m ? ' is-active' : ''}" aria-checked="${s.welcomeMode === m}" data-welcome-mode="${m}">${welcomeModeLabel(m)}</button>`).join('')}
      </div>`,
  });

  const siteLine = data.siteName
    ? t('Messages name the site as {site}.', { site: `<strong>${escapeHtml(data.siteName)}</strong>` })
    : `⚠ ${t('No public address is set, so messages say “the TB Chest Counter site”.')}`;
  const siteRow = `<div class="invite-site" data-site-view>
      <span>${siteLine}</span>
      ${isSuperAdmin ? `<button type="button" class="invite-link-btn" data-site-edit>${t('Edit')}</button>` : ''}
    </div>
    ${isSuperAdmin ? `<form class="invite-site-form" data-site-form hidden>
      <label class="visually-hidden" for="clan-account-site-${clanId}">${t('Site name in messages (every clan)')}</label>
      <input id="clan-account-site-${clanId}" class="input" type="text" maxlength="80" spellcheck="false" placeholder="cwb.fyi" value="${escapeHtml(data.siteName || '')}">
      <button class="btn btn-primary btn-sm" type="submit">${t('Save')}</button>
      <button class="btn btn-sm" type="button" data-site-cancel>${t('Cancel')}</button>
      <span class="invite-site-hint">${t('Every clan. Leave it as the public address unless the game should see another name.')}</span>
    </form>` : ''}`;

  const how = `<details class="invite-how" data-section-key="clan-invites-how">
      <summary>${t('How it works')}</summary>
      <ul>
        <li>${t('Words that ask for a code: {words}', { words: keywords })}</li>
        <li>${t('Only members on the roster get a code. It lasts 72 hours, works once, and a player gets at most one every 10 minutes.')}</li>
        <li>${t('The scanner account sends the codes, so its own player never gets one.')}</li>
        <li>${t('A welcome never carries a code or the site. It greets the player by name, says what TB Chest Counter is and to message “help” (which explains how to sign in), and ends by saying it is automated: questions go to the {leader}, by name, or a {superior}. Its wording is different every time.', { leader: escapeHtml(gameRankName(1)), superior: escapeHtml(gameRankName(2)) })}</li>
        <li>${t('On the Join page the code creates their account linked to their player, sets a new password, or adds this clan to their account.')}</li>
        <li>${t('Roles follow the game: the {leader} and {superior} ranks are admins here, everyone else a member. Someone who leaves the clan in the game loses access until they are back.', { leader: escapeHtml(gameRankName(1)), superior: escapeHtml(gameRankName(2)) })}</li>
        <li>${t('The game blocks links, so messages spell the site out and tell players to pick “{label}”.', { label: escapeHtml(t('Have a code? Join here')) })}</li>
      </ul>
    </details>`;

  // Dry run: the list it is for — who switching it on would message now.
  const would = s.welcomeMode === 'dry-run' ? (data.wouldGetCode || []) : [];
  const wouldTable = s.welcomeMode === 'dry-run' ? `
    <details class="invite-how" data-section-key="clan-invites-would">
    <summary>${escapeHtml(tn(would.length, '{n} member would get a welcome', '{n} members would get a welcome', { n: would.length }))}</summary>
    <p class="ui-sub">${escapeHtml(t('Dry run: nothing is sent. Switch to On to send these, at most {n} a day.', { n: perDay }))}</p>
    ${would.length ? `<div class="table-wrap invite-would">
      <table class="data-table account-invite-would">
        <thead><tr><th scope="col">${t('Player')}</th><th scope="col">${t('Joined')}</th></tr></thead>
        <tbody>
          ${would.map((w) => `<tr${youRowAttr({ memberId: w.memberId })}><td>${memberLink(w.memberId, w.player)}</td><td>${w.joinedAt ? escapeHtml(formatDate(new Date(w.joinedAt * 1000).toISOString()).slice(0, 10)) : ''}</td></tr>`).join('')}
        </tbody>
      </table>
    </div>` : ''}
    </details>` : '';

  const welcomesTable = s.welcomeMode !== 'dry-run' && (data.welcomes || []).length ? `
    <details class="invite-how" data-section-key="clan-invites-welcomes">
    <summary>${t('Welcomes sent')} · ${data.welcomes.length}</summary>
    <div class="table-wrap invite-would">
      <table class="data-table table-responsive account-invite-welcomes">
        <thead><tr><th scope="col">${t('Player')}</th><th scope="col">${t('Joined')}</th><th scope="col">${t('Sent')}</th><th scope="col">${t('Status')}</th><th scope="col">${t('Account')}</th></tr></thead>
        <tbody>
          ${data.welcomes.map((w) => `<tr${youRowAttr({ memberId: w.memberId })}>
            <td data-label="${escapeHtml(t('Player'))}" data-role="primary"><span class="mrow-name">${memberLink(w.memberId, w.player)}</span><span class="mrow-sub">${welcomeStatusText(w.status, w.reason)}</span></td>
            <td data-label="${escapeHtml(t('Joined'))}">${w.joinedAt ? escapeHtml(formatDate(new Date(w.joinedAt * 1000).toISOString()).slice(0, 10)) : ''}</td>
            <td data-label="${escapeHtml(t('Sent'))}">${w.status === 'sent' && w.updatedAt ? escapeHtml(formatDate(w.updatedAt)) : ''}</td>
            <td data-label="${escapeHtml(t('Status'))}" data-role="hidden">${welcomeStatusText(w.status, w.reason)}</td>
            <td data-label="${escapeHtml(t('Account'))}">${welcomeAccountHtml(w)}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>
    </details>` : '';

  const requestsTable = (data.recent || []).length ? `
    <details class="invite-how" data-section-key="clan-invites-requests">
    <summary>${t('Recent code requests')} · ${data.recent.length}</summary>
    <div class="table-wrap">
      <table class="data-table table-responsive account-invite-requests">
        <thead><tr><th scope="col">${t('Asked')}</th><th scope="col">${t('Player')}</th><th scope="col">${t('Status')}</th></tr></thead>
        <tbody>
          ${data.recent.map((r) => `<tr${youRowAttr({ memberId: r.memberId })}>
            <td data-label="${escapeHtml(t('Asked'))}">${escapeHtml(formatDate(new Date(r.requestedAt).toISOString()))}</td>
            <td data-label="${escapeHtml(t('Player'))}" data-role="primary"><span class="mrow-name">${r.player ? memberLink(r.memberId, r.player) : `<span class="muted-copy">${t('Unknown')}</span>`}</span><span class="mrow-sub">${statusText(r.status, r.reason)}</span></td>
            <td data-label="${escapeHtml(t('Status'))}" data-role="hidden">${statusText(r.status, r.reason)}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>
    </details>` : '';

  box.innerHTML = `
    <div class="invite-panel">
      <p class="invite-lede">${data.scannerPlayer
        ? t('Players get a one-time code from the scanner account, {name}, in the game chat, and enter it on the site to get an account linked to their player.', { name: `<strong>${escapeHtml(data.scannerPlayer)}</strong>` })
        : t('Players get a one-time code from the scanner account in the game chat, and enter it on the site to get an account linked to their player.')}</p>
      ${notices.map((n) => `<p class="invite-notice">⚠ ${escapeHtml(n)}</p>`).join('')}
      <div class="invite-settings">${answerRow}${welcomeRow}</div>
      ${wouldTable}
      ${siteRow}
      ${manualSectionHtml(clanId, data, isSuperAdmin)}
      ${welcomesTable}
      ${requestsTable}
      ${how}
    </div>`;

  wireManualCodes(root, box, clanId);

  // The switch saves on change; a failed save puts it back.
  const sw = box.querySelector(`#${answerId}`);
  sw?.addEventListener('change', async () => {
    if (!(await save({ enabled: sw.checked }))) sw.checked = !sw.checked;
  });

  // Off / Dry run / On save on click; On asks first while it would message members.
  for (const btn of box.querySelectorAll('[data-welcome-mode]')) {
    btn.addEventListener('click', async () => {
      const mode = btn.dataset.welcomeMode;
      if (mode === s.welcomeMode) return;
      const p = data.welcomeProgress;
      const due = (s.welcomeBacklogAt ? p?.due : p?.backlogDue) ?? 0;
      if (mode === 'on' && due > 0) {
        const ok = await confirmDialog(
          tn(due, 'The scanner account will greet {n} member, at most {perDay} a day.', 'The scanner account will greet {n} members, at most {perDay} a day.', { n: due, perDay: data.welcomeLimits?.perDay ?? 3 }),
          { title: t('Send members a welcome'), confirmLabel: t('Switch on') },
        );
        if (!ok) return;
      }
      await save({ welcomeMode: mode });
    });
  }

  // Site name: a sentence with Edit, which swaps in the field.
  const view = box.querySelector('[data-site-view]');
  const form = box.querySelector('[data-site-form]');
  box.querySelector('[data-site-edit]')?.addEventListener('click', () => {
    if (!form || !view) return;
    view.hidden = true;
    form.hidden = false;
    form.querySelector('input')?.focus();
  });
  box.querySelector('[data-site-cancel]')?.addEventListener('click', () => {
    if (!form || !view) return;
    form.hidden = true;
    view.hidden = false;
  });
  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    void save({ siteName: form.querySelector('input')?.value || '' }, `/api/clans/${clanId}/account-invites/site-name`);
  });

  /** PUT, then redraw from the server; true when it saved. */
  async function save(payload, url = `/api/clans/${clanId}/account-invites`) {
    try {
      const r = await fetch(url, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        notify(t('Save failed: {error}', { error: j.error || r.status }), t('Account invites via chat'));
        return false;
      }
      notify(t('Saved.'), t('Account invites via chat'));
      void loadAccountInvites(root, clanId);
      return true;
    } catch {
      notify(t('Save failed.'), t('Account invites via chat'));
      return false;
    }
  }
}

// ── Codes made by hand ──────────────────────────────────────────────────────
// For when the scanner account can't send one (muted, or the player doesn't
// read the chat): an admin makes the code here and passes it on. The same
// code as the chat's — 72 hours, once, only for that player. A clan admin
// can't make one for a player who already has an account (it could only take
// that account over); the superadmin can, and it then sets a new password.

/** The roster as options: players without an account first; the rest only the superadmin may pick. */
function playerOptionsHtml(roster, isSuperAdmin) {
  const label = (p) => [p.name, p.rank != null ? gameRankName(p.rank) : ''].filter(Boolean).join(' · ');
  const free = roster.filter((p) => !p.account);
  const taken = roster.filter((p) => p.account);
  return `<option value="">${escapeHtml(t('Choose a player…'))}</option>
    ${free.map((p) => `<option value="${p.playerId}">${escapeHtml(label(p))}</option>`).join('')}
    ${taken.length ? `<optgroup label="${escapeHtml(isSuperAdmin ? t('Have an account (the code sets a new password)') : t('Have an account already'))}">
      ${taken.map((p) => `<option value="${p.playerId}"${isSuperAdmin ? '' : ' disabled'}>${escapeHtml(`${label(p)} (${p.account})`)}</option>`).join('')}
    </optgroup>` : ''}`;
}

/** The code just made: big, with copy buttons, until the page is left. */
function madeCodeHtml(made) {
  if (!made) return '';
  const until = formatDate(made.expiresAt).slice(0, 16);
  return `<div class="invite-made" role="status">
      <div class="invite-made-head">${t('Code for {player}', { player: `<strong>${escapeHtml(playerName(made.player || ''))}</strong>` })}</div>
      <div class="invite-made-code" translate="no">${escapeHtml(made.code)}</div>
      <div class="invite-made-meta">${escapeHtml(t('Works once, until {date}. Copy it now: it is not shown again once you leave this page.', { date: until }))}</div>
      ${made.account ? `<div class="invite-setting-note">⚠ ${escapeHtml(t('{player} already has an account ({account}): this code sets a new password for it.', { player: playerName(made.player || ''), account: made.account }))}</div>` : ''}
      <div class="invite-made-actions">
        <button type="button" class="btn btn-primary btn-sm" data-copy="code">${t('Copy code')}</button>
        <button type="button" class="btn btn-sm" data-copy="message">${t('Copy message')}</button>
      </div>
      <p class="invite-made-note">${escapeHtml(t('Give it only to {player}: whoever uses it becomes this player on the site. The message is in English and has no link, so it can go in the game chat too.', { player: playerName(made.player || '') }))}</p>
    </div>`;
}

function manualStatusHtml(c) {
  if (c.usedAt) return `<span class="invite-on">✓ ${escapeHtml(c.usedBy ? t('Used by {account}', { account: c.usedBy }) : t('Used'))}</span>`;
  if (Date.parse(c.expiresAt) <= Date.now()) return `<span class="muted-copy">○ ${escapeHtml(t('Code expired'))}</span>`;
  return `◐ ${escapeHtml(t('Works until {date}', { date: formatDate(c.expiresAt).slice(0, 16) }))}`;
}

function manualSectionHtml(clanId, data, isSuperAdmin) {
  const roster = data.roster || [];
  const codes = data.manualCodes || [];
  const selectId = `clan-account-manual-player-${clanId}`;
  const headId = `clan-account-manual-head-${clanId}`;
  const isOpen = (c) => !c.usedAt && Date.parse(c.expiresAt) > Date.now();
  const table = codes.length ? `
      <details class="invite-how" data-section-key="clan-invites-manual">
      <summary>${t('Codes made here')} · ${codes.length}</summary>
      <div class="table-wrap invite-would">
        <table class="data-table table-responsive account-invite-manual">
          <thead><tr><th scope="col">${t('Player')}</th><th scope="col">${t('Made by')}</th><th scope="col">${t('Made')}</th><th scope="col">${t('Status')}</th><th scope="col"><span class="visually-hidden">${t('Actions')}</span></th></tr></thead>
          <tbody>
            ${codes.map((c) => `<tr${youRowAttr({ memberId: c.memberId })}>
              <td data-label="${escapeHtml(t('Player'))}" data-role="primary"><span class="mrow-name">${memberLink(c.memberId, c.player)}</span><span class="mrow-sub">${manualStatusHtml(c)}</span></td>
              <td data-label="${escapeHtml(t('Made by'))}">${c.issuedBy ? escapeHtml(c.issuedBy) : '<span class="muted-copy">—</span>'}</td>
              <td data-label="${escapeHtml(t('Made'))}">${escapeHtml(formatDate(c.createdAt).slice(0, 16))}</td>
              <td data-label="${escapeHtml(t('Status'))}" data-role="hidden">${manualStatusHtml(c)}</td>
              <td data-label="">${isOpen(c) ? `<button type="button" class="invite-link-btn" data-withdraw="${c.id}">${t('Withdraw')}</button>` : ''}</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
      </details>` : '';
  return `<section class="invite-manual" aria-labelledby="${headId}">
      <h4 class="invite-subhead" id="${headId}">${t('Make a code yourself')}</h4>
      <p class="invite-setting-desc">${t('For when the scanner account can’t send one — muted, or the player doesn’t read the chat. You pass the code on; it works the same: 72 hours, once, only for that player.')}</p>
      ${roster.length ? `<form class="invite-manual-form" data-manual-form>
        <label class="visually-hidden" for="${selectId}">${t('Player')}</label>
        <select id="${selectId}" class="input" required>${playerOptionsHtml(roster, isSuperAdmin)}</select>
        <button class="btn btn-primary btn-sm" type="submit">${t('Make code')}</button>
      </form>` : `<p class="muted-copy">${t('The roster is read at the clan’s next scan.')}</p>`}
      ${madeCodeHtml(madeCodes.get(clanId))}
      ${table}
    </section>`;
}

function wireManualCodes(root, box, clanId) {
  const form = box.querySelector('[data-manual-form]');
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const select = form.querySelector('select');
    const playerId = Number(select?.value);
    if (!playerId) {
      select?.focus();
      return;
    }
    const submit = form.querySelector('button[type="submit"]');
    if (submit) submit.disabled = true;
    try {
      const r = await fetch(`/api/clans/${clanId}/account-invites/codes`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ playerId }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        notify(t('Could not make a code: {error}', { error: j.error || r.status }), t('Make a code yourself'));
        return;
      }
      madeCodes.set(clanId, j);
      await loadAccountInvites(root, clanId);
      box.querySelector('.invite-made [data-copy="code"]')?.focus();
    } catch {
      notify(t('Connection failed'), t('Make a code yourself'));
    } finally {
      if (submit) submit.disabled = false;
    }
  });

  for (const btn of box.querySelectorAll('.invite-made [data-copy]')) {
    btn.addEventListener('click', async () => {
      const made = madeCodes.get(clanId);
      if (!made) return;
      await copyTextToClipboard(btn.dataset.copy === 'message' ? made.message : made.code);
      const label = btn.textContent;
      btn.textContent = `✓ ${t('Copied')}`;
      setTimeout(() => { btn.textContent = label; }, 1500);
    });
  }

  for (const btn of box.querySelectorAll('[data-withdraw]')) {
    btn.addEventListener('click', async () => {
      const ok = await confirmDialog(t('Withdraw this code? It stops working at once.'), { title: t('Withdraw'), confirmLabel: t('Withdraw'), danger: true });
      if (!ok) return;
      const id = Number(btn.dataset.withdraw);
      try {
        const r = await fetch(`/api/clans/${clanId}/account-invites/codes/${id}`, { method: 'DELETE' });
        if (!r.ok) {
          const j = await r.json().catch(() => ({}));
          notify(t('Could not withdraw the code: {error}', { error: j.error || r.status }), t('Make a code yourself'));
        }
      } catch {
        notify(t('Connection failed'), t('Make a code yourself'));
      }
      if (madeCodes.get(clanId)?.codeId === id) madeCodes.delete(clanId);
      void loadAccountInvites(root, clanId);
    });
  }
}

/** "Codes sent: 34 of 98", or what switching on would do before the first switch-on. */
function welcomeProgressText(p, s) {
  if (!p) return '';
  if (!s.welcomeBacklogAt) {
    return tn(p.backlogDue, '{n} current member without an account would get one first.', '{n} current members without an account would get one first.', { n: p.backlogDue });
  }
  const sent = t('Welcomes sent: {sent} of {total}', { sent: p.sent, total: p.total });
  const skipped = p.skipped ? ` · ${tn(p.skipped, '{n} could not be sent', '{n} could not be sent', { n: p.skipped })}` : '';
  const paused = s.welcomeMode !== 'on' && p.due ? ` · ${t('paused')}` : '';
  return `${sent}${skipped}${paused}`;
}

/**
 * What became of a sent code: the account now linked to the player (whichever
 * code they used, with when; its name opens that player's profile), else
 * whether the code still works.
 */
function welcomeAccountHtml(w) {
  if (w.account) {
    const when = w.linkedAt ? ` title="${escapeHtml(formatDate(w.linkedAt))}"` : '';
    return `<span class="invite-on invite-account"${when}>✓ ${memberLink(w.memberId, w.account)}</span>`;
  }
  if (w.status !== 'sent') return '';
  // A welcome since Nov 29 2026 carries no code: nothing to expire, just no account yet.
  if (!w.codeExpiresAt) return `<span class="muted-copy">– ${escapeHtml(t('No account yet'))}</span>`;
  const expired = Date.parse(w.codeExpiresAt) < Date.now();
  return expired
    ? `<span class="muted-copy">○ ${escapeHtml(t('Code expired'))}</span>`
    : `<span class="muted-copy">– ${escapeHtml(t('Not used yet'))}</span>`;
}

/** A welcome's outcome, glyph + words. */
function welcomeStatusText(status, reason) {
  if (status === 'sent') return `✓ ${t('Sent')}`;
  if (status === 'dry-run') return `○ ${t('Would get a welcome (dry run)')}`;
  if (status === 'waiting' || status === 'sending') return `◐ ${t('Waiting to send')}`;
  if (status === 'unknown') return `? ${t('May have been sent (not resent)')}`;
  const why = {
    'no-chat-account': t('chat account not found'),
    'chat-account-mismatch': t('chat account does not match the player'),
    'asked-themselves': t('asked for a code themselves'),
    'open-chat-failed': t('could not open a private chat'),
    channel: t('not a private chat with the scanner'),
  }[reason] || reason || '';
  return `– ${t('Not sent')}${why ? ` (${escapeHtml(why)})` : ''}`;
}

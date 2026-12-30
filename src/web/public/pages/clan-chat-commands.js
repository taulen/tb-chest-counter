// Clans → "Chat commands": members message the clan's scanner account one
// word in the game ("me", "top", …) and get their numbers back in that chat
// (scheduler/chat-commands.ts, docs/chat-commands.md). Off by default; loaded
// when its tab (Clans → In-game) is shown. Built like "Account invites via chat" (its styles):
// one line on what it is, the switch as a row that saves on change, the
// commands (each with its own switch and a preview of its reply), the fine
// print folded into "How it works", then recent commands. `chats` has the
// clan's own list of chats in place of a switch: it is on while that has one.

import { escapeHtml, notify, formatDate, memberLink, reapplyDetailsState } from '../lib/ui.js';
import { t, tn, getLanguage } from '../lib/i18n.js';
import { gameRankName } from '../lib/game-facts.js';
import { youRowAttr } from '../lib/state.js';

/** The section on the clan card's In-game tab. */
export function chatCommandsSectionHtml(clanId) {
  return `
        <section class="clan-section" id="clan-chat-commands-details-${clanId}">
        <h3 class="clan-section-title">${t('Chat commands')}</h3>
        <div class="mt-12" id="clan-chat-commands-${clanId}"><p class="muted-copy">${t('Loading…')}</p></div>
        </section>`;
}

/** Load the section when its tab is shown (the element is fresh every render, so nothing stacks). */
export function attachChatCommands(root, clanId) {
  const section = root.querySelector(`#clan-chat-commands-details-${clanId}`);
  // Only while its tab is on screen: a hidden tab panel loads nothing.
  if (section && !section.closest('[hidden]')) void loadChatCommands(root, clanId);
}

async function loadChatCommands(root, clanId) {
  const box = root.querySelector(`#clan-chat-commands-${clanId}`);
  if (!box) return;
  try {
    const r = await fetch(`/api/clans/${clanId}/chat-commands`);
    if (!r.ok) throw new Error(String(r.status));
    renderChatCommands(root, box, clanId, await r.json());
    reapplyDetailsState(box);
  } catch {
    box.innerHTML = `<p class="warning-text">${t('Could not load the chat command settings.')}</p>`;
  }
}

/** What each command answers. */
function commandDescription(command, limits) {
  switch (command) {
    case 'me': return t('Your week: rank, points, chests, today, the goal, last week, might, guards and Gold Pass');
    case 'points': return t('This week’s points, rank and the goal');
    case 'chests': return t('This week’s chests by source, and your rank by chests');
    case 'top': return t('The clan’s top 10 this week');
    case 'progress': return t('The last 4 weeks against the goal');
    case 'score': return t('Your score and rank in the scored event running now, or the one that just ended');
    case 'events': return t('Events running now and coming up');
    case 'wealth': return t('The clan’s wealth: the milestone it sits at, the chests’ pace, and what pushing past it takes');
    case 'chats': return t('The chats your members should join, as you list them here');
    case 'site': return t('The site’s address, and how to get a sign-in code');
    case 'missing': return t('Who is behind pace this week (only {leader} and {superior})', { leader: gameRankName(1), superior: gameRankName(2) });
    case 'inactive': return t('Who has collected no chest for {days} days or more (only {leader} and {superior})', {
      days: limits?.inactiveDays ?? 3, leader: gameRankName(1), superior: gameRankName(2),
    });
    case 'help': return t('The list of commands, and how to sign in');
    default: return '';
  }
}

/** A command's outcome, glyph + words. */
function statusText(status, reason, limits) {
  if (status === 'sent') return `✓ ${t('Answered')}`;
  if (status === 'pending' || status === 'sending') return `◐ ${t('Waiting to send')}`;
  if (status === 'unknown') return `? ${t('May have been sent (not resent)')}`;
  if (status === 'failed') return `✕ ${t('Could not be sent')}`;
  const why = {
    'not-member': t('not on the roster'),
    'no-player': t('not a player'),
    'chat-account-mismatch': t('chat account does not match the player'),
    channel: t('not a private chat with the scanner'),
    'sending-disabled': t('sending is off on this server'),
    'too-old': t('too old'),
    disabled: t('commands were switched off'),
    repeat: tn(limits?.repeatMinutes ?? 10, 'asked again within {n} minute', 'asked again within {n} minutes', { n: limits?.repeatMinutes ?? 10 }),
    'player-limit': t('over the hourly limit for one member'),
    'group-off': t('answering in the group chat is off'),
    'no-chats': t('no chats are listed'),
  }[reason] || reason || '';
  return `– ${t('Not answered')}${why ? ` (${escapeHtml(why)})` : ''}`;
}

function renderChatCommands(root, box, clanId, data) {
  const s = data.settings;
  const limits = data.limits || {};
  const switchId = `clan-chat-commands-enabled-${clanId}`;

  const notices = [
    data.sendingDisabled ? t('Chat sending is switched off on this server (CHAT_SEND_DISABLED): nothing is answered.') : '',
    data.chatPause ? t('The game muted the scanner account’s chat at {at}. Nothing is sent until {until}; replies wait until then.', {
      at: data.chatPause.mutedAt ? formatDate(new Date(data.chatPause.mutedAt).toISOString()) : '—',
      until: formatDate(new Date(data.chatPause.until).toISOString()),
    }) : '',
  ].filter(Boolean);

  const state = s.enabled && s.enabledAt
    ? `<span class="invite-on">✓ ${t('On since {date}', { date: escapeHtml(formatDate(new Date(s.enabledAt).toISOString())) })}</span>`
    : `<span class="invite-off">○ ${t('Off')}</span>`;
  const sent = tn(data.sentLastDay || 0, '{n} reply in the last 24 hours', '{n} replies in the last 24 hours', { n: data.sentLastDay || 0 });

  const switchRow = `<div class="invite-setting">
      <div class="invite-setting-text">
        <div class="invite-setting-title"><label for="${switchId}">${t('Answer chat commands')}</label></div>
        <div class="invite-setting-desc">${t('Replies go only to the member who asked, in their private chat with the scanner account.')}</div>
        <div class="invite-setting-state">${state} · ${escapeHtml(sent)}</div>
      </div>
      <div class="invite-setting-control"><input type="checkbox" role="switch" class="invite-switch" id="${switchId}" ${s.enabled ? 'checked' : ''}></div>
    </div>`;

  // Also answer in the chat digest's group chat (CWB • Carter), for everyone there.
  const groupId = `clan-chat-commands-group-${clanId}`;
  const groupName = data.groupChat?.name || '';
  const groupState = !data.groupChat
    ? `<span class="invite-off">○ ${t('No group chat is picked under In-game chat digest yet.')}</span>`
    : s.groupEnabled && s.groupEnabledAt
      ? `<span class="invite-on">✓ ${t('On since {date}', { date: escapeHtml(formatDate(new Date(s.groupEnabledAt).toISOString())) })}</span>`
      : `<span class="invite-off">○ ${t('Off')}</span>`;
  const groupRow = `<div class="invite-setting">
      <div class="invite-setting-text">
        <div class="invite-setting-title"><label for="${groupId}">${groupName
          ? t('Also answer in {chat}', { chat: escapeHtml(groupName) })
          : t('Also answer in the digest’s group chat')}</label></div>
        <div class="invite-setting-desc">${t('Commands written in the group chat the daily digest goes to are answered there, for everyone in it. Never in any other chat.')}</div>
        <div class="invite-setting-state">${groupState}</div>
        ${s.enabled ? '' : `<div class="invite-setting-note">${t('Only while chat commands are on.')}</div>`}
      </div>
      <div class="invite-setting-control"><input type="checkbox" role="switch" class="invite-switch" id="${groupId}" ${s.groupEnabled ? 'checked' : ''} ${data.groupChat ? '' : 'disabled'}></div>
    </div>`;

  // Every command: what it answers, its own switch (help is always on — the
  // welcomes point members there), its replies this week, and a preview.
  const commands = [...(data.commands || []), 'help', ...(data.leaderCommands || [])];
  const off = new Set(s.disabledCommands || []);
  // `chats` is on while the clan lists a chat; it has no switch.
  const joinChats = s.joinChats || [];
  const isOn = (c) => (c === 'chats' ? joinChats.length > 0 : c === 'help' || !off.has(c));
  const onCount = commands.filter(isOn).length;
  const chatsId = `clan-chat-cmd-chats-${clanId}`;
  const maxChats = limits.joinChats ?? 10;
  const maxChars = limits.joinChatChars ?? 80;
  const chatsEditor = () => `<div class="chat-cmd-chats">
      <label class="chat-cmd-chats-label" for="${chatsId}">${t('Chats to join, one per line')}</label>
      <textarea id="${chatsId}" class="input chat-cmd-chats-input" rows="${Math.min(maxChats, Math.max(3, joinChats.length + 1))}" spellcheck="false"
        placeholder="${escapeHtml(t('One chat per line, with a note if you like: “Hits — ask an officer for an invite”'))}">${escapeHtml(joinChats.join('\n'))}</textarea>
      <div class="hint-text muted-copy">${escapeHtml(t('Up to {max} chats, {chars} characters each, sent as you write them. No links: the game blocks them.', { max: maxChats, chars: maxChars }))}</div>
      <button class="btn btn-sm" type="button" data-chats-save>${t('Save chats')}</button>
    </div>`;
  const commandRow = (c) => {
    const always = c === 'help';
    const listed = c === 'chats';
    const on = isOn(c);
    const id = `clan-chat-cmd-${clanId}-${c}`;
    const n = data.sentByCommand?.[c] || 0;
    const state = [
      always ? `<span class="invite-on">✓ ${t('Always on: the welcome messages point members here')}</span>`
        : listed ? (on
          ? `<span class="invite-on">✓ ${escapeHtml(tn(joinChats.length, '{n} chat listed', '{n} chats listed', { n: joinChats.length }))}</span>`
          : `<span class="invite-off">○ ${t('Off until a chat is listed: no reply, and left out of help')}</span>`)
          : on ? '' : `<span class="invite-off">○ ${t('Off')}</span> ${t('(left out of help)')}`,
      escapeHtml(tn(n, '{n} reply in the last 7 days', '{n} replies in the last 7 days', { n })),
    ].filter(Boolean).join(' · ');
    const title = always || listed ? `<code translate="no">${escapeHtml(c)}</code>` : `<label for="${id}"><code translate="no">${escapeHtml(c)}</code></label>`;
    return `<div class="invite-setting chat-cmd-row" data-cmd="${escapeHtml(c)}">
      <div class="invite-setting-text">
        <div class="invite-setting-title">${title}</div>
        <div class="invite-setting-desc">${escapeHtml(commandDescription(c, limits))}</div>
        <div class="invite-setting-state">${state}</div>
        ${listed ? chatsEditor() : ''}
        ${listed && !on ? '' : `<button class="btn btn-sm chat-cmd-preview-btn" type="button" data-cmd-preview aria-expanded="false">${t('Preview')}</button>
        <div class="chat-cmd-preview" data-cmd-preview-box hidden></div>`}
      </div>
      ${always || listed ? '' : `<div class="invite-setting-control"><input type="checkbox" role="switch" class="invite-switch" id="${id}" data-cmd-switch="${escapeHtml(c)}" ${on ? 'checked' : ''}></div>`}
    </div>`;
  };
  const list = `<details class="invite-how" data-section-key="clan-cmds-list">
      <summary>${t('Commands')} · ${escapeHtml(t('{on} of {total} on', { on: onCount, total: commands.length }))}</summary>
      <div class="invite-settings chat-cmd-rows">${commands.map(commandRow).join('')}</div>
    </details>`;

  const how = `<details class="invite-how" data-section-key="clan-cmds-how">
      <summary>${t('How it works')}</summary>
      <ul>
        <li>${t('Only members on the roster get an answer. A message that isn’t a command gets no reply.')}</li>
        <li>${t('The words work in any language. A reply comes in the member’s site language, else the chat digest’s; “puntos”, “очки”, “Punkte”… work too and answer in that language.')}</li>
        <li>${escapeHtml(t('So the game doesn’t mute the scanner account: at most {perRun} replies a minute and {clanPerHour} an hour for the clan, {playerPerHour} an hour for one member, and the same command again within {minutes} minutes gets nothing.', {
          perRun: limits.perRun ?? 3, clanPerHour: limits.clanPerHour ?? 30, playerPerHour: limits.playerPerHour ?? 10, minutes: limits.repeatMinutes ?? 10,
        }))}</li>
        <li>${escapeHtml(t('In the group chat: one reply a minute and {groupPerHour} an hour, and {commands} asked again by anyone within {minutes} minutes gets nothing — the answer is right above.', {
          groupPerHour: limits.groupPerHour ?? 12, minutes: limits.repeatMinutes ?? 10,
          commands: (data.sharedCommands || ['top', 'events', 'help', 'missing']).join(', '),
        }))}</li>
        <li>${escapeHtml(t('Every reply is worded a little differently. The version least like what the scanner account sent in the last {hours} hours goes out, because the game reads repeated text as spam; a reply that could only repeat one waits.', { hours: data.varietyHours ?? 2 }))}</li>
        <li>${t('A command that is switched off is left out of help, and a member who asks for it is told the clan doesn’t use it.')}</li>
        <li>${t('Replies on this week’s figures end with when the chests were last counted and when the next count is: the numbers only change after a scan.')}</li>
        <li>${t('Every reply is one message, never longer than the chat allows: long lists end with “… and N more”.')}</li>
        <li>${t('Replies go out within a minute while the scanner keeps the game session of its last scan. After a server restart, the first command scans the clan to get one (at most every 10 minutes).')}</li>
      </ul>
    </details>`;

  const recent = (data.recent || []).length ? `
    <details class="invite-how" data-section-key="clan-cmds-recent">
    <summary>${t('Recent commands')} · ${data.recent.length}</summary>
    <div class="table-wrap">
      <table class="data-table table-responsive chat-cmd-requests">
        <thead><tr><th scope="col">${t('Asked')}</th><th scope="col">${t('Player')}</th><th scope="col">${t('Command')}</th><th scope="col">${t('Status')}</th></tr></thead>
        <tbody>
          ${data.recent.map((r) => `<tr${youRowAttr({ memberId: r.memberId })}>
            <td data-label="${escapeHtml(t('Asked'))}">${escapeHtml(formatDate(new Date(r.requestedAt).toISOString()))}</td>
            <td data-label="${escapeHtml(t('Player'))}" data-role="primary"><span class="mrow-name">${r.player ? memberLink(r.memberId, r.player) : `<span class="muted-copy">${t('Unknown')}</span>`}</span><span class="mrow-sub">${statusText(r.status, r.reason, limits)}</span></td>
            <td data-label="${escapeHtml(t('Command'))}" data-role="metric"><code translate="no">${escapeHtml(r.command)}</code></td>
            <td data-label="${escapeHtml(t('Status'))}" data-role="hidden">${statusText(r.status, r.reason, limits)}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>
    </details>` : '';

  box.innerHTML = `
    <div class="invite-panel">
      <p class="invite-lede">${data.scannerPlayer
        ? t('Members message the scanner account, {name}, one word in the game and get their numbers back in that chat.', { name: `<strong>${escapeHtml(data.scannerPlayer)}</strong>` })
        : t('Members message the scanner account one word in the game and get their numbers back in that chat.')}</p>
      ${notices.map((n) => `<p class="invite-notice">⚠ ${escapeHtml(n)}</p>`).join('')}
      <div class="invite-settings">${switchRow}${groupRow}</div>
      ${list}
      ${recent}
      ${how}
    </div>`;

  // Each switch saves on change; a failed save puts it back.
  const wire = (id, key) => {
    const sw = box.querySelector(`#${id}`);
    sw?.addEventListener('change', async () => {
      try {
        const r = await fetch(`/api/clans/${clanId}/chat-commands`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [key]: sw.checked }),
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) {
          sw.checked = !sw.checked;
          notify(t('Save failed: {error}', { error: j.error || r.status }), t('Chat commands'));
          return;
        }
        notify(t('Saved.'), t('Chat commands'));
        void loadChatCommands(root, clanId);
      } catch {
        sw.checked = !sw.checked;
        notify(t('Save failed.'), t('Chat commands'));
      }
    });
  };
  wire(switchId, 'enabled');
  wire(groupId, 'groupEnabled');

  // One command on or off: the list of the ones that are off is saved whole.
  box.querySelectorAll('[data-cmd-switch]').forEach((sw) => {
    sw.addEventListener('change', async () => {
      const disabledCommands = [...box.querySelectorAll('[data-cmd-switch]')].filter((x) => !x.checked).map((x) => x.dataset.cmdSwitch);
      try {
        const r = await fetch(`/api/clans/${clanId}/chat-commands`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ disabledCommands }),
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) {
          sw.checked = !sw.checked;
          notify(t('Save failed: {error}', { error: j.error || r.status }), t('Chat commands'));
          return;
        }
        notify(t('Saved.'), t('Chat commands'));
        void loadChatCommands(root, clanId);
      } catch {
        sw.checked = !sw.checked;
        notify(t('Save failed.'), t('Chat commands'));
      }
    });
  });

  // The `chats` list: saved whole; an empty one turns the command off. The
  // server checks it again (links, length) — these are the same rules, said
  // in the viewer's language.
  const chatsBox = box.querySelector(`#${chatsId}`);
  box.querySelector('[data-chats-save]')?.addEventListener('click', async (ev) => {
    const btn = ev.currentTarget;
    const lines = [...new Set(chatsBox.value.split('\n').map((l) => l.replace(/^[\s•·▸\-–—*]+/u, '').replace(/\s+/g, ' ').trim()).filter(Boolean))];
    const problem = lines.length > maxChats ? t('At most {max} chats.', { max: maxChats })
      : lines.some((l) => [...l].length > maxChars) ? t('A chat is longer than {chars} characters.', { chars: maxChars })
        : lines.some((l) => /[a-z][a-z0-9+.-]*:\/\/|\bwww\./i.test(l)) ? t('No links: the game blocks them in chat.')
          : '';
    if (problem) {
      notify(problem, t('Chat commands'));
      return;
    }
    btn.disabled = true;
    try {
      const r = await fetch(`/api/clans/${clanId}/chat-commands`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ joinChats: lines }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        notify(t('Save failed: {error}', { error: j.error || r.status }), t('Chat commands'));
        return;
      }
      notify(t('Saved.'), t('Chat commands'));
      void loadChatCommands(root, clanId);
    } catch {
      notify(t('Save failed.'), t('Chat commands'));
    } finally {
      btn.disabled = false;
    }
  });

  // Preview: one version of the reply as a member gets it; "Another version"
  // draws a new one (the wording changes, the figures don't).
  box.querySelectorAll('.chat-cmd-row').forEach((row) => {
    const command = row.dataset.cmd;
    const btn = row.querySelector('[data-cmd-preview]');
    const out = row.querySelector('[data-cmd-preview-box]');
    if (!btn || !out) return;
    let shown = '';
    const show = async () => {
      out.hidden = false;
      out.innerHTML = `<p class="muted-copy">${t('Loading…')}</p>`;
      try {
        // A few draws at most, until the wording differs from the one on screen.
        let j = null;
        for (let i = 0; i < 4; i++) {
          const seed = Math.floor(Math.random() * 2 ** 31);
          const r = await fetch(`/api/clans/${clanId}/chat-commands/preview?command=${encodeURIComponent(command)}&lang=${encodeURIComponent(getLanguage())}&seed=${seed}`);
          j = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(j.error || String(r.status));
          if (j.text !== shown) break;
        }
        shown = j.text;
        out.innerHTML = `<pre class="chat-digest-preview">${escapeHtml(j.text)}</pre>
          <div class="chat-cmd-preview-foot">
            <span class="muted-copy hint-text">${escapeHtml(t('As {player} gets it · {chars} characters', { player: j.player, chars: j.chars }))}</span>
            <button class="btn btn-sm" type="button" data-cmd-again>${t('Another version')}</button>
          </div>`;
        out.querySelector('[data-cmd-again]')?.addEventListener('click', () => { void show(); });
      } catch {
        out.innerHTML = `<p class="warning-text">${t('Could not load the preview.')}</p>`;
      }
    };
    btn?.addEventListener('click', () => {
      const open = btn.getAttribute('aria-expanded') === 'true';
      btn.setAttribute('aria-expanded', open ? 'false' : 'true');
      btn.textContent = open ? t('Preview') : t('Hide preview');
      if (open) {
        out.hidden = true;
        return;
      }
      void show();
    });
  });
}

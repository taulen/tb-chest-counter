// Clans → "Level-ups in chat": when a member reaches a new G/M/S/E tier, a new
// crypt level or takes their Dragon past an evolution (D100 → D101), the
// clan's scanner account says so in one group chat — everything new in one
// message, at most one every 3 hours (scheduler/level-milestones.ts,
// docs/level-milestones.md). Off by default; loaded when its tab (Clans →
// In-game) is shown. Built like "Chat commands" (its styles): one line on
// what it is, the switch as a row that saves on change, the chat and the
// language, the preview, the level-ups seen lately, the fine print folded
// into "How it works".

import { escapeHtml, notify, formatDate, memberLink, reapplyDetailsState } from '../lib/ui.js';
import { t, tn, tGame, LANGUAGES, playerName } from '../lib/i18n.js';
import { youRowAttr } from '../lib/state.js';

/** The section on the clan card's In-game tab. */
export function levelMilestonesSectionHtml(clanId) {
  return `
        <section class="clan-section" id="clan-level-milestones-details-${clanId}">
        <h3 class="clan-section-title">${t('Level-ups in chat')}</h3>
        <div class="mt-12" id="clan-level-milestones-${clanId}"><p class="muted-copy">${t('Loading…')}</p></div>
        </section>`;
}

/** Load the section when its tab is shown (the element is fresh every render, so nothing stacks). */
export function attachLevelMilestones(root, clanId) {
  const section = root.querySelector(`#clan-level-milestones-details-${clanId}`);
  // Only while its tab is on screen: a hidden tab panel loads nothing.
  if (section && !section.closest('[hidden]')) void loadLevelMilestones(root, clanId);
}

async function loadLevelMilestones(root, clanId) {
  const box = root.querySelector(`#clan-level-milestones-${clanId}`);
  if (!box) return;
  try {
    const r = await fetch(`/api/clans/${clanId}/level-milestones`);
    if (!r.ok) throw new Error(String(r.status));
    renderLevelMilestones(root, box, clanId, await r.json());
    reapplyDetailsState(box);
  } catch {
    box.innerHTML = `<p class="warning-text">${t('Could not load the level-up settings.')}</p>`;
  }
}

/** A level-up's outcome, glyph + words. */
function statusText(status) {
  if (status === 'posted') return `✓ ${t('Posted')}`;
  if (status === 'sending') return `◐ ${t('Sending')}`;
  if (status === 'unknown') return `? ${t('May have been posted (not resent)')}`;
  if (status === 'waiting') return `◐ ${t('Waiting for the next message')}`;
  if (status === 'expired') return `– ${t('Not posted (too old)')}`;
  return `○ ${t('Not posted (it was off)')}`;
}

/** A message's outcome, glyph + words. */
function postStatusText(status) {
  if (status === 'sent') return `✓ ${t('Posted')}`;
  if (status === 'failed') return `✕ ${t('Failed')}`;
  if (status === 'unknown') return `? ${t('Unknown — not resent')}`;
  return `◐ ${t('Sending')}`;
}

const when = (iso) => escapeHtml(formatDate(iso).slice(0, 16));

function renderLevelMilestones(root, box, clanId, data) {
  const s = data.settings;
  const limits = data.limits || {};
  const channels = data.channels || [];
  const setUp = !!s.channelUrl;
  const selectedUrl = s.channelUrl || data.suggested?.channelUrl || '';
  const language = setUp ? s.language : (data.suggested?.language || s.language || 'en');
  const switchId = `clan-level-milestones-enabled-${clanId}`;
  const chatId = `clan-level-milestones-channel-${clanId}`;
  const langId = `clan-level-milestones-language-${clanId}`;
  const p = data.preview || { items: [], text: '' };

  const notices = [
    data.sendingDisabled ? t('Chat sending is switched off on this server (CHAT_SEND_DISABLED): nothing is posted.') : '',
    data.chatPause ? t('The game muted the scanner account’s chat at {at}. Nothing is sent until {until}; level-ups wait until then.', {
      at: data.chatPause.mutedAt ? formatDate(new Date(data.chatPause.mutedAt).toISOString()) : '—',
      until: formatDate(new Date(data.chatPause.until).toISOString()),
    }) : '',
    s.enabled && s.channelName && !data.targetFound
      ? t('{account} is not a member of “{chat}”. Add the account to that chat in the game, or pick another.', {
        account: data.scannerPlayer || t('The scanner account'), chat: s.channelName,
      })
      : '',
  ].filter(Boolean);

  const state = s.enabled && s.enabledAt
    ? `<span class="invite-on">✓ ${t('On since {date}', { date: escapeHtml(formatDate(s.enabledAt)) })}</span>`
    : `<span class="invite-off">○ ${t('Off')}</span>`;
  const posted = p.items.filter((i) => i.status === 'posted').length;
  const counts = tn(p.items.length, '{n} level-up in the last {days} days', '{n} level-ups in the last {days} days', { n: p.items.length, days: limits.listDays ?? 7 })
    + (posted ? ` · ${tn(posted, '{n} posted', '{n} posted', { n: posted })}` : '');

  const switchRow = `<div class="invite-setting">
      <div class="invite-setting-text">
        <div class="invite-setting-title"><label for="${switchId}">${t('Post level-ups')}</label></div>
        <div class="invite-setting-desc">${t('Only level-ups seen after it is switched on, and none older than {hours} hours.', { hours: limits.maxAgeHours ?? 24 })}</div>
        <div class="invite-setting-state">${state} · ${escapeHtml(counts)}</div>
        ${selectedUrl ? '' : `<div class="invite-setting-note">${t('Pick a group chat the scanner account is in first.')}</div>`}
      </div>
      <div class="invite-setting-control"><input type="checkbox" role="switch" class="invite-switch" id="${switchId}" ${s.enabled ? 'checked' : ''} ${selectedUrl ? '' : 'disabled'}></div>
    </div>`;

  const form = `<div class="inline-form-row">
      <div class="form-row-grow"><label for="${chatId}">${t('Group chat')}</label>
        <select id="${chatId}" class="input">
          <option value="">${channels.length ? t('— pick a chat —') : t('No group chats read yet')}</option>
          ${channels.map((c) => `<option value="${escapeHtml(c.url)}" ${c.url === selectedUrl ? 'selected' : ''}>${escapeHtml(c.name)} (${c.memberCount})</option>`).join('')}
        </select>
      </div>
      <div><label for="${langId}">${t('Language of the post')}</label>
        <select id="${langId}" class="input">
          ${LANGUAGES.map((l) => `<option value="${escapeHtml(l.code)}" ${l.code === language ? 'selected' : ''}>${escapeHtml(l.label)}</option>`).join('')}
        </select></div>
      <button class="btn btn-primary" type="button" data-level-milestones-save>${t('Save')}</button>
    </div>`;

  const preview = `<details class="invite-how" data-section-key="clan-levels-preview">
      <summary>${t('Preview')}</summary>
      ${p.text
        ? `<pre class="chat-digest-preview">${escapeHtml(p.text)}</pre>
           <p class="muted-copy hint-text">${escapeHtml(t('The last {days} days’ level-ups as one message: {chars} of {max} characters · {shown} of {total} level-ups', {
             days: limits.listDays ?? 7, chars: p.chars, max: p.maxChars, shown: p.shown, total: p.total,
           }))}</p>`
        : `<p class="muted-copy">${t('No level-ups in the last {days} days.', { days: limits.listDays ?? 7 })}</p>`}
    </details>`;

  const list = p.items.length ? `
    <details class="invite-how" data-section-key="clan-levels-list">
    <summary>${t('Level-ups')} · ${p.items.length}</summary>
    <div class="table-wrap">
      <table class="data-table table-responsive level-milestones">
        <thead><tr><th scope="col">${t('Seen')}</th><th scope="col">${t('Player')}</th><th scope="col">${t('Level-up')}</th><th scope="col">${t('Status')}</th></tr></thead>
        <tbody>
          ${p.items.map((i) => `<tr${youRowAttr({ memberId: i.memberId })}>
            <td data-label="${escapeHtml(t('Seen'))}">${when(i.at)}</td>
            <td data-label="${escapeHtml(t('Player'))}" data-role="primary"><span class="mrow-name">${i.player ? (i.memberId ? memberLink(i.memberId, i.player) : escapeHtml(playerName(i.player))) : `<span class="muted-copy">${t('Unknown')}</span>`}</span><span class="mrow-sub">${statusText(i.status)}</span></td>
            <td data-label="${escapeHtml(t('Level-up'))}" data-role="metric" translate="no">${escapeHtml(i.step)}</td>
            <td data-label="${escapeHtml(t('Status'))}" data-role="hidden">${statusText(i.status)}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>
    </details>` : '';

  const posts = (data.posts || []).length ? `
    <details class="invite-how" data-section-key="clan-levels-posts">
    <summary>${t('Recent posts')} · ${data.posts.length}</summary>
    <div class="table-wrap">
      <table class="data-table table-responsive level-milestone-posts">
        <thead><tr><th scope="col">${t('Posted')}</th><th scope="col">${t('Group chat')}</th><th scope="col">${t('Status')}</th></tr></thead>
        <tbody>
          ${data.posts.map((r) => `<tr>
            <td data-label="${escapeHtml(t('Posted'))}" data-role="primary" title="${escapeHtml(r.text || '')}"><span class="mrow-name">${when(r.createdAt)}</span><span class="mrow-sub">${postStatusText(r.status)}</span></td>
            <td data-label="${escapeHtml(t('Group chat'))}">${escapeHtml(r.channelName)}</td>
            <td data-label="${escapeHtml(t('Status'))}" data-role="hidden" title="${escapeHtml(r.error || '')}">${postStatusText(r.status)}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>
    </details>` : '';

  const how = `<details class="invite-how" data-section-key="clan-levels-how">
      <summary>${t('How it works')}</summary>
      <ul>
        <li>${escapeHtml(t('A level-up is a new {guardsmen}, {monsters}, {specialists} or {engineers} tier (G5 → G6), a new crypt level (C25 → C30), or the Dragon passing the level its evolution stops at (D100 → D101, D150 → D151).', {
          guardsmen: tGame('Guardsmen'), monsters: tGame('Monsters'), specialists: tGame('Specialists'), engineers: tGame('Engineers'),
        }))}</li>
        <li>${t('Levels come from each member’s research and city, read once a game day and at every scan for whoever’s might or hero level moved — so a finished research usually shows at the next scan.')}</li>
        <li>${escapeHtml(t('At most one message every {minutes} minutes: everything new since the last one goes in the next, one line per member. What doesn’t fit in one message waits for the next.', { minutes: limits.gapMinutes ?? 60 }))}</li>
        <li>${t('Each level-up is posted once. A level a member already had when we first read them is never posted.')}</li>
        <li>${t('Only the named group chat picked here — never the clan chat, the kingdom chat or a private chat. Saving never posts.')}</li>
      </ul>
    </details>`;

  box.innerHTML = `
    <div class="invite-panel">
      <p class="invite-lede">${data.scannerPlayer
        ? t('When a member reaches a new level, {name} congratulates them in a group chat — every new level-up in one message.', { name: `<strong>${escapeHtml(playerName(data.scannerPlayer))}</strong>` })
        : t('When a member reaches a new level, the scanner account congratulates them in a group chat — every new level-up in one message.')}</p>
      ${notices.map((n) => `<p class="invite-notice">⚠ ${escapeHtml(n)}</p>`).join('')}
      <div class="invite-settings">${switchRow}</div>
      ${form}
      ${preview}
      ${list}
      ${posts}
      ${how}
    </div>`;

  const sw = box.querySelector(`#${switchId}`);
  const save = async (body, onFail) => {
    try {
      const r = await fetch(`/api/clans/${clanId}/level-milestones`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        onFail?.();
        notify(t('Save failed: {error}', { error: j.error || r.status }), t('Level-ups in chat'));
        return;
      }
      notify(t('Saved.'), t('Level-ups in chat'));
      void loadLevelMilestones(root, clanId);
    } catch {
      onFail?.();
      notify(t('Save failed.'), t('Level-ups in chat'));
    }
  };
  const fields = () => ({
    channelUrl: box.querySelector(`#${chatId}`)?.value || null,
    language: box.querySelector(`#${langId}`)?.value || 'en',
  });
  // The switch saves on change, with the chat and language shown beside it.
  sw?.addEventListener('change', () => {
    void save({ enabled: sw.checked, ...fields() }, () => { sw.checked = !sw.checked; });
  });
  box.querySelector('[data-level-milestones-save]')?.addEventListener('click', () => {
    const f = fields();
    // Clearing the chat switches it off: there is nowhere to post.
    void save({ enabled: !!sw?.checked && !!f.channelUrl, ...f });
  });
}

/**
 * Account invites in the game chat (scheduler/chat-invites.ts): who gets an
 * answer, in which chat, how often — and the welcomes for new members.
 * Every send goes through a mock; nothing here talks to the chat service.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const logged: string[] = [];
vi.mock('../../src/utils/logger.js', () => {
  const rec = (...args: unknown[]) => { logged.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')); };
  const l = { info: rec, warn: rec, debug: rec, error: rec, child: () => l };
  return { childLogger: () => l, getLogger: () => l, createLogger: () => l };
});

import { getDb } from '../../src/data/database.js';
import {
  hashCode,
  lookupCode,
  recentWelcomes,
  setInvitesEnabled,
  setWelcomeMode,
  welcomeGapMs,
  welcomeProgress,
  WELCOME_GAP_AFTER_MUTE_MS,
  WELCOME_JITTER_MS,
  WELCOME_MAX_PER_DAY,
  WELCOME_MIN_GAP_MS,
} from '../../src/data/repositories/account-invite-repo.js';
import { setChatCommandsEnabled } from '../../src/data/repositories/chat-command-repo.js';
import { chatPausedUntil, getChatSendState, MUTE_BACKOFF_MS, MUTE_END_MARGIN_MS } from '../../src/data/repositories/chat-send-state-repo.js';
import {
  answerInviteRequests,
  detectInviteRequests,
  findChatAccount,
  hasWaitingInviteRequests,
  inviteReplyText,
  isInviteKeyword,
  processInviteRequests,
  sendWelcomeCodes,
  defaultSiteNameFor,
  siteNameFor,
  spacedSiteName,
  welcomeLeaderName,
  welcomeText,
} from '../../src/scheduler/chat-invites.js';
import { assertInviteChannel, sendInviteMessage, type SendOutcome } from '../../src/game-protocol/chat-send.js';
import type { ChatChannel, ChatMember, ChatSession } from '../../src/game-protocol/chat.js';
import { makeTestDb, seedTwoClans } from '../helpers/test-db.js';

const SCANNER = 'tb:1000';
const T0 = Date.parse('2026-11-18T10:00:00.000Z');
let cleanup: () => void;
let nowMs = T0;
const now = () => nowMs;

beforeEach(() => {
  ({ cleanup } = makeTestDb());
  seedTwoClans();
  logged.length = 0;
  nowMs = T0;
  delete process.env.CHAT_SEND_DISABLED;
});
afterEach(() => {
  cleanup();
  delete process.env.CHAT_SEND_DISABLED;
});

function gamePlayer(clanId: number, playerId: number, name: string, role = 4, inClan = 1, joinedAtS = 1790000000): void {
  getDb().prepare(
    `INSERT INTO game_players (clan_id, player_id, name, role, joined_at, in_clan, first_seen, last_seen)
     VALUES (?, ?, ?, ?, ?, ?, '2026-11-01', '2026-11-18')
     ON CONFLICT (clan_id, player_id) DO UPDATE SET in_clan = excluded.in_clan, joined_at = excluded.joined_at`,
  ).run(clanId, playerId, name, role, joinedAtS, inClan);
}

/** A stored private chat between the scanner and `chatId`, and one message in it. */
function dm(clanId: number, chatId: string, playerId: number | null, text: string, atMs: number, opts: { members?: string[]; type?: string; url?: string } = {}): string {
  const url = opts.url ?? `sendbird_group_channel_${chatId.replace(':', '')}`;
  const members = (opts.members ?? [SCANNER, chatId]).map((userId) => ({ userId, nickname: userId }));
  getDb().prepare(
    `INSERT INTO chat_channels (clan_id, channel_url, custom_type, name, member_count, members, first_seen, last_seen)
     VALUES (?, ?, ?, '', ?, ?, 'x', 'x') ON CONFLICT (clan_id, channel_url) DO NOTHING`,
  ).run(clanId, url, opts.type ?? 'whisper', members.length, JSON.stringify(members));
  const id = Math.floor(Math.random() * 1e9);
  getDb().prepare(
    `INSERT INTO chat_messages (clan_id, channel_url, message_id, created_at, custom_type, sender_id, sender_name, message, captured_at, sender_player_id)
     VALUES (?, ?, ?, ?, 'user', ?, 'n', ?, 'x', ?)`,
  ).run(clanId, url, id, atMs, chatId, text, playerId);
  return url;
}

function sender(outcomes: SendOutcome[] = []) {
  const sent: Array<{ channelUrl: string; text: string; userId: string }> = [];
  const fn = vi.fn(async (a: { userId: string; token: string; channelUrl: string; text: string }) => {
    sent.push({ channelUrl: a.channelUrl, text: a.text, userId: a.userId });
    return outcomes.shift() ?? { status: 'sent', messageId: 777 } as SendOutcome;
  });
  return { fn, sent };
}

const codeIn = (text: string) => (text.match(/\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/) ?? [])[1] ?? '';
const requests = () => getDb().prepare('SELECT status, reason, player_id FROM chat_invite_requests ORDER BY id').all() as Array<{ status: string; reason: string | null; player_id: number }>;
const opts = (send: ReturnType<typeof sender>) => ({ scannerChatId: SCANNER, chatToken: async () => 'tok', send: send.fn, now });

describe('the keyword', () => {
  it('is one word on its own, any case, with a leading ! or / and trailing punctuation', () => {
    for (const ok of ['code', 'Code', ' CODE ', '!code', '/invite', 'tracker.', 'код', 'Código!', 'codigo?']) expect(isInviteKeyword(ok), ok).toBe(true);
    for (const no of ['send me the code', 'codes', 'hello', '', 'code please', 'join']) expect(isInviteKeyword(no), no).toBe(false);
  });
});

describe('answering a request', () => {
  beforeEach(() => {
    gamePlayer(1, 11, 'Alpha');
    setInvitesEnabled(1, true, T0 - 60_000);
  });

  it('a roster member asking in their 1:1 chat gets one code there; only its hash is kept and no log line holds it', async () => {
    const url = dm(1, 'tb:11', 11, 'code', T0);
    const s = sender();
    await processInviteRequests(1, opts(s));
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).toMatchObject({ channelUrl: url, userId: SCANNER });
    const code = codeIn(s.sent[0].text);
    expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(s.sent[0].text).toContain('72 hours');
    expect(lookupCode(code, T0)?.playerId).toBe(11);
    expect(getDb().prepare('SELECT code_hash FROM account_invite_codes').get()).toEqual({ code_hash: hashCode(code) });
    expect(logged.join('\n')).not.toContain(code);
    expect(logged.join('\n')).not.toContain(code.replace('-', ''));
    // Handled once: the next minute's poll sends nothing.
    await processInviteRequests(1, opts(s));
    expect(s.sent).toHaveLength(1);
  });

  it('never answers a non-member, a message from before invites were switched on, or invites switched off', async () => {
    dm(1, 'tb:99', 99, 'code', T0);
    dm(1, 'tb:11', 11, 'code', T0 - 5 * 60_000);
    const s = sender();
    await processInviteRequests(1, opts(s));
    expect(s.sent).toHaveLength(0);
    expect(requests()).toEqual([{ status: 'ignored', reason: 'not-member', player_id: 99 }]);

    setInvitesEnabled(1, false, T0);
    dm(1, 'tb:11', 11, 'code', T0 + 1000);
    await processInviteRequests(1, opts(s));
    expect(s.sent).toHaveLength(0);
  });

  it('refuses a chat that is not exactly the scanner and the asker, or not a private chat', async () => {
    dm(1, 'tb:11', 11, 'code', T0, { members: [SCANNER, 'tb:11', 'tb:12'] });
    const s = sender();
    await processInviteRequests(1, opts(s));
    expect(s.sent).toHaveLength(0);
    expect(requests()[0]).toMatchObject({ status: 'ignored', reason: 'channel' });

    expect(() => assertInviteChannel({ url: 'triumph_clan_channel_5', customType: 'clanGroup', members: [{ userId: SCANNER }, { userId: 'tb:11' }] }, SCANNER, 'tb:11')).toThrow();
    expect(() => assertInviteChannel({ url: 'x', customType: 'publicGroup', members: [{ userId: SCANNER }, { userId: 'tb:11' }] }, SCANNER, 'tb:11')).toThrow();
    expect(() => assertInviteChannel({ url: 'x', customType: 'whisper', members: [{ userId: SCANNER }, { userId: 'tb:12' }] }, SCANNER, 'tb:11')).toThrow();
    expect(() => assertInviteChannel({ url: 'x', customType: 'whisper', members: [{ userId: SCANNER }, { userId: 'tb:11' }] }, SCANNER, 'tb:11')).not.toThrow();
  });

  it('refuses a player id claimed from a chat account that player never wrote from', async () => {
    dm(1, 'tb:11', 11, 'hello', T0 - 3600_000, { url: 'triumph_clan_channel_1', type: 'clanGroup', members: [] });
    dm(1, 'tb:66', 11, 'code', T0);
    const s = sender();
    await processInviteRequests(1, opts(s));
    expect(s.sent).toHaveLength(0);
    expect(requests()[0]).toMatchObject({ status: 'ignored', reason: 'chat-account-mismatch' });
  });

  it('one code per player per 10 minutes, one open request at a time', async () => {
    dm(1, 'tb:11', 11, 'code', T0);
    const s = sender();
    await processInviteRequests(1, opts(s));
    nowMs = T0 + 5 * 60_000;
    dm(1, 'tb:11', 11, 'code', nowMs);
    await processInviteRequests(1, opts(s));
    expect(s.sent).toHaveLength(1);
    expect(requests()[1]).toMatchObject({ status: 'ignored', reason: 'cooldown' });
    nowMs = T0 + 11 * 60_000;
    dm(1, 'tb:11', 11, 'code', nowMs);
    await processInviteRequests(1, opts(s));
    expect(s.sent).toHaveLength(2);
  });

  it('a refused send withdraws the code and tries again; an unknown outcome is never resent', async () => {
    dm(1, 'tb:11', 11, 'code', T0);
    const s = sender([{ status: 'refused', error: 'no' }, { status: 'unknown', error: 'timeout' }]);
    await answerInviteRequests(1, opts(s));
    detectInviteRequests(1, SCANNER, T0);
    await answerInviteRequests(1, opts(s));
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM account_invite_codes').get()).toEqual({ n: 0 });
    await answerInviteRequests(1, opts(s));
    expect(s.sent).toHaveLength(2);
    expect(requests()[0].status).toBe('unknown');
    await answerInviteRequests(1, opts(s));
    await answerInviteRequests(1, opts(s));
    expect(s.sent).toHaveLength(2);
    // The code that may have gone out still works.
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM account_invite_codes').get()).toEqual({ n: 1 });
  });

  it('CHAT_SEND_DISABLED answers nothing, and the send itself refuses too', async () => {
    process.env.CHAT_SEND_DISABLED = '1';
    dm(1, 'tb:11', 11, 'code', T0);
    const s = sender();
    await processInviteRequests(1, opts(s));
    expect(s.sent).toHaveLength(0);
    expect(requests()[0]).toMatchObject({ status: 'ignored', reason: 'sending-disabled' });
    const out = await sendInviteMessage({ userId: SCANNER, token: 't', channel: { url: 'x', customType: 'whisper', members: [{ userId: SCANNER }, { userId: 'tb:11' }] }, recipientUserId: 'tb:11', text: 'hi' }, s.fn);
    expect(out.status).toBe('refused');
    expect(s.fn).not.toHaveBeenCalled();
  });

  it('with no chat token yet the request waits for the next scan', async () => {
    dm(1, 'tb:11', 11, 'code', T0);
    const s = sender();
    await processInviteRequests(1, { ...opts(s), chatToken: async () => null });
    expect(requests()[0].status).toBe('pending');
    await processInviteRequests(1, opts(s));
    expect(s.sent).toHaveLength(1);
  });
});

describe('welcomes for new members', () => {
  const session: ChatSession = { appId: 'x', userId: SCANNER, key: 'k' };
  const T0s = Math.floor(T0 / 1000);
  function api(members: ChatMember[], channel?: (other: string) => ChatChannel) {
    return {
      listMembers: vi.fn(async () => members),
      openPrivateChat: vi.fn(async (_s: ChatSession, other: string): Promise<ChatChannel> => channel?.(other) ?? ({
        url: `dm-${other}`, customType: 'whisper', name: `${SCANNER}_${other}`, memberCount: 2,
        members: [{ userId: SCANNER, nickname: 's' }, { userId: other, nickname: 'o' }], lastMessageAt: null,
      })),
    };
  }
  const member = (playerId: number, name: string, chatId = `tb:${playerId}`): ChatMember =>
    ({ userId: chatId, nickname: name, memberInfo: `1,${playerId.toString(16)},2,0,4,TAG` });
  const wopts = (s: ReturnType<typeof sender>, a: ReturnType<typeof api>, extra: { betweenScans?: boolean } = {}) =>
    ({ scannerChatId: SCANNER, chatSession: session, chatToken: async () => 'tok', send: s.fn, chatApi: a, now, ...extra });
  const welcomes = () => getDb().prepare('SELECT player_id, status, reason FROM chat_invite_welcomes ORDER BY player_id').all();
  const codes = () => (getDb().prepare('SELECT COUNT(*) AS n FROM account_invite_codes').get() as { n: number }).n;
  /** The next run's turn: past the longest gap (an hour plus the jitter) after the scanner's last invite DM. */
  const later = () => { nowMs += WELCOME_MIN_GAP_MS + WELCOME_JITTER_MS; };
  const MUTED: SendOutcome = { status: 'refused', error: 'chat refused the message: You are muted.' };

  beforeEach(() => {
    getDb().prepare("INSERT INTO chat_channels (clan_id, channel_url, custom_type, first_seen, last_seen) VALUES (1, 'triumph_clan_channel_1', 'clanGroup', 'x', 'x')").run();
    // A welcome points to "help": chat commands answer it.
    setChatCommandsEnabled(1, true, T0 - 60_000);
  });

  it('off by default: nothing happens', async () => {
    gamePlayer(1, 21, 'New', 4, 1, T0s + 60);
    const s = sender();
    expect(await sendWelcomeCodes(1, wopts(s, api([member(21, 'New')])))).toBe('');
    expect(s.sent).toHaveLength(0);
  });

  it('dry run: records and logs everyone who would get one (current members too), sends nothing; switched on, they are still due', async () => {
    setWelcomeMode(1, 'dry-run', T0);
    gamePlayer(1, 20, 'OldTimer', 4, 1, T0s - 3600);
    gamePlayer(1, 21, 'New', 4, 1, T0s + 60);
    const s = sender();
    const a = api([member(20, 'OldTimer'), member(21, 'New')]);
    await sendWelcomeCodes(1, wopts(s, a));
    expect(s.sent).toHaveLength(0);
    expect(a.openPrivateChat).not.toHaveBeenCalled();
    // The current member (the backlog) as well as the new arrival: a clan with
    // nobody new used to preview nothing at all.
    expect(welcomes()).toEqual([
      { player_id: 20, status: 'dry-run', reason: null },
      { player_id: 21, status: 'dry-run', reason: null },
    ]);
    expect(logged.some((l) => l.includes('DRY RUN') && l.includes('2 would get one') && l.includes('New'))).toBe(true);
    expect(welcomeProgress(1).backlogDue).toBe(2);
    setWelcomeMode(1, 'on', T0 + 1000);
    await sendWelcomeCodes(1, wopts(s, a));
    later();
    await sendWelcomeCodes(1, wopts(s, a));
    expect(s.sent.map((x) => x.channelUrl).sort()).toEqual(['dm-tb:20', 'dm-tb:21']);
  });

  it('on: one welcome each in a 1:1 chat, pointing to "help" — never a code, never the site; current members too; once, ever', async () => {
    getDb().prepare("UPDATE clans SET public_url = 'https://cwb.fyi' WHERE id = 1").run();
    setWelcomeMode(1, 'on', T0);
    gamePlayer(1, 20, 'OldTimer', 4, 1, T0s - 3600);
    gamePlayer(1, 21, 'New', 4, 1, T0s + 60);
    const s = sender();
    const a = api([member(20, 'OldTimer'), member(21, 'New')]);
    expect(await sendWelcomeCodes(1, wopts(s, a))).toBe('welcomes: 1 sent');
    // The new arrival first; the backlog member a run later.
    expect(s.sent.map((x) => x.channelUrl)).toEqual(['dm-tb:21']);
    later();
    await sendWelcomeCodes(1, wopts(s, a));
    expect(s.sent.map((x) => x.channelUrl)).toEqual(['dm-tb:21', 'dm-tb:20']);
    // Nov 28 2026: muted 24 h one second after the 8th welcome CODE. The code
    // and the site now only go to a player who asks.
    for (const [i, { text }] of s.sent.entries()) {
      expect(text, text).toContain('"help"');
      expect(text, text).toContain('TB Chest Counter');
      expect(codeIn(text), text).toBe('');
      expect(text, text).not.toMatch(/cwb|fyi|72 hours/i);
      // Personal (their name) and open about being a bot: questions go to the Leader or a Superior.
      expect(text, text).toContain(i === 0 ? 'New' : 'OldTimer');
      expect(text, text).toMatch(/automat|bot/i);
      expect(text, text).toMatch(/Leader[\s\S]*Superior/);
    }
    expect(codes()).toBe(0);
    expect(welcomeProgress(1)).toMatchObject({ sent: 2, due: 0, total: 2 });

    // A rejoin never resends.
    gamePlayer(1, 21, 'New', 4, 0, T0s + 60);
    gamePlayer(1, 21, 'New', 4, 1, T0s + 7200);
    later();
    await sendWelcomeCodes(1, wopts(s, a));
    expect(s.sent).toHaveLength(2);
  });

  it('points to "code" where chat commands are off; with neither on, a welcome would point nowhere and nothing goes', async () => {
    setChatCommandsEnabled(1, false, T0);
    setWelcomeMode(1, 'on', T0);
    gamePlayer(1, 21, 'New', 4, 1, T0s + 60);
    const s = sender();
    const a = api([member(21, 'New')]);
    expect(await sendWelcomeCodes(1, wopts(s, a))).toBe('');
    expect(s.sent).toHaveLength(0);
    expect(a.openPrivateChat).not.toHaveBeenCalled();
    setInvitesEnabled(1, true, T0);
    await sendWelcomeCodes(1, wopts(s, a));
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0].text).toContain('"code"');
    expect(s.sent[0].text).not.toContain('"help"');
    expect(codeIn(s.sent[0].text)).toBe('');
    expect(codes()).toBe(0);
  });

  it('one a run, an hour or more apart and never on a clock, at most WELCOME_MAX_PER_DAY a day; switching it off stops it where it is', async () => {
    const ms: ChatMember[] = [];
    for (let i = 0; i < 6; i++) {
      gamePlayer(1, 300 + i, `M${i}`, 4, 1, T0s - 86400 * (i + 1));
      ms.push(member(300 + i, `M${i}`));
    }
    setWelcomeMode(1, 'on', T0);
    const s = sender();
    const a = api(ms);
    await sendWelcomeCodes(1, wopts(s, a));
    expect(s.sent).toHaveLength(1);
    // The gap: an hour plus a jitter fixed by the last send — the same for
    // every run until the next send, so the minute poller can't nibble it down.
    const sentAt = getChatSendState(1).lastSendAt!;
    const gap = welcomeGapMs(null, nowMs, sentAt);
    expect(gap).toBeGreaterThanOrEqual(WELCOME_MIN_GAP_MS);
    expect(gap).toBeLessThanOrEqual(WELCOME_MIN_GAP_MS + WELCOME_JITTER_MS);
    nowMs = sentAt + gap - 1000;
    await sendWelcomeCodes(1, wopts(s, a));
    expect(s.sent).toHaveLength(1);
    nowMs = sentAt + gap;
    await sendWelcomeCodes(1, wopts(s, a));
    expect(s.sent).toHaveLength(2);
    // Not a clock (Nov 28 2026 went 19:48:19, 19:58:30, 20:08:41, 20:18:51): the jitter differs send to send.
    expect(new Set(Array.from({ length: 20 }, (_, i) => welcomeGapMs(null, T0, T0 + i * 61_337))).size).toBeGreaterThan(10);

    // Two runs at once (a scan and the poller): one goes, the other does nothing.
    later();
    await Promise.all([sendWelcomeCodes(1, wopts(s, a)), sendWelcomeCodes(1, wopts(s, a))]);
    expect(s.sent).toHaveLength(3);
    // Three in 24 hours: the next waits for the day to roll on, however long the gap.
    later();
    await sendWelcomeCodes(1, wopts(s, a));
    expect(s.sent).toHaveLength(WELCOME_MAX_PER_DAY);
    expect(welcomeProgress(1)).toMatchObject({ sent: 3, due: 3, total: 6 });

    // Off: it stops there.
    nowMs += 24 * 3600_000;
    setWelcomeMode(1, 'off', nowMs);
    await sendWelcomeCodes(1, wopts(s, a));
    expect(s.sent).toHaveLength(3);

    // On again: the backlog carries on, it doesn't start over.
    setWelcomeMode(1, 'on', nowMs);
    for (let i = 0; i < 3; i++) {
      later();
      await sendWelcomeCodes(1, wopts(s, a));
    }
    expect(s.sent).toHaveLength(6);
    expect(new Set(s.sent.map((x) => x.channelUrl)).size).toBe(6);
    expect(welcomeProgress(1)).toMatchObject({ sent: 6, due: 0, total: 6 });
  });

  it('a player whose chat account is not seen yet waits; the run sends to the next one', async () => {
    setWelcomeMode(1, 'on', T0);
    gamePlayer(1, 21, 'New', 4, 1, T0s + 60);
    gamePlayer(1, 20, 'OldTimer', 4, 1, T0s - 3600);
    const s = sender();
    await sendWelcomeCodes(1, wopts(s, api([member(20, 'OldTimer')])));
    expect(s.sent.map((x) => x.channelUrl)).toEqual(['dm-tb:20']);
    expect(welcomes()).toEqual([
      { player_id: 20, status: 'sent', reason: null },
      { player_id: 21, status: 'waiting', reason: 'no-chat-account' },
    ]);
  });

  it('"You are muted." is OUR account muted: everything stops and the player stays due, the try not counted; for a month the gap doubles', async () => {
    setWelcomeMode(1, 'on', T0);
    setInvitesEnabled(1, true, T0);
    gamePlayer(1, 21, 'New', 4, 1, T0s + 60);
    gamePlayer(1, 22, 'Other', 4, 1, T0s + 30);
    const s = sender([MUTED]);
    const a = api([member(21, 'New'), member(22, 'Other')]);
    expect(await sendWelcomeCodes(1, wopts(s, a))).toBe('');
    // One try, then nothing more in that run.
    expect(s.sent).toHaveLength(1);
    expect(welcomes()).toEqual([{ player_id: 21, status: 'waiting', reason: 'muted' }]);
    expect(getDb().prepare('SELECT attempts FROM chat_invite_welcomes WHERE player_id = 21').get()).toEqual({ attempts: 0 });
    expect(codes()).toBe(0);
    expect(chatPausedUntil(1, nowMs)).toBe(T0 + MUTE_BACKOFF_MS[0]);
    expect(logged.some((l) => l.includes('the game muted the scanner account'))).toBe(true);

    // While muted nothing is tried: no welcome, no reply to a player who
    // asks, and no scan is asked for to answer them.
    gamePlayer(1, 11, 'Asker', 4, 1, T0s - 7200);
    dm(1, 'tb:11', 11, 'code', T0 + 60_000);
    nowMs = T0 + 60 * 60_000;
    await processInviteRequests(1, opts(s));
    await sendWelcomeCodes(1, wopts(s, a));
    expect(s.sent).toHaveLength(1);
    expect(requests()).toEqual([{ status: 'pending', reason: null, player_id: 11 }]);
    expect(hasWaitingInviteRequests(1, nowMs)).toBe(false);

    // After the pause: the player who asked is answered first; the welcomes
    // go on after it — twice as far apart while the mute is under a month old.
    nowMs = T0 + MUTE_BACKOFF_MS[0] + 1;
    expect(hasWaitingInviteRequests(1, nowMs)).toBe(true);
    await processInviteRequests(1, opts(s));
    expect(s.sent).toHaveLength(2);
    expect(requests()[0].status).toBe('sent');
    const reply = getChatSendState(1);
    const gap = welcomeGapMs(reply.mutedAt, nowMs, reply.lastSendAt);
    expect(gap).toBeGreaterThanOrEqual(WELCOME_GAP_AFTER_MUTE_MS);
    nowMs = reply.lastSendAt! + WELCOME_MIN_GAP_MS + WELCOME_JITTER_MS;
    await sendWelcomeCodes(1, wopts(s, a));
    expect(s.sent).toHaveLength(2);
    nowMs = reply.lastSendAt! + gap;
    await sendWelcomeCodes(1, wopts(s, a));
    expect(s.sent.map((x) => x.channelUrl)).toEqual(['dm-tb:21', 'sendbird_group_channel_tb11', 'dm-tb:21']);
    nowMs = T0 + 31 * 24 * 3600_000;
    await sendWelcomeCodes(1, wopts(s, a));
    expect(s.sent).toHaveLength(4);
    expect(welcomes()).toContainEqual({ player_id: 21, status: 'sent', reason: null });
  });

  it('asks before every send, as the game shows it: muted → nothing is even tried, and sending pauses to the mute’s end plus a margin', async () => {
    setWelcomeMode(1, 'on', T0);
    gamePlayer(1, 21, 'New', 4, 1, T0s + 60);
    const s = sender();
    const ends = T0 + 5 * 3600_000;
    // The chat service's own mute info for that chat (what the game client sees: its text box is disabled).
    const a = { ...api([member(21, 'New')]), muteInfo: vi.fn(async () => (nowMs < ends ? { muted: true, endAt: ends, raw: '{"is_muted":true}' } : { muted: false, endAt: null, raw: '{"is_muted":false}' })) };
    expect(await sendWelcomeCodes(1, wopts(s, a))).toBe('');
    expect(a.muteInfo).toHaveBeenCalledWith(session, 'dm-tb:21');
    // Nothing tried: a refused "You are muted." send is something only a bot produces.
    expect(s.sent).toHaveLength(0);
    expect(welcomes()).toEqual([]);
    expect(chatPausedUntil(1, nowMs)).toBe(ends + MUTE_END_MARGIN_MS);
    expect(logged.some((l) => l.includes('seen before sending, nothing was tried'))).toBe(true);
    // Paused: not even asked again until it is over.
    nowMs = ends;
    await sendWelcomeCodes(1, wopts(s, a));
    expect(a.muteInfo).toHaveBeenCalledTimes(1);
    expect(s.sent).toHaveLength(0);
    nowMs = ends + MUTE_END_MARGIN_MS + 1;
    await sendWelcomeCodes(1, wopts(s, a));
    expect(s.sent).toHaveLength(1);
  });

  it('can’t ask the chat service: nothing is sent this time; a send refused anyway still pauses, to the end it gives', async () => {
    setWelcomeMode(1, 'on', T0);
    gamePlayer(1, 21, 'New', 4, 1, T0s + 60);
    const s = sender();
    const down = { ...api([member(21, 'New')]), muteInfo: vi.fn(async () => { throw new Error('HTTP 503'); }) };
    expect(await sendWelcomeCodes(1, wopts(s, down))).toBe('');
    expect(s.sent).toHaveLength(0);
    expect(chatPausedUntil(1, nowMs)).toBeNull();
    expect(logged.some((l) => l.includes('could not ask the chat service whether the scanner account is muted'))).toBe(true);

    // Muted between the question and the send (it happens): the refusal pauses as before.
    const ends = T0 + 5 * 3600_000;
    let asked = 0;
    const racy = { ...api([member(21, 'New')]), muteInfo: vi.fn(async () => (asked++ === 0 ? { muted: false, endAt: null, raw: '{}' } : { muted: true, endAt: ends, raw: '{"is_muted":true}' })) };
    const s2 = sender([MUTED]);
    await sendWelcomeCodes(1, wopts(s2, racy));
    expect(s2.sent).toHaveLength(1);
    expect(chatPausedUntil(1, nowMs)).toBe(ends + MUTE_END_MARGIN_MS);
    expect(welcomes()).toEqual([{ player_id: 21, status: 'waiting', reason: 'muted' }]);
  });

  it('a reply muted is held the same way: back to waiting, the try not counted', async () => {
    setInvitesEnabled(1, true, T0);
    gamePlayer(1, 11, 'Asker', 4, 1, T0s - 7200);
    dm(1, 'tb:11', 11, 'code', T0 + 1000);
    const s = sender([MUTED]);
    await processInviteRequests(1, opts(s));
    expect(s.sent).toHaveLength(1);
    expect(requests()).toEqual([{ status: 'pending', reason: 'muted', player_id: 11 }]);
    expect(getDb().prepare('SELECT attempts FROM chat_invite_requests').get()).toEqual({ attempts: 0 });
    expect(chatPausedUntil(1, nowMs)).toBe(T0 + MUTE_BACKOFF_MS[0]);
  });

  it('muted again right after a pause waits longer; a message that gets through starts the backoff over', async () => {
    setWelcomeMode(1, 'on', T0);
    gamePlayer(1, 21, 'New', 4, 1, T0s + 60);
    gamePlayer(1, 22, 'Other', 4, 1, T0s + 30);
    const s = sender([MUTED, MUTED]);
    const a = api([member(21, 'New'), member(22, 'Other')]);
    await sendWelcomeCodes(1, wopts(s, a));
    // Past the pause AND the (doubled) welcome gap.
    nowMs = T0 + Math.max(MUTE_BACKOFF_MS[0], WELCOME_GAP_AFTER_MUTE_MS + WELCOME_JITTER_MS) + 1;
    await sendWelcomeCodes(1, wopts(s, a));
    expect(s.sent).toHaveLength(2);
    expect(chatPausedUntil(1, nowMs)).toBe(nowMs + MUTE_BACKOFF_MS[1]);
    expect(getChatSendState(1).muteCount).toBe(2);
    nowMs += MUTE_BACKOFF_MS[1] + 1;
    await sendWelcomeCodes(1, wopts(s, a));
    expect(s.sent).toHaveLength(3);
    expect(welcomes()).toContainEqual({ player_id: 21, status: 'sent', reason: null });
    expect(getChatSendState(1).muteCount).toBe(0);
  });

  it('between scans (the minute poller): live sends only, and a run that found no one waits as long as a send would before reading again', async () => {
    setWelcomeMode(1, 'dry-run', T0);
    gamePlayer(1, 21, 'New', 4, 1, T0s + 60);
    const s = sender();
    const a = api([]);
    // No dry-run listing from the poller: that is the scan's.
    expect(await sendWelcomeCodes(1, wopts(s, a, { betweenScans: true }))).toBe('');
    expect(welcomes()).toEqual([]);
    setWelcomeMode(1, 'on', T0);
    await sendWelcomeCodes(1, wopts(s, a, { betweenScans: true }));
    expect(a.listMembers).toHaveBeenCalledTimes(1);
    expect(welcomes()).toEqual([{ player_id: 21, status: 'waiting', reason: 'no-chat-account' }]);
    nowMs += 60_000;
    await sendWelcomeCodes(1, wopts(s, a, { betweenScans: true }));
    expect(a.listMembers).toHaveBeenCalledTimes(1);
    later();
    a.listMembers.mockResolvedValue([member(21, 'New')]);
    expect(await sendWelcomeCodes(1, wopts(s, a, { betweenScans: true }))).toBe('welcomes: 1 sent');
    expect(s.sent.map((x) => x.channelUrl)).toEqual(['dm-tb:21']);
  });

  it('never a player who already left, or who already has a linked account', async () => {
    setWelcomeMode(1, 'on', T0);
    gamePlayer(1, 22, 'Gone', 4, 0, T0s + 60);
    gamePlayer(1, 23, 'Linked', 4, 1, T0s + 60);
    getDb().prepare("INSERT INTO users (id, username, password_hash, role, created_at, clan_id) VALUES (50, 'linked', 'x', 'user', 'x', 1)").run();
    getDb().prepare("INSERT INTO user_game_links (user_id, clan_id, player_id, linked_at, synced_at) VALUES (50, 2, 23, 'x', 'x')").run();
    const s = sender();
    await sendWelcomeCodes(1, wopts(s, api([member(22, 'Gone'), member(23, 'Linked')])));
    expect(s.sent).toHaveLength(0);
  });

  it('never our own scanner account: it sends the welcomes (Nov 19 2026: CWB queued its own scanner player)', async () => {
    setWelcomeMode(1, 'on', T0);
    gamePlayer(1, 30, 'D4DDYLiZ', 4, 1, T0s + 120);
    gamePlayer(1, 21, 'New', 4, 1, T0s + 60);
    getDb().prepare("INSERT INTO clan_scan_accounts (clan_id, account, player_id, source, updated_at) VALUES (1, ?, 30, 'scan', 'x')").run(SCANNER);
    expect(welcomeProgress(1)).toMatchObject({ due: 1, total: 1 });
    const s = sender();
    const a = api([member(30, 'D4DDYLiZ', SCANNER), member(21, 'New')]);
    expect(await sendWelcomeCodes(1, wopts(s, a))).toBe('welcomes: 1 sent');
    expect(s.sent.map((x) => x.channelUrl)).toEqual(['dm-tb:21']);
    later();
    await sendWelcomeCodes(1, wopts(s, a));
    expect(s.sent).toHaveLength(1);
    expect(a.openPrivateChat).toHaveBeenCalledTimes(1);
    expect(welcomes()).toEqual([{ player_id: 21, status: 'sent', reason: null }]);
    expect(welcomeProgress(1)).toMatchObject({ sent: 1, due: 0, total: 1 });
    // A row from before (the chat with itself, refused) is neither listed nor counted.
    getDb().prepare(
      `INSERT INTO chat_invite_welcomes (clan_id, player_id, player_name, joined_at, status, reason, chat_user_id, attempts, created_at, updated_at)
       VALUES (1, 30, 'D4DDYLiZ', ?, 'skipped', 'channel', ?, 0, 'x', 'x')`,
    ).run(T0s + 120, SCANNER);
    expect(recentWelcomes(1, 100).map((w) => w.player)).toEqual(['New']);
    expect(welcomeProgress(1)).toMatchObject({ sent: 1, skipped: 0, total: 1 });
  });

  it('a scanner whose player id is not noted yet is still recognised by its chat account: no chat with itself, no row', async () => {
    setWelcomeMode(1, 'on', T0);
    gamePlayer(1, 30, 'D4DDYLiZ', 4, 1, T0s + 120);
    gamePlayer(1, 21, 'New', 4, 1, T0s + 60);
    const s = sender();
    const a = api([member(30, 'D4DDYLiZ', SCANNER), member(21, 'New')]);
    await sendWelcomeCodes(1, wopts(s, a));
    expect(a.openPrivateChat).toHaveBeenCalledTimes(1);
    expect(a.openPrivateChat.mock.calls[0][1]).toBe('tb:21');
    expect(s.sent.map((x) => x.channelUrl)).toEqual(['dm-tb:21']);
    expect(welcomes()).toEqual([{ player_id: 21, status: 'sent', reason: null }]);
  });

  it('never sends into a chat that is not exactly the scanner and that player', async () => {
    setWelcomeMode(1, 'on', T0);
    gamePlayer(1, 21, 'New', 4, 1, T0s + 60);
    const s = sender();
    const a = api([member(21, 'New')], (other) => ({
      url: 'dm-wrong', customType: 'whisper', name: '', memberCount: 3,
      members: [{ userId: SCANNER, nickname: 's' }, { userId: other, nickname: 'o' }, { userId: 'tb:5', nickname: 'x' }], lastMessageAt: null,
    }));
    await sendWelcomeCodes(1, wopts(s, a));
    expect(s.sent).toHaveLength(0);
    expect(welcomes()).toEqual([{ player_id: 21, status: 'skipped', reason: 'channel' }]);
    expect(codes()).toBe(0);
  });

  it('an unknown outcome is never resent; CHAT_SEND_DISABLED sends nothing', async () => {
    setWelcomeMode(1, 'on', T0);
    gamePlayer(1, 21, 'New', 4, 1, T0s + 60);
    gamePlayer(1, 22, 'Other', 4, 1, T0s + 60);
    const s = sender([{ status: 'unknown', error: 'timeout' }]);
    const a = api([member(21, 'New'), member(22, 'Other')]);
    process.env.CHAT_SEND_DISABLED = '1';
    await sendWelcomeCodes(1, wopts(s, a));
    expect(s.sent).toHaveLength(0);
    delete process.env.CHAT_SEND_DISABLED;
    await sendWelcomeCodes(1, wopts(s, a));
    later();
    await sendWelcomeCodes(1, wopts(s, a));
    expect(s.sent).toHaveLength(2);
    later();
    await sendWelcomeCodes(1, wopts(s, a));
    expect(s.sent).toHaveLength(2);
    expect(welcomes()).toEqual([
      { player_id: 21, status: 'unknown', reason: 'timeout' },
      { player_id: 22, status: 'sent', reason: null },
    ]);
  });

  it('no message ever carries a link; a welcome carries no code and no site, and is worded differently every time', async () => {
    getDb().prepare("UPDATE clans SET public_url = 'https://www.cwb.fyi', name = 'cwb.fyi' WHERE id = 1").run();
    expect(siteNameFor(1)).toBe('cwb . fyi');
    // The settings box is pre-filled with this; saving it unchanged keeps following the address.
    expect(defaultSiteNameFor(1)).toBe('cwb . fyi');
    expect(spacedSiteName('https://Chests.Taul1.com:8443/join?x=1')).toBe('chests . taul1 . com');
    const linky = /http|www|[a-z0-9-]\.[a-z]{2,}/i;
    const rands = [() => 0, () => 0.999, () => 0.5, ...Array.from({ length: 200 }, () => Math.random)];
    for (const r of rands) {
      // The code reply (asked for): the code, the tracker and its maker, both doors, the hours.
      for (const text of [inviteReplyText('ABCDEFGH', siteNameFor(1), r), inviteReplyText('ABCDEFGH', null, r)]) {
        expect(text, text).not.toMatch(linky);
        expect(text.length, text).toBeLessThanOrEqual(400);
        expect(text, text).toContain('ABCD-EFGH');
        expect(text, text).toContain('TB Chest Counter');
        expect(text, text).toContain('clan tracker by taulen');
        expect(text, text).toContain('"Have a code? Join here"');
        // Signed-in players never see the sign-in page: their door is named too.
        expect(text, text).toContain('"Add a clan with a code" in your account menu');
        expect(text, text).toContain('72 hours');
      }
      // The welcome (unasked): what it is and the word to send — no code, no
      // site, and never a name that looks like a link.
      for (const [clanName, playerName, leaderName, replyWord] of [
        ['cwb.fyi', 'New', 'LizDidntDoIt', 'help'],
        ['Normal Clan', 'www.spam.com', 'www.boss.com', 'code'],
        ['A Very Long Clan Name Indeed Of The Realm', 'Ж'.repeat(40), 'Щ'.repeat(40), 'help'],
        ['Normal Clan', 'New', null, 'help'],
      ] as const) {
        const text = welcomeText({ clanName, playerName, leaderName, replyWord }, r);
        expect(text, text).not.toMatch(linky);
        expect(text.length, text).toBeLessThanOrEqual(400);
        expect(text, text).toContain('TB Chest Counter');
        expect(text, text).toContain('taulen');
        expect(text, text).toContain(`"${replyWord}"`);
        expect(codeIn(text), text).toBe('');
        expect(text, text).not.toMatch(/cwb|spam|boss|72 hours/i);
        // Always: it is automated, questions go to the Leader (by name when usable) or a Superior.
        expect(text, text).toMatch(/automat|bot/i);
        expect(text, text).toMatch(/Leader[\s\S]*Superior/);
        if (playerName === 'New') expect(text, text).toContain('New');
        if (leaderName === 'LizDidntDoIt') expect(text, text).toContain('LizDidntDoIt');
      }
    }
    expect(inviteReplyText('ABCDEFGH', siteNameFor(1), () => 0)).toContain('Go to cwb . fyi');
    // Practically never the same welcome twice (user, Nov 29 2026).
    const shapes = new Set(Array.from({ length: 200 }, () => welcomeText({ clanName: 'Normal Clan', playerName: 'New', replyWord: 'help' })));
    expect(shapes.size).toBeGreaterThan(150);

    // And what actually goes out.
    setWelcomeMode(1, 'on', T0);
    gamePlayer(1, 21, 'New', 4, 1, T0s + 60);
    const s = sender();
    await sendWelcomeCodes(1, wopts(s, api([member(21, 'New')])));
    expect(s.sent[0].text).not.toMatch(linky);
  });

  it('names the clan’s Leader — never our own scanner account, never to the Leader themselves, never a guess between two', () => {
    gamePlayer(1, 21, 'New', 4, 1, T0s + 60);
    expect(welcomeLeaderName(1, 21)).toBeNull();
    gamePlayer(1, 40, 'Chief', 1, 1, T0s - 86400);
    expect(welcomeLeaderName(1, 21)).toBe('Chief');
    // The board's name wins (a hand rename).
    getDb().prepare("INSERT INTO members (clan_id, name, normalized_name, first_seen, last_seen, is_active, game_player_id) VALUES (1, 'Chief Renamed', 'chief renamed', 'x', 'x', 1, 40)").run();
    expect(welcomeLeaderName(1, 21)).toBe('Chief Renamed');
    expect(welcomeLeaderName(1, 40)).toBeNull();
    expect(welcomeText({ clanName: 'Normal Clan', playerName: 'New', leaderName: 'Chief Renamed', replyWord: 'help' })).toContain('Chief Renamed');
    getDb().prepare("INSERT INTO clan_scan_accounts (clan_id, account, player_id, source, updated_at) VALUES (1, ?, 40, 'scan', 'x')").run(SCANNER);
    expect(welcomeLeaderName(1, 21)).toBeNull();
  });

  it('finds the chat account from the player’s own lines first, else a member whose id AND name match', () => {
    expect(findChatAccount(1, 21, 'New', [member(21, 'New')])).toBe('tb:21');
    expect(findChatAccount(1, 21, 'New', [member(21, 'Impostor')])).toBeNull();
    expect(findChatAccount(1, 21, 'New', [member(21, 'New', 'tb:a'), member(21, 'New', 'tb:b')])).toBeNull();
    dm(1, 'tb:own', 21, 'hi', T0, { url: 'triumph_clan_channel_1', type: 'clanGroup', members: [] });
    expect(findChatAccount(1, 21, 'New', [member(21, 'New', 'tb:other')])).toBe('tb:own');
  });
});

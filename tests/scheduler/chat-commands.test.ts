/**
 * Chat commands (scheduler/chat-commands.ts): which messages are commands,
 * who gets an answer, in which chat, how often — and what the answers say.
 * Every send goes through a mock; nothing here talks to the chat service.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const logged: string[] = [];
vi.mock('../../src/utils/logger.js', () => {
  const rec = (...args: unknown[]) => { logged.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')); };
  const l = { info: rec, warn: rec, debug: rec, error: rec, child: () => l };
  return { childLogger: () => l, getLogger: () => l, createLogger: () => l };
});

const schedule = vi.hoisted(() => ({
  byKey: {} as Record<string, { next: { from: string } | null; live: boolean; endsAt?: string }>,
  fail: false,
}));
vi.mock('../../src/external/event-calendar.js', () => ({
  getEventSchedule: vi.fn(async (key: string) => {
    if (schedule.fail) throw new Error('feed down');
    const s = schedule.byKey[key];
    return { next: s?.next ? { ...s.next, to: s.next.from, resetAt: s.next.from, label: '', isCurrent: false, estimated: false } : null, live: !!s?.live, cycleEndsAt: null };
  }),
  getEventOccurrences: vi.fn(async (key: string) => {
    const s = schedule.byKey[key];
    return s?.live && s.endsAt ? [{ from: '2026-11-17T17:00:00.000Z', to: s.endsAt, resetAt: s.endsAt, label: '', isCurrent: true, estimated: false }] : [];
  }),
}));

// The scored events' standings (event-scores.ts), per event key: one run each.
const scores = vi.hoisted(() => ({
  byKey: {} as Record<string, { date: string; live: boolean; readAt?: string; players: Array<{ memberId: number | null; total: number }> }>,
}));
vi.mock('../../src/data/event-scores.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/data/event-scores.js')>()),
  eventScoreDates: vi.fn((_clanId: number, key: string) => (scores.byKey[key] ? [scores.byKey[key].date] : [])),
  getEventScores: vi.fn((_clanId: number, key: string, date: string) => {
    const r = scores.byKey[key];
    return {
      date,
      summons: [],
      players: (r?.players ?? []).map((pl, i) => ({
        memberId: pl.memberId, name: `p${i}`, rawName: `p${i}`, matchKind: 'id', cumulative: {}, perSummon: {}, total: pl.total, played: 1, rank: i + 1,
      })),
      game: r ? { live: r.live, readAt: r.readAt ?? '2026-11-18T09:45:00.000Z' } : null,
    };
  }),
}));

import { getDb } from '../../src/data/database.js';
import {
  MAX_JOIN_CHATS, MAX_JOIN_CHAT_CHARS, cleanJoinChats, getChatCommandSettings, looksLikeLink, setChatCommandJoinChats,
  setChatCommandsDisabled, setChatCommandsEnabled, setChatCommandsGroupEnabled,
} from '../../src/data/repositories/chat-command-repo.js';
import { saveChatDigestSettings } from '../../src/data/repositories/chat-digest-repo.js';
import { setInvitesEnabled } from '../../src/data/repositories/account-invite-repo.js';
import { setClanLeaderboardGoal } from '../../src/data/repositories/clan-repo.js';
import { chatPausedUntil, noteChatMuted } from '../../src/data/repositories/chat-send-state-repo.js';
import {
  CLAN_MAX_PER_HOUR,
  COMMAND_REPLIES_PER_RUN,
  GROUP_MAX_PER_HOUR,
  PLAYER_MAX_PER_HOUR,
  REPEAT_WINDOW_MS,
  buildCommandReply,
  buildCommandReplyVersions,
  commandGroupChannel,
  durationText,
  hasWaitingChatCommands,
  fitsReply,
  parseChatCommand,
  processChatCommands,
} from '../../src/scheduler/chat-commands.js';
import { COMMAND_TEXTS } from '../../src/scheduler/chat-command-texts.js';
import { REPLY_VERSIONS, TOO_ALIKE, VARIETY_WINDOW_MS, accountRecentTexts, likeness } from '../../src/scheduler/chat-variety.js';
import { isInviteKeyword, processInviteRequests } from '../../src/scheduler/chat-invites.js';
import {
  CHANNEL_MAX_LENGTH,
  clearSentTexts,
  MAX_COMMAND_REPLY_CHARS,
  MAX_INVITE_REPLY_CHARS,
  MAX_POST_CHARS,
  sendCommandReply,
  sendGroupCommandReply,
  sendInviteMessage,
  typingPauseMs,
  type SendOutcome,
} from '../../src/game-protocol/chat-send.js';
import { invalidate } from '../../src/utils/ttl-cache.js';
import { getOrCreateChestSourceId } from '../../src/data/repositories/chest-repo.js';
import { makeTestDb, seedTwoClans } from '../helpers/test-db.js';

const SCANNER = 'tb:1000';
// Wednesday 18 Nov 2026, 10:00 UTC: game day 2026-11-17, day 3 of the Sunday
// week that started 2026-11-15 17:00 UTC.
const T0 = Date.parse('2026-11-18T10:00:00.000Z');
const WEEK_FROM = Date.parse('2026-11-15T17:00:00.000Z');
const HOUR = 3600_000;
let cleanup: () => void;
let nowMs = T0;
const now = () => nowMs;

beforeEach(() => {
  ({ cleanup } = makeTestDb());
  seedTwoClans();
  invalidate('');
  logged.length = 0;
  nowMs = T0;
  schedule.byKey = {};
  schedule.fail = false;
  scores.byKey = {};
  clearSentTexts();
  delete process.env.CHAT_SEND_DISABLED;
});
afterEach(() => {
  cleanup();
  invalidate('');
  delete process.env.CHAT_SEND_DISABLED;
});

let sessionId = 0;
let chestId = 0;
function base(): void {
  if (sessionId) return;
  sessionId = (getDb().prepare(
    "INSERT INTO scan_sessions (clan_id, started_at, completed_at, status, trigger_source) VALUES (1, 'x', 'x', 'completed', 'manual') RETURNING id",
  ).get() as { id: number }).id;
  chestId = (getDb().prepare("INSERT INTO chests (name, chest_type) VALUES ('Common Chest', 'common') RETURNING id").get() as { id: number }).id;
}
beforeEach(() => { sessionId = 0; chestId = 0; });

/** A roster player with a member row on the board. Returns the member id. */
function player(clanId: number, playerId: number, name: string, opts: { role?: number; joinedAtS?: number } = {}): number {
  getDb().prepare(
    `INSERT INTO game_players (clan_id, player_id, name, role, joined_at, in_clan, first_seen, last_seen)
     VALUES (?, ?, ?, ?, ?, 1, '2026-10-01', '2026-11-18')`,
  ).run(clanId, playerId, name, opts.role ?? 4, opts.joinedAtS ?? 1780000000);
  return (getDb().prepare(
    `INSERT INTO members (clan_id, name, normalized_name, first_seen, last_seen, is_active, game_player_id)
     VALUES (?, ?, ?, 'x', 'x', 1, ?) RETURNING id`,
  ).get(clanId, name, name.toLowerCase(), playerId) as { id: number }).id;
}

let capture = 0;
function chest(memberId: number, points: number, atMs: number, clanId = 1): void {
  base();
  getDb().prepare(
    `INSERT INTO chest_records (clan_id, session_id, member_id, chest_id, point_value, captured_at, confidence)
     VALUES (?, ?, ?, ?, ?, ?, 1)`,
  ).run(clanId, sessionId, memberId, chestId, points, atMs + (capture++ % 1000));
  invalidate('');
}

/** A stored private chat between the scanner and `chatId`, and one message in it. */
function dm(clanId: number, chatId: string, playerId: number | null, text: string, atMs: number, opts: { members?: string[]; type?: string } = {}): string {
  const url = `sendbird_group_channel_${chatId.replace(':', '')}`;
  const members = (opts.members ?? [SCANNER, chatId]).map((userId) => ({ userId, nickname: userId }));
  getDb().prepare(
    `INSERT INTO chat_channels (clan_id, channel_url, custom_type, name, member_count, members, first_seen, last_seen)
     VALUES (?, ?, ?, '', ?, ?, 'x', 'x') ON CONFLICT (clan_id, channel_url) DO NOTHING`,
  ).run(clanId, url, opts.type ?? 'whisper', members.length, JSON.stringify(members));
  getDb().prepare(
    `INSERT INTO chat_messages (clan_id, channel_url, message_id, created_at, custom_type, sender_id, sender_name, message, captured_at, sender_player_id)
     VALUES (?, ?, ?, ?, 'user', ?, 'n', ?, 'x', ?)`,
  ).run(clanId, url, Math.floor(Math.random() * 1e9), atMs, chatId, text, playerId);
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

const requests = () => getDb().prepare('SELECT command, status, reason, player_id FROM chat_command_requests ORDER BY id')
  .all() as Array<{ command: string; status: string; reason: string | null; player_id: number }>;
/** `random: () => 0`: every reply in its first wording, so the texts below can be pinned (the wordings: chat-command-variants.test.ts). */
const opts = (s: ReturnType<typeof sender>) => ({ scannerChatId: SCANNER, chatToken: async () => 'tok', send: s.fn, now, sleep: async () => {}, random: () => 0 });
/** A seeded random: the wordings drawn as in production, the same every run. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** opts() with the wordings drawn (seeded): the same reply twice is worded differently. */
const drawn = (s: ReturnType<typeof sender>) => ({ ...opts(s), random: seeded(7) });

describe('the command words', () => {
  it('are one word on their own, any case, with a leading ! or / and trailing punctuation', () => {
    for (const [text, command] of [
      ['me', 'me'], ['!Top', 'top'], ['/points.', 'points'], ['HELP?', 'help'], ['progress', 'progress'], ['calendar', 'events'], ['crypt', 'points'],
      ['leaderboard', 'top'], ['missing', 'missing'], ['goal', 'points'], ['score', 'score'], ['site', 'site'], ['website', 'site'], ['link', 'site'],
      ['inactive', 'inactive'], ['chats', 'chats'], ['!Chats', 'chats'], ['groupchats', 'chats'],
    ] as const) {
      expect(parseChatCommand(text)?.command, text).toBe(command);
    }
    for (const no of ['what are my points', 'me please', 'hello', '', 'yo', 'pointz']) expect(parseChatCommand(no), no).toBeNull();
  });

  it('never takes an account-invite keyword: those ask for a code', () => {
    for (const w of ['code', 'invite', 'tracker', 'код', 'código']) {
      expect(isInviteKeyword(w)).toBe(true);
      expect(parseChatCommand(w), w).toBeNull();
    }
  });

  it('a word in another language picks the reply language', () => {
    expect(parseChatCommand('puntos')).toEqual({ command: 'points', lang: 'es' });
    expect(parseChatCommand('Очки')).toEqual({ command: 'points', lang: 'ru' });
    expect(parseChatCommand('Punkte!')).toEqual({ command: 'points', lang: 'de' });
    expect(parseChatCommand('événements')).toEqual({ command: 'events', lang: 'fr' });
    expect(parseChatCommand('points')).toEqual({ command: 'points', lang: null });
    expect(parseChatCommand('Ziel')).toEqual({ command: 'points', lang: 'de' });
    expect(parseChatCommand('сайт')).toEqual({ command: 'site', lang: 'ru' });
    expect(parseChatCommand('inactivos')).toEqual({ command: 'inactive', lang: 'es' });
    expect(parseChatCommand('Чаты')).toEqual({ command: 'chats', lang: 'ru' });
    expect(parseChatCommand('gruppen')).toEqual({ command: 'chats', lang: 'de' });
  });
});

describe('answering', () => {
  let alpha: number;
  beforeEach(() => {
    alpha = player(1, 11, 'Alpha');
    const beta = player(1, 12, 'Beta');
    chest(alpha, 300, WEEK_FROM + HOUR);
    chest(alpha, 100, T0 - HOUR); // today
    chest(beta, 500, WEEK_FROM + 2 * HOUR);
    setChatCommandsEnabled(1, true, T0 - 60_000);
  });

  it('asks the chat service before every reply: muted (as the game shows it) → nothing tried, the command waits', async () => {
    dm(1, 'tb:11', 11, 'me', T0);
    const s = sender();
    const ends = T0 + 2 * HOUR;
    const muteInfo = vi.fn(async () => ({ muted: true, endAt: ends as number | null, raw: '{"is_muted":true}' }));
    const chatSession = { appId: 'x', userId: SCANNER, key: 'k' };
    await processChatCommands(1, { ...opts(s), chatSession, muteInfo });
    expect(muteInfo).toHaveBeenCalledTimes(1);
    expect(s.sent).toHaveLength(0);
    expect(requests()).toEqual([{ command: 'me', status: 'pending', reason: null, player_id: 11 }]);
    expect(chatPausedUntil(1, nowMs)).toBe(ends + 2 * 60_000);
    // Paused: nothing asked or tried again until it is over.
    await processChatCommands(1, { ...opts(s), chatSession, muteInfo });
    expect(muteInfo).toHaveBeenCalledTimes(1);
    nowMs = ends + 2 * 60_000 + 1;
    muteInfo.mockResolvedValue({ muted: false, endAt: null, raw: '{"is_muted":false}' });
    await processChatCommands(1, { ...opts(s), chatSession, muteInfo });
    expect(s.sent).toHaveLength(1);
  });

  it('the game mutes an account, not a clan: a pause stops every clan scanned through the same account', async () => {
    getDb().prepare("INSERT INTO clan_scan_accounts (clan_id, account, player_id, source, updated_at) VALUES (1, 'tb:acct', 99, 'scan', 'x'), (2, 'tb:acct', 99, 'scan', 'x')").run();
    expect(chatPausedUntil(2, T0)).toBeNull();
    const until = noteChatMuted(1, 'chat refused the message: You are muted.', T0);
    expect(chatPausedUntil(2, T0)).toBe(until);
    getDb().prepare("UPDATE clan_scan_accounts SET account = 'tb:other' WHERE clan_id = 2").run();
    expect(chatPausedUntil(2, T0)).toBeNull();
    expect(chatPausedUntil(1, T0)).toBe(until);
  });

  it('a roster member asking in their 1:1 chat gets their week back there, once', async () => {
    const url = dm(1, 'tb:11', 11, 'me', T0);
    const s = sender();
    expect(await processChatCommands(1, opts(s))).toContain('1 answered');
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).toMatchObject({ channelUrl: url, userId: SCANNER });
    const text = s.sent[0].text;
    expect(text).toContain('Alpha — this week (day 3 of 7)');
    expect(text).toContain('#2 of 2 · 400 points · 2 chests');
    expect(text).toContain('Today: 100 points · 1 chest');
    expect(requests()).toEqual([{ command: 'me', status: 'sent', reason: null, player_id: 11 }]);
    // Handled once: the next minute's poll sends nothing.
    await processChatCommands(1, opts(s));
    expect(s.sent).toHaveLength(1);
  });

  it('never answers a non-member, a message from before commands were on, or commands switched off', async () => {
    dm(1, 'tb:99', 99, 'me', T0);
    dm(1, 'tb:11', 11, 'me', T0 - 5 * 60_000);
    const s = sender();
    await processChatCommands(1, opts(s));
    expect(s.sent).toHaveLength(0);
    expect(requests()).toEqual([{ command: 'me', status: 'ignored', reason: 'not-member', player_id: 99 }]);

    setChatCommandsEnabled(1, false, T0);
    dm(1, 'tb:12', 12, 'top', T0 + 1000);
    nowMs = T0 + 2000;
    await processChatCommands(1, opts(s));
    expect(s.sent).toHaveLength(0);
  });

  it('a message that is no command gets no reply and no record', async () => {
    dm(1, 'tb:11', 11, 'hi, how do I see my points?', T0);
    dm(1, 'tb:11', 11, 'thanks', T0 + 1);
    const s = sender();
    await processChatCommands(1, opts(s));
    expect(s.sent).toHaveLength(0);
    expect(requests()).toEqual([]);
  });

  it('only answers in a 1:1 chat with the scanner, from the chat account the player writes from', async () => {
    dm(1, 'tb:11', 11, 'me', T0, { members: [SCANNER, 'tb:11', 'tb:12'] });
    const s = sender();
    await processChatCommands(1, opts(s));
    expect(s.sent).toHaveLength(0);
    expect(requests()[0]).toMatchObject({ status: 'ignored', reason: 'channel' });

    // Player 12 has always written from tb:12; a message claiming to be them from tb:66 is not answered.
    getDb().prepare(
      `INSERT INTO chat_messages (clan_id, channel_url, message_id, created_at, custom_type, sender_id, sender_name, message, captured_at, sender_player_id)
       VALUES (1, 'triumph_clan_channel_5', 1, ?, 'user', 'tb:12', 'Beta', 'hello', 'x', 12)`,
    ).run(T0 - HOUR);
    dm(1, 'tb:66', 12, 'top', T0 + 10);
    nowMs = T0 + 20;
    await processChatCommands(1, opts(s));
    expect(s.sent).toHaveLength(0);
    expect(requests()[1]).toMatchObject({ status: 'ignored', reason: 'chat-account-mismatch' });
  });

  it('the same command again within the repeat window gets nothing; after it, an answer', async () => {
    dm(1, 'tb:11', 11, 'points', T0);
    const s = sender();
    await processChatCommands(1, drawn(s));
    dm(1, 'tb:11', 11, 'points', T0 + 60_000);
    nowMs = T0 + 61_000;
    await processChatCommands(1, drawn(s));
    expect(s.sent).toHaveLength(1);
    expect(requests()[1]).toMatchObject({ status: 'ignored', reason: 'repeat' });

    dm(1, 'tb:11', 11, 'points', T0 + REPEAT_WINDOW_MS + 60_000);
    nowMs = T0 + REPEAT_WINDOW_MS + 61_000;
    await processChatCommands(1, drawn(s));
    expect(s.sent).toHaveLength(2);
  });

  it('one reply per player a run, at most COMMAND_REPLIES_PER_RUN a run; the rest wait for the next minute', async () => {
    for (let p = 20; p < 25; p++) player(1, p, `P${p}`);
    dm(1, 'tb:11', 11, 'me', T0);
    dm(1, 'tb:11', 11, 'top', T0 + 1);
    for (let p = 20; p < 25; p++) dm(1, `tb:${p}`, p, 'help', T0 + p);
    const s = sender();
    await processChatCommands(1, drawn(s));
    expect(s.sent).toHaveLength(COMMAND_REPLIES_PER_RUN);
    // Alpha's second command waited, though it came before the others.
    expect(s.sent.filter((m) => m.channelUrl.endsWith('tb11'))).toHaveLength(1);
    nowMs = T0 + 60_000;
    await processChatCommands(1, drawn(s));
    nowMs = T0 + 120_000;
    await processChatCommands(1, drawn(s));
    expect(s.sent).toHaveLength(7);
    expect(requests().every((r) => r.status === 'sent')).toBe(true);
  });

  it('an alias of a command already waiting is a repeat too', async () => {
    dm(1, 'tb:11', 11, 'me', T0);
    dm(1, 'tb:11', 11, 'stats', T0 + 1);
    const s = sender();
    await processChatCommands(1, opts(s));
    expect(requests().map((r) => r.reason)).toEqual([null, 'repeat']);
  });

  it('a player gets at most PLAYER_MAX_PER_HOUR replies an hour', async () => {
    getDb().prepare(
      `INSERT INTO chat_command_requests (clan_id, channel_url, message_id, sender_chat_id, player_id, command, requested_at, status, attempts, sent_at, created_at, updated_at)
       SELECT 1, 'old', value, 'tb:11', 11, 'help', ? + value, 'sent', 1, ? + value, 'x', 'x' FROM json_each(?)`,
    ).run(T0 - 50 * 60_000, T0 - 50 * 60_000, JSON.stringify(Array.from({ length: PLAYER_MAX_PER_HOUR }, (_, i) => i + 1)));
    dm(1, 'tb:11', 11, 'me', T0);
    const s = sender();
    await processChatCommands(1, opts(s));
    expect(s.sent).toHaveLength(0);
    expect(requests().at(-1)).toMatchObject({ command: 'me', status: 'ignored', reason: 'player-limit' });
    // An hour after those, they count no more.
    dm(1, 'tb:11', 11, 'points', T0 + 11 * 60_000);
    nowMs = T0 + 11 * 60_000 + 1000;
    await processChatCommands(1, opts(s));
    expect(s.sent).toHaveLength(1);
  });

  it('the clan as a whole gets at most CLAN_MAX_PER_HOUR replies an hour; the rest wait', async () => {
    getDb().prepare(
      `INSERT INTO chat_command_requests (clan_id, channel_url, message_id, sender_chat_id, player_id, command, requested_at, status, attempts, sent_at, created_at, updated_at)
       SELECT 1, 'old', value, 'tb:x', 900 + value, 'me', ?, 'sent', 1, ?, 'x', 'x' FROM json_each(?)`,
    ).run(T0 - 30 * 60_000, T0 - 30 * 60_000, JSON.stringify(Array.from({ length: CLAN_MAX_PER_HOUR }, (_, i) => i + 1)));
    dm(1, 'tb:11', 11, 'me', T0);
    const s = sender();
    await processChatCommands(1, opts(s));
    expect(s.sent).toHaveLength(0);
    expect(requests().at(-1)).toMatchObject({ status: 'pending' });
    // Half an hour later the old ones have aged out of the hour.
    nowMs = T0 + 31 * 60_000;
    await processChatCommands(1, opts(s));
    expect(s.sent).toHaveLength(1);
  });

  it('nothing while the scanner account is muted; a "You are muted." refusal pauses and keeps the command waiting', async () => {
    noteChatMuted(1, 'You are muted.', T0 - 60_000);
    dm(1, 'tb:11', 11, 'me', T0);
    const s = sender();
    await processChatCommands(1, opts(s));
    expect(s.sent).toHaveLength(0);
    expect(requests()[0]).toMatchObject({ status: 'pending' });

    nowMs = chatPausedUntil(1, T0)! + 1000;
    const muted = sender([{ status: 'refused', error: 'chat refused the message: You are muted.' }]);
    await processChatCommands(1, opts(muted));
    expect(muted.sent).toHaveLength(1);
    expect(requests()[0]).toMatchObject({ status: 'pending', reason: 'muted' });
    expect(getDb().prepare('SELECT sent_at, attempts FROM chat_command_requests').get()).toEqual({ sent_at: null, attempts: 0 });
    expect(chatPausedUntil(1, nowMs)).not.toBeNull();
  });

  it('a reply with no answer is never resent; a refused one is tried again, three times at most', async () => {
    dm(1, 'tb:11', 11, 'me', T0);
    const s = sender([{ status: 'unknown', error: 'chat socket timed out' }]);
    await processChatCommands(1, opts(s));
    nowMs = T0 + 60_000;
    await processChatCommands(1, opts(s));
    expect(s.sent).toHaveLength(1);
    expect(requests()[0]).toMatchObject({ status: 'unknown' });

    dm(1, 'tb:12', 12, 'me', T0 + 1);
    const refused = sender([1, 2, 3].map(() => ({ status: 'refused', error: 'nope' }) as SendOutcome));
    for (let i = 0; i < 5; i++) {
      nowMs = T0 + (i + 2) * 60_000;
      await processChatCommands(1, drawn(refused));
    }
    expect(refused.sent).toHaveLength(3);
    expect(requests()[1]).toMatchObject({ status: 'failed' });
  });

  it('no chat token now: the command waits for the next scan, and is dropped once too old', async () => {
    dm(1, 'tb:11', 11, 'me', T0);
    const s = sender();
    await processChatCommands(1, { ...opts(s), chatToken: async () => null });
    expect(s.sent).toHaveLength(0);
    expect(requests()[0]).toMatchObject({ status: 'pending' });
    nowMs = T0 + 3 * HOUR + 1000;
    await processChatCommands(1, opts(s));
    expect(s.sent).toHaveLength(0);
    expect(requests()[0]).toMatchObject({ status: 'ignored', reason: 'too-old' });
  });

  it('a waiting command asks for a scan after a restart — unless commands are off, the account is muted or it is too old', async () => {
    expect(hasWaitingChatCommands(1, T0)).toBe(false);
    dm(1, 'tb:11', 11, 'me', T0);
    const s = sender();
    await processChatCommands(1, { ...opts(s), chatToken: async () => null });
    expect(hasWaitingChatCommands(1, T0 + 1000)).toBe(true);
    expect(hasWaitingChatCommands(1, T0 + 3 * HOUR + 1000)).toBe(false);
    noteChatMuted(1, 'You are muted.', T0 + 2000);
    expect(hasWaitingChatCommands(1, T0 + 3000)).toBe(false);
    getDb().prepare('DELETE FROM chat_send_state').run();
    setChatCommandsEnabled(1, false, T0 + 4000);
    expect(hasWaitingChatCommands(1, T0 + 5000)).toBe(false);
  });

  it('CHAT_SEND_DISABLED answers nothing', async () => {
    process.env.CHAT_SEND_DISABLED = '1';
    dm(1, 'tb:11', 11, 'me', T0);
    const s = sender();
    await processChatCommands(1, opts(s));
    expect(s.sent).toHaveLength(0);
    expect(requests()[0]).toMatchObject({ status: 'ignored', reason: 'sending-disabled' });
  });

  it('the reply is in the language the command word was in', async () => {
    dm(1, 'tb:11', 11, 'puntos', T0);
    const s = sender();
    await processChatCommands(1, opts(s));
    expect(s.sent[0].text).toContain('Alpha: 400 puntos esta semana (día 3 de 7) · #2 de 2');
  });
});

describe('the replies', () => {
  let alpha: number;
  let beta: number;
  beforeEach(() => {
    alpha = player(1, 11, 'Alpha');
    beta = player(1, 12, 'Beta', { role: 2 });
    player(1, 13, 'Gamma');
    chest(alpha, 300, WEEK_FROM + HOUR);
    chest(beta, 500, WEEK_FROM + 2 * HOUR);
  });

  it('the goal line follows the board: reached, on pace, behind pace', async () => {
    // 65 h into a 168 h week: the pace mark for 700 is 271.
    setClanLeaderboardGoal(1, { enabled: true, weeklyPoints: 700 }, '2026-11-15');
    invalidate('');
    expect(await buildCommandReply(1, 11, 'points', 'en', T0)).toContain('Weekly goal 700: on pace ◐ (271 by now)');
    expect(await buildCommandReply(1, 13, 'points', 'en', T0)).toContain('Weekly goal 700: behind pace ↓ (271 by now) · 700 to go');
    setClanLeaderboardGoal(1, { enabled: true, weeklyPoints: 400 }, '2026-11-15');
    expect(await buildCommandReply(1, 12, 'points', 'en', T0)).toContain('Weekly goal 400: reached ✓');
  });

  it('a member who joined partway is held to their own goal, counted from the join', async () => {
    setClanLeaderboardGoal(1, { enabled: true, weeklyPoints: 700 }, '2026-11-15');
    // Gamma joined 41 h into the week: 127 of its 168 h left (goal 529), 24 h in by now (pace 100).
    getDb().prepare('UPDATE game_players SET joined_at = ? WHERE player_id = 13').run((WEEK_FROM + 41 * HOUR) / 1000);
    invalidate('');
    expect(await buildCommandReply(1, 13, 'points', 'en', T0))
      .toContain('Weekly goal 529: behind pace ↓ (100 by now) · 529 to go (since you joined)');
    // Not counted as behind once at their own pace mark, though below the clan's.
    chest(getDb().prepare("SELECT id FROM members WHERE name = 'Gamma'").pluck().get() as number, 150, WEEK_FROM + 50 * HOUR);
    setClanLeaderboardGoal(1, { enabled: true, weeklyPoints: 700 }, '2026-11-15');
    invalidate('');
    expect(await buildCommandReply(1, 12, 'missing', 'en', T0)).not.toContain('Gamma');
  });

  it('top lists the week by points with chests, and where the asker stands below it', async () => {
    const text = await buildCommandReply(1, 13, 'top', 'en', T0);
    expect(text.split('\n')).toEqual([
      'Top 2 this week (day 3 of 7) · points (chests)',
      '1. Beta 500 (1)',
      '2. Alpha 300 (1)',
      'You: #3 of 3 · 0 (0)',
    ]);
  });

  it('top always fits one message, however long the names', async () => {
    for (let p = 30; p < 60; p++) chest(player(1, p, `${'W'.repeat(28)}${p}`), 1000 + p, WEEK_FROM + p * 1000);
    for (const lang of ['en', 'es', 'fr', 'ru', 'de'] as const) {
      const text = await buildCommandReply(1, 11, 'top', lang, T0);
      expect(fitsReply(text), lang).toBe(true);
      expect(text.split('\n').length).toBeGreaterThan(5);
    }
  });

  it('missing is for leaders only, and lists who is behind pace, furthest behind first', async () => {
    expect(await buildCommandReply(1, 11, 'missing', 'en', T0)).toBe(COMMAND_TEXTS.en.leadersOnly('missing'));
    expect(await buildCommandReply(1, 12, 'missing', 'en', T0)).toBe(COMMAND_TEXTS.en.noGoal);
    setClanLeaderboardGoal(1, { enabled: true, weeklyPoints: 1000 }, '2026-11-15');
    invalidate('');
    // Pace mark 387: Gamma (0) and Alpha (300) are behind; Beta (500) is on pace.
    expect((await buildCommandReply(1, 12, 'missing', 'en', T0)).split('\n')).toEqual([
      'Behind pace this week (day 3 of 7): 2 of 3',
      'Pace by now: 387 of 1,000',
      'Gamma 0',
      'Alpha 300',
    ]);
    setClanLeaderboardGoal(1, { enabled: true, weeklyPoints: 100 }, '2026-11-15');
    chest(alpha, 0, WEEK_FROM + 3 * HOUR);
    chest(player(1, 14, 'Delta'), 0, WEEK_FROM);
    getDb().prepare('UPDATE members SET is_active = 0 WHERE name IN (?, ?)').run('Gamma', 'Delta');
    invalidate('');
    expect(await buildCommandReply(1, 12, 'missing', 'en', T0)).toBe('Nobody is behind pace this week (day 3 of 7) ✓');
  });

  it('help lists the commands, "code" while invites are on, and "missing" for leaders', async () => {
    const member = await buildCommandReply(1, 11, 'help', 'en', T0);
    expect(member).toContain('me · points · chests · top · progress · score · events · wealth · site');
    expect(member).not.toContain('missing');
    expect(member).not.toContain('code:');
    setInvitesEnabled(1, true, T0);
    const leader = await buildCommandReply(1, 12, 'help', 'en', T0);
    expect(leader).toContain('code: your sign-in code for the site');
    expect(leader).toContain('Leaders: missing · inactive');
  });

  it('progress shows each closed week, and the weeks before the player joined as such', async () => {
    getDb().prepare('UPDATE game_players SET joined_at = ? WHERE player_id = 11').run(Math.floor(Date.parse('2026-11-03T12:00:00Z') / 1000));
    chest(alpha, 250, Date.parse('2026-11-10T12:00:00Z'));
    const lines = (await buildCommandReply(1, 11, 'progress', 'en', T0)).split('\n');
    expect(lines[0]).toBe('Alpha — last 4 weeks (points · rank)');
    expect(lines[1]).toBe('2026-10-18: not in the clan yet');
    expect(lines[2]).toBe('2026-10-25: not in the clan yet');
    expect(lines[3]).toBe('2026-11-01: 0 · #1');
    expect(lines[4]).toBe('2026-11-08: 250 · #1');
    expect(lines[5]).toBe('This week so far: 300 · #2');
  });

  it('events: what runs now and what comes next, soonest first', async () => {
    schedule.byKey = {
      olympus: { live: true, next: null, endsAt: new Date(T0 + 26 * HOUR).toISOString() },
      'dark-omens': { live: false, next: { from: new Date(T0 + 7 * HOUR + 20 * 60_000).toISOString() } },
      ragnarok: { live: false, next: { from: new Date(T0 + 3 * 24 * HOUR).toISOString() } },
    };
    const lines = (await buildCommandReply(1, 11, 'events', 'en', T0)).split('\n');
    expect(lines[0]).toBe('Events');
    expect(lines[1]).toBe('Now: Trials of Olympus — ends in 1d 2h');
    expect(lines[2]).toBe('Next: Dark Omens — in 7h 20m');
    expect(lines[3]).toBe('Next: Ragnarök — in 3d');
    schedule.byKey = {};
    expect(await buildCommandReply(1, 11, 'events', 'en', T0)).toBe(COMMAND_TEXTS.en.noEvents);
    schedule.fail = true;
    expect(await buildCommandReply(1, 11, 'events', 'en', T0)).toBe(COMMAND_TEXTS.en.calendarDown);
  });

  it('chests: this week by source, the board’s own sections, most chests first; rank by chests', async () => {
    const crypt = getOrCreateChestSourceId('Level 10 Crypt');
    const citadel = getOrCreateChestSourceId('Level 20 Citadel');
    const arena = getOrCreateChestSourceId('Arena');
    for (const [i, [source, points]] of ([[crypt, 10], [crypt, 10], [citadel, 20], [arena, 5]] as const).entries()) {
      base();
      getDb().prepare(
        `INSERT INTO chest_records (clan_id, session_id, member_id, chest_id, chest_source_id, point_value, captured_at, confidence)
         VALUES (1, ?, ?, ?, ?, ?, ?, 1)`,
      ).run(sessionId, alpha, chestId, source, points, WEEK_FROM + 3 * HOUR + i);
    }
    invalidate('');
    const lines = (await buildCommandReply(1, 11, 'chests', 'en', T0, { countedAt: null })).split('\n');
    expect(lines[0]).toBe('Alpha: 5 chests this week (day 3 of 7) · #1 of 3');
    expect(lines[1]).toBe('Today: 0 chests');
    // Crypts and citadels are one section, as in the FAQ's points table; the rest by most chests.
    expect(lines[2]).toBe('Crypts & Citadels: 3 chests · 40 points');
    const total = lines.slice(2).reduce((n, l) => n + Number(/: (\d+) chest/.exec(l)?.[1] ?? 0), 0);
    expect(total).toBe(5);
  });

  it('the figures say when the chests were counted, and when they are counted next', async () => {
    const at = { countedAt: T0 - 12 * 60_000, nextScanAt: T0 + 18 * 60_000 };
    for (const command of ['me', 'points', 'chests', 'top'] as const) {
      expect((await buildCommandReply(1, 11, command, 'en', T0, at)).split('\n').at(-1), command).toBe('Chests counted 12m ago · next count in 18m');
    }
    // Answered inside the scan that just recorded them.
    expect((await buildCommandReply(1, 11, 'me', 'en', T0, { countedAt: T0, nextScanAt: null })).split('\n').at(-1)).toBe('Chests counted just now');
    // A next scan already due (or unknown) isn't promised.
    expect((await buildCommandReply(1, 11, 'points', 'de', T0, { countedAt: T0 - 2 * HOUR, nextScanAt: T0 - 60_000 })).split('\n').at(-1)).toBe('Truhen gezählt vor 2 Std.');
    // Default: the clan's newest completed scan.
    getDb().prepare('UPDATE scan_sessions SET completed_at = ?').run(new Date(T0 - 5 * 60_000).toISOString());
    expect((await buildCommandReply(1, 11, 'points', 'en', T0, { nextScanAt: null })).split('\n').at(-1)).toBe('Chests counted 5m ago');
    // Not on the past: progress, events, help, site.
    expect(await buildCommandReply(1, 11, 'help', 'en', T0, at)).not.toContain('counted');
  });

  it('score: your points and place in the scored event running now, and the gap to the place above', async () => {
    scores.byKey = {
      olympus: { date: '2026-11-18', live: true, readAt: new Date(T0 - 15 * 60_000).toISOString(), players: [{ memberId: beta, total: 7000 }, { memberId: alpha, total: 5000 }, { memberId: null, total: 0 }] },
      'dark-omens': { date: '2026-11-14', live: false, players: [{ memberId: alpha, total: 900 }] },
    };
    expect((await buildCommandReply(1, 11, 'score', 'en', T0)).split('\n')).toEqual([
      'Trials of Olympus — running, standings read 15m ago',
      'You: 5,000 points · #2 of 2 · 2,000 behind #1',
    ]);
    expect((await buildCommandReply(1, 12, 'score', 'en', T0)).split('\n')[1]).toBe('You: 7,000 points · #1 of 2');
    expect((await buildCommandReply(1, 13, 'score', 'en', T0)).split('\n')[1]).toBe(COMMAND_TEXTS.en.scoreNone);
    // None running: the one that ended within a week.
    scores.byKey.olympus.live = false;
    scores.byKey.olympus.date = '2026-11-10';
    expect((await buildCommandReply(1, 11, 'score', 'en', T0)).split('\n')).toEqual(['Dark Omens — ended 2026-11-14', 'You: 900 points · #1 of 1']);
    // Nothing recent: when the next one starts.
    scores.byKey = {};
    schedule.byKey = { ragnarok: { live: false, next: { from: new Date(T0 + 3 * 24 * HOUR).toISOString() } } };
    expect((await buildCommandReply(1, 11, 'score', 'en', T0)).split('\n')).toEqual([COMMAND_TEXTS.en.noScoredEvent, 'Next: Ragnarök — in 3d']);
  });

  it('site: the address spaced out (never a link), and how to get a code while code requests are answered', async () => {
    expect(await buildCommandReply(1, 11, 'site', 'en', T0)).toBe(COMMAND_TEXTS.en.siteUnknown);
    getDb().prepare("UPDATE clans SET public_url = 'https://www.cwb.fyi' WHERE id = 1").run();
    expect(await buildCommandReply(1, 11, 'site', 'en', T0)).toBe('TB Chest Counter, the clan tracker by taulen, is a website: open cwb . fyi in your browser.');
    setInvitesEnabled(1, true, T0);
    expect((await buildCommandReply(1, 11, 'site', 'en', T0)).split('\n')[1]).toBe(COMMAND_TEXTS.en.siteCode);
    expect((await buildCommandReply(1, 11, 'site', 'en', T0, { inGroup: true })).split('\n')[1]).toBe(COMMAND_TEXTS.en.siteCodePrivate);
    for (const lang of ['en', 'es', 'fr', 'ru', 'de'] as const) {
      expect(await buildCommandReply(1, 11, 'site', lang, T0), lang).not.toMatch(/http|www|[a-z0-9-]\.[a-z]{2,}/i);
    }
  });

  it('inactive: leaders only; who has collected no chest in 3+ days, quiet the longest first — never a newcomer or our scanner', async () => {
    expect(await buildCommandReply(1, 11, 'inactive', 'en', T0)).toBe(COMMAND_TEXTS.en.leadersOnly('inactive'));
    // Alpha and Beta collected 2.7 days ago; Gamma never (joined long ago).
    const delta = player(1, 14, 'Delta');
    chest(delta, 100, T0 - 5 * 24 * HOUR - HOUR);
    player(1, 15, 'Newbie', { joinedAtS: Math.floor((T0 - 24 * HOUR) / 1000) });
    player(1, 16, 'D4DDYLiZ');
    getDb().prepare("INSERT INTO clan_scan_accounts (clan_id, account, player_id, source, updated_at) VALUES (1, 'tb:1000', 16, 'scan', 'x')").run();
    expect((await buildCommandReply(1, 12, 'inactive', 'en', T0, { countedAt: null })).split('\n')).toEqual([
      'No chest in 3+ days: 2 of 5',
      'Gamma 30d+',
      'Delta 5d',
    ]);
    chest(delta, 100, T0 - HOUR);
    chest(player(1, 17, 'Epsilon'), 0, T0 - 2 * HOUR);
    getDb().prepare("UPDATE game_players SET in_clan = 0 WHERE player_id = 13").run();
    invalidate('');
    expect(await buildCommandReply(1, 12, 'inactive', 'en', T0, { countedAt: null })).toBe(COMMAND_TEXTS.en.inactiveNone(3));
  });

  it('a player with no member row gets told so, not an empty reply', async () => {
    getDb().prepare("INSERT INTO game_players (clan_id, player_id, name, role, joined_at, in_clan, first_seen, last_seen) VALUES (1, 77, 'New', 4, 1, 1, 'x', 'x')").run();
    expect(await buildCommandReply(1, 77, 'me', 'en', T0)).toBe(COMMAND_TEXTS.en.notOnBoard);
  });

  it('every language says every reply in one message', async () => {
    setClanLeaderboardGoal(1, { enabled: true, weeklyPoints: 1000 }, '2026-11-15');
    invalidate('');
    for (const lang of ['en', 'es', 'fr', 'ru', 'de'] as const) {
      for (const command of ['me', 'points', 'chests', 'top', 'progress', 'score', 'events', 'site', 'help', 'missing', 'inactive'] as const) {
        const text = await buildCommandReply(1, 12, command, lang, T0);
        expect(text.trim(), `${lang} ${command}`).not.toBe('');
        expect(fitsReply(text), `${lang} ${command}`).toBe(true);
      }
    }
    expect(await buildCommandReply(1, 11, 'points', 'ru', T0)).toContain('300 очков на этой неделе (день 3 из 7)');
    expect(await buildCommandReply(1, 11, 'chests', 'ru', T0)).toContain('1 сундук на этой неделе');
  });
});

describe('the digest group chat', () => {
  const CARTER = 'sendbird_group_channel_carter';
  const OTHER = 'sendbird_group_channel_other';
  function groupChat(url: string, name: string, type = 'privateGroup', maxLength: number | null = null): void {
    getDb().prepare(
      `INSERT INTO chat_channels (clan_id, channel_url, custom_type, name, member_count, members, max_length, first_seen, last_seen)
       VALUES (1, ?, ?, ?, 12, '[]', ?, 'x', 'x')`,
    ).run(url, type, name, maxLength);
  }
  function say(url: string, chatId: string, playerId: number, text: string, atMs: number): void {
    getDb().prepare(
      `INSERT INTO chat_messages (clan_id, channel_url, message_id, created_at, custom_type, sender_id, sender_name, message, captured_at, sender_player_id)
       VALUES (1, ?, ?, ?, 'user', ?, 'n', ?, 'x', ?)`,
    ).run(url, Math.floor(Math.random() * 1e9), atMs, chatId, text, playerId);
  }
  beforeEach(() => {
    chest(player(1, 11, 'Alpha'), 300, WEEK_FROM + HOUR);
    chest(player(1, 12, 'Beta', { role: 2 }), 500, WEEK_FROM + HOUR);
    groupChat(CARTER, 'CWB • Carter');
    groupChat(OTHER, 'Some other chat', 'publicGroup');
    saveChatDigestSettings(1, { enabled: true, channelUrl: CARTER, channelName: 'CWB • Carter', entries: 20, postUtcMinute: 1050 });
    setChatCommandsEnabled(1, true, T0 - HOUR);
  });

  it('is off by default; once on, a command there is answered there, from the switch-on', async () => {
    say(CARTER, 'tb:11', 11, 'leaderboard', T0 - 60_000);
    const s = sender();
    await processChatCommands(1, opts(s));
    expect(s.sent).toHaveLength(0);
    expect(requests()).toEqual([]);

    setChatCommandsGroupEnabled(1, true, T0);
    expect(commandGroupChannel(1)).toBe(CARTER);
    nowMs = T0 + 1000;
    await processChatCommands(1, opts(s));
    // The message from before the switch-on is never answered.
    expect(s.sent).toHaveLength(0);

    say(CARTER, 'tb:11', 11, 'leaderboard', T0 + 2000);
    nowMs = T0 + 3000;
    await processChatCommands(1, opts(s));
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0].channelUrl).toBe(CARTER);
    expect(s.sent[0].text).toContain('1. Beta 500 (1)');
  });

  it('never answers in any other group chat, nor while commands are off', async () => {
    setChatCommandsGroupEnabled(1, true, T0 - 60_000);
    say(OTHER, 'tb:11', 11, 'top', T0);
    const s = sender();
    await processChatCommands(1, opts(s));
    expect(s.sent).toHaveLength(0);
    expect(requests()).toEqual([]);

    setChatCommandsEnabled(1, false, T0);
    say(CARTER, 'tb:11', 11, 'top', T0 + 1000);
    nowMs = T0 + 2000;
    expect(commandGroupChannel(1)).toBeNull();
    await processChatCommands(1, opts(s));
    expect(s.sent).toHaveLength(0);
  });

  it('a shared answer asked again by anyone gets nothing; a personal one is per player', async () => {
    setChatCommandsGroupEnabled(1, true, T0 - 60_000);
    say(CARTER, 'tb:11', 11, 'top', T0);
    say(CARTER, 'tb:12', 12, 'top', T0 + 1);
    say(CARTER, 'tb:11', 11, 'me', T0 + 2);
    say(CARTER, 'tb:12', 12, 'me', T0 + 3);
    const s = sender();
    for (let i = 0; i < 4; i++) {
      nowMs = T0 + 10 + i * 60_000;
      await processChatCommands(1, drawn(s));
    }
    expect(requests().map((r) => `${r.player_id}:${r.command}:${r.status}:${r.reason ?? ''}`)).toEqual([
      '11:top:sent:', '12:top:ignored:repeat', '11:me:sent:', '12:me:sent:',
    ]);
    // One group reply a run: three replies took three runs.
    expect(s.sent.map((m) => m.channelUrl)).toEqual([CARTER, CARTER, CARTER]);
  });

  it('at most GROUP_MAX_PER_HOUR replies an hour into the group chat; private replies still go', async () => {
    setChatCommandsGroupEnabled(1, true, T0 - 60_000);
    getDb().prepare(
      `INSERT INTO chat_command_requests (clan_id, channel_url, message_id, sender_chat_id, player_id, command, requested_at, status, attempts, sent_at, created_at, updated_at)
       SELECT 1, ?, value, 'tb:x', 900 + value, 'me', ?, 'sent', 1, ?, 'x', 'x' FROM json_each(?)`,
    ).run(CARTER, T0 - 10 * 60_000, T0 - 10 * 60_000, JSON.stringify(Array.from({ length: GROUP_MAX_PER_HOUR }, (_, i) => i + 1)));
    say(CARTER, 'tb:11', 11, 'events', T0);
    dm(1, 'tb:12', 12, 'me', T0 + 1);
    const s = sender();
    await processChatCommands(1, opts(s));
    expect(s.sent.map((m) => m.channelUrl)).toEqual(['sendbird_group_channel_tb12']);
    expect(requests().find((r) => r.command === 'events')).toMatchObject({ status: 'pending' });
  });

  it('a group reply is in the clan’s digest language, not the asker’s account language', async () => {
    saveChatDigestSettings(1, { enabled: true, channelUrl: CARTER, channelName: 'CWB • Carter', entries: 20, postUtcMinute: 1050, language: 'de' });
    setChatCommandsGroupEnabled(1, true, T0 - 60_000);
    say(CARTER, 'tb:11', 11, 'points', T0);
    const s = sender();
    await processChatCommands(1, opts(s));
    expect(s.sent[0].text).toContain('Alpha: 300 Punkte diese Woche (Tag 3 von 7) · #2 von 2');
  });

  it('switched off while a group command waits: it is not answered', async () => {
    setChatCommandsGroupEnabled(1, true, T0 - 60_000);
    say(CARTER, 'tb:11', 11, 'me', T0);
    const s = sender();
    await processChatCommands(1, { ...opts(s), chatToken: async () => null });
    setChatCommandsGroupEnabled(1, false, T0 + 1000);
    nowMs = T0 + 2000;
    await processChatCommands(1, opts(s));
    expect(s.sent).toHaveLength(0);
    expect(requests()[0]).toMatchObject({ status: 'ignored', reason: 'group-off' });
  });

  describe('"code" asked in the group chat', () => {
    const session = { key: 'k', userId: SCANNER } as never;
    const inviteOpts = (s: ReturnType<typeof sender>, openChat = vi.fn()) => ({ scannerChatId: SCANNER, chatToken: async () => 'tok', send: s.fn, now, chatSession: session, openChat,
      muteInfo: async () => ({ muted: false, endAt: null, raw: '{"is_muted":false}' }) });
    const inviteRows = () => getDb().prepare('SELECT status, reason FROM chat_invite_requests ORDER BY id').all();
    beforeEach(() => {
      setInvitesEnabled(1, true, T0 - HOUR);
      setChatCommandsGroupEnabled(1, true, T0 - HOUR);
    });

    it('goes to the asker’s private chat with the scanner, never the group', async () => {
      dm(1, 'tb:11', 11, 'hello', T0 - 2 * HOUR);
      say(CARTER, 'tb:11', 11, 'code', T0);
      const s = sender();
      const openChat = vi.fn();
      await processInviteRequests(1, inviteOpts(s, openChat));
      expect(s.sent).toHaveLength(1);
      expect(s.sent[0].channelUrl).toBe('sendbird_group_channel_tb11');
      expect(s.sent[0].text).toMatch(/\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/);
      expect(openChat).not.toHaveBeenCalled();
      expect(inviteRows()).toEqual([{ status: 'sent', reason: null }]);
      // And it is not a chat command either: nothing is answered in the group.
      const c = sender();
      await processChatCommands(1, opts(c));
      expect(c.sent).toHaveLength(0);
    });

    it('with no private chat yet, opens one (exactly the two of them) and sends there', async () => {
      say(CARTER, 'tb:12', 12, 'code', T0);
      const s = sender();
      const openChat = vi.fn(async () => ({
        url: 'sendbird_group_channel_new', customType: 'whisper', name: '', memberCount: 2, lastMessageAt: null,
        members: [{ userId: SCANNER, nickname: '' }, { userId: 'tb:12', nickname: '' }],
      }));
      await processInviteRequests(1, inviteOpts(s, openChat));
      expect(openChat).toHaveBeenCalledWith(session, 'tb:12');
      expect(s.sent.map((m) => m.channelUrl)).toEqual(['sendbird_group_channel_new']);
    });

    it('a chat that opens with anyone else in it gets nothing, and the request fails', async () => {
      say(CARTER, 'tb:12', 12, 'code', T0);
      const s = sender();
      const openChat = vi.fn(async () => ({
        url: 'sendbird_group_channel_new', customType: 'whisper', name: '', memberCount: 3, lastMessageAt: null,
        members: [{ userId: SCANNER, nickname: '' }, { userId: 'tb:12', nickname: '' }, { userId: 'tb:13', nickname: '' }],
      }));
      await processInviteRequests(1, inviteOpts(s, openChat));
      expect(s.sent).toHaveLength(0);
      expect(inviteRows()).toEqual([{ status: 'failed', reason: 'open-chat-failed' }]);
    });

    it('is not read at all while the group chat is off; help there says the code comes privately', async () => {
      setChatCommandsGroupEnabled(1, false, T0 - 60_000);
      say(CARTER, 'tb:11', 11, 'code', T0);
      const s = sender();
      await processInviteRequests(1, inviteOpts(s));
      expect(s.sent).toHaveLength(0);
      expect(inviteRows()).toEqual([]);
      expect(await buildCommandReply(1, 11, 'help', 'en', T0, { inGroup: true })).toContain('code: your sign-in code for the site, sent to you privately');
      expect((await buildCommandReply(1, 11, 'help', 'en', T0)).split('\n')).toContain('code: your sign-in code for the site');
      // With a public address, help names it — spaced out, never a link: a welcome sends players here to learn how to sign in.
      getDb().prepare("UPDATE clans SET public_url = 'https://cwb.fyi' WHERE id = 1").run();
      expect((await buildCommandReply(1, 11, 'help', 'en', T0)).split('\n')).toContain('code: your sign-in code for cwb . fyi');
    });
  });

  it('the group send refuses the clan chat, the kingdom chat, a private chat and any other group chat', async () => {
    const s = sender();
    const carter = { url: CARTER, customType: 'privateGroup', name: 'CWB • Carter', members: [] };
    expect((await sendGroupCommandReply({ userId: SCANNER, token: 't', channel: carter, allowedUrl: CARTER, text: 'hi' }, s.fn)).status).toBe('sent');
    for (const channel of [
      { ...carter, url: 'triumph_clan_channel_5', customType: 'clanGroup' },
      { ...carter, url: 'triumph_realm_channel_289', customType: 'realmGroup' },
      { ...carter, customType: 'whisper' },
      { ...carter, url: OTHER },
      { ...carter, name: '' },
    ]) {
      expect((await sendGroupCommandReply({ userId: SCANNER, token: 't', channel, allowedUrl: CARTER, text: 'hi' }, s.fn)).status, JSON.stringify(channel)).toBe('refused');
    }
    expect((await sendGroupCommandReply({ userId: SCANNER, token: 't', channel: carter, allowedUrl: null, text: 'hi' }, s.fn)).status).toBe('refused');
    expect(s.sent).toHaveLength(1);
  });
});

describe('message length', () => {
  it('our ceilings sit under the chat’s own limit', () => {
    expect(MAX_COMMAND_REPLY_CHARS).toBeLessThanOrEqual(CHANNEL_MAX_LENGTH);
    expect(MAX_INVITE_REPLY_CHARS).toBeLessThanOrEqual(CHANNEL_MAX_LENGTH);
    expect(MAX_POST_CHARS).toBeLessThanOrEqual(CHANNEL_MAX_LENGTH);
  });

  it('every reply in every language fits, in a big clan with long names — and in a chat with a smaller limit', async () => {
    setClanLeaderboardGoal(1, { enabled: true, weeklyPoints: 100_000 }, '2026-11-15');
    player(1, 12, 'Leader', { role: 1 });
    for (let p = 100; p < 250; p++) chest(player(1, p, `Ж${'ю'.repeat(24)}${p}`), 10 + p, WEEK_FROM + p * 1000);
    schedule.byKey = Object.fromEntries(['ancients', 'ragnarok', 'olympus', 'dark-omens', 'runics', 'doomsday', 'arachnes-swarm', 'hell-forge', 'sands-of-eternity']
      .map((k, i) => [k, { live: i < 3, next: { from: new Date(T0 + (i + 1) * 5 * HOUR).toISOString() }, endsAt: new Date(T0 + 30 * HOUR).toISOString() }]));
    setChatCommandJoinChats(1, Array.from({ length: MAX_JOIN_CHATS }, (_, i) => `${i} ${'Ж'.repeat(MAX_JOIN_CHAT_CHARS - 2)}`));
    for (const limit of [null, 300, 120]) {
      for (const lang of ['en', 'es', 'fr', 'ru', 'de'] as const) {
        for (const command of ['me', 'points', 'chests', 'top', 'progress', 'score', 'events', 'chats', 'site', 'help', 'missing', 'inactive'] as const) {
          const text = await buildCommandReply(1, 12, command, lang, T0, { channelMax: limit });
          expect(text.trim(), `${limit} ${lang} ${command}`).not.toBe('');
          expect(fitsReply(text, limit), `${limit} ${lang} ${command}: ${text.length} chars`).toBe(true);
        }
      }
    }
    // A cut list says how many it left out.
    expect(await buildCommandReply(1, 12, 'missing', 'en', T0)).toMatch(/… and \d+ more$/);
  });

  it('a reply is built for the chat it goes to: a chat with a smaller limit gets a shorter one', async () => {
    for (let p = 100; p < 140; p++) chest(player(1, p, `Player number ${p}`), p, WEEK_FROM + p * 1000);
    player(1, 11, 'Alpha');
    setChatCommandsEnabled(1, true, T0 - 60_000);
    dm(1, 'tb:11', 11, 'top', T0);
    getDb().prepare('UPDATE chat_channels SET max_length = 150').run();
    const s = sender();
    await processChatCommands(1, opts(s));
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0].text.length).toBeLessThanOrEqual(150);
    expect(s.sent[0].text).toMatch(/… and \d+ more/);
  });

  it('the sends refuse a text past the chat’s own limit', async () => {
    const s = sender();
    const dmChat = { url: 'sendbird_group_channel_x', customType: 'whisper', members: [{ userId: SCANNER }, { userId: 'tb:11' }], maxLength: 50 };
    expect((await sendCommandReply({ userId: SCANNER, token: 't', channel: dmChat, recipientUserId: 'tb:11', text: 'x'.repeat(51) }, s.fn)).status).toBe('refused');
    expect((await sendInviteMessage({ userId: SCANNER, token: 't', channel: dmChat, recipientUserId: 'tb:11', text: 'x'.repeat(51) }, s.fn)).status).toBe('refused');
    expect((await sendCommandReply({ userId: SCANNER, token: 't', channel: dmChat, recipientUserId: 'tb:11', text: 'x'.repeat(50) }, s.fn)).status).toBe('sent');
    expect(s.sent).toHaveLength(1);
  });
});

describe('the send', () => {
  it('refuses anything but the 1:1 chat with that player, and a reply past the size', async () => {
    const s = sender();
    const ok = { url: 'sendbird_group_channel_x', customType: 'whisper', members: [{ userId: SCANNER }, { userId: 'tb:11' }] };
    expect(await sendCommandReply({ userId: SCANNER, token: 't', channel: ok, recipientUserId: 'tb:11', text: 'hi' }, s.fn)).toEqual({ status: 'sent', messageId: 777 });
    for (const channel of [
      { ...ok, customType: 'clanGroup' },
      { ...ok, url: 'triumph_clan_channel_5' },
      { ...ok, members: [...ok.members, { userId: 'tb:12' }] },
    ]) {
      expect((await sendCommandReply({ userId: SCANNER, token: 't', channel, recipientUserId: 'tb:11', text: 'hi' }, s.fn)).status).toBe('refused');
    }
    expect((await sendCommandReply({ userId: SCANNER, token: 't', channel: ok, recipientUserId: 'tb:11', text: 'x'.repeat(900) }, s.fn)).status).toBe('refused');
    expect(s.sent).toHaveLength(1);
  });

  it('a message goes after a person’s typing time: 2–12 s, longer for longer text, never the same twice', () => {
    // Nov 28 2026: a 300-character welcome left 0.3 s after its chat was opened; muted 24 h that night.
    for (const text of ['me', 'x'.repeat(60), 'x'.repeat(300), 'x'.repeat(900)]) {
      for (const r of [() => 0, () => 0.5, () => 0.999]) {
        const ms = typingPauseMs(text, r);
        expect(ms).toBeGreaterThanOrEqual(2_000);
        expect(ms).toBeLessThanOrEqual(12_000);
      }
    }
    expect(typingPauseMs('x'.repeat(200), () => 0.5)).toBeGreaterThan(typingPauseMs('me', () => 0.5));
    expect(new Set(Array.from({ length: 20 }, () => typingPauseMs('x'.repeat(100)))).size).toBeGreaterThan(10);
  });

  it('durations read like the game: days and hours, else hours and minutes', () => {
    const en = COMMAND_TEXTS.en.units;
    expect(durationText(26 * HOUR, en)).toBe('1d 2h');
    expect(durationText(48 * HOUR, en)).toBe('2d');
    expect(durationText(HOUR + 5 * 60_000, en)).toBe('1h 5m');
    expect(durationText(30_000, en)).toBe('1m');
    expect(durationText(26 * HOUR, COMMAND_TEXTS.ru.units)).toBe('1 д 2 ч');
  });
});

describe('every reply worded differently', () => {
  beforeEach(() => {
    const alpha = player(1, 11, 'Alpha');
    const beta = player(1, 12, 'Beta', { role: 2 });
    chest(alpha, 300, WEEK_FROM + HOUR);
    chest(beta, 500, WEEK_FROM + 2 * HOUR);
    setChatCommandsEnabled(1, true, T0 - 60_000);
  });

  it('the same reply twice goes out in two wordings, the second unlike the first', async () => {
    dm(1, 'tb:11', 11, 'help', T0);
    dm(1, 'tb:12', 12, 'help', T0 + 1);
    const s = sender();
    await processChatCommands(1, drawn(s));
    expect(s.sent).toHaveLength(2);
    expect(likeness(s.sent[0].text, s.sent[1].text)).toBeLessThan(TOO_ALIKE);
  });

  it('a reply that can only read as a copy of a recent message waits, and goes once the window has moved on', async () => {
    dm(1, 'tb:11', 11, 'help', T0);
    dm(1, 'tb:12', 12, 'help', T0 + 1);
    const s = sender();
    // One wording only: Beta's help would be Alpha's again.
    await processChatCommands(1, opts(s));
    expect(s.sent).toHaveLength(1);
    expect(requests()[1]).toMatchObject({ status: 'pending' });
    nowMs = T0 + 60_000;
    await processChatCommands(1, opts(s));
    expect(s.sent).toHaveLength(1);
    nowMs = T0 + 10 + VARIETY_WINDOW_MS + 60_000;
    await processChatCommands(1, opts(s));
    expect(s.sent).toHaveLength(2);
    expect(requests()[1]).toMatchObject({ status: 'sent' });
  });

  it('counts what the account sent in any clan it scans, as the chat sync read it back', async () => {
    getDb().prepare("INSERT INTO clan_scan_accounts (clan_id, account, player_id, source, updated_at) VALUES (1, 'tb:acct', 99, 'scan', 'x'), (2, 'tb:acct', 99, 'scan', 'x')").run();
    dm(2, SCANNER, 99, 'sent in clan 2', T0 - HOUR);
    dm(2, SCANNER, 99, 'too long ago', T0 - VARIETY_WINDOW_MS - 1);
    dm(1, 'tb:11', 11, 'not ours', T0 - HOUR);
    expect(accountRecentTexts(1, SCANNER, T0 - VARIETY_WINDOW_MS)).toEqual(['sent in clan 2']);
    getDb().prepare("UPDATE clan_scan_accounts SET account = 'tb:other' WHERE clan_id = 2").run();
    expect(accountRecentTexts(1, SCANNER, T0 - VARIETY_WINDOW_MS)).toEqual([]);
  });

  it('every command has more than one wording in every language, each one message', async () => {
    setClanLeaderboardGoal(1, { enabled: true, weeklyPoints: 1000 }, '2026-11-15');
    setChatCommandJoinChats(1, ['Main — everyone', 'Hits']);
    invalidate('');
    for (const lang of ['en', 'es', 'fr', 'ru', 'de'] as const) {
      for (const command of ['me', 'points', 'chests', 'top', 'progress', 'score', 'events', 'chats', 'site', 'help', 'missing', 'inactive'] as const) {
        const versions = await buildCommandReplyVersions(1, 12, command, lang, T0, { rand: seeded(3) }, REPLY_VERSIONS);
        expect(versions.length, `${lang} ${command}`).toBeGreaterThan(1);
        for (const v of versions) expect(fitsReply(v), `${lang} ${command}: ${v}`).toBe(true);
      }
    }
  });
});

describe('commands switched off', () => {
  beforeEach(() => {
    chest(player(1, 11, 'Alpha'), 300, WEEK_FROM + HOUR);
    chest(player(1, 12, 'Beta', { role: 2 }), 500, WEEK_FROM + 2 * HOUR);
    setChatCommandsEnabled(1, true, T0 - 60_000);
  });

  it('are left out of help, and asking one gets "switched off"', async () => {
    setChatCommandsDisabled(1, ['top', 'inactive']);
    expect(await buildCommandReply(1, 11, 'top', 'en', T0)).toBe(COMMAND_TEXTS.en.commandOff('top'));
    const help = (await buildCommandReply(1, 12, 'help', 'en', T0)).split('\n');
    expect(help).toContain('me · points · chests · progress · score · events · wealth · site');
    expect(help).toContain('Leaders: missing');
    setChatCommandsDisabled(1, ['missing', 'inactive']);
    expect((await buildCommandReply(1, 12, 'help', 'en', T0)).split('\n').some((l) => l.startsWith('Leaders'))).toBe(false);
    // A preview still shows the real reply.
    expect(await buildCommandReply(1, 12, 'missing', 'en', T0, { ignoreOff: true })).not.toBe(COMMAND_TEXTS.en.commandOff('missing'));
  });

  it('the reply goes out like any other, and switching it on again answers it', async () => {
    setChatCommandsDisabled(1, ['top']);
    dm(1, 'tb:11', 11, 'top', T0);
    const s = sender();
    await processChatCommands(1, opts(s));
    expect(s.sent.map((m) => m.text)).toEqual([COMMAND_TEXTS.en.commandOff('top')]);
    setChatCommandsDisabled(1, []);
    expect(await buildCommandReply(1, 11, 'top', 'en', T0)).toMatch(/^Top 2 this week/);
  });

  it('help is never off, and the list is kept once each', () => {
    expect(setChatCommandsDisabled(1, ['help', 'top', 'top', 'missing']).disabledCommands).toEqual(['missing', 'top']);
    expect(getChatCommandSettings(1).disabledCommands).toEqual(['missing', 'top']);
    // Switching the commands off and on keeps the list.
    setChatCommandsEnabled(1, false);
    expect(getChatCommandSettings(1).disabledCommands).toEqual(['missing', 'top']);
  });
});

describe('chats: the clan’s own list', () => {
  beforeEach(() => {
    chest(player(1, 11, 'Alpha'), 300, WEEK_FROM + HOUR);
    chest(player(1, 12, 'Beta', { role: 2 }), 500, WEEK_FROM + 2 * HOUR);
    setChatCommandsEnabled(1, true, T0 - 60_000);
  });

  it('with no chat listed it is no command: help leaves it out, asking gets no reply', async () => {
    expect(await buildCommandReply(1, 11, 'help', 'en', T0)).toContain('me · points · chests · top · progress · score · events · wealth · site');
    dm(1, 'tb:11', 11, 'chats', T0);
    const s = sender();
    await processChatCommands(1, opts(s));
    expect(s.sent).toEqual([]);
    expect(requests()).toEqual([expect.objectContaining({ command: 'chats', status: 'ignored', reason: 'no-chats' })]);
  });

  it('listed: help names it, and the reply is the list as the admins wrote it, in the asker’s language', async () => {
    setChatCommandJoinChats(1, ['CWB Main — everyone', 'CWB Hits — ask Beta for an invite']);
    expect(await buildCommandReply(1, 11, 'help', 'en', T0)).toContain('me · points · chests · top · progress · score · events · wealth · chats · site');
    expect(await buildCommandReply(1, 11, 'chats', 'en', T0)).toBe('Chats to join:\n• CWB Main — everyone\n• CWB Hits — ask Beta for an invite');
    dm(1, 'tb:11', 11, 'чаты', T0);
    const s = sender();
    await processChatCommands(1, opts(s));
    expect(s.sent.map((m) => m.text)).toEqual([`${COMMAND_TEXTS.ru.chatsHead}\n• CWB Main — everyone\n• CWB Hits — ask Beta for an invite`]);
  });

  it('a list emptied while the command waited: not answered', async () => {
    setChatCommandJoinChats(1, ['Main']);
    dm(1, 'tb:11', 11, 'chats', T0);
    const s = sender();
    await processChatCommands(1, { ...opts(s), chatToken: async () => null });
    expect(requests()[0]).toMatchObject({ status: 'pending' });
    setChatCommandJoinChats(1, []);
    await processChatCommands(1, opts(s));
    expect(s.sent).toEqual([]);
    expect(requests()[0]).toMatchObject({ status: 'ignored', reason: 'no-chats' });
  });

  it('asked by two members within the window: the same list, worded differently', async () => {
    setChatCommandJoinChats(1, ['CWB Main — everyone', 'CWB Hits — share your hit reports here', 'CWB Officers — Superiors only']);
    dm(1, 'tb:11', 11, 'chats', T0);
    dm(1, 'tb:12', 12, 'chats', T0 + 1);
    const s = sender();
    await processChatCommands(1, drawn(s));
    expect(s.sent).toHaveLength(2);
    for (const m of s.sent) expect(m.text).toContain('CWB Hits — share your hit reports here');
    expect(likeness(s.sent[0].text, s.sent[1].text)).toBeLessThan(TOO_ALIKE);
  });

  it('the list is kept one chat a line, as written: bullets, blanks and repeats dropped; links, too many and too long refused', () => {
    expect(cleanJoinChats('  - CWB Main \n\n• CWB  Hits\r\nCWB Main\n')).toEqual({ chats: ['CWB Main', 'CWB Hits'] });
    expect(cleanJoinChats(['Hits — ask Beta'])).toEqual({ chats: ['Hits — ask Beta'] });
    expect(cleanJoinChats([])).toEqual({ chats: [] });
    expect(cleanJoinChats(Array.from({ length: MAX_JOIN_CHATS + 1 }, (_, i) => `chat ${i}`))).toHaveProperty('error');
    expect(cleanJoinChats(['x'.repeat(MAX_JOIN_CHAT_CHARS)])).toEqual({ chats: ['x'.repeat(MAX_JOIN_CHAT_CHARS)] });
    expect(cleanJoinChats(['x'.repeat(MAX_JOIN_CHAT_CHARS + 1)])).toHaveProperty('error');
    expect(cleanJoinChats('Discord: discord.gg/abc')).toHaveProperty('error');
    expect(cleanJoinChats([1])).toHaveProperty('error');
    // A link the game would block; a sentence, or the site spaced out as our own messages write it, is none.
    for (const l of ['https://cwb.fyi', 'www.example.org', 'cwb.fyi', 'discord.gg/x', 'see t.me/abc']) expect(looksLikeLink(l), l).toBe(true);
    for (const l of ['CWB Hits. Co-leaders only', 'cwb . fyi', 'Main — everyone', 'e.g. Hits', 'Ask Mr.Smith']) expect(looksLikeLink(l), l).toBe(false);
  });

  it('saving the list keeps the other settings, and switching commands off and on keeps the list', () => {
    setChatCommandsDisabled(1, ['top']);
    setChatCommandJoinChats(1, ['Main']);
    expect(getChatCommandSettings(1)).toMatchObject({ disabledCommands: ['top'], joinChats: ['Main'], enabled: true });
    setChatCommandsEnabled(1, false);
    setChatCommandsDisabled(1, []);
    expect(getChatCommandSettings(1).joinChats).toEqual(['Main']);
  });
});

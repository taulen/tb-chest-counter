/**
 * Posting ONE message into an in-game GROUP chat, the way the game client
 * posts: over the chat socket (Sendbird), signed in with a fresh chat token
 * from the game session (message 414), a `MESG` frame carrying a request id;
 * the server echoes the message back with its id, or answers `EROR`.
 *
 * Used by the daily chat digest (scheduler/chat-digest.ts) and, through their
 * own narrower paths below, by the only exceptions to "never a private chat",
 * each into the 1:1 chat between the scanner account and one player: an
 * account-invite code (sendInviteMessage — the answer to that player's
 * request, or the one welcome code when they join; scheduler/chat-invites.ts)
 * and the answer to that player's chat command (sendCommandReply;
 * scheduler/chat-commands.ts).
 * Hard rules for the digest
 * (user, Nov 2026 — clans mute anyone who spams):
 *   - only a NAMED group chat an admin picked (`publicGroup` / `privateGroup`)
 *     — never the clan chat (`clanGroup`, triumph_clan_channel_*), the kingdom
 *     chat (`realmGroup`, triumph_realm_channel_*), private 1:1 messages
 *     (`whisper`), or any other kind: assertPostableChannel throws;
 *   - one message, never split, never longer than MAX_POST_CHARS;
 *   - CHAT_SEND_DISABLED=1 (env) stops every send;
 *   - the outcome is three-way: `sent` (the server returned a message id),
 *     `refused` (it said no — nothing went out) or `unknown` (no answer —
 *     it may have gone out, so the caller must NOT resend).
 */
import { randomUUID } from 'crypto';
import WebSocket from 'ws';
import { childLogger } from '../utils/logger.js';
import { SENDBIRD_APP_ID, type ChatChannel } from './chat.js';

const log = childLogger('chat-send');

/** Group-chat kinds a digest may go to: the clan's own named chats. */
export const POSTABLE_TYPES = ['publicGroup', 'privateGroup'] as const;

/**
 * The size of the digest the clan posts by hand (2 header lines + 20 entries,
 * user's screenshot of 15 November 2026): 898 characters, 1114 UTF-8 bytes.
 * Every channel reports `max_length_message: 1000`; the screenshot is the
 * tighter of the two, and the one the user set as the ceiling.
 */
export const MAX_POST_CHARS = 898;
export const MAX_POST_BYTES = 1114;
/** The channels' own limit (Sendbird `max_length_message`, Nov 2026). */
export const CHANNEL_MAX_LENGTH = 1000;

const SDK_VERSION = '4.2.1';
const TIMEOUT_MS = 20_000;

export class ChatSendRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChatSendRefused';
  }
}

/** The global kill switch (docker-compose.yml: CHAT_SEND_DISABLED). */
export function chatSendingDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(1|true|yes|on)$/i.test(String(env.CHAT_SEND_DISABLED ?? '').trim());
}

/**
 * Throws ChatSendRefused unless `channel` is a named group chat of a postable
 * kind. The clan chat, the kingdom chat and private messages are refused by
 * type AND by URL, so a channel stored with a wrong type still can't slip by.
 */
export function assertPostableChannel(channel: Pick<ChatChannel, 'url' | 'customType' | 'name'>): void {
  const url = channel.url ?? '';
  if (!url) throw new ChatSendRefused('no channel');
  if (/^triumph_clan_channel_/i.test(url) || channel.customType === 'clanGroup') {
    throw new ChatSendRefused('refusing to post into the main clan chat');
  }
  if (/^triumph_realm_channel_/i.test(url) || channel.customType === 'realmGroup') {
    throw new ChatSendRefused('refusing to post into the kingdom chat');
  }
  if (channel.customType === 'whisper') throw new ChatSendRefused('refusing to post into a private chat');
  if (!(POSTABLE_TYPES as readonly string[]).includes(channel.customType)) {
    throw new ChatSendRefused(`refusing to post into a "${channel.customType || 'unknown'}" channel`);
  }
  if (!channel.name.trim()) throw new ChatSendRefused('refusing to post into an unnamed channel');
}

/** Throws ChatSendRefused when the text is empty or past the ceiling. */
export function assertPostableText(text: string): void {
  if (!text.trim()) throw new ChatSendRefused('empty message');
  if (text.length > MAX_POST_CHARS || Buffer.byteLength(text, 'utf8') > MAX_POST_BYTES) {
    throw new ChatSendRefused(`message too long (${text.length} chars, ${Buffer.byteLength(text, 'utf8')} bytes)`);
  }
}

export type SendOutcome =
  | { status: 'sent'; messageId: number }
  /**
   * `dropped`: the service never said no — the connection fell before the
   * MESG went out, on the reconnect too (sendOverSocket). Nothing was sent;
   * a later try may well go through.
   */
  | { status: 'refused'; error: string; detail?: string; dropped?: boolean }
  | { status: 'unknown'; error: string };

/**
 * The game refused the message because OUR account is muted ("You are
 * muted." — its anti-spam, after too many messages): every recipient gets
 * the same answer until it runs out, so sending pauses (chat-send-state-repo).
 */
export function isMutedRefusal(outcome: SendOutcome): boolean {
  return outcome.status === 'refused' && /\bmuted\b/i.test(outcome.error);
}

/** What actually talks to the chat service — swapped out in tests. */
export type SocketSender = (args: { userId: string; token: string; channelUrl: string; text: string }) => Promise<SendOutcome>;

// ── What each chat account sent (scheduler/chat-variety.ts) ────────────────

/** Kept this long: the variety window (2 h) and a margin. */
const SENT_KEEP_MS = 3 * 3600_000;
const SENT_KEEP_MAX = 200;
const sentTexts = new Map<string, Array<{ at: number; text: string }>>();

/**
 * Remember a text that went out (or may have: `unknown`) from `userId`, so
 * the next reply can be worded unlike it before the chat sync has read it back.
 * `nowMs`: when it went (the caller's clock; now by default).
 */
function noteOutcome(userId: string, text: string, outcome: SendOutcome, nowMs: number = Date.now()): SendOutcome {
  if (outcome.status === 'refused') return outcome;
  const list = (sentTexts.get(userId) ?? []).filter((s) => s.at >= nowMs - SENT_KEEP_MS);
  list.push({ at: nowMs, text });
  sentTexts.set(userId, list.slice(-SENT_KEEP_MAX));
  return outcome;
}

/** The texts `userId` sent from this process since `sinceMs` (refused ones never count). */
export function sentTextsSince(userId: string, sinceMs: number): string[] {
  return (sentTexts.get(userId) ?? []).filter((s) => s.at >= sinceMs).map((s) => s.text);
}

/** Tests: forget every sent text. */
export function clearSentTexts(): void {
  sentTexts.clear();
}

/**
 * Post `text` into `channel` as the chat user. Every guard runs first; nothing
 * is sent when one fails (refused, with the reason). `send` is the transport
 * (the real chat socket by default).
 */
export async function postToGroupChat(
  args: { userId: string; token: string; channel: Pick<ChatChannel, 'url' | 'customType' | 'name'>; text: string },
  send: SocketSender = sendOverSocket,
): Promise<SendOutcome> {
  if (chatSendingDisabled()) return { status: 'refused', error: 'chat sending is disabled (CHAT_SEND_DISABLED)' };
  try {
    assertPostableChannel(args.channel);
    assertPostableText(args.text);
  } catch (err) {
    return { status: 'refused', error: (err as Error).message };
  }
  return noteOutcome(args.userId, args.text, await send({ userId: args.userId, token: args.token, channelUrl: args.channel.url, text: args.text }));
}

// ── The one private-chat exception: account invite replies ─────────────────

/**
 * An invite message is one line with a code and where to use it — never a
 * post. (The chat takes 1000; 300 became 400 on Nov 18 2026 to name the
 * tracker's maker in every wording.)
 */
export const MAX_INVITE_REPLY_CHARS = 400;

/**
 * Throws ChatSendRefused unless `channel` is the 1:1 private chat between the
 * scanner account and the one player the message is for: a `whisper` channel
 * (never a clan/kingdom URL) whose members are exactly those two chat
 * accounts. These are the ONLY private chats anything may be sent into, and
 * only an account-invite code (scheduler/chat-invites.ts: the answer to that
 * player's own request, or the one welcome code for a player who just joined)
 * or the answer to that player's own chat command (scheduler/chat-commands.ts).
 */
export function assertInviteChannel(
  channel: { url: string; customType: string; members: Array<{ userId: string }> },
  scannerUserId: string,
  recipientUserId: string,
): void {
  const url = channel.url ?? '';
  if (!url) throw new ChatSendRefused('no channel');
  if (/^triumph_(clan|realm)_channel_/i.test(url)) throw new ChatSendRefused('refusing to send outside a private chat');
  if (channel.customType !== 'whisper') throw new ChatSendRefused(`refusing to send in a "${channel.customType || 'unknown'}" channel`);
  if (!scannerUserId || !recipientUserId || scannerUserId === recipientUserId) throw new ChatSendRefused('no recipient');
  const ids = new Set((channel.members ?? []).map((m) => m.userId));
  if ((channel.members ?? []).length !== 2 || ids.size !== 2 || !ids.has(scannerUserId) || !ids.has(recipientUserId)) {
    throw new ChatSendRefused('refusing to send: the chat is not between the scanner and that one player');
  }
}

export function assertInviteText(text: string, channelMax?: number | null): void {
  if (!text.trim()) throw new ChatSendRefused('empty message');
  const limit = channelMax && channelMax > 0 ? Math.min(MAX_INVITE_REPLY_CHARS, channelMax) : MAX_INVITE_REPLY_CHARS;
  if (text.length > limit) throw new ChatSendRefused(`invite message too long (${text.length} chars; limit ${limit})`);
}

/**
 * Send an account-invite code into the private chat between the scanner
 * account and that player. Every guard runs first (the kill switch, the
 * channel, the text); nothing is sent when one fails. Same three-way outcome
 * as postToGroupChat — an `unknown` is never resent.
 */
export async function sendInviteMessage(
  args: {
    userId: string;
    token: string;
    channel: { url: string; customType: string; members: Array<{ userId: string }>; maxLength?: number | null };
    recipientUserId: string;
    text: string;
  },
  send: SocketSender = sendOverSocket,
): Promise<SendOutcome> {
  if (chatSendingDisabled()) return { status: 'refused', error: 'chat sending is disabled (CHAT_SEND_DISABLED)' };
  try {
    assertInviteChannel(args.channel, args.userId, args.recipientUserId);
    assertInviteText(args.text, args.channel.maxLength);
  } catch (err) {
    return { status: 'refused', error: (err as Error).message };
  }
  return noteOutcome(args.userId, args.text, await send({ userId: args.userId, token: args.token, channelUrl: args.channel.url, text: args.text }));
}

// ── The other private-chat exception: chat command replies ─────────────────

/**
 * A command reply (scheduler/chat-commands.ts) answers the player's own
 * message, so it may be as long as a digest post (a top-10 list) — never
 * longer: the size the clan already posts by hand.
 */
export const MAX_COMMAND_REPLY_CHARS = MAX_POST_CHARS;
export const MAX_COMMAND_REPLY_BYTES = MAX_POST_BYTES;

/**
 * The longest reply a channel takes, in characters: our ceiling, or the
 * channel's own `max_length_message` when it reports a smaller one.
 */
export function replyCharLimit(channelMax?: number | null): number {
  return channelMax && channelMax > 0 ? Math.min(MAX_COMMAND_REPLY_CHARS, channelMax) : MAX_COMMAND_REPLY_CHARS;
}

/** Whether `text` fits one reply in a channel whose own limit is `channelMax` (null = not known). */
export function fitsCommandReply(text: string, channelMax?: number | null): boolean {
  return text.length <= replyCharLimit(channelMax) && Buffer.byteLength(text, 'utf8') <= MAX_COMMAND_REPLY_BYTES;
}

export function assertCommandReplyText(text: string, channelMax?: number | null): void {
  if (!text.trim()) throw new ChatSendRefused('empty message');
  if (!fitsCommandReply(text, channelMax)) {
    throw new ChatSendRefused(`command reply too long (${text.length} chars, ${Buffer.byteLength(text, 'utf8')} bytes; limit ${replyCharLimit(channelMax)} chars)`);
  }
}

type CommandChannel = { url: string; customType: string; name?: string; members: Array<{ userId: string }>; maxLength?: number | null };

/**
 * Answer a chat command in the private chat the player wrote it in: the same
 * 1:1 check as an invite code (assertInviteChannel — a `whisper` holding
 * exactly the scanner account and that player), the kill switch, the size.
 * Nothing is sent when one fails. Same three-way outcome — an `unknown` is
 * never resent.
 */
export async function sendCommandReply(
  args: { userId: string; token: string; channel: CommandChannel; recipientUserId: string; text: string; at?: number },
  send: SocketSender = sendOverSocket,
): Promise<SendOutcome> {
  if (chatSendingDisabled()) return { status: 'refused', error: 'chat sending is disabled (CHAT_SEND_DISABLED)' };
  try {
    assertInviteChannel(args.channel, args.userId, args.recipientUserId);
    assertCommandReplyText(args.text, args.channel.maxLength);
  } catch (err) {
    return { status: 'refused', error: (err as Error).message };
  }
  return noteOutcome(args.userId, args.text, await send({ userId: args.userId, token: args.token, channelUrl: args.channel.url, text: args.text }), args.at);
}

/**
 * The one group chat a command may be answered in: the clan's chat digest
 * chat (the named group chat its admins picked — `allowedUrl`), when the clan
 * switched group commands on. Everything assertPostableChannel refuses (the
 * clan chat, the kingdom chat, private chats, unnamed chats) is refused, and
 * any other group chat too.
 */
export function assertCommandGroupChannel(channel: Pick<CommandChannel, 'url' | 'customType'> & { name: string }, allowedUrl: string | null): void {
  assertPostableChannel(channel);
  if (!allowedUrl || channel.url !== allowedUrl) throw new ChatSendRefused('refusing to post into a group chat other than the digest’s');
}

/** Answer a chat command in the clan's digest group chat, where it was asked. Same guards and outcome as above. */
export async function sendGroupCommandReply(
  args: { userId: string; token: string; channel: CommandChannel & { name: string }; allowedUrl: string | null; text: string; at?: number },
  send: SocketSender = sendOverSocket,
): Promise<SendOutcome> {
  if (chatSendingDisabled()) return { status: 'refused', error: 'chat sending is disabled (CHAT_SEND_DISABLED)' };
  try {
    assertCommandGroupChannel(args.channel, args.allowedUrl);
    assertCommandReplyText(args.text, args.channel.maxLength);
  } catch (err) {
    return { status: 'refused', error: (err as Error).message };
  }
  return noteOutcome(args.userId, args.text, await send({ userId: args.userId, token: args.token, channelUrl: args.channel.url, text: args.text }), args.at);
}

/**
 * How long a person would take to write `text` before it goes: a moment to
 * start, then 25–45 ms a character, between 2 and 12 seconds — never the same
 * twice. Before Nov 29 2026 the MESG left milliseconds after the login: a
 * 300-character welcome in a chat opened 0.3 s earlier, which no person does
 * (the scanner account was muted for 24 hours that night).
 */
export function typingPauseMs(text: string, rand: () => number = Math.random): number {
  const perChar = 25 + rand() * 20;
  return Math.max(2_000, Math.min(12_000, Math.round(1_500 + rand() * 2_000 + [...text].length * perChar)));
}

/**
 * After the echo the socket stays open this long (random in the range), as a
 * client stays connected — not hung up at once. Under the chat's usual 15 s
 * keep-alive interval: we send no PING (no captured client frame to copy),
 * so we don't stay long enough for one to be due.
 */
export const LINGER_MIN_MS = 5_000;
export const LINGER_MAX_MS = 14_000;

/**
 * After a connection fell before the MESG went out, the wait before the one
 * reconnect — a client's reconnect, not a hammering loop.
 */
export const RECONNECT_MIN_MS = 1_500;
export const RECONNECT_MAX_MS = 4_000;

const between = (min: number, max: number): number => min + Math.round(Math.random() * (max - min));

/** The chat socket for one account, as chat.ts's chatLogin opens it. */
function openChatSocket(userId: string, token: string): WebSocket {
  const appId = SENDBIRD_APP_ID;
  const params = new URLSearchParams({
    p: 'Unity', user_id: userId, pv: 'Unity', sv: SDK_VERSION, ai: appId, av: '', o: 'WebGLPlayer',
    include_extra_data: 'premium_feature_list,file_upload_size_limit,application_attributes,emoji_hash',
    'SB-User-Agent': `unity/c${SDK_VERSION}/owebglplayer`,
    'SB-SDK-User-Agent': `main_sdk_info=chat/unity/${SDK_VERSION}`,
    device_os_platform: 'webglplayer',
    'Request-Sent-Timestamp': String(Date.now()),
  });
  const protocol = new URLSearchParams({ x: JSON.stringify({ token }).replace(':"', ': "') }).toString().slice(2);
  return new WebSocket(`wss://ws-${appId.toLowerCase()}.sendbird.com/?${params}`, [protocol], { origin: 'https://totalbattle.com' });
}

/** What a socket sender is built from; every part has the real default (tests swap them). */
export interface SocketSenderParts {
  connect?: (userId: string, token: string) => WebSocket;
  /** The typing pause before the MESG (default typingPauseMs). */
  pauseMs?: (text: string) => number;
  /** The wait before the one reconnect (default RECONNECT_MIN_MS–RECONNECT_MAX_MS). */
  reconnectDelayMs?: () => number;
  /** How long the socket stays open after the echo (default LINGER_MIN_MS–LINGER_MAX_MS). */
  lingerMs?: () => number;
}

type Attempt = { outcome: SendOutcome; dropped: boolean };

/**
 * One connection, kept open for one `MESG`: LOGI → (typing pause) →
 * MESG{…req_id} → the echoed MESG (its msg_id) or EROR → the outcome at once,
 * the socket closed after a linger. `dropped`: the connection fell (closed or
 * errored) before the MESG went out, the service never having said no.
 */
function sendOnce(
  { userId, token, channelUrl, text }: Parameters<SocketSender>[0],
  parts: Required<SocketSenderParts>,
): Promise<Attempt> {
  const reqId = randomUUID().toUpperCase();
  const pauseMs = parts.pauseMs(text);
  const startedAt = Date.now();
  return new Promise<Attempt>((resolve) => {
    let sent = false;
    let settled = false;
    let typing: NodeJS.Timeout | null = null;
    let openedAt: number | null = null;
    let loginAt: number | null = null;
    // The kinds of frame that came (LOGI, MESG ×3 …) — never their text: the
    // socket also carries the account's other chats live.
    const frames = new Map<string, number>();
    const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
    // Where the connection was when it ended — what tells a drop's cause apart.
    const where = (): string => {
      const now = Date.now();
      const at = loginAt !== null ? `${secs(now - loginAt)} after the login`
        : openedAt !== null ? `no login answer, ${secs(now - openedAt)} after connecting`
          : `not connected, ${secs(now - startedAt)} in`;
      const seen = [...frames].map(([k, n]) => (n > 1 ? `${k}×${n}` : k)).join(' ');
      return `${at}; ${seen ? `frames ${seen}` : 'no frames'}`;
    };
    const ws = parts.connect(userId, token);
    const finish = (outcome: SendOutcome, dropped = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (typing) clearTimeout(typing);
      ws.removeAllListeners();
      ws.on('error', () => {});
      // Sent: stay connected a little while, as a client does; anything else closes now.
      const linger = outcome.status === 'sent' ? parts.lingerMs() : 0;
      if (linger) setTimeout(() => ws.close(), linger).unref();
      else ws.close();
      resolve({ outcome, dropped });
    };
    // Before the MESG went out nothing was posted (refused — a drop, when the
    // connection fell); after, silence means it may have been (unknown — never resend).
    const fell = (error: string) => finish(sent ? { status: 'unknown', error } : { status: 'refused', error }, !sent);
    const timer = setTimeout(
      () => finish(sent ? { status: 'unknown', error: 'chat socket timed out' } : { status: 'refused', error: `chat socket timed out (${where()})` }),
      TIMEOUT_MS + pauseMs,
    );
    const sendMesg = () => {
      typing = null;
      if (settled) return;
      // Closing already (its close event not out yet): ws would write nothing — a drop, not an unknown.
      if (ws.readyState !== WebSocket.OPEN) return fell(`chat socket closing before the message (${where()})`);
      const mesg = {
        channel_url: channelUrl, message: text, data: '', custom_type: 'user', mention_type: 'users',
        mentioned_user_ids: [], req_id: reqId, request_id: reqId,
      };
      // From the moment the frame is handed to the socket, the message may
      // be out: every later failure is `unknown`, never a resend.
      try {
        sent = true;
        ws.send(`MESG${JSON.stringify(mesg)}\n`, (err) => {
          if (err) finish({ status: 'unknown', error: `chat socket send: ${err.message}` });
        });
      } catch (err) {
        sent = false;
        finish({ status: 'refused', error: `chat socket send: ${(err as Error).message}` });
      }
    };
    ws.on('open', () => { openedAt = Date.now(); });
    ws.on('message', (raw) => {
      const frame = raw.toString();
      const cmd = frame.slice(0, 4);
      const kind = /^[A-Z]{4}$/.test(cmd) ? cmd : 'other';
      frames.set(kind, (frames.get(kind) ?? 0) + 1);
      let body: Record<string, unknown> = {};
      try { body = JSON.parse(frame.slice(4)) as Record<string, unknown>; } catch { /* not JSON */ }
      if (cmd === 'LOGI') {
        if (!body.key) return finish({ status: 'refused', error: `chat login refused: ${String(body.message ?? 'no session key')}` });
        loginAt ??= Date.now();
        // Written, not pasted: the message goes after a person's typing time.
        if (!sent && !typing) typing = setTimeout(sendMesg, pauseMs);
        return;
      }
      const echoed = body.req_id === reqId || body.request_id === reqId;
      if (cmd === 'EROR' && (echoed || !body.req_id)) {
        // The whole error frame rides along (code and anything else it says,
        // e.g. how long a mute lasts) — an error object, nothing secret in it.
        return finish({ status: 'refused', error: `chat refused the message: ${String(body.message ?? body.code ?? 'error')}`, detail: frame.slice(4, 400) });
      }
      if (cmd === 'MESG' && echoed) {
        const id = Number(body.msg_id ?? body.message_id);
        return finish(Number.isFinite(id) && id > 0 ? { status: 'sent', messageId: id } : { status: 'unknown', error: 'echo without a message id' });
      }
    });
    ws.on('error', (err) => fell(`chat socket: ${err.message} (${where()})`));
    ws.on('close', (code, reason) => {
      const why = reason.toString().replace(/\s+/g, ' ').trim().slice(0, 120);
      fell(`chat socket closed (code ${code}${why ? ` "${why}"` : ''}; ${where()})`);
    });
    ws.on('unexpected-response', (_req, res) => finish({ status: 'refused', error: `chat socket refused: HTTP ${res.statusCode}` }));
  });
}

/**
 * The chat transport: one connection for one `MESG` (sendOnce). When that
 * connection falls before the MESG went out — nothing was sent, the service
 * never said no — it reconnects ONCE, after a client-like wait, and sends
 * again (a fresh request id, a fresh typing pause). A MESG that went out is
 * never sent again, and a refusal (EROR, a refused login, an HTTP answer)
 * is never retried here. Before Dec 12 2026 a drop was final: about one
 * level-up post in fourteen failed "chat socket closed", 3.3 s in, lit
 * System's Needs attention, and its level-ups waited for the next scan.
 */
export function createSocketSender(given: SocketSenderParts = {}): SocketSender {
  const parts: Required<SocketSenderParts> = {
    connect: given.connect ?? openChatSocket,
    pauseMs: given.pauseMs ?? ((text) => typingPauseMs(text)),
    reconnectDelayMs: given.reconnectDelayMs ?? (() => between(RECONNECT_MIN_MS, RECONNECT_MAX_MS)),
    lingerMs: given.lingerMs ?? (() => between(LINGER_MIN_MS, LINGER_MAX_MS)),
  };
  return async (args) => {
    const first = await sendOnce(args, parts);
    if (!first.dropped || first.outcome.status !== 'refused') return first.outcome;
    const dropError = first.outcome.error;
    await new Promise((r) => setTimeout(r, parts.reconnectDelayMs()));
    const second = await sendOnce(args, parts);
    if (second.outcome.status === 'sent') {
      log.info(`${dropError} — reconnected and sent (message ${second.outcome.messageId})`);
      return second.outcome;
    }
    if (second.outcome.status === 'unknown') return { ...second.outcome, error: `${second.outcome.error} (on a reconnect after: ${dropError})` };
    return {
      ...second.outcome,
      error: second.dropped ? `${second.outcome.error}, and before that ${dropError}` : `${second.outcome.error} (on a reconnect after: ${dropError})`,
      ...(second.dropped ? { dropped: true } : {}),
    };
  };
}

/** The real chat socket (every send: digest, level-ups, invite codes, command replies, welcomes). */
export const sendOverSocket: SocketSender = createSocketSender();

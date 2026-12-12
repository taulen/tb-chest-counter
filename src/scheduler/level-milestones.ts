/**
 * Level-ups in chat (docs/level-milestones.md): when a member reaches a new
 * Guardsmen / Monsters / Specialists / Engineers tier (G5 → G6), a new crypt
 * level (C25 → C30) or takes the Dragon past an evolution's cap (D100 → D101),
 * the clan's scanner account says so in ONE group chat the admins picked —
 * everything new since the last message in one message. Opt-in per clan
 * (Clans → In-game → Level-ups in chat).
 *
 * Where the levels come from: a member's tiers are their research
 * (member-tiers.ts); the Dragon is city field 26 in the daily city snapshot.
 * Cities are read once a game day plus, every scan, whoever's might or hero
 * level moved — so a finished research shows at the next scan.
 *
 * The rules, as for every message the scanner posts (clans mute spammers):
 *   - each member's milestone is posted ONCE, ever (level_milestones is
 *     unique per member, kind and level);
 *   - at most one message every 3 hours (MIN_POST_GAP_MS); whatever comes up
 *     meanwhile waits for the next one; one message, never split — what
 *     doesn't fit waits too;
 *   - only level-ups seen after the switch went on, and none older than
 *     MAX_AGE_MS: a long outage drops them rather than congratulating late;
 *   - a message is reserved before sending; a send with no answer is never
 *     resent, a verified failure is retried once (a connection that fell
 *     before the message went out is reconnected on the spot by the transport
 *     — and if it falls again, that is a log record, not an alert);
 *   - only the picked named group chat (assertPostableChannel), never while
 *     the game has the account muted, nothing while CHAT_SEND_DISABLED is set.
 */
import type { GameClient } from '../game-protocol/client.js';
import { myMuteInfo } from '../game-protocol/chat.js';
import {
  MAX_POST_BYTES,
  MAX_POST_CHARS,
  assertPostableChannel,
  chatSendingDisabled,
  postToGroupChat,
  type SocketSender,
} from '../game-protocol/chat-send.js';
import { getDb } from '../data/database.js';
import { getMemberTiers } from '../data/member-tiers.js';
import { getPostableChannels, type DigestLanguage } from '../data/repositories/chat-digest-repo.js';
import { chatPausedUntil } from '../data/repositories/chat-send-state-repo.js';
import {
  MAX_MILESTONE_ATTEMPTS,
  expireMilestones,
  finishMilestonePost,
  getLevelMilestoneSettings,
  lastMilestonePostAt,
  pendingMilestones,
  pinLevelMilestoneChannel,
  recentMilestones,
  recordMilestones,
  reserveMilestonePost,
  type MilestoneKind,
  type MilestonePostStatus,
} from '../data/repositories/level-milestone-repo.js';
import { cachedGameNames } from '../game-protocol/static-data.js';
import { invalidate } from '../utils/ttl-cache.js';
import { resolveEntries } from '../utils/log-buffer.js';
import { childLogger } from '../utils/logger.js';
import { chatSessionFor } from './chat-capture.js';
import { resolveTargetChannel } from './chat-digest.js';
import { mutedBeforeSend, noteSendOutcome } from './chat-invites.js';

const log = childLogger('level-milestones');

const HOUR = 3_600_000;
/**
 * At most one level-up message every three hours per clan; what comes up
 * meanwhile goes in the next. (An hour until Nov 29 2026: the scanner account
 * was muted for 24 hours the night before, so every message it sends was made
 * rarer — user's call: "every 2-3 hours MAX".)
 */
export const MIN_POST_GAP_MS = 3 * HOUR;
/** A level-up not posted within a day of being seen is dropped, never posted late. */
export const MAX_AGE_MS = 24 * HOUR;
/** How far back Clans → Level-ups in chat lists them. */
export const LIST_DAYS = 7;

/** The letters the clan writes its levels with ("G8/M8/S7/E8/C35/D284"), in that order. */
export const KIND_LETTER: Record<MilestoneKind, string> = {
  guardsmen: 'G', monsters: 'M', specialists: 'S', engineers: 'E', crypts: 'C', dragon: 'D',
};
const KIND_ORDER: MilestoneKind[] = ['guardsmen', 'monsters', 'specialists', 'engineers', 'crypts', 'dragon'];
const TIER_KINDS = ['guardsmen', 'monsters', 'specialists', 'engineers', 'crypts'] as const;

/** The Dragon's evolution caps when the game's table isn't on disk (static-data.ts: 20 / 50 / 100 / … / 300). */
const DEFAULT_DRAGON_CAPS = [20, 50, 100, 150, 200, 250];

/**
 * The levels the Dragon can't pass without evolving — the milestone is the
 * first level past one (100 → 101). The last stage's cap is the top: nothing
 * comes after it.
 */
export function dragonCaps(): number[] {
  const stages = cachedGameNames()?.dragon?.stages;
  const caps = stages ? [...new Set(Object.values(stages).map((s) => s.levelCap).filter((c) => Number.isFinite(c) && c > 0))].sort((a, b) => a - b) : [];
  return caps.length > 1 ? caps.slice(0, -1) : DEFAULT_DRAGON_CAPS;
}

export interface FoundMilestone {
  playerId: number;
  kind: MilestoneKind;
  /** The level before (null: the family had none). For the Dragon, the cap it passed. */
  from: number | null;
  to: number;
  /** The read that saw it (ISO). */
  at: string;
}

/**
 * The Dragon passing an evolution cap between two daily snapshots of one
 * player (rows in game-day order). Each cap passed is one milestone, dated by
 * the read that saw the new level.
 */
export function dragonMilestones(
  rows: ReadonlyArray<{ playerId: number; at: string; level: number | null }>,
  caps: number[],
): FoundMilestone[] {
  const out: FoundMilestone[] = [];
  for (let i = 1; i < rows.length; i++) {
    const prev = rows[i - 1];
    const cur = rows[i];
    if (prev.playerId !== cur.playerId || prev.level === null || cur.level === null || cur.level <= prev.level) continue;
    for (const cap of caps) {
      if (prev.level <= cap && cap < cur.level) out.push({ playerId: cur.playerId, kind: 'dragon', from: cap, to: cap + 1, at: cur.at });
    }
  }
  return out;
}

const levelOf = (hero: string | null): number | null => {
  if (!hero) return null;
  try {
    const v = (JSON.parse(hero) as { level?: unknown } | null)?.level;
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
};

/**
 * Every milestone the clan's current members reached since `sinceIso`, from
 * what the scans stored. A level held at a member's first read is never one:
 * it was reached before we looked. `fresh` skips the tiers' minute cache
 * (right after a scan read new research).
 */
export function findMilestones(clanId: number, sinceIso: string, opts: { fresh?: boolean } = {}): FoundMilestone[] {
  const db = getDb();
  const roster = db.prepare(
    'SELECT id, game_player_id AS playerId FROM members WHERE clan_id = ? AND is_active = 1 AND game_player_id IS NOT NULL',
  ).all(clanId) as Array<{ id: number; playerId: number }>;
  const playerOf = new Map(roster.map((r) => [r.id, r.playerId]));
  const out: FoundMilestone[] = [];

  if (opts.fresh) invalidate(`member-tiers:${clanId}`);
  for (const [memberId, t] of getMemberTiers(clanId)) {
    const playerId = playerOf.get(memberId);
    if (playerId === undefined) continue;
    for (const kind of TIER_KINDS) {
      for (const c of t.changes[kind]) {
        if (c.at >= sinceIso && (c.from === null || c.to > c.from)) out.push({ playerId, kind, from: c.from, to: c.to, at: c.at });
      }
    }
  }

  // The Dragon: one snapshot per game day (the day's latest read). A few days
  // before the window, so its first day has a day to compare with.
  const fromDay = new Date(Date.parse(sinceIso) - 4 * 24 * HOUR).toISOString().slice(0, 10);
  const snaps = db.prepare(
    `SELECT player_id AS playerId, captured_at AS at, hero FROM game_city_snapshots
      WHERE clan_id = ? AND game_date >= ?
        AND player_id IN (SELECT game_player_id FROM members WHERE clan_id = ? AND is_active = 1 AND game_player_id IS NOT NULL)
      ORDER BY player_id, game_date`,
  ).all(clanId, fromDay, clanId) as Array<{ playerId: number; at: string; hero: string | null }>;
  const dragon = dragonMilestones(snaps.map((s) => ({ playerId: s.playerId, at: s.at, level: levelOf(s.hero) })), dragonCaps());
  for (const m of dragon) if (m.at >= sinceIso) out.push(m);
  return out;
}

/** The post's header, per language (the clan digest's languages). */
const HEADER: Record<DigestLanguage, string> = {
  en: 'Congratulations on new levels!',
  es: '¡Enhorabuena por los nuevos niveles!',
  fr: 'Félicitations pour les nouveaux niveaux !',
  ru: 'Поздравляем с новыми уровнями!',
  de: 'Glückwunsch zu den neuen Stufen!',
};

/** "G5 → G6", "D100 → D101", "M1" (a family's first tier). */
export function milestoneStep(m: { kind: MilestoneKind; from: number | null; to: number }): string {
  const l = KIND_LETTER[m.kind];
  return m.from === null ? `${l}${m.to}` : `${l}${m.from} → ${l}${m.to}`;
}

const cleanName = (s: string): string => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() || '?';
const fits = (text: string): boolean => text.length <= MAX_POST_CHARS && Buffer.byteLength(text, 'utf8') <= MAX_POST_BYTES;

export interface PostEntry {
  id: number;
  playerId: number;
  name: string;
  kind: MilestoneKind;
  from: number | null;
  to: number;
  at: string;
}

/**
 * The message: a header, then one line per member, their level-ups in the
 * clan's G/M/S/E/C/D order:
 *
 *   Congratulations on new levels!
 *   taulen: G5 → G6, C25 → C30
 *   jass: D100 → D101
 *
 * Members in the order their first level-up was seen. One message, never
 * split: members that don't fit are left out (`ids` holds only what is in
 * the text) and wait for the next message.
 */
export function formatMilestonePost(entries: PostEntry[], language: DigestLanguage = 'en'): { text: string; ids: number[]; members: number } {
  const byPlayer = new Map<number, PostEntry[]>();
  for (const e of [...entries].sort((a, b) => a.at.localeCompare(b.at) || a.id - b.id)) {
    const list = byPlayer.get(e.playerId);
    if (list) list.push(e);
    else byPlayer.set(e.playerId, [e]);
  }
  const lines = [HEADER[language] ?? HEADER.en];
  const ids: number[] = [];
  let members = 0;
  for (const list of byPlayer.values()) {
    const steps = [...list].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.to - b.to);
    const line = `${cleanName(list[0].name)}: ${steps.map(milestoneStep).join(', ')}`;
    if (!fits([...lines, line].join('\n'))) continue;
    lines.push(line);
    ids.push(...steps.map((s) => s.id));
    members++;
  }
  return { text: members ? lines.join('\n') : '', ids, members };
}

/** Member names by game player id: the roster's spelling (a hand rename included), a departed member's last. */
function memberNames(clanId: number): Map<number, { memberId: number; name: string; active: boolean }> {
  const rows = getDb().prepare(
    `SELECT id, game_player_id AS playerId, name, is_active AS active FROM members
      WHERE clan_id = ? AND game_player_id IS NOT NULL ORDER BY is_active, last_seen`,
  ).all(clanId) as Array<{ id: number; playerId: number; name: string; active: number }>;
  // Later rows win: the active member, else the most recently seen.
  return new Map(rows.map((r) => [r.playerId, { memberId: r.id, name: r.name, active: r.active === 1 }]));
}

export const milestonesWarningKey = (clanId: number): string => `level-milestones:clan:${clanId}`;

const warned = new Set<string>();
function warnOncePerDay(clanId: number, nowMs: number, message: string): void {
  const k = `${clanId}:${new Date(nowMs).toISOString().slice(0, 10)}:${message}`;
  if (warned.has(k)) return;
  warned.add(k);
  log.warn({ resolveKey: milestonesWarningKey(clanId) }, `Clan #${clanId} level-ups in chat: ${message}`);
}

export interface LevelMilestoneRunOptions {
  client: Pick<GameClient, 'suid' | 'nickname' | 'chatToken'>;
  now?: number;
  /** The chat transport; the real socket unless a test swaps it. */
  send?: SocketSender;
}

/**
 * After a scan (its city pass done): record the level-ups it saw, then post
 * what is waiting when every rule allows. Returns a short note for the scan
 * log ('' = nothing to say). Never throws.
 */
export async function runLevelMilestones(clanId: number, opts: LevelMilestoneRunOptions): Promise<string> {
  try {
    return await runInner(clanId, opts);
  } catch (err) {
    log.warn({ noAlert: true }, `Clan #${clanId} level-ups in chat failed (the scan is unaffected): ${String(err)}`);
    return 'level-ups in chat failed';
  }
}

async function runInner(clanId: number, opts: LevelMilestoneRunOptions): Promise<string> {
  const now = opts.now ?? Date.now();
  const nowIso = new Date(now).toISOString();
  const settings = getLevelMilestoneSettings(clanId);
  if (!settings.enabled || !settings.enabledAt) return '';

  // Only what was seen since the switch went on, and not older than a day.
  const oldest = new Date(now - MAX_AGE_MS).toISOString();
  const since = settings.enabledAt > oldest ? settings.enabledAt : oldest;
  const added = recordMilestones(clanId, findMilestones(clanId, since, { fresh: true }), nowIso);
  expireMilestones(clanId, oldest);
  const names = memberNames(clanId);
  // A member who left before the post is not congratulated (theirs expire).
  const waiting = pendingMilestones(clanId).filter((m) => names.get(m.playerId)?.active);
  const seen = added ? `${added} new level-up${added === 1 ? '' : 's'}` : '';
  if (!waiting.length) return seen ? `level-ups in chat: ${seen}` : '';
  const note = (why: string): string => `level-ups in chat: ${seen ? `${seen}, ` : ''}${waiting.length} waiting — ${why}`;

  if (chatSendingDisabled()) return note('sending is disabled (CHAT_SEND_DISABLED)');
  const pausedUntil = chatPausedUntil(clanId, now);
  if (pausedUntil !== null) return note(`the game muted the scanner account's chat until ${new Date(pausedUntil).toISOString()}`);
  const last = lastMilestonePostAt(clanId);
  if (last !== null && now - last < MIN_POST_GAP_MS) return note(`the next message may go at ${new Date(last + MIN_POST_GAP_MS).toISOString()}`);

  const target = resolveTargetChannel(settings, getPostableChannels(clanId));
  if (!target) {
    const who = opts.client.nickname || 'the scanner account';
    warnOncePerDay(clanId, now, settings.channelName || settings.channelUrl
      ? `${who} is not a member of the group chat "${settings.channelName || settings.channelUrl}" — add the account to it, or pick another chat`
      : 'no group chat is picked');
    return note('the account is not in the chosen chat');
  }
  try {
    assertPostableChannel(target);
  } catch (err) {
    warnOncePerDay(clanId, now, `refused: ${(err as Error).message}`);
    return note(`refused: ${(err as Error).message}`);
  }
  if (!settings.channelUrl) pinLevelMilestoneChannel(clanId, target.url, target.name, nowIso);

  const { text, ids, members } = formatMilestonePost(
    waiting.map((m) => ({ ...m, name: names.get(m.playerId)?.name ?? '?', at: m.seenAt })),
    settings.language,
  );
  if (!ids.length) return note('nothing fits in one message');
  // Muted (the game's text box would be disabled): nothing goes; they wait for the next message.
  const muteSession = chatSessionFor(clanId);
  const readMute = muteSession ? () => myMuteInfo(muteSession, target.url) : undefined;
  if (await mutedBeforeSend(clanId, readMute, now)) return note("the game has the scanner account's chat muted");
  const reserved = reserveMilestonePost({ clanId, channelUrl: target.url, channelName: target.name, text, milestoneIds: ids, minGapMs: MIN_POST_GAP_MS }, now);
  if ('blocked' in reserved) return note(reserved.blocked);

  let token: string;
  try {
    token = await opts.client.chatToken();
  } catch (err) {
    // Nothing went out: a verified failure (they wait for the next message).
    finishMilestonePost(reserved.id, { status: 'failed', error: `no chat token: ${String(err)}` });
    return note('no chat token');
  }
  const outcome = await postToGroupChat({ userId: opts.client.suid, token, channel: target, text }, opts.send);
  await noteSendOutcome(clanId, outcome, now, readMute);
  if (outcome.status === 'sent') {
    finishMilestonePost(reserved.id, outcome);
    resolveEntries(milestonesWarningKey(clanId));
    log.info(`Clan #${clanId} level-ups posted to "${target.name}" (${ids.length} for ${members} member${members === 1 ? '' : 's'}, message ${outcome.messageId})`);
    return `level-ups in chat: posted ${ids.length} to "${target.name}"`;
  }
  if (outcome.status === 'refused') {
    const givenUp = finishMilestonePost(reserved.id, { status: 'failed', error: outcome.error });
    if (givenUp) {
      // Their last try: these are lost — always worth a look.
      warnOncePerDay(clanId, now, `${givenUp} level-up${givenUp === 1 ? '' : 's'} given up after ${MAX_MILESTONE_ATTEMPTS} tries: ${outcome.error}`);
    } else if (outcome.dropped) {
      // The connection fell twice before the message went out (the transport
      // already reconnected once): nothing was sent and the next scan tries
      // again — a record, not a call to action (Dec 12 2026).
      log.warn({ noAlert: true }, `Clan #${clanId} level-ups in chat: not posted this time, the next scan tries again: ${outcome.error}`);
    } else {
      warnOncePerDay(clanId, now, `not posted: ${outcome.error}`);
    }
    return `level-ups in chat refused: ${outcome.error}`;
  }
  finishMilestonePost(reserved.id, { status: 'unknown', error: outcome.error });
  warnOncePerDay(clanId, now, `may or may not have been posted (${outcome.error}) — it will not be resent`);
  return `level-ups in chat outcome unknown: ${outcome.error}`;
}

/** One row of Clans → Level-ups in chat: what was reached, and what came of it. */
export interface MilestoneListItem {
  at: string;
  playerId: number;
  memberId: number | null;
  player: string | null;
  kind: MilestoneKind;
  step: string;
  /** posted / sending / unknown (in a message), waiting, expired (too old), off (seen while the switch was off). */
  status: 'posted' | 'sending' | 'unknown' | 'waiting' | 'expired' | 'off';
}

function listStatus(status: string, postStatus: MilestonePostStatus | null): MilestoneListItem['status'] {
  if (status === 'pending') return 'waiting';
  if (status === 'expired') return 'expired';
  if (postStatus === 'sent') return 'posted';
  if (postStatus === 'unknown') return 'unknown';
  return 'sending';
}

/**
 * The settings page's view (never sends): the last LIST_DAYS days' level-ups
 * — recorded ones with their outcome, and those seen while the switch was off
 * — and what a message with them would say.
 */
export function previewLevelMilestones(clanId: number, now = Date.now()): {
  items: MilestoneListItem[]; text: string; shown: number; total: number; chars: number; maxChars: number;
} {
  const since = new Date(now - LIST_DAYS * 24 * HOUR).toISOString();
  const settings = getLevelMilestoneSettings(clanId);
  const names = memberNames(clanId);
  const key = (m: { playerId: number; kind: string; to: number }) => `${m.playerId}:${m.kind}:${m.to}`;
  const items = new Map<string, MilestoneListItem & { from: number | null; to: number }>();
  for (const r of recentMilestones(clanId, since)) {
    const who = names.get(r.playerId);
    items.set(key(r), {
      at: r.seenAt, playerId: r.playerId, memberId: who?.memberId ?? null, player: who?.name ?? null, kind: r.kind,
      step: milestoneStep(r), status: listStatus(r.status, r.postStatus), from: r.from, to: r.to,
    });
  }
  for (const m of findMilestones(clanId, since)) {
    if (items.has(key(m))) continue;
    const who = names.get(m.playerId);
    // Seen while on but not recorded yet: the next scan records it.
    const off = !settings.enabled || !settings.enabledAt || m.at < settings.enabledAt;
    items.set(key(m), {
      at: m.at, playerId: m.playerId, memberId: who?.memberId ?? null, player: who?.name ?? null, kind: m.kind,
      step: milestoneStep(m), status: off ? 'off' : 'waiting', from: m.from, to: m.to,
    });
  }
  const list = [...items.values()].sort((a, b) => b.at.localeCompare(a.at));
  const { text, ids } = formatMilestonePost(
    list.map((m, i) => ({ id: i, playerId: m.playerId, name: m.player ?? '?', kind: m.kind, from: m.from, to: m.to, at: m.at })),
    settings.language,
  );
  return {
    items: list.map(({ from: _f, to: _t, ...rest }) => rest),
    text,
    shown: ids.length,
    total: list.length,
    chars: text.length,
    maxChars: MAX_POST_CHARS,
  };
}

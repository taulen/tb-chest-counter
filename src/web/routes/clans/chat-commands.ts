import type { Router } from 'express';
import { getDb } from '../../../data/database.js';
import { getClanById } from '../../../data/repositories/clan-repo.js';
import {
  MAX_JOIN_CHATS,
  MAX_JOIN_CHAT_CHARS,
  cleanJoinChats,
  commandRepliesByCommandSince,
  commandRepliesSentSince,
  getChatCommandSettings,
  recentCommandRequests,
  setChatCommandJoinChats,
  setChatCommandsDisabled,
  setChatCommandsEnabled,
  setChatCommandsGroupEnabled,
} from '../../../data/repositories/chat-command-repo.js';
import { getChatDigestSettings } from '../../../data/repositories/chat-digest-repo.js';
import { memberIdsByPlayer, playerKey } from '../../../data/repositories/account-invite-repo.js';
import { chatPausedUntil, getChatSendState } from '../../../data/repositories/chat-send-state-repo.js';
import { isValidLanguage, logAction } from '../../../data/repositories/user-repo.js';
import { chatSendingDisabled } from '../../../game-protocol/chat-send.js';
import {
  buildCommandReplyVersions,
  CLAN_MAX_PER_HOUR,
  COMMAND_REPLIES_PER_RUN,
  GROUP_MAX_PER_HOUR,
  INACTIVE_DAYS,
  LEADER_COMMANDS,
  MEMBER_COMMANDS,
  PLAYER_MAX_PER_HOUR,
  REPEAT_WINDOW_MS,
  SHARED_COMMANDS,
  SWITCHABLE_COMMANDS,
  type ChatCommand,
} from '../../../scheduler/chat-commands.js';
import { VARIETY_WINDOW_MS } from '../../../scheduler/chat-variety.js';
import { requireClanAdmin } from '../../middleware/auth.js';
import { createClanSubRouter } from './_shared.js';

/**
 * Chat commands (docs/chat-commands.md): members message the clan's scanner
 * account one word ("me", "top", …) and get their numbers back in that 1:1
 * chat. Off by default; switched by the clan's admins or the superadmin
 * (requireClanAdmin — every reply is a message from the clan's account).
 */
export function createChatCommandsRouter(): Router {
  const router = createClanSubRouter();

  router.get('/:clanId/chat-commands', requireClanAdmin, (req, res) => {
    const id = req.parsedClanId!;
    if (!getClanById(id)) {
      res.status(404).json({ error: 'Clan not found' });
      return;
    }
    const names = new Map((getDb().prepare('SELECT player_id, name FROM game_players WHERE clan_id = ?').all(id) as Array<{ player_id: number; name: string }>)
      .map((r) => [r.player_id, r.name]));
    const scanner = getDb().prepare(
      `SELECT (SELECT gp.name FROM game_players gp WHERE gp.player_id = a.player_id
                ORDER BY gp.clan_id = a.clan_id DESC, gp.last_seen DESC LIMIT 1) AS name
         FROM clan_scan_accounts a WHERE a.clan_id = ?`,
    ).get(id) as { name: string | null } | undefined;
    const memberIds = memberIdsByPlayer(id);
    const until = chatPausedUntil(id);
    const digest = getChatDigestSettings(id);
    res.json({
      settings: getChatCommandSettings(id),
      // The group chat commands can also be answered in: the digest's.
      groupChat: digest.channelUrl ? { name: digest.channelName || null } : null,
      sendingDisabled: chatSendingDisabled(),
      chatPause: until === null ? null : { until, mutedAt: getChatSendState(id).mutedAt },
      scannerPlayer: scanner?.name ?? null,
      commands: MEMBER_COMMANDS,
      leaderCommands: LEADER_COMMANDS,
      // Asked again by anyone in the group chat within the repeat window: nothing (the answer is above).
      sharedCommands: SHARED_COMMANDS,
      limits: {
        inactiveDays: INACTIVE_DAYS,
        perRun: COMMAND_REPLIES_PER_RUN,
        clanPerHour: CLAN_MAX_PER_HOUR,
        groupPerHour: GROUP_MAX_PER_HOUR,
        playerPerHour: PLAYER_MAX_PER_HOUR,
        repeatMinutes: Math.round(REPEAT_WINDOW_MS / 60_000),
        joinChats: MAX_JOIN_CHATS,
        joinChatChars: MAX_JOIN_CHAT_CHARS,
      },
      sentLastDay: commandRepliesSentSince(id, Date.now() - 24 * 3600_000),
      // Replies per command in the last 7 days.
      sentByCommand: commandRepliesByCommandSince(id, Date.now() - 7 * 24 * 3600_000),
      varietyHours: Math.round(VARIETY_WINDOW_MS / 3600_000),
      recent: recentCommandRequests(id, 25).map((r) => ({
        requestedAt: r.requestedAt,
        player: r.playerId !== null ? names.get(r.playerId) ?? null : null,
        memberId: r.playerId === null ? null : memberIds.get(playerKey(id, r.playerId)) ?? null,
        command: r.command,
        status: r.status,
        reason: r.reason,
      })),
    });
  });

  router.put('/:clanId/chat-commands', requireClanAdmin, (req, res) => {
    const id = req.parsedClanId!;
    if (!getClanById(id)) {
      res.status(404).json({ error: 'Clan not found' });
      return;
    }
    const { enabled, groupEnabled, disabledCommands, joinChats } = req.body ?? {};
    if (enabled === undefined && groupEnabled === undefined && disabledCommands === undefined && joinChats === undefined) {
      res.status(400).json({ error: 'Nothing to change' });
      return;
    }
    if ((enabled !== undefined && typeof enabled !== 'boolean') || (groupEnabled !== undefined && typeof groupEnabled !== 'boolean')) {
      res.status(400).json({ error: 'enabled and groupEnabled must be true or false' });
      return;
    }
    // The commands that are off: any of the clan's commands but `help` (welcomes
    // point members there) and `chats` (on while the clan lists a chat).
    const switchable = new Set<string>(SWITCHABLE_COMMANDS);
    if (disabledCommands !== undefined
      && (!Array.isArray(disabledCommands) || disabledCommands.some((c: unknown) => typeof c !== 'string' || !switchable.has(c)))) {
      res.status(400).json({ error: `disabledCommands must list commands among: ${[...switchable].join(', ')}` });
      return;
    }
    // The chats `chats` lists: one a line, no links, MAX_JOIN_CHATS at most.
    const chats = joinChats === undefined ? null : cleanJoinChats(joinChats);
    if (chats && 'error' in chats) {
      res.status(400).json({ error: chats.error });
      return;
    }
    let settings = getChatCommandSettings(id);
    if (chats) settings = setChatCommandJoinChats(id, chats.chats);
    if (enabled !== undefined) settings = setChatCommandsEnabled(id, enabled);
    if (groupEnabled !== undefined) settings = setChatCommandsGroupEnabled(id, groupEnabled);
    if (disabledCommands !== undefined) settings = setChatCommandsDisabled(id, disabledCommands as string[]);
    logAction(req.user!.id, 'clan.chat_commands.update', {
      clanId: id, enabled: settings.enabled, groupEnabled: settings.groupEnabled, disabledCommands: settings.disabledCommands,
      ...(chats ? { joinChats: settings.joinChats } : {}),
    });
    res.json({ ok: true, settings });
  });

  /**
   * One version of a reply as a member would get it (Clans → Chat commands →
   * Preview): the viewer's own player in the clan when they have one on the
   * roster, else the clan's Leader. `seed` picks the version ("Another
   * version"); leaders' commands answer as a leader, the rest as a member.
   * Nothing is sent.
   */
  router.get('/:clanId/chat-commands/preview', requireClanAdmin, async (req, res) => {
    const id = req.parsedClanId!;
    if (!getClanById(id)) {
      res.status(404).json({ error: 'Clan not found' });
      return;
    }
    const command = String(req.query.command ?? '');
    const all: readonly string[] = [...MEMBER_COMMANDS, 'help', ...LEADER_COMMANDS];
    if (!all.includes(command)) {
      res.status(400).json({ error: 'Unknown command' });
      return;
    }
    const lang = isValidLanguage(req.query.lang) ? req.query.lang : 'en';
    const seed = Number.parseInt(String(req.query.seed ?? '0'), 10) || 0;
    const db = getDb();
    const onRoster = 'SELECT gp.player_id AS playerId, gp.name AS name FROM game_players gp WHERE gp.clan_id = ? AND gp.in_clan = 1';
    const scanners = 'NOT EXISTS (SELECT 1 FROM clan_scan_accounts sa WHERE sa.player_id = gp.player_id)';
    const who = (db.prepare(
      `${onRoster} AND gp.player_id IN (SELECT l.player_id FROM user_game_links l WHERE l.user_id = ? AND l.clan_id = gp.clan_id) LIMIT 1`,
    ).get(id, req.user!.id) ?? db.prepare(`${onRoster} AND ${scanners} ORDER BY gp.role IS NULL, gp.role, gp.name LIMIT 1`).get(id)) as
      { playerId: number; name: string } | undefined;
    if (!who) {
      res.status(409).json({ error: 'No player on the roster yet' });
      return;
    }
    try {
      const [text] = await buildCommandReplyVersions(id, who.playerId, command as ChatCommand, lang, Date.now(), {
        rand: mulberry32(seed), asLeader: (LEADER_COMMANDS as readonly string[]).includes(command), ignoreOff: true,
      }, 1);
      res.json({ command, player: who.name, text, chars: [...text].length });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  return router;
}

/** A small seeded random (0 ≤ x < 1), so a preview's seed always shows the same version. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

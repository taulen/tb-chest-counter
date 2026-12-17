"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createChatCommandsRouter = createChatCommandsRouter;
const database_js_1 = require("../../../data/database.js");
const clan_repo_js_1 = require("../../../data/repositories/clan-repo.js");
const chat_command_repo_js_1 = require("../../../data/repositories/chat-command-repo.js");
const chat_digest_repo_js_1 = require("../../../data/repositories/chat-digest-repo.js");
const account_invite_repo_js_1 = require("../../../data/repositories/account-invite-repo.js");
const chat_send_state_repo_js_1 = require("../../../data/repositories/chat-send-state-repo.js");
const user_repo_js_1 = require("../../../data/repositories/user-repo.js");
const chat_send_js_1 = require("../../../game-protocol/chat-send.js");
const chat_commands_js_1 = require("../../../scheduler/chat-commands.js");
const chat_variety_js_1 = require("../../../scheduler/chat-variety.js");
const auth_js_1 = require("../../middleware/auth.js");
const _shared_js_1 = require("./_shared.js");
/**
 * Chat commands (docs/chat-commands.md): members message the clan's scanner
 * account one word ("me", "top", …) and get their numbers back in that 1:1
 * chat. Off by default; switched by the clan's admins or the superadmin
 * (requireClanAdmin — every reply is a message from the clan's account).
 */
function createChatCommandsRouter() {
    const router = (0, _shared_js_1.createClanSubRouter)();
    router.get('/:clanId/chat-commands', auth_js_1.requireClanAdmin, (req, res) => {
        const id = req.parsedClanId;
        if (!(0, clan_repo_js_1.getClanById)(id)) {
            res.status(404).json({ error: 'Clan not found' });
            return;
        }
        const names = new Map((0, database_js_1.getDb)().prepare('SELECT player_id, name FROM game_players WHERE clan_id = ?').all(id)
            .map((r) => [r.player_id, r.name]));
        const scanner = (0, database_js_1.getDb)().prepare(`SELECT (SELECT gp.name FROM game_players gp WHERE gp.player_id = a.player_id
                ORDER BY gp.clan_id = a.clan_id DESC, gp.last_seen DESC LIMIT 1) AS name
         FROM clan_scan_accounts a WHERE a.clan_id = ?`).get(id);
        const memberIds = (0, account_invite_repo_js_1.memberIdsByPlayer)(id);
        const until = (0, chat_send_state_repo_js_1.chatPausedUntil)(id);
        const digest = (0, chat_digest_repo_js_1.getChatDigestSettings)(id);
        res.json({
            settings: (0, chat_command_repo_js_1.getChatCommandSettings)(id),
            // The group chat commands can also be answered in: the digest's.
            groupChat: digest.channelUrl ? { name: digest.channelName || null } : null,
            sendingDisabled: (0, chat_send_js_1.chatSendingDisabled)(),
            chatPause: until === null ? null : { until, mutedAt: (0, chat_send_state_repo_js_1.getChatSendState)(id).mutedAt },
            scannerPlayer: scanner?.name ?? null,
            commands: chat_commands_js_1.MEMBER_COMMANDS,
            leaderCommands: chat_commands_js_1.LEADER_COMMANDS,
            // Asked again by anyone in the group chat within the repeat window: nothing (the answer is above).
            sharedCommands: chat_commands_js_1.SHARED_COMMANDS,
            limits: {
                inactiveDays: chat_commands_js_1.INACTIVE_DAYS,
                perRun: chat_commands_js_1.COMMAND_REPLIES_PER_RUN,
                clanPerHour: chat_commands_js_1.CLAN_MAX_PER_HOUR,
                groupPerHour: chat_commands_js_1.GROUP_MAX_PER_HOUR,
                playerPerHour: chat_commands_js_1.PLAYER_MAX_PER_HOUR,
                repeatMinutes: Math.round(chat_commands_js_1.REPEAT_WINDOW_MS / 60_000),
                joinChats: chat_command_repo_js_1.MAX_JOIN_CHATS,
                joinChatChars: chat_command_repo_js_1.MAX_JOIN_CHAT_CHARS,
            },
            sentLastDay: (0, chat_command_repo_js_1.commandRepliesSentSince)(id, Date.now() - 24 * 3600_000),
            // Replies per command in the last 7 days.
            sentByCommand: (0, chat_command_repo_js_1.commandRepliesByCommandSince)(id, Date.now() - 7 * 24 * 3600_000),
            varietyHours: Math.round(chat_variety_js_1.VARIETY_WINDOW_MS / 3600_000),
            recent: (0, chat_command_repo_js_1.recentCommandRequests)(id, 25).map((r) => ({
                requestedAt: r.requestedAt,
                player: r.playerId !== null ? names.get(r.playerId) ?? null : null,
                memberId: r.playerId === null ? null : memberIds.get((0, account_invite_repo_js_1.playerKey)(id, r.playerId)) ?? null,
                command: r.command,
                status: r.status,
                reason: r.reason,
            })),
        });
    });
    router.put('/:clanId/chat-commands', auth_js_1.requireClanAdmin, (req, res) => {
        const id = req.parsedClanId;
        if (!(0, clan_repo_js_1.getClanById)(id)) {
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
        const switchable = new Set(chat_commands_js_1.SWITCHABLE_COMMANDS);
        if (disabledCommands !== undefined
            && (!Array.isArray(disabledCommands) || disabledCommands.some((c) => typeof c !== 'string' || !switchable.has(c)))) {
            res.status(400).json({ error: `disabledCommands must list commands among: ${[...switchable].join(', ')}` });
            return;
        }
        // The chats `chats` lists: one a line, no links, MAX_JOIN_CHATS at most.
        const chats = joinChats === undefined ? null : (0, chat_command_repo_js_1.cleanJoinChats)(joinChats);
        if (chats && 'error' in chats) {
            res.status(400).json({ error: chats.error });
            return;
        }
        let settings = (0, chat_command_repo_js_1.getChatCommandSettings)(id);
        if (chats)
            settings = (0, chat_command_repo_js_1.setChatCommandJoinChats)(id, chats.chats);
        if (enabled !== undefined)
            settings = (0, chat_command_repo_js_1.setChatCommandsEnabled)(id, enabled);
        if (groupEnabled !== undefined)
            settings = (0, chat_command_repo_js_1.setChatCommandsGroupEnabled)(id, groupEnabled);
        if (disabledCommands !== undefined)
            settings = (0, chat_command_repo_js_1.setChatCommandsDisabled)(id, disabledCommands);
        (0, user_repo_js_1.logAction)(req.user.id, 'clan.chat_commands.update', {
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
    router.get('/:clanId/chat-commands/preview', auth_js_1.requireClanAdmin, async (req, res) => {
        const id = req.parsedClanId;
        if (!(0, clan_repo_js_1.getClanById)(id)) {
            res.status(404).json({ error: 'Clan not found' });
            return;
        }
        const command = String(req.query.command ?? '');
        const all = [...chat_commands_js_1.MEMBER_COMMANDS, 'help', ...chat_commands_js_1.LEADER_COMMANDS];
        if (!all.includes(command)) {
            res.status(400).json({ error: 'Unknown command' });
            return;
        }
        const lang = (0, user_repo_js_1.isValidLanguage)(req.query.lang) ? req.query.lang : 'en';
        const seed = Number.parseInt(String(req.query.seed ?? '0'), 10) || 0;
        const db = (0, database_js_1.getDb)();
        const onRoster = 'SELECT gp.player_id AS playerId, gp.name AS name FROM game_players gp WHERE gp.clan_id = ? AND gp.in_clan = 1';
        const scanners = 'NOT EXISTS (SELECT 1 FROM clan_scan_accounts sa WHERE sa.player_id = gp.player_id)';
        const who = (db.prepare(`${onRoster} AND gp.player_id IN (SELECT l.player_id FROM user_game_links l WHERE l.user_id = ? AND l.clan_id = gp.clan_id) LIMIT 1`).get(id, req.user.id) ?? db.prepare(`${onRoster} AND ${scanners} ORDER BY gp.role IS NULL, gp.role, gp.name LIMIT 1`).get(id));
        if (!who) {
            res.status(409).json({ error: 'No player on the roster yet' });
            return;
        }
        try {
            const [text] = await (0, chat_commands_js_1.buildCommandReplyVersions)(id, who.playerId, command, lang, Date.now(), {
                rand: mulberry32(seed), asLeader: chat_commands_js_1.LEADER_COMMANDS.includes(command), ignoreOff: true,
            }, 1);
            res.json({ command, player: who.name, text, chars: [...text].length });
        }
        catch (err) {
            res.status(500).json({ error: String(err) });
        }
    });
    return router;
}
/** A small seeded random (0 ≤ x < 1), so a preview's seed always shows the same version. */
function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
//# sourceMappingURL=chat-commands.js.map
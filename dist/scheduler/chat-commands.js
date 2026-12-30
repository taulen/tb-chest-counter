"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.commandGroupChannel = exports.NO_CHATS_LISTED = exports.ALIASES = exports.SWITCHABLE_COMMANDS = exports.LEADER_COMMANDS = exports.MEMBER_COMMANDS = exports.SCORE_RECENT_DAYS = exports.INACTIVE_LOOKBACK_DAYS = exports.INACTIVE_DAYS = exports.PROGRESS_WEEKS = exports.TOP_ENTRIES = exports.SHARED_COMMANDS = exports.GROUP_MAX_PER_HOUR = exports.CLAN_MAX_PER_HOUR = exports.COMMAND_SEND_JITTER_MS = exports.COMMAND_SEND_GAP_MS = exports.COMMAND_REPLIES_PER_RUN = exports.PLAYER_MAX_PER_HOUR = exports.REPEAT_WINDOW_MS = exports.MAX_COMMAND_AGE_MS = void 0;
exports.parseChatCommand = parseChatCommand;
exports.commandGroupRead = commandGroupRead;
exports.commandRequestBlocker = commandRequestBlocker;
exports.detectChatCommands = detectChatCommands;
exports.replyLanguage = replyLanguage;
exports.setCommandNextScanLookup = setCommandNextScanLookup;
exports.fitsReply = fitsReply;
exports.durationText = durationText;
exports.wealthMessage = wealthMessage;
exports.wealthChatText = wealthChatText;
exports.buildCommandReply = buildCommandReply;
exports.buildCommandReplyVersions = buildCommandReplyVersions;
exports.hasWaitingChatCommands = hasWaitingChatCommands;
exports.answerChatCommands = answerChatCommands;
exports.processChatCommands = processChatCommands;
/**
 * Chat commands (v135; docs/chat-commands.md).
 *
 * A member messages the clan's scanner account one word in the game and gets
 * their numbers back in that same 1:1 chat — the site's Members board, goal
 * and pace, read where they play:
 *
 *   me        this week: rank, points, chests, today, the goal, last week,
 *             might / guards / Gold Pass
 *   points    this week's points, rank, today, the goal (also "goal")
 *   chests    this week's chests by source (the board's sections), rank by chests
 *   top       the clan's top 10 this week
 *   progress  the last 4 weeks against the goal
 *   score     your score and clan rank in the scored event running now
 *             (Tin Man, Olympus, Ragnarök, Dark Omens) — or the one just ended
 *   events    events running now and coming up (the event calendar)
 *   chats     the chats the clan wants its members in: the admins' own list
 *             (Clans → Chat commands). With none listed it is no command for
 *             the clan: `help` leaves it out and asking it gets no reply.
 *   site      the site's address (spaced out, never a link) and how to sign in
 *   help      the list, and how to sign in
 *   missing   (Leader / Superior only) who is behind pace this week
 *   inactive  (Leader / Superior only) who has collected no chest in 3+ days
 *
 * The replies on this week's figures end with when the chests were counted
 * ("Chests counted 12m ago · next count in 18m"): they only move when a scan
 * collects the gifts, and a member who just collected 20 would otherwise think
 * the tracker is wrong.
 *
 * Off by default, per clan (Clans → Chat commands). The chat is read every
 * minute (chat-capture.ts); a reply goes out within a minute when the clan's
 * last scan kept a game session for a chat token. When none is kept (the
 * server restarted since), a waiting command asks for a scan of that clan,
 * like a code request — at most once per clan every 10 minutes.
 *
 * A second switch also answers commands written in the clan's chat digest
 * group chat (the named chat its admins picked — CWB • Carter), there, for
 * everyone in it: never any other group chat, never the clan or kingdom chat
 * (assertCommandGroupChannel). That chat is read forward only, from the
 * switch-on; its history is not stored.
 *
 * Every reply is one message no longer than the digest's ceiling (898 chars,
 * 1,114 bytes) or the chat's own max_length_message when that is smaller:
 * lists drop lines ("… and 4 more") until it fits.
 *
 * The same guards as an account-invite reply (chat-invites.ts), the only
 * other message the scanner account sends into a private chat:
 *   - commands are on for the clan, and the message came after the switch-on
 *     and within MAX_COMMAND_AGE_MS;
 *   - the sender is on the clan's roster (anyone else gets no answer at all);
 *   - the chat is a `whisper` with exactly the scanner and the sender in it;
 *   - the sender's chat account is the one that player writes from;
 *   - nothing while the game has the scanner account muted, and
 *     CHAT_SEND_DISABLED=1 answers nothing.
 * And because every reply is one more message from an account the game has
 * muted before (Nov 18 2026: 20 messages in three minutes, an hour's mute),
 * the scanner never bursts:
 *   - the same command again within REPEAT_WINDOW_MS gets nothing (the answer
 *     is already in their chat), and a player gets at most
 *     PLAYER_MAX_PER_HOUR replies an hour;
 *   - at most COMMAND_REPLIES_PER_RUN replies a minute, COMMAND_SEND_GAP_MS
 *     apart, one per player, and at most CLAN_MAX_PER_HOUR an hour for the
 *     whole clan (the rest wait);
 *   - in the group chat, one reply a minute and GROUP_MAX_PER_HOUR an hour,
 *     and a shared answer (top, events, help, missing) asked again by anyone
 *     within REPEAT_WINDOW_MS gets nothing — it is right there above.
 * Every command message is recorded once (chat_command_requests), answered or
 * not, so nothing is answered twice. A reply with no answer (`unknown`) is
 * never resent. Anything that isn't a command gets no reply.
 *
 * Every reply is worded differently (Dec 17 2026): it is drawn in
 * REPLY_VERSIONS versions (chat-command-variants.ts) and the one least like
 * the scanner account's messages of the last 2 hours goes out; one that can
 * only read as a copy waits (chat-variety.ts). A clan can switch single
 * commands off: `help` leaves them out, and asking one gets a short "your
 * clan switched it off".
 */
const database_js_1 = require("../data/database.js");
const chat_command_repo_js_1 = require("../data/repositories/chat-command-repo.js");
Object.defineProperty(exports, "commandGroupChannel", { enumerable: true, get: function () { return chat_command_repo_js_1.commandGroupChannel; } });
const clan_repo_js_1 = require("../data/repositories/clan-repo.js");
const account_invite_repo_js_1 = require("../data/repositories/account-invite-repo.js");
const user_repo_js_1 = require("../data/repositories/user-repo.js");
const chat_digest_repo_js_1 = require("../data/repositories/chat-digest-repo.js");
const chat_send_state_repo_js_1 = require("../data/repositories/chat-send-state-repo.js");
const chest_repo_js_1 = require("../data/repositories/chest-repo.js");
const session_repo_js_1 = require("../data/repositories/session-repo.js");
const member_source_breakdown_js_1 = require("../data/member-source-breakdown.js");
const event_scores_js_1 = require("../data/event-scores.js");
const clan_reward_chests_js_1 = require("../data/clan-reward-chests.js");
const leaderboard_handler_js_1 = require("../web/routes/leaderboard-handler.js");
const game_day_js_1 = require("../utils/game-day.js");
const weekly_goal_js_1 = require("../utils/weekly-goal.js");
const goal_away_js_1 = require("../data/goal-away.js");
const index_js_1 = require("../config/index.js");
const event_catalog_js_1 = require("../config/event-catalog.js");
const event_calendar_js_1 = require("../external/event-calendar.js");
const game_texts_js_1 = require("../game-protocol/game-texts.js");
const chat_js_1 = require("../game-protocol/chat.js");
const chat_send_js_1 = require("../game-protocol/chat-send.js");
const chat_command_texts_js_1 = require("./chat-command-texts.js");
const clan_wealth_view_js_1 = require("../data/clan-wealth-view.js");
const static_data_js_1 = require("../game-protocol/static-data.js");
const chat_command_variants_js_1 = require("./chat-command-variants.js");
const chat_variety_js_1 = require("./chat-variety.js");
const chat_invites_js_1 = require("./chat-invites.js");
const logger_js_1 = require("../utils/logger.js");
const log_throttle_js_1 = require("../utils/log-throttle.js");
const log = (0, logger_js_1.childLogger)('chat-commands');
const quietWarner = (0, log_throttle_js_1.createCoalescedWarner)((m) => log.warn({ noAlert: true }, m), 24 * 3600_000);
const alertWarner = (0, log_throttle_js_1.createCoalescedWarner)((m) => log.warn(m), 3600_000);
const HOUR = 3600_000;
const DAY = 24 * HOUR;
// ── Limits ─────────────────────────────────────────────────────────────────
/** Older command messages are never answered: waiting for a scan this long, the moment has passed. */
exports.MAX_COMMAND_AGE_MS = 3 * HOUR;
/** The same command again within this window gets nothing: the answer is in their chat. */
exports.REPEAT_WINDOW_MS = 10 * 60_000;
/** Replies one player can get in an hour; past it their commands are ignored. */
exports.PLAYER_MAX_PER_HOUR = 10;
/** Replies a run (the chat is read every minute) — the rest wait for the next one. */
exports.COMMAND_REPLIES_PER_RUN = 3;
/** Between two replies in one run, plus up to COMMAND_SEND_JITTER_MS: never on a clock. */
exports.COMMAND_SEND_GAP_MS = 4_000;
exports.COMMAND_SEND_JITTER_MS = 6_000;
/** Replies the whole clan can get in an hour; past it they wait. */
exports.CLAN_MAX_PER_HOUR = 30;
/**
 * Replies into the clan's digest group chat in an hour (one a run at most):
 * everyone there reads each one, and a clan mutes a spammer.
 */
exports.GROUP_MAX_PER_HOUR = 12;
/**
 * Commands whose answer is the same for whoever asks: in a group chat,
 * anyone asking again within REPEAT_WINDOW_MS gets nothing — it is right
 * there above. The rest (me, points, …) repeat per player.
 */
exports.SHARED_COMMANDS = ['top', 'events', 'wealth', 'chats', 'site', 'help', 'missing', 'inactive'];
/** How many lines `top` lists. */
exports.TOP_ENTRIES = 10;
/** How many closed weeks `progress` lists before this one. */
exports.PROGRESS_WEEKS = 4;
/** `inactive`: no chest in this many days (and on the roster at least that long). */
exports.INACTIVE_DAYS = 3;
/** How far back `inactive` looks for a member's last chest; older reads as "30d+". */
exports.INACTIVE_LOOKBACK_DAYS = 30;
/** `score`: with no scored event running, one that ended this recently answers instead. */
exports.SCORE_RECENT_DAYS = 7;
/** The commands as `help` lists them (English: they work in every language). */
exports.MEMBER_COMMANDS = ['me', 'points', 'chests', 'top', 'progress', 'score', 'events', 'wealth', 'chats', 'site'];
exports.LEADER_COMMANDS = ['missing', 'inactive'];
/**
 * The commands a clan switches on and off one by one. Not `help` (the
 * welcomes point members there) and not `chats`: that one is on while the
 * clan lists a chat.
 */
exports.SWITCHABLE_COMMANDS = [...exports.MEMBER_COMMANDS, ...exports.LEADER_COMMANDS].filter((c) => c !== 'chats');
const A = (command, lang) => ({ command, lang });
/**
 * Every word that is a command: the English ones (any language) and a few in
 * the site's other languages, which also pick the reply's language. Never an
 * account-invite keyword ("code", "invite", "tracker", …): those are
 * chat-invites.ts's. Short words a player might just say ("yo") are left out.
 */
exports.ALIASES = {
    help: A('help'), commands: A('help'), ayuda: A('help', 'es'), comandos: A('help', 'es'), aide: A('help', 'fr'), commandes: A('help', 'fr'),
    hilfe: A('help', 'de'), befehle: A('help', 'de'), 'помощь': A('help', 'ru'), 'команды': A('help', 'ru'),
    me: A('me'), stats: A('me'), moi: A('me', 'fr'), ich: A('me', 'de'), 'я': A('me', 'ru'),
    points: A('points'), crypt: A('points'), puntos: A('points', 'es'), punkte: A('points', 'de'), 'очки': A('points', 'ru'),
    goal: A('points'), objetivo: A('points', 'es'), objectif: A('points', 'fr'), ziel: A('points', 'de'), 'цель': A('points', 'ru'),
    chests: A('chests'), cofres: A('chests', 'es'), coffres: A('chests', 'fr'), truhen: A('chests', 'de'), 'сундуки': A('chests', 'ru'),
    top: A('top'), leaderboard: A('top'), ranking: A('top'), classement: A('top', 'fr'), rangliste: A('top', 'de'), clasificación: A('top', 'es'),
    clasificacion: A('top', 'es'), 'топ': A('top', 'ru'), 'рейтинг': A('top', 'ru'),
    progress: A('progress'), progreso: A('progress', 'es'), progrès: A('progress', 'fr'), progres: A('progress', 'fr'),
    fortschritt: A('progress', 'de'), 'прогресс': A('progress', 'ru'),
    events: A('events'), calendar: A('events'), eventos: A('events', 'es'), calendario: A('events', 'es'), événements: A('events', 'fr'),
    evenements: A('events', 'fr'), calendrier: A('events', 'fr'), kalender: A('events', 'de'), 'события': A('events', 'ru'), 'календарь': A('events', 'ru'),
    missing: A('missing'), faltan: A('missing', 'es'), manquants: A('missing', 'fr'), fehlen: A('missing', 'de'), 'отстающие': A('missing', 'ru'),
    score: A('score'), scores: A('score'), puntuación: A('score', 'es'), puntuacion: A('score', 'es'), punktestand: A('score', 'de'),
    'счёт': A('score', 'ru'), 'счет': A('score', 'ru'),
    site: A('site'), website: A('site'), web: A('site'), link: A('site'), sitio: A('site', 'es'), enlace: A('site', 'es'),
    lien: A('site', 'fr'), webseite: A('site', 'de'), 'сайт': A('site', 'ru'), 'ссылка': A('site', 'ru'),
    inactive: A('inactive'), idle: A('inactive'), inactivos: A('inactive', 'es'), inactifs: A('inactive', 'fr'), inaktiv: A('inactive', 'de'),
    'неактивные': A('inactive', 'ru'),
    chats: A('chats'), groupchats: A('chats'), grupos: A('chats', 'es'), groupes: A('chats', 'fr'), gruppen: A('chats', 'de'),
    'чаты': A('chats', 'ru'), 'группы': A('chats', 'ru'),
    wealth: A('wealth'), riqueza: A('wealth', 'es'), richesse: A('wealth', 'fr'), wohlstand: A('wealth', 'de'), 'богатство': A('wealth', 'ru'),
};
/** `chats` while the clan lists no chat: no command for the clan, never answered. */
exports.NO_CHATS_LISTED = 'no-chats';
/**
 * The command a private message is, or null: the whole message, trimmed and
 * lower-cased, with a leading "!" or "/" and trailing punctuation dropped, is
 * one command word ("me", "!Top", "puntos."). "what are my points" is not.
 */
function parseChatCommand(text) {
    if ((0, chat_invites_js_1.isInviteKeyword)(text))
        return null;
    const t = String(text ?? '').normalize('NFC').trim().toLowerCase()
        .replace(/^[!/#¡¿]+/u, '')
        .replace(/[\s.!?…]+$/u, '');
    const hit = Object.prototype.hasOwnProperty.call(exports.ALIASES, t) ? exports.ALIASES[t] : undefined;
    return hit ? { command: hit.command, lang: hit.lang ?? null } : null;
}
/**
 * What the chat sync reads of the group chat: its url and the time to read
 * forward from — the switch-on, at most MAX_COMMAND_AGE_MS back. Null when
 * commands aren't answered there. Its history is never read.
 */
function commandGroupRead(clanId, nowMs = Date.now()) {
    const url = (0, chat_command_repo_js_1.commandGroupChannel)(clanId);
    if (!url)
        return null;
    const s = (0, chat_command_repo_js_1.getChatCommandSettings)(clanId);
    return { url, fromMs: Math.max(s.groupEnabledAt ?? nowMs, s.enabledAt ?? nowMs, nowMs - exports.MAX_COMMAND_AGE_MS) };
}
/**
 * Why a command must not be answered, or null when it may be. In a private
 * chat, the invite reply's guards (roster, the 1:1 chat, the chat account);
 * in the group chat, the same but the chat must be the digest's
 * (assertCommandGroupChannel). Checked when the message is first seen and
 * again right before the reply.
 */
function commandRequestBlocker(clanId, scannerChatId, req) {
    if ((0, chat_send_js_1.chatSendingDisabled)())
        return 'sending-disabled';
    if (!req.playerId)
        return 'no-player';
    const onRoster = (0, database_js_1.getDb)().prepare('SELECT 1 FROM game_players WHERE clan_id = ? AND player_id = ? AND in_clan = 1').get(clanId, req.playerId);
    if (!onRoster)
        return 'not-member';
    const channel = (0, chat_invites_js_1.channelFor)(clanId, req.channelUrl);
    if (!channel)
        return 'channel';
    try {
        if (channel.customType === 'whisper')
            (0, chat_send_js_1.assertInviteChannel)(channel, scannerChatId, req.senderChatId);
        else
            (0, chat_send_js_1.assertCommandGroupChannel)(channel, (0, chat_command_repo_js_1.commandGroupChannel)(clanId));
    }
    catch {
        return channel.customType === 'whisper' ? 'channel' : 'group-off';
    }
    if ((0, chat_invites_js_1.chatAccountMismatch)(req.playerId, req.senderChatId))
        return 'chat-account-mismatch';
    return null;
}
function noteBlocked(clanId, playerId, reason) {
    if (reason === 'chat-account-mismatch') {
        alertWarner.warn(`mismatch:${clanId}:${playerId}`, `Clan #${clanId}: a chat command for player ${playerId} came from a chat account that player has not written from before — not answered`);
    }
}
/**
 * Record every new command message once — in the clan's private chats, and in
 * the digest's group chat when that is on: `pending` when it may be answered,
 * `ignored` (with the reason) when not. Returns how many were recorded.
 */
function detectChatCommands(clanId, scannerChatId, nowMs = Date.now()) {
    const settings = (0, chat_command_repo_js_1.getChatCommandSettings)(clanId);
    if (!settings.enabled || settings.enabledAt === null || !scannerChatId)
        return 0;
    const since = Math.max(settings.enabledAt, nowMs - exports.MAX_COMMAND_AGE_MS);
    const group = (0, chat_command_repo_js_1.commandGroupChannel)(clanId);
    const groupSince = Math.max(since, settings.groupEnabledAt ?? Infinity);
    // Newest first, so a chatty hour can't push new messages past the limit;
    // handled oldest first below.
    const rows = (0, database_js_1.getDb)().prepare(`SELECT m.channel_url, m.message_id, m.created_at, m.sender_id, m.sender_player_id, m.message
       FROM chat_messages m
       JOIN chat_channels c ON c.clan_id = m.clan_id AND c.channel_url = m.channel_url
      WHERE m.clan_id = ? AND m.custom_type = 'user'
        AND ((c.custom_type = 'whisper' AND m.created_at >= ?) OR (m.channel_url = ? AND m.created_at >= ?))
        AND m.sender_id <> ? AND m.sender_id <> '' AND length(m.message) <= 40
        AND NOT EXISTS (SELECT 1 FROM chat_command_requests r
                         WHERE r.clan_id = m.clan_id AND r.channel_url = m.channel_url AND r.message_id = m.message_id)
      ORDER BY m.created_at DESC, m.message_id DESC LIMIT 500`).all(clanId, since, group ?? '', Number.isFinite(groupSince) ? groupSince : nowMs + DAY, scannerChatId).reverse();
    let recorded = 0;
    for (const m of rows) {
        const parsed = parseChatCommand(m.message);
        if (!parsed)
            continue;
        const req = { channelUrl: m.channel_url, senderChatId: m.sender_id, playerId: m.sender_player_id };
        let blocker = commandRequestBlocker(clanId, scannerChatId, req);
        if (!blocker && parsed.command === 'chats' && !settings.joinChats.length)
            blocker = exports.NO_CHATS_LISTED;
        if (!blocker && m.sender_player_id) {
            // In the group chat a shared answer (top, events, …) is there for everyone.
            const anyone = m.channel_url === group && exports.SHARED_COMMANDS.includes(parsed.command);
            if ((0, chat_command_repo_js_1.commandRepeated)(clanId, m.channel_url, anyone ? null : m.sender_player_id, parsed.command, nowMs - exports.REPEAT_WINDOW_MS))
                blocker = 'repeat';
            else if ((0, chat_command_repo_js_1.playerCommandCount)(m.sender_player_id, nowMs - HOUR) >= exports.PLAYER_MAX_PER_HOUR)
                blocker = 'player-limit';
        }
        const ok = (0, chat_command_repo_js_1.recordCommandRequest)({
            clanId, channelUrl: m.channel_url, messageId: m.message_id, senderChatId: m.sender_id,
            playerId: m.sender_player_id, command: parsed.command, language: parsed.lang, requestedAt: m.created_at,
        }, blocker ? 'ignored' : 'pending', blocker);
        if (!ok)
            continue;
        recorded++;
        if (blocker)
            noteBlocked(clanId, m.sender_player_id, blocker);
    }
    return recorded;
}
// ── The replies ────────────────────────────────────────────────────────────
/**
 * The reply's language: the one the command word was in ("puntos"), else —
 * in a private chat — the player's site account's, else the clan's chat
 * digest language (what the group chat reads), else English.
 */
function replyLanguage(clanId, req, inGroup = false) {
    if ((0, user_repo_js_1.isValidLanguage)(req.language))
        return req.language;
    const userId = !inGroup && req.playerId ? (0, account_invite_repo_js_1.accountForPlayer)(req.playerId) : null;
    const own = userId ? (0, user_repo_js_1.getUserById)(userId)?.language : null;
    if ((0, user_repo_js_1.isValidLanguage)(own))
        return own;
    const clanLang = (0, chat_digest_repo_js_1.getChatDigestSettings)(clanId).language;
    return (0, user_repo_js_1.isValidLanguage)(clanLang) ? clanLang : 'en';
}
/**
 * One member's goal and pace mark for the week: only the time they were in
 * the clan (a partway joiner), as the Members board judges them.
 */
function ownGoal(week, away, nowMs) {
    return (0, weekly_goal_js_1.memberGoalFor)(week.goal, Date.parse(week.win.from), Date.parse(week.win.to), away ?? null, week.running ? nowMs : null);
}
/** The weekly goal for one window: the history's, so a past week is judged by its own goal. */
function goalForWindow(clan, win, rollover) {
    const { weeklyPoints, history } = (0, leaderboard_handler_js_1.resolveWeeklyGoal)(clan);
    if (weeklyPoints === null)
        return null;
    return (0, weekly_goal_js_1.weeklyGoalForDays)(weeklyPoints, history, (0, game_day_js_1.gameDateFor)(Date.parse(win.from), rollover), (0, game_day_js_1.gameDateFor)(Date.parse(win.to) - 1, rollover));
}
/** The clan's week `offset` weeks back: the Members board's rows, its goal and (this week) the pace mark. */
function weekView(clan, offset, nowMs) {
    const rollover = (0, index_js_1.loadConfig)().gameDayRolloverUtcHour;
    const weekStart = clan.weekStart ?? 'sunday';
    const win = (0, game_day_js_1.gameWindow)('weekly', offset, rollover, weekStart, nowMs);
    const rows = (0, leaderboard_handler_js_1.queryLeaderboard)(clan.id, { from: win.from, to: win.to, includeAllMembers: true });
    const goal = goalForWindow(clan, win, rollover);
    const days = (0, game_day_js_1.weekLengthDays)(weekStart);
    const fromMs = Date.parse(win.from);
    const toMs = Date.parse(win.to);
    const running = nowMs >= fromMs && nowMs < toMs;
    const day = Math.min(days, Math.max(1, Math.floor((nowMs - fromMs) / DAY) + 1));
    const pace = goal !== null && running ? Math.round(goal * ((nowMs - fromMs) / (toMs - fromMs))) : null;
    return { win, rows, goal, pace, running, day, days };
}
function makeCtx(clan, playerId, lang, nowMs, where, shared, rand) {
    const tx = (0, chat_command_variants_js_1.commandTexts)(lang, rand);
    const fmt = new Intl.NumberFormat(tx.locale);
    const num = (n) => fmt.format(n);
    return {
        clan, playerId, lang, tx, nowMs, ...where, num,
        amount: (n, forms) => `${num(n)} ${(0, chat_command_texts_js_1.pluralWord)(tx.locale, n, forms)}`,
        fits: (text) => (0, chat_send_js_1.fitsCommandReply)(text, where.channelMax),
        memo: (key, fn) => {
            if (!shared.has(key))
                shared.set(key, fn());
            return shared.get(key);
        },
    };
}
/** The asker's member row, read once per reply. */
function askerMember(c) {
    return c.memo('member', () => memberOf(c.clan.id, c.playerId));
}
/** The clan's week `offset` weeks back, read once per reply. */
function weekOf(c, offset) {
    return c.memo(`week:${offset}`, () => weekView(c.clan, offset, c.nowMs));
}
/** Whether the asker answers as a Leader / Superior. */
function askerLeads(c) {
    return c.asLeader ?? c.memo('leader', () => isLeader(c.clan.id, c.playerId));
}
function memberOf(clanId, playerId) {
    return (0, database_js_1.getDb)().prepare('SELECT id, name FROM members WHERE clan_id = ? AND game_player_id = ? ORDER BY is_active DESC LIMIT 1')
        .get(clanId, playerId) ?? null;
}
function isLeader(clanId, playerId) {
    const r = (0, database_js_1.getDb)().prepare('SELECT role FROM game_players WHERE clan_id = ? AND player_id = ? AND in_clan = 1').get(clanId, playerId);
    return !!r && (0, account_invite_repo_js_1.rankRole)(r.role) === 'admin';
}
/** The goal line for this week — the member's own goal — or null without a goal. */
function goalLine(c, row, week) {
    const own = ownGoal(week, row.away, c.nowMs);
    if (own.goal === null)
        return null;
    const points = row.totalPoints;
    let line;
    if (points >= own.goal)
        line = c.tx.goalReached(c.num(own.goal));
    else if (own.pace === null)
        line = null;
    else {
        line = points >= own.pace
            ? c.tx.goalOnPace(c.num(own.goal), c.num(own.pace))
            : c.tx.goalBehind(c.num(own.goal), c.num(own.pace), c.num(own.goal - points));
    }
    return line && own.partial ? `${line} ${c.tx.fromJoin}` : line;
}
/** Today's row for the member (the game day so far). */
function todayRow(c, memberId) {
    return c.memo(`today:${memberId}`, () => {
        const rollover = (0, index_js_1.loadConfig)().gameDayRolloverUtcHour;
        const win = (0, game_day_js_1.gameWindow)('daily', 0, rollover, c.clan.weekStart ?? 'sunday', c.nowMs);
        const row = (0, chest_repo_js_1.getLeaderboard)(c.clan.id, win.from, win.to, { includeAllMembers: true }).find((r) => r.memberId === memberId);
        return { points: row?.totalPoints ?? 0, chests: row?.totalChests ?? 0 };
    });
}
/**
 * "Chests counted 12m ago · next count in 18m": the figures only move when a
 * scan collects the gifts. Null when no scan time is known; the next count is
 * left out unless it is more than a minute ahead.
 */
function countedLine(c) {
    if (c.countedAt === null || !Number.isFinite(c.countedAt) || c.countedAt > c.nowMs + 60_000)
        return null;
    const next = c.nextScanAt !== null && c.nextScanAt > c.nowMs + 60_000 ? durationText(c.nextScanAt - c.nowMs, c.tx.units) : null;
    const ago = c.nowMs - c.countedAt;
    return ago < 60_000 ? c.tx.countedJustNow(next) : c.tx.counted(durationText(ago, c.tx.units), next);
}
/** When the clan's chests were last counted: its newest completed scan. */
function lastCountedAt(clanId) {
    const at = (0, session_repo_js_1.getLastCompletedSession)(clanId)?.completedAt;
    const ms = at ? Date.parse(at) : NaN;
    return Number.isFinite(ms) ? ms : null;
}
let nextScanLookup = null;
/** The scan loop says when a clan's next scan is (loop.ts start): for the counted line. */
function setCommandNextScanLookup(fn) {
    nextScanLookup = fn;
}
function compactNumber(c, n) {
    return new Intl.NumberFormat(c.tx.locale, { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}
function meReply(c) {
    const member = askerMember(c);
    const week = weekOf(c, 0);
    const idx = member ? week.rows.findIndex((r) => r.memberId === member.id) : -1;
    if (!member || idx < 0)
        return c.tx.notOnBoard;
    const row = week.rows[idx];
    const today = todayRow(c, member.id);
    const last = weekOf(c, 1);
    const lastIdx = last.rows.findIndex((r) => r.memberId === member.id);
    const profile = [
        row.might != null ? `${c.tx.might} ${compactNumber(c, row.might)}` : '',
        row.guardsLevel != null ? `${c.tx.guards} ${row.guardsLevel}` : '',
        row.goldPass === 'current' ? c.tx.goldPass : row.goldPass === 'previous' ? c.tx.goldPassPrevious : '',
    ].filter(Boolean).join(' · ');
    return [
        `${row.memberName} — ${c.tx.thisWeek(week.day, week.days)}`,
        capitalize(`${c.tx.rankOf(idx + 1, week.rows.length)} · ${c.amount(row.totalPoints, c.tx.points)} · ${c.amount(row.totalChests, c.tx.chests)}`),
        c.tx.today(`${c.amount(today.points, c.tx.points)} · ${c.amount(today.chests, c.tx.chests)}`),
        goalLine(c, row, week),
        lastIdx >= 0 ? c.tx.lastWeek(`${c.amount(last.rows[lastIdx].totalPoints, c.tx.points)} · ${c.tx.rankOf(lastIdx + 1, last.rows.length)}`) : null,
        profile || null,
        countedLine(c),
    ].filter((l) => !!l).join('\n');
}
function pointsReply(c) {
    const member = askerMember(c);
    const week = weekOf(c, 0);
    const idx = member ? week.rows.findIndex((r) => r.memberId === member.id) : -1;
    if (!member || idx < 0)
        return c.tx.notOnBoard;
    const row = week.rows[idx];
    return [
        `${row.memberName}: ${c.amount(row.totalPoints, c.tx.points)} ${c.tx.thisWeek(week.day, week.days)} · ${c.tx.rankOf(idx + 1, week.rows.length)}`,
        c.tx.today(c.amount(todayRow(c, member.id).points, c.tx.points)),
        goalLine(c, row, week),
        countedLine(c),
    ].filter((l) => !!l).join('\n');
}
function chestsReply(c) {
    const member = askerMember(c);
    const week = weekOf(c, 0);
    const row = member ? week.rows.find((r) => r.memberId === member.id) : undefined;
    if (!member || !row)
        return c.tx.notOnBoard;
    // Ranked by chests here (the board ranks by points): ties share the better place.
    const rank = week.rows.filter((r) => r.totalChests > row.totalChests).length + 1;
    const head = [
        `${row.memberName}: ${c.amount(row.totalChests, c.tx.chests)} ${c.tx.thisWeek(week.day, week.days)} · ${c.tx.rankOf(rank, week.rows.length)}`,
        c.tx.today(c.amount(todayRow(c, member.id).chests, c.tx.chests)),
    ];
    // Where they came from: the board's own per-source breakdown (the share
    // page's hover card), by section, most chests first.
    const breakdown = c.memo('breakdown', () => (0, member_source_breakdown_js_1.getMemberSourceBreakdown)(c.clan.id, member.id, week.win.from, week.win.to));
    const items = (breakdown?.sections ?? [])
        .filter((sec) => sec.chests > 0)
        .sort((a, b) => b.chests - a.chests || b.points - a.points)
        .map((sec) => `${sectionLabel(c, sec.key)}: ${c.amount(sec.chests, c.tx.chests)} · ${c.amount(sec.points, c.tx.points)}`);
    const counted = countedLine(c);
    return fitList(head, items, counted ? [counted] : [], c.tx.andMore, c.fits);
}
/** A source section's name: the site's words, the vault by the game's own name. */
function sectionLabel(c, key) {
    return key === 'vault' ? gameName('Vault of the Ancients', c.lang) : c.tx.sections[key];
}
/**
 * Whether a reply fits one message: the size the digest posts (898 chars,
 * 1,114 bytes), or the chat's own `max_length_message` when that is smaller.
 */
function fitsReply(text, channelMax = null) {
    return (0, chat_send_js_1.fitsCommandReply)(text, channelMax);
}
/**
 * Head lines, as many list lines as fit, "… and N more" for the rest, then
 * the tail — one message, never split, never past `fits`.
 */
function fitList(head, items, tail, more, fits) {
    for (let n = items.length; n >= 0; n--) {
        const rest = items.length - n;
        const text = [...head, ...items.slice(0, n), ...(rest ? [more(rest)] : []), ...tail].join('\n');
        if (fits(text))
            return text;
    }
    // Even the head and tail are too long (very long names, a tiny limit): cut to it.
    let text = [...head, ...tail].join('\n');
    while (text.length > 1 && !fits(text))
        text = `${[...text].slice(0, -2).join('')}…`;
    return text;
}
function topReply(c) {
    const week = weekOf(c, 0);
    const member = askerMember(c);
    const shown = week.rows.filter((r) => r.totalPoints > 0 || r.totalChests > 0).slice(0, exports.TOP_ENTRIES);
    const head = [`${c.tx.topHead(shown.length || exports.TOP_ENTRIES, c.tx.thisWeek(week.day, week.days))} · ${c.tx.pointsChests}`];
    const items = shown.map((r, i) => c.tx.topLine(i + 1, r.memberName, c.num(r.totalPoints), c.num(r.totalChests)));
    const idx = member ? week.rows.findIndex((r) => r.memberId === member.id) : -1;
    const tail = idx >= shown.length && idx >= 0
        ? [`${c.tx.you}: ${c.tx.rankOf(idx + 1, week.rows.length)} · ${c.num(week.rows[idx].totalPoints)} (${c.num(week.rows[idx].totalChests)})`]
        : [];
    const counted = countedLine(c);
    if (counted)
        tail.push(counted);
    return fitList(head, items.length ? items : ['—'], tail, c.tx.andMore, c.fits);
}
function progressReply(c) {
    const member = askerMember(c);
    if (!member)
        return c.tx.notOnBoard;
    const rollover = (0, index_js_1.loadConfig)().gameDayRolloverUtcHour;
    // Their time out of the clan before this stint (the Joins & leaves): a week
    // they weren't in at all says so, and one they joined partway through is
    // judged on their own goal for it.
    const away = c.memo('away', () => (0, goal_away_js_1.getGoalAwaySpan)(c.clan.id, member.id));
    const lines = [c.tx.progressHead(member.name, exports.PROGRESS_WEEKS)];
    for (let offset = exports.PROGRESS_WEEKS; offset >= 1; offset--) {
        const week = weekOf(c, offset);
        const date = (0, game_day_js_1.gameDateFor)(Date.parse(week.win.from), rollover);
        const own = ownGoal(week, away, c.nowMs);
        if (!own.inClan) {
            lines.push(`${date}: ${c.tx.notInClanYet}`);
            continue;
        }
        const idx = week.rows.findIndex((r) => r.memberId === member.id);
        const points = idx >= 0 ? week.rows[idx].totalPoints : 0;
        const rank = idx >= 0 ? ` · #${idx + 1}` : '';
        const goal = own.goal === null
            ? ''
            : ` · ${c.tx.goalWord} ${points >= own.goal ? '✓' : `✗ (${c.num(own.goal)})`}${own.partial ? ` ${c.tx.fromJoin}` : ''}`;
        lines.push(`${date}: ${c.num(points)}${rank}${goal}`);
    }
    const now = weekOf(c, 0);
    const idx = now.rows.findIndex((r) => r.memberId === member.id);
    if (idx >= 0)
        lines.push(`${c.tx.thisWeekSoFar}: ${c.num(now.rows[idx].totalPoints)} · #${idx + 1}`);
    return fitList(lines.slice(0, 1), lines.slice(1), [], c.tx.andMore, c.fits);
}
/** "1d 4h", "3h 20m", "12m" — in the reply's language's units. */
function durationText(ms, units) {
    const total = Math.max(1, Math.round(ms / 60_000));
    const d = Math.floor(total / 1440);
    const h = Math.floor((total % 1440) / 60);
    const m = total % 60;
    const part = (n, u) => (units.space ? `${n} ${u}` : `${n}${u}`);
    if (d > 0)
        return h ? `${part(d, units.d)} ${part(h, units.h)}` : part(d, units.d);
    if (h > 0)
        return m ? `${part(h, units.h)} ${part(m, units.m)}` : part(h, units.h);
    return part(m, units.m);
}
const textsCache = new Map();
/** A game name in the reply's language, from the game's own translations (as tGame does on the site). */
function gameName(name, lang) {
    if (lang === 'en')
        return name;
    const res = (0, game_texts_js_1.gameTextsResponse)(lang);
    if (!res)
        return name;
    let hit = textsCache.get(lang);
    if (!hit || hit.etag !== res.etag) {
        let texts = {};
        try {
            texts = JSON.parse(res.body).texts ?? {};
        }
        catch { /* none */ }
        hit = { etag: res.etag, texts };
        textsCache.set(lang, hit);
    }
    return hit.texts[name] || name;
}
/** At most this many event lines. */
const EVENT_LINES = 6;
async function eventsReply(c) {
    const { live, next, tried, failed } = await c.memo('events', () => readEvents(c));
    if (tried > 0 && failed === tried)
        return c.tx.calendarDown;
    if (!live.length && !next.length)
        return c.tx.noEvents;
    const lines = [
        c.tx.eventsHead,
        ...live.map((l) => c.tx.liveNow(l.name, l.endMs !== null && l.endMs > c.nowMs ? durationText(l.endMs - c.nowMs, c.tx.units) : null)),
        ...[...next].sort((a, b) => a.startMs - b.startMs).map((n) => c.tx.nextUp(n.name, durationText(n.startMs - c.nowMs, c.tx.units))),
    ];
    return fitList(lines.slice(0, 1), lines.slice(1, 1 + EVENT_LINES), [], c.tx.andMore, c.fits);
}
/** Sources in `wealth`'s "one kind alone" line. */
const WEALTH_KINDS = 3;
/**
 * 299.9M / 48M / 3.06B / 556k: the clan wealth's figures, as the Wealth page
 * writes them. Millions keep a decimal: 299,926,337 is 299.9M, never "300M" —
 * a clan held at 300M sits just under it.
 */
function shortWealth(n) {
    const a = Math.abs(n);
    const trim = (s) => s.replace(/\.0+$/, '').replace(/(\.\d*[1-9])0+$/, '$1');
    if (a >= 1e9)
        return `${trim((n / 1e9).toFixed(2))}B`;
    if (a >= 1e6)
        return `${trim((n / 1e6).toFixed(1))}M`;
    if (a >= 1e4)
        return `${Math.round(n / 1e3)}k`;
    return String(Math.round(n));
}
/**
 * `wealth`, and the Copy box on My Clan → Wealth: the clan's wealth and where
 * it stands against its milestone (● held, ▲ climbing, ▼ sliding — the glyph
 * outside the words, so no wording can drop it), the chests' pace against what
 * pushing past the milestone takes, then the gap in chests, in chest points per member a
 * week and in chests of one source alone. One plain-text message; the lists'
 * lines go from the bottom when a chat's limit is smaller.
 */
function wealthMessage(v, tx, num, lang, fits) {
    const g = v.gauge;
    if (!g)
        return tx.wealthNotRead;
    const eta = g.daysTo !== null ? durationText(g.daysTo * 86_400_000, tx.units) : null;
    const state = g.state === 'climbing'
        ? `▲ ${tx.wealthClimbing(shortWealth(g.next ?? g.milestone), eta)}`
        : g.state === 'sliding'
            ? `▼ ${tx.wealthSliding(shortWealth(g.milestone), eta)}`
            : `● ${tx.wealthHeld(shortWealth(g.milestone))}`;
    const head = [`${tx.wealthHead(shortWealth(g.wealth))} · ${state}`];
    if (g.gainPerDay === null)
        return [...head, tx.wealthNoPace].join('\n');
    head.push(tx.wealthPace(shortWealth(g.gainPerDay), shortWealth(g.needPerDay), `${Math.round((g.gainPerDay / g.needPerDay) * 100)}%`, shortWealth(g.milestone)));
    if (!g.gapPerDay)
        return [...head, tx.wealthDone(shortWealth(g.milestone))].join('\n');
    const lines = [];
    if (g.extraChestsPerDay !== null)
        lines.push(tx.wealthGap(shortWealth(g.gapPerDay), num(Math.round(g.extraChestsPerDay)), shortWealth(g.milestone)));
    const p = g.points;
    if (p && p.neededPerMemberWeek !== null && p.perMemberWeek !== null) {
        lines.push(tx.wealthPoints(num(Math.round(p.neededPerMemberWeek)), num(Math.round(p.perMemberWeek)), p.weeklyGoal ? num(p.weeklyGoal) : null, v.days));
    }
    const kinds = v.sources
        .filter((s) => s.value !== null && s.extraPerDay !== null)
        .slice(0, WEALTH_KINDS)
        .map((s) => `+${num(Math.ceil(s.extraPerDay))} ${gameName(s.source, lang)}`);
    if (kinds.length)
        lines.push(tx.wealthKinds(kinds.join(tx.listSep)));
    return fitList(head, lines, [], tx.andMore, fits);
}
/** `wealth`'s reply in its first wording, in `lang`: what the Wealth page's Copy box holds. */
function wealthChatText(v, lang) {
    const tx = chat_command_texts_js_1.COMMAND_TEXTS[lang];
    const fmt = new Intl.NumberFormat(tx.locale);
    return wealthMessage(v, tx, (n) => fmt.format(n), lang, (text) => (0, chat_send_js_1.fitsCommandReply)(text, null));
}
async function wealthReply(c) {
    const v = await c.memo('wealth', async () => (0, clan_wealth_view_js_1.clanWealthView)(c.clan.id, await (0, static_data_js_1.loadGameNames)().catch(() => null), (0, leaderboard_handler_js_1.resolveWeeklyGoalPoints)(c.clan), c.nowMs));
    return wealthMessage(v, c.tx, c.num, c.lang, c.fits);
}
/** The event calendar for `events`: what runs now (and when it ends), what comes next. */
async function readEvents(c) {
    const live = [];
    const next = [];
    let tried = 0;
    let failed = 0;
    for (const def of event_catalog_js_1.EVENT_CATALOG) {
        const calendarName = def.calendarNames?.[0];
        if (!calendarName)
            continue;
        tried++;
        try {
            const s = await (0, event_calendar_js_1.getEventSchedule)(def.key, c.clan.id);
            const name = gameName(calendarName, c.lang);
            if (s.live) {
                const current = (await (0, event_calendar_js_1.getEventOccurrences)(def.key, c.clan.id)).find((o) => o.isCurrent);
                live.push({ name, endMs: current ? Date.parse(current.resetAt) : null });
            }
            if (s.next)
                next.push({ name, startMs: Date.parse(s.next.from) });
        }
        catch (err) {
            failed++;
            quietWarner.warn(`events:${def.key}`, `Chat command "events": could not read ${def.key}'s schedule: ${String(err)}`);
        }
    }
    return { live, next, tried, failed };
}
function missingReply(c) {
    if (!askerLeads(c))
        return c.tx.leadersOnly('missing');
    const week = weekOf(c, 0);
    if (week.goal === null)
        return c.tx.noGoal;
    const thisWeek = c.tx.thisWeek(week.day, week.days);
    // The Members board's red: below their own goal and their own pace mark (a
    // partway joiner's count only from the join).
    const behind = week.rows
        .filter((r) => {
        const own = ownGoal(week, r.away, c.nowMs);
        return own.goal !== null && r.totalPoints < own.goal && (own.pace === null || r.totalPoints < own.pace);
    })
        .sort((a, b) => a.totalPoints - b.totalPoints || a.memberName.localeCompare(b.memberName));
    if (!behind.length)
        return capitalize(c.tx.nobodyBehind(thisWeek));
    const head = [
        capitalize(c.tx.missingHead(thisWeek, behind.length, week.rows.length)),
        c.tx.missingPace(c.num(week.pace ?? week.goal), c.num(week.goal)),
    ];
    const counted = countedLine(c);
    return fitList(head, behind.map((r) => `${r.memberName} ${c.num(r.totalPoints)}`), counted ? [counted] : [], c.tx.andMore, c.fits);
}
/** A scored event's name in the reply's language: the calendar's (the game's) name. */
function scoreEventName(key, lang) {
    const def = event_catalog_js_1.EVENT_CATALOG.find((d) => d.key === key);
    return gameName(def?.calendarNames?.[0] ?? def?.name ?? key, lang);
}
/** "Next: Trials of Olympus — in 2d": the soonest scored event in the calendar, or null. */
async function nextScoredEventLine(c) {
    const best = await c.memo('score-next', () => nextScoredEvent(c));
    return best ? c.tx.nextUp(scoreEventName(best.key, c.lang), durationText(best.at - c.nowMs, c.tx.units)) : null;
}
async function nextScoredEvent(c) {
    let best = null;
    for (const key of event_scores_js_1.SCORE_EVENT_KEYS) {
        try {
            const s = await (0, event_calendar_js_1.getEventSchedule)(key, c.clan.id);
            const at = s.next ? Date.parse(s.next.from) : NaN;
            if (Number.isFinite(at) && at > c.nowMs && (!best || at < best.at))
                best = { key, at };
        }
        catch (err) {
            quietWarner.warn(`score-next:${key}`, `Chat command "score": could not read ${key}'s schedule: ${String(err)}`);
        }
    }
    return best;
}
/**
 * The asker's score in the scored event running now (Events → Ancients and
 * Scores: the game's own standings, event-scores.ts) — their points, their
 * place among the clan's players who scored, and the gap to the place above.
 * With none running, the one that ended within SCORE_RECENT_DAYS; with none of
 * those either, when the next one starts.
 */
async function scoreReply(c) {
    const member = askerMember(c);
    const shown = c.memo('score-runs', () => scoredRuns(c));
    if (!shown.length) {
        return [c.tx.noScoredEvent, await nextScoredEventLine(c)].filter((l) => !!l).join('\n');
    }
    const lines = [];
    for (const run of shown) {
        const name = scoreEventName(run.key, c.lang);
        const readAt = run.scores.game?.readAt ? Date.parse(run.scores.game.readAt) : NaN;
        lines.push(!run.live ? c.tx.scoreEnded(name, run.date)
            : Number.isFinite(readAt) ? c.tx.scoreLive(name, durationText(Math.max(60_000, c.nowMs - readAt), c.tx.units)) : name);
        const scored = run.scores.players.filter((p) => p.total > 0);
        const mine = member ? scored.find((p) => p.memberId === member.id) : undefined;
        if (!mine) {
            lines.push(c.tx.scoreNone);
            continue;
        }
        // Ties share the better place, as on the chests rank.
        const ahead = scored.filter((p) => p.total > mine.total);
        const rank = ahead.length + 1;
        let line = `${c.tx.you}: ${c.amount(mine.total, c.tx.points)} · ${c.tx.rankOf(rank, scored.length)}`;
        if (ahead.length)
            line += ` · ${c.tx.scoreGap(c.num(Math.min(...ahead.map((p) => p.total)) - mine.total), rank - 1)}`;
        lines.push(line);
    }
    return fitList(lines.slice(0, 1), lines.slice(1), [], c.tx.andMore, c.fits);
}
/** The scored events `score` answers for: those running now, else the one that ended most recently (within SCORE_RECENT_DAYS). */
function scoredRuns(c) {
    const rollover = (0, index_js_1.loadConfig)().gameDayRolloverUtcHour;
    const today = (0, game_day_js_1.gameDateFor)(c.nowMs, rollover);
    const oldest = (0, game_day_js_1.gameDateFor)(c.nowMs - exports.SCORE_RECENT_DAYS * DAY, rollover);
    const runs = [];
    for (const key of event_scores_js_1.SCORE_EVENT_KEYS) {
        // Newest first; a live Ancients run is filed under its last day, still ahead.
        for (const date of (0, event_scores_js_1.eventScoreDates)(c.clan.id, key, 3)) {
            if (date < oldest)
                break;
            const scores = (0, event_scores_js_1.getEventScores)(c.clan.id, key, date, c.nowMs);
            const live = scores.game?.live === true;
            if (live || (date <= today && scores.players.some((p) => p.total > 0))) {
                runs.push({ key, date, scores, live });
                break;
            }
        }
    }
    const liveRuns = runs.filter((r) => r.live);
    return liveRuns.length ? liveRuns : runs.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 1);
}
/**
 * Where the tracker is: the site's name spaced out ("cwb . fyi" — the game
 * blocks links; the invite messages' own spelling, chat-invites.ts
 * siteNameFor) and, while code requests are answered, how to get a code.
 */
function siteReply(c) {
    const site = (0, chat_invites_js_1.siteNameFor)(c.clan.id);
    return [
        site ? c.tx.siteIs(site) : c.tx.siteUnknown,
        (0, account_invite_repo_js_1.getInviteSettings)(c.clan.id).enabled ? (c.inGroup ? c.tx.siteCodePrivate : c.tx.siteCode) : null,
    ].filter((l) => !!l).join('\n');
}
/**
 * Leaders only: who on the roster has collected no chest in INACTIVE_DAYS —
 * quiet the longest first. `missing` judges the week's points against the
 * pace, so it never lists someone who reached the goal on Sunday and has done
 * nothing since; this does. Members on the roster less than INACTIVE_DAYS are
 * left out, and so are our own scanner accounts. Clan-reward chests (everyone
 * gets them) don't count as collecting.
 */
function inactiveReply(c) {
    if (!askerLeads(c))
        return c.tx.leadersOnly('inactive');
    const quietMs = exports.INACTIVE_DAYS * DAY;
    const since = c.nowMs - exports.INACTIVE_LOOKBACK_DAYS * DAY;
    const rows = c.memo('inactive', () => (0, database_js_1.getDb)().prepare(`SELECT gp.joined_at AS joinedAt,
            COALESCE((SELECT m.name FROM members m WHERE m.clan_id = gp.clan_id AND m.game_player_id = gp.player_id
                       ORDER BY m.is_active DESC, m.id DESC LIMIT 1), gp.name) AS name,
            (SELECT MAX(cr.effective_at) FROM chest_records cr JOIN members m ON m.id = cr.member_id
              WHERE cr.clan_id = gp.clan_id AND m.clan_id = gp.clan_id AND m.game_player_id = gp.player_id
                AND cr.effective_at >= ?${(0, clan_reward_chests_js_1.clanRewardExclusionSql)('cr.')}) AS lastAt
       FROM game_players gp
      WHERE gp.clan_id = ? AND gp.in_clan = 1
        AND NOT EXISTS (SELECT 1 FROM clan_scan_accounts sa WHERE sa.player_id = gp.player_id)`).all(since, c.clan.id));
    const quiet = rows
        .filter((r) => (r.joinedAt === null || r.joinedAt * 1000 <= c.nowMs - quietMs) && (r.lastAt === null || r.lastAt < c.nowMs - quietMs))
        .map((r) => {
        // Never a chest in the lookback: since they joined, or "30d+".
        const joinedMs = (r.joinedAt ?? 0) * 1000;
        const capped = r.lastAt === null && joinedMs <= since;
        const from = r.lastAt ?? (capped ? since : joinedMs);
        return { name: r.name, days: Math.floor((c.nowMs - from) / DAY), capped };
    })
        .sort((a, b) => b.days - a.days || Number(b.capped) - Number(a.capped) || a.name.localeCompare(b.name));
    const counted = countedLine(c);
    const tail = counted ? [counted] : [];
    if (!quiet.length)
        return [c.tx.inactiveNone(exports.INACTIVE_DAYS), ...tail].join('\n');
    const unit = `${c.tx.units.space ? ' ' : ''}${c.tx.units.d}`;
    return fitList([c.tx.inactiveHead(exports.INACTIVE_DAYS, quiet.length, rows.length)], quiet.map((r) => `${r.name} ${r.days}${unit}${r.capped ? '+' : ''}`), tail, c.tx.andMore, c.fits);
}
/**
 * The chats the clan wants its members in: the admins' own lines, as they
 * wrote them, one a line under a heading. The words are theirs, so only the
 * heading and the bullet are worded differently from reply to reply.
 */
function chatsReply(c) {
    if (!c.joinChats.length)
        return c.tx.commandOff('chats');
    return fitList([c.tx.chatsHead], c.joinChats.map((chat) => c.tx.chatsLine(chat)), [], c.tx.andMore, c.fits);
}
function helpReply(c) {
    const leaders = exports.LEADER_COMMANDS.filter((cmd) => !c.disabled.has(cmd));
    return [
        c.tx.helpHead,
        exports.MEMBER_COMMANDS.filter((cmd) => !c.disabled.has(cmd)).join(c.tx.listSep),
        // In the group chat the code still works, but it comes privately.
        // How to sign in: the code (asked for here) and where to use it (the site, spaced out — never a link).
        (0, account_invite_repo_js_1.getInviteSettings)(c.clan.id).enabled ? (c.inGroup ? c.tx.helpCodePrivate : c.tx.helpCode)((0, chat_invites_js_1.siteNameFor)(c.clan.id)) : null,
        leaders.length && askerLeads(c) ? c.tx.helpLeaders(leaders.join(c.tx.listSep)) : null,
    ].filter((l) => !!l).join('\n');
}
function capitalize(s) {
    return s ? s[0].toLocaleUpperCase() + s.slice(1) : s;
}
/**
 * The reply to one command from one player, in `lang`, at `nowMs`. Always
 * one message the chat takes (fitsReply): our ceiling, or `channelMax` — the
 * chat's own max_length_message — when that is smaller. `inGroup`: it goes to
 * the digest's group chat.
 *
 * Without `rand` it is the first wording of every line (chat-command-texts.ts);
 * with it, each line's wording is drawn (chat-command-variants.ts).
 * buildCommandReplyVersions draws several.
 */
async function buildCommandReply(clanId, playerId, command, lang, nowMs = Date.now(), where = {}) {
    return (await buildCommandReplyVersions(clanId, playerId, command, lang, nowMs, where, 1))[0];
}
/**
 * Up to `count` different versions of one reply (the figures read once): the
 * first one with `where.rand` drawn once, and so on. Without `rand`, one.
 */
async function buildCommandReplyVersions(clanId, playerId, command, lang, nowMs, where, count) {
    const clan = (0, clan_repo_js_1.getClanById)(clanId);
    if (!clan)
        throw new Error(`clan ${clanId} not found`);
    const settings = (0, chat_command_repo_js_1.getChatCommandSettings)(clanId);
    const disabled = new Set(settings.disabledCommands);
    // No chat listed: `chats` is no command here, and `help` leaves it out.
    if (!settings.joinChats.length)
        disabled.add('chats');
    const base = {
        channelMax: where.channelMax ?? null,
        inGroup: where.inGroup ?? false,
        countedAt: where.countedAt !== undefined ? where.countedAt : lastCountedAt(clanId),
        nextScanAt: where.nextScanAt !== undefined ? where.nextScanAt : nextScanLookup?.(clanId) ?? null,
        asLeader: where.asLeader ?? null,
        disabled,
        joinChats: settings.joinChats,
    };
    const shared = new Map();
    const off = disabled.has(command) && command !== 'help' && !where.ignoreOff;
    const versions = [];
    const draws = where.rand ? Math.max(1, count) : 1;
    for (let i = 0; i < draws; i++) {
        const c = makeCtx(clan, playerId, lang, nowMs, base, shared, where.rand);
        const text = off ? c.tx.commandOff(command) : await replyText(c, command);
        const fitted = c.fits(text) ? text : fitList([], text.split('\n'), [], c.tx.andMore, c.fits);
        if (!versions.includes(fitted))
            versions.push(fitted);
    }
    return versions;
}
async function replyText(c, command) {
    let text;
    switch (command) {
        case 'me':
            text = meReply(c);
            break;
        case 'points':
            text = pointsReply(c);
            break;
        case 'chests':
            text = chestsReply(c);
            break;
        case 'top':
            text = topReply(c);
            break;
        case 'progress':
            text = progressReply(c);
            break;
        case 'score':
            text = await scoreReply(c);
            break;
        case 'events':
            text = await eventsReply(c);
            break;
        case 'wealth':
            text = await wealthReply(c);
            break;
        case 'chats':
            text = chatsReply(c);
            break;
        case 'site':
            text = siteReply(c);
            break;
        case 'missing':
            text = missingReply(c);
            break;
        case 'inactive':
            text = inactiveReply(c);
            break;
        default: text = helpReply(c);
    }
    return text;
}
const isCommand = (v) => v === 'help' || exports.MEMBER_COMMANDS.includes(v) || exports.LEADER_COMMANDS.includes(v);
const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/**
 * Whether the clan has a command that could be answered now: commands are on,
 * one waits (young enough to answer), and the scanner account isn't muted.
 * After a restart this asks the scan loop for a scan of the clan, like a code
 * request (chat-capture.ts maybeScanForChatReplies).
 */
function hasWaitingChatCommands(clanId, nowMs = Date.now()) {
    if (!(0, chat_command_repo_js_1.getChatCommandSettings)(clanId).enabled || (0, chat_send_state_repo_js_1.chatPausedUntil)(clanId, nowMs) !== null)
        return false;
    return (0, chat_command_repo_js_1.pendingCommandRequests)(clanId).some((r) => nowMs - r.requestedAt <= exports.MAX_COMMAND_AGE_MS);
}
/**
 * Answer the clan's pending commands, oldest first, within the limits: each
 * is re-checked, its reply built, reserved (`sending`), sent and its outcome
 * recorded. Stops when no chat token can be had, while (or once) the scanner
 * account is muted, and at the run's or the clan's limit — the rest wait.
 * Returns how many replies went out.
 */
async function answerChatCommands(clanId, opts) {
    const now = opts.now ?? Date.now;
    const sleep = opts.sleep ?? realSleep;
    const pending = (0, chat_command_repo_js_1.pendingCommandRequests)(clanId);
    if (!pending.length)
        return 0;
    const settings = (0, chat_command_repo_js_1.getChatCommandSettings)(clanId);
    if (!settings.enabled) {
        for (const r of pending)
            (0, chat_command_repo_js_1.setCommandRequestStatus)(r.id, 'ignored', 'disabled');
        return 0;
    }
    // Muted: every send would be refused, and trying only adds to it.
    if ((0, chat_send_state_repo_js_1.chatPausedUntil)(clanId, now()) !== null)
        return 0;
    let sent = 0;
    let tried = 0;
    let groupTried = false;
    const answered = new Set();
    for (const req of pending) {
        if (tried >= exports.COMMAND_REPLIES_PER_RUN)
            break;
        const nowMs = now();
        if (nowMs - req.requestedAt > exports.MAX_COMMAND_AGE_MS) {
            (0, chat_command_repo_js_1.setCommandRequestStatus)(req.id, 'ignored', 'too-old');
            continue;
        }
        if (!isCommand(req.command)) {
            (0, chat_command_repo_js_1.setCommandRequestStatus)(req.id, 'ignored', 'unknown-command');
            continue;
        }
        // The clan emptied its list while this waited.
        if (req.command === 'chats' && !settings.joinChats.length) {
            (0, chat_command_repo_js_1.setCommandRequestStatus)(req.id, 'ignored', exports.NO_CHATS_LISTED);
            continue;
        }
        const blocker = commandRequestBlocker(clanId, opts.scannerChatId, req);
        if (blocker) {
            (0, chat_command_repo_js_1.setCommandRequestStatus)(req.id, 'ignored', blocker);
            noteBlocked(clanId, req.playerId, blocker);
            continue;
        }
        // One reply per player a run: their next command waits a minute.
        if (answered.has(req.playerId))
            continue;
        if ((0, chat_command_repo_js_1.clanRepliesSince)(clanId, nowMs - HOUR) >= exports.CLAN_MAX_PER_HOUR) {
            quietWarner.warn(`budget:${clanId}`, `Clan #${clanId}: ${exports.CLAN_MAX_PER_HOUR} chat command replies in the last hour — the rest wait`);
            break;
        }
        const channel = (0, chat_invites_js_1.channelFor)(clanId, req.channelUrl);
        const inGroup = channel.customType !== 'whisper';
        // The group chat: one reply a run, GROUP_MAX_PER_HOUR an hour — the rest wait.
        if (inGroup && (groupTried || (0, chat_command_repo_js_1.channelRepliesSince)(clanId, channel.url, nowMs - HOUR) >= exports.GROUP_MAX_PER_HOUR))
            continue;
        let text;
        try {
            // Several versions; the one least like what the account sent lately goes out.
            const versions = await buildCommandReplyVersions(clanId, req.playerId, req.command, replyLanguage(clanId, req, inGroup), nowMs, {
                channelMax: channel.maxLength, inGroup, rand: opts.random ?? Math.random, ...(opts.countedAt !== undefined ? { countedAt: opts.countedAt } : {}),
            }, chat_variety_js_1.REPLY_VERSIONS);
            const pick = (0, chat_variety_js_1.leastAlike)(versions, (0, chat_variety_js_1.accountRecentTexts)(clanId, opts.scannerChatId, nowMs - chat_variety_js_1.VARIETY_WINDOW_MS));
            if (pick.likeness >= chat_variety_js_1.TOO_ALIKE) {
                // Every version reads as a copy of a recent message: it waits (until
                // the window moves on, or MAX_COMMAND_AGE_MS).
                quietWarner.warn(`alike:${clanId}:${req.command}`, `Clan #${clanId}: the reply to "${req.command}" would repeat a message the scanner account sent in the last 2 hours — it waits`);
                continue;
            }
            text = pick.text;
        }
        catch (err) {
            (0, chat_command_repo_js_1.setCommandRequestStatus)(req.id, 'failed', 'reply-error');
            log.warn({ noAlert: true }, `Clan #${clanId}: the reply to "${req.command}" could not be built: ${String(err)}`);
            continue;
        }
        let token;
        try {
            token = await opts.chatToken();
        }
        catch (err) {
            quietWarner.warn(`token:${clanId}`, `Clan #${clanId}: no chat token for chat command replies yet (the next scan answers): ${String(err)}`);
            return sent;
        }
        if (!token)
            return sent;
        if (tried > 0)
            await sleep(exports.COMMAND_SEND_GAP_MS + Math.round(Math.random() * exports.COMMAND_SEND_JITTER_MS));
        // Muted (the game's text box would be disabled): nothing goes, the command waits.
        const session = opts.chatSession;
        const readMute = session ? () => (opts.muteInfo ?? chat_js_1.myMuteInfo)(session, channel.url) : undefined;
        if (await (0, chat_invites_js_1.mutedBeforeSend)(clanId, readMute, now()))
            return sent;
        if (!(0, chat_command_repo_js_1.reserveCommandSend)(req.id, now()))
            continue;
        tried++;
        answered.add(req.playerId);
        if (inGroup)
            groupTried = true;
        const at = now();
        const outcome = inGroup
            ? await (0, chat_send_js_1.sendGroupCommandReply)({ userId: opts.scannerChatId, token, channel, allowedUrl: (0, chat_command_repo_js_1.commandGroupChannel)(clanId), text, at }, opts.send)
            : await (0, chat_send_js_1.sendCommandReply)({ userId: opts.scannerChatId, token, channel, recipientUserId: req.senderChatId, text, at }, opts.send);
        const muted = await (0, chat_invites_js_1.noteSendOutcome)(clanId, outcome, now(), readMute);
        (0, chat_command_repo_js_1.finishCommandSend)(req.id, outcome, { muted });
        if (muted)
            return sent;
        if (outcome.status === 'sent') {
            sent++;
            log.info(`Clan #${clanId}: answered "${req.command}" for player ${req.playerId} (message ${outcome.messageId})`);
        }
        else if (outcome.status === 'refused') {
            quietWarner.warn(`refused:${clanId}`, `Clan #${clanId}: a chat command reply was refused (${outcome.error}); it is tried again`);
        }
        else {
            quietWarner.warn(`unknown:${clanId}`, `Clan #${clanId}: a chat command reply may or may not have gone out (${outcome.error}) — it is not resent`);
        }
    }
    return sent;
}
const inFlight = new Set();
/**
 * Detect new command messages and answer them. Called after every chat read
 * (the minute poller and each scan). Never throws; one run per clan at a time.
 */
async function processChatCommands(clanId, opts) {
    if (inFlight.has(clanId))
        return '';
    inFlight.add(clanId);
    try {
        const found = detectChatCommands(clanId, opts.scannerChatId, (opts.now ?? Date.now)());
        const sent = await answerChatCommands(clanId, opts);
        return found || sent ? `chat commands: ${found} new, ${sent} answered` : '';
    }
    catch (err) {
        log.warn({ noAlert: true }, `Clan #${clanId}: chat commands failed (nothing else is affected): ${String(err)}`);
        return '';
    }
    finally {
        inFlight.delete(clanId);
    }
}
//# sourceMappingURL=chat-commands.js.map
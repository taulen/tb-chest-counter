"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.milestonesWarningKey = exports.KIND_LETTER = exports.LIST_DAYS = exports.MAX_AGE_MS = exports.MIN_POST_GAP_MS = void 0;
exports.dragonCaps = dragonCaps;
exports.dragonMilestones = dragonMilestones;
exports.findMilestones = findMilestones;
exports.milestoneStep = milestoneStep;
exports.formatMilestonePost = formatMilestonePost;
exports.runLevelMilestones = runLevelMilestones;
exports.previewLevelMilestones = previewLevelMilestones;
const chat_js_1 = require("../game-protocol/chat.js");
const chat_send_js_1 = require("../game-protocol/chat-send.js");
const database_js_1 = require("../data/database.js");
const member_tiers_js_1 = require("../data/member-tiers.js");
const chat_digest_repo_js_1 = require("../data/repositories/chat-digest-repo.js");
const chat_send_state_repo_js_1 = require("../data/repositories/chat-send-state-repo.js");
const level_milestone_repo_js_1 = require("../data/repositories/level-milestone-repo.js");
const static_data_js_1 = require("../game-protocol/static-data.js");
const ttl_cache_js_1 = require("../utils/ttl-cache.js");
const log_buffer_js_1 = require("../utils/log-buffer.js");
const logger_js_1 = require("../utils/logger.js");
const chat_capture_js_1 = require("./chat-capture.js");
const chat_digest_js_1 = require("./chat-digest.js");
const chat_invites_js_1 = require("./chat-invites.js");
const log = (0, logger_js_1.childLogger)('level-milestones');
const HOUR = 3_600_000;
/**
 * At most one level-up message every three hours per clan; what comes up
 * meanwhile goes in the next. (An hour until Nov 29 2026: the scanner account
 * was muted for 24 hours the night before, so every message it sends was made
 * rarer — user's call: "every 2-3 hours MAX".)
 */
exports.MIN_POST_GAP_MS = 3 * HOUR;
/** A level-up not posted within a day of being seen is dropped, never posted late. */
exports.MAX_AGE_MS = 24 * HOUR;
/** How far back Clans → Level-ups in chat lists them. */
exports.LIST_DAYS = 7;
/** The letters the clan writes its levels with ("G8/M8/S7/E8/C35/D284"), in that order. */
exports.KIND_LETTER = {
    guardsmen: 'G', monsters: 'M', specialists: 'S', engineers: 'E', crypts: 'C', dragon: 'D',
};
const KIND_ORDER = ['guardsmen', 'monsters', 'specialists', 'engineers', 'crypts', 'dragon'];
const TIER_KINDS = ['guardsmen', 'monsters', 'specialists', 'engineers', 'crypts'];
/** The Dragon's evolution caps when the game's table isn't on disk (static-data.ts: 20 / 50 / 100 / … / 300). */
const DEFAULT_DRAGON_CAPS = [20, 50, 100, 150, 200, 250];
/**
 * The levels the Dragon can't pass without evolving — the milestone is the
 * first level past one (100 → 101). The last stage's cap is the top: nothing
 * comes after it.
 */
function dragonCaps() {
    const stages = (0, static_data_js_1.cachedGameNames)()?.dragon?.stages;
    const caps = stages ? [...new Set(Object.values(stages).map((s) => s.levelCap).filter((c) => Number.isFinite(c) && c > 0))].sort((a, b) => a - b) : [];
    return caps.length > 1 ? caps.slice(0, -1) : DEFAULT_DRAGON_CAPS;
}
/**
 * The Dragon passing an evolution cap between two daily snapshots of one
 * player (rows in game-day order). Each cap passed is one milestone, dated by
 * the read that saw the new level.
 */
function dragonMilestones(rows, caps) {
    const out = [];
    for (let i = 1; i < rows.length; i++) {
        const prev = rows[i - 1];
        const cur = rows[i];
        if (prev.playerId !== cur.playerId || prev.level === null || cur.level === null || cur.level <= prev.level)
            continue;
        for (const cap of caps) {
            if (prev.level <= cap && cap < cur.level)
                out.push({ playerId: cur.playerId, kind: 'dragon', from: cap, to: cap + 1, at: cur.at });
        }
    }
    return out;
}
const levelOf = (hero) => {
    if (!hero)
        return null;
    try {
        const v = JSON.parse(hero)?.level;
        return typeof v === 'number' && Number.isFinite(v) ? v : null;
    }
    catch {
        return null;
    }
};
/**
 * Every milestone the clan's current members reached since `sinceIso`, from
 * what the scans stored. A level held at a member's first read is never one:
 * it was reached before we looked. `fresh` skips the tiers' minute cache
 * (right after a scan read new research).
 */
function findMilestones(clanId, sinceIso, opts = {}) {
    const db = (0, database_js_1.getDb)();
    const roster = db.prepare('SELECT id, game_player_id AS playerId FROM members WHERE clan_id = ? AND is_active = 1 AND game_player_id IS NOT NULL').all(clanId);
    const playerOf = new Map(roster.map((r) => [r.id, r.playerId]));
    const out = [];
    if (opts.fresh)
        (0, ttl_cache_js_1.invalidate)(`member-tiers:${clanId}`);
    for (const [memberId, t] of (0, member_tiers_js_1.getMemberTiers)(clanId)) {
        const playerId = playerOf.get(memberId);
        if (playerId === undefined)
            continue;
        for (const kind of TIER_KINDS) {
            for (const c of t.changes[kind]) {
                if (c.at >= sinceIso && (c.from === null || c.to > c.from))
                    out.push({ playerId, kind, from: c.from, to: c.to, at: c.at });
            }
        }
    }
    // The Dragon: one snapshot per game day (the day's latest read). A few days
    // before the window, so its first day has a day to compare with.
    const fromDay = new Date(Date.parse(sinceIso) - 4 * 24 * HOUR).toISOString().slice(0, 10);
    const snaps = db.prepare(`SELECT player_id AS playerId, captured_at AS at, hero FROM game_city_snapshots
      WHERE clan_id = ? AND game_date >= ?
        AND player_id IN (SELECT game_player_id FROM members WHERE clan_id = ? AND is_active = 1 AND game_player_id IS NOT NULL)
      ORDER BY player_id, game_date`).all(clanId, fromDay, clanId);
    const dragon = dragonMilestones(snaps.map((s) => ({ playerId: s.playerId, at: s.at, level: levelOf(s.hero) })), dragonCaps());
    for (const m of dragon)
        if (m.at >= sinceIso)
            out.push(m);
    return out;
}
/** The post's header, per language (the clan digest's languages). */
const HEADER = {
    en: 'Congratulations on new levels!',
    es: '¡Enhorabuena por los nuevos niveles!',
    fr: 'Félicitations pour les nouveaux niveaux !',
    ru: 'Поздравляем с новыми уровнями!',
    de: 'Glückwunsch zu den neuen Stufen!',
};
/** "G5 → G6", "D100 → D101", "M1" (a family's first tier). */
function milestoneStep(m) {
    const l = exports.KIND_LETTER[m.kind];
    return m.from === null ? `${l}${m.to}` : `${l}${m.from} → ${l}${m.to}`;
}
const cleanName = (s) => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() || '?';
const fits = (text) => text.length <= chat_send_js_1.MAX_POST_CHARS && Buffer.byteLength(text, 'utf8') <= chat_send_js_1.MAX_POST_BYTES;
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
function formatMilestonePost(entries, language = 'en') {
    const byPlayer = new Map();
    for (const e of [...entries].sort((a, b) => a.at.localeCompare(b.at) || a.id - b.id)) {
        const list = byPlayer.get(e.playerId);
        if (list)
            list.push(e);
        else
            byPlayer.set(e.playerId, [e]);
    }
    const lines = [HEADER[language] ?? HEADER.en];
    const ids = [];
    let members = 0;
    for (const list of byPlayer.values()) {
        const steps = [...list].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.to - b.to);
        const line = `${cleanName(list[0].name)}: ${steps.map(milestoneStep).join(', ')}`;
        if (!fits([...lines, line].join('\n')))
            continue;
        lines.push(line);
        ids.push(...steps.map((s) => s.id));
        members++;
    }
    return { text: members ? lines.join('\n') : '', ids, members };
}
/** Member names by game player id: the roster's spelling (a hand rename included), a departed member's last. */
function memberNames(clanId) {
    const rows = (0, database_js_1.getDb)().prepare(`SELECT id, game_player_id AS playerId, name, is_active AS active FROM members
      WHERE clan_id = ? AND game_player_id IS NOT NULL ORDER BY is_active, last_seen`).all(clanId);
    // Later rows win: the active member, else the most recently seen.
    return new Map(rows.map((r) => [r.playerId, { memberId: r.id, name: r.name, active: r.active === 1 }]));
}
const milestonesWarningKey = (clanId) => `level-milestones:clan:${clanId}`;
exports.milestonesWarningKey = milestonesWarningKey;
const warned = new Set();
function warnOncePerDay(clanId, nowMs, message) {
    const k = `${clanId}:${new Date(nowMs).toISOString().slice(0, 10)}:${message}`;
    if (warned.has(k))
        return;
    warned.add(k);
    log.warn({ resolveKey: (0, exports.milestonesWarningKey)(clanId) }, `Clan #${clanId} level-ups in chat: ${message}`);
}
/**
 * After a scan (its city pass done): record the level-ups it saw, then post
 * what is waiting when every rule allows. Returns a short note for the scan
 * log ('' = nothing to say). Never throws.
 */
async function runLevelMilestones(clanId, opts) {
    try {
        return await runInner(clanId, opts);
    }
    catch (err) {
        log.warn({ noAlert: true }, `Clan #${clanId} level-ups in chat failed (the scan is unaffected): ${String(err)}`);
        return 'level-ups in chat failed';
    }
}
async function runInner(clanId, opts) {
    const now = opts.now ?? Date.now();
    const nowIso = new Date(now).toISOString();
    const settings = (0, level_milestone_repo_js_1.getLevelMilestoneSettings)(clanId);
    if (!settings.enabled || !settings.enabledAt)
        return '';
    // Only what was seen since the switch went on, and not older than a day.
    const oldest = new Date(now - exports.MAX_AGE_MS).toISOString();
    const since = settings.enabledAt > oldest ? settings.enabledAt : oldest;
    const added = (0, level_milestone_repo_js_1.recordMilestones)(clanId, findMilestones(clanId, since, { fresh: true }), nowIso);
    (0, level_milestone_repo_js_1.expireMilestones)(clanId, oldest);
    const names = memberNames(clanId);
    // A member who left before the post is not congratulated (theirs expire).
    const waiting = (0, level_milestone_repo_js_1.pendingMilestones)(clanId).filter((m) => names.get(m.playerId)?.active);
    const seen = added ? `${added} new level-up${added === 1 ? '' : 's'}` : '';
    if (!waiting.length)
        return seen ? `level-ups in chat: ${seen}` : '';
    const note = (why) => `level-ups in chat: ${seen ? `${seen}, ` : ''}${waiting.length} waiting — ${why}`;
    if ((0, chat_send_js_1.chatSendingDisabled)())
        return note('sending is disabled (CHAT_SEND_DISABLED)');
    const pausedUntil = (0, chat_send_state_repo_js_1.chatPausedUntil)(clanId, now);
    if (pausedUntil !== null)
        return note(`the game muted the scanner account's chat until ${new Date(pausedUntil).toISOString()}`);
    const last = (0, level_milestone_repo_js_1.lastMilestonePostAt)(clanId);
    if (last !== null && now - last < exports.MIN_POST_GAP_MS)
        return note(`the next message may go at ${new Date(last + exports.MIN_POST_GAP_MS).toISOString()}`);
    const target = (0, chat_digest_js_1.resolveTargetChannel)(settings, (0, chat_digest_repo_js_1.getPostableChannels)(clanId));
    if (!target) {
        const who = opts.client.nickname || 'the scanner account';
        warnOncePerDay(clanId, now, settings.channelName || settings.channelUrl
            ? `${who} is not a member of the group chat "${settings.channelName || settings.channelUrl}" — add the account to it, or pick another chat`
            : 'no group chat is picked');
        return note('the account is not in the chosen chat');
    }
    try {
        (0, chat_send_js_1.assertPostableChannel)(target);
    }
    catch (err) {
        warnOncePerDay(clanId, now, `refused: ${err.message}`);
        return note(`refused: ${err.message}`);
    }
    if (!settings.channelUrl)
        (0, level_milestone_repo_js_1.pinLevelMilestoneChannel)(clanId, target.url, target.name, nowIso);
    const { text, ids, members } = formatMilestonePost(waiting.map((m) => ({ ...m, name: names.get(m.playerId)?.name ?? '?', at: m.seenAt })), settings.language);
    if (!ids.length)
        return note('nothing fits in one message');
    // Muted (the game's text box would be disabled): nothing goes; they wait for the next message.
    const muteSession = (0, chat_capture_js_1.chatSessionFor)(clanId);
    const readMute = muteSession ? () => (0, chat_js_1.myMuteInfo)(muteSession, target.url) : undefined;
    if (await (0, chat_invites_js_1.mutedBeforeSend)(clanId, readMute, now))
        return note("the game has the scanner account's chat muted");
    const reserved = (0, level_milestone_repo_js_1.reserveMilestonePost)({ clanId, channelUrl: target.url, channelName: target.name, text, milestoneIds: ids, minGapMs: exports.MIN_POST_GAP_MS }, now);
    if ('blocked' in reserved)
        return note(reserved.blocked);
    let token;
    try {
        token = await opts.client.chatToken();
    }
    catch (err) {
        // Nothing went out: a verified failure (they wait for the next message).
        (0, level_milestone_repo_js_1.finishMilestonePost)(reserved.id, { status: 'failed', error: `no chat token: ${String(err)}` });
        return note('no chat token');
    }
    const outcome = await (0, chat_send_js_1.postToGroupChat)({ userId: opts.client.suid, token, channel: target, text }, opts.send);
    await (0, chat_invites_js_1.noteSendOutcome)(clanId, outcome, now, readMute);
    if (outcome.status === 'sent') {
        (0, level_milestone_repo_js_1.finishMilestonePost)(reserved.id, outcome);
        (0, log_buffer_js_1.resolveEntries)((0, exports.milestonesWarningKey)(clanId));
        log.info(`Clan #${clanId} level-ups posted to "${target.name}" (${ids.length} for ${members} member${members === 1 ? '' : 's'}, message ${outcome.messageId})`);
        return `level-ups in chat: posted ${ids.length} to "${target.name}"`;
    }
    if (outcome.status === 'refused') {
        const givenUp = (0, level_milestone_repo_js_1.finishMilestonePost)(reserved.id, { status: 'failed', error: outcome.error });
        if (givenUp) {
            // Their last try: these are lost — always worth a look.
            warnOncePerDay(clanId, now, `${givenUp} level-up${givenUp === 1 ? '' : 's'} given up after ${level_milestone_repo_js_1.MAX_MILESTONE_ATTEMPTS} tries: ${outcome.error}`);
        }
        else if (outcome.dropped) {
            // The connection fell twice before the message went out (the transport
            // already reconnected once): nothing was sent and the next scan tries
            // again — a record, not a call to action (Dec 12 2026).
            log.warn({ noAlert: true }, `Clan #${clanId} level-ups in chat: not posted this time, the next scan tries again: ${outcome.error}`);
        }
        else {
            warnOncePerDay(clanId, now, `not posted: ${outcome.error}`);
        }
        return `level-ups in chat refused: ${outcome.error}`;
    }
    (0, level_milestone_repo_js_1.finishMilestonePost)(reserved.id, { status: 'unknown', error: outcome.error });
    warnOncePerDay(clanId, now, `may or may not have been posted (${outcome.error}) — it will not be resent`);
    return `level-ups in chat outcome unknown: ${outcome.error}`;
}
function listStatus(status, postStatus) {
    if (status === 'pending')
        return 'waiting';
    if (status === 'expired')
        return 'expired';
    if (postStatus === 'sent')
        return 'posted';
    if (postStatus === 'unknown')
        return 'unknown';
    return 'sending';
}
/**
 * The settings page's view (never sends): the last LIST_DAYS days' level-ups
 * — recorded ones with their outcome, and those seen while the switch was off
 * — and what a message with them would say.
 */
function previewLevelMilestones(clanId, now = Date.now()) {
    const since = new Date(now - exports.LIST_DAYS * 24 * HOUR).toISOString();
    const settings = (0, level_milestone_repo_js_1.getLevelMilestoneSettings)(clanId);
    const names = memberNames(clanId);
    const key = (m) => `${m.playerId}:${m.kind}:${m.to}`;
    const items = new Map();
    for (const r of (0, level_milestone_repo_js_1.recentMilestones)(clanId, since)) {
        const who = names.get(r.playerId);
        items.set(key(r), {
            at: r.seenAt, playerId: r.playerId, memberId: who?.memberId ?? null, player: who?.name ?? null, kind: r.kind,
            step: milestoneStep(r), status: listStatus(r.status, r.postStatus), from: r.from, to: r.to,
        });
    }
    for (const m of findMilestones(clanId, since)) {
        if (items.has(key(m)))
            continue;
        const who = names.get(m.playerId);
        // Seen while on but not recorded yet: the next scan records it.
        const off = !settings.enabled || !settings.enabledAt || m.at < settings.enabledAt;
        items.set(key(m), {
            at: m.at, playerId: m.playerId, memberId: who?.memberId ?? null, player: who?.name ?? null, kind: m.kind,
            step: milestoneStep(m), status: off ? 'off' : 'waiting', from: m.from, to: m.to,
        });
    }
    const list = [...items.values()].sort((a, b) => b.at.localeCompare(a.at));
    const { text, ids } = formatMilestonePost(list.map((m, i) => ({ id: i, playerId: m.playerId, name: m.player ?? '?', kind: m.kind, from: m.from, to: m.to, at: m.at })), settings.language);
    return {
        items: list.map(({ from: _f, to: _t, ...rest }) => rest),
        text,
        shown: ids.length,
        total: list.length,
        chars: text.length,
        maxChars: chat_send_js_1.MAX_POST_CHARS,
    };
}
//# sourceMappingURL=level-milestones.js.map
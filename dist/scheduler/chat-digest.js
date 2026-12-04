"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.digestWarningKey = exports.POST_LATE_LIMIT_MS = exports.COVERAGE_MAX_GAP_H = void 0;
exports.digestDayLabel = digestDayLabel;
exports.formatChatDigest = formatChatDigest;
exports.digestSchedule = digestSchedule;
exports.coverageOf = coverageOf;
exports.completedScanTimes = completedScanTimes;
exports.digestRows = digestRows;
exports.resolveTargetChannel = resolveTargetChannel;
exports.runChatDigest = runChatDigest;
exports.previewChatDigest = previewChatDigest;
const chat_js_1 = require("../game-protocol/chat.js");
const chat_send_js_1 = require("../game-protocol/chat-send.js");
const chest_repo_js_1 = require("../data/repositories/chest-repo.js");
const chat_digest_repo_js_1 = require("../data/repositories/chat-digest-repo.js");
const database_js_1 = require("../data/database.js");
const chat_send_state_repo_js_1 = require("../data/repositories/chat-send-state-repo.js");
const chat_invites_js_1 = require("./chat-invites.js");
const game_day_js_1 = require("../utils/game-day.js");
const gift_time_js_1 = require("../utils/gift-time.js");
const log_buffer_js_1 = require("../utils/log-buffer.js");
const logger_js_1 = require("../utils/logger.js");
const chat_capture_js_1 = require("./chat-capture.js");
const log = (0, logger_js_1.childLogger)('chat-digest');
/**
 * A scan gap longer than this inside the digest's day may have lost chests —
 * noted on the preview and in the log, never a reason to hold the post back
 * (Dec 4 2026, user: "unless there have been no gifts registered on a game day,
 * it should be sent"). It is a gift's life, not a scan interval: a chest earned
 * in a shorter gap is still on the Gifts tab at the next scan and is dated by
 * the game's own arrival time (effective_at), so it lands on its own day. Until
 * then a gap over 3 h skipped the day, and a 4.8 h one held back a complete day.
 */
exports.COVERAGE_MAX_GAP_H = gift_time_js_1.GIFT_LIFETIME_MS / 3_600_000;
/**
 * How late after its post time a day's digest may still go out (the first scan
 * after 17:30 normally posts it within the hour). Past this the day is skipped:
 * the leaders have likely posted it by hand, or the clan has moved on.
 */
exports.POST_LATE_LIMIT_MS = 6 * 3600_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const DIGEST_TEXTS = {
    en: {
        locale: 'en-US',
        title: (date) => `Daily Digest — ${date}`,
        top: (n) => `Our top ${n} crypters`,
        chests: { one: 'chest', other: 'chests' },
        months: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
        day: (d, m) => `${d} ${m}`,
    },
    es: {
        locale: 'es-ES',
        title: (date) => `Resumen diario — ${date}`,
        top: (n) => `Nuestros ${n} mejores exploradores de criptas`,
        chests: { one: 'cofre', other: 'cofres' },
        months: ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'],
        day: (d, m) => `${d} de ${m}`,
    },
    fr: {
        locale: 'fr-FR',
        title: (date) => `Résumé du jour — ${date}`,
        top: (n) => `Nos ${n} meilleurs explorateurs de cryptes`,
        chests: { one: 'coffre', other: 'coffres' },
        months: ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'],
        day: (d, m) => `${d} ${m}`,
    },
    ru: {
        locale: 'ru-RU',
        title: (date) => `Итоги дня — ${date}`,
        top: (n) => `Наши лучшие ${n} по склепам`,
        chests: { one: 'сундук', few: 'сундука', many: 'сундуков', other: 'сундука' },
        months: ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'],
        day: (d, m) => `${d} ${m}`,
    },
    de: {
        locale: 'de-DE',
        title: (date) => `Tagesübersicht — ${date}`,
        top: (n) => `Unsere Top ${n} Gruftjäger`,
        chests: { one: 'Truhe', other: 'Truhen' },
        months: ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'],
        day: (d, m) => `${d}. ${m}`,
    },
};
/** "2026-11-15" → "15 November" (the game day, as the hand-written digest dates it), in the post's language. */
function digestDayLabel(gameDate, language = 'en') {
    const tx = DIGEST_TEXTS[language] ?? DIGEST_TEXTS.en;
    const [, m, d] = gameDate.split('-').map(Number);
    return tx.day(d, tx.months[(m ?? 1) - 1] ?? '').trim();
}
/** A name on one line: no line breaks or control characters smuggled into the post. */
const cleanName = (s) => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() || '?';
const fits = (text) => text.length <= chat_send_js_1.MAX_POST_CHARS && Buffer.byteLength(text, 'utf8') <= chat_send_js_1.MAX_POST_BYTES;
/**
 * The post, as CWB writes it by hand:
 *
 *   Daily Digest — 15 November
 *   Our top 20 crypters
 *    1) Princess of Chaos ··· 35 chests (5,815)
 *    2) jass ················ 13 chests (3,560)
 *
 * Names are padded with middle dots to 20 characters (at least two dots), so
 * the counts line up roughly in the game's proportional font. The whole post
 * never exceeds the hand-written one's size (MAX_POST_CHARS / MAX_POST_BYTES):
 * longer names shorten the dot leaders first, then the names themselves
 * ("…"), and only then are entries dropped from the bottom. Never split.
 */
function formatChatDigest(rows, gameDate, entries, language = 'en') {
    const tx = DIGEST_TEXTS[language] ?? DIGEST_TEXTS.en;
    // The language's own number grouping ("5.815", "5 815") — unless it costs
    // entries (a French narrow no-break space is 3 bytes against the size cap):
    // then the plain grouping, which never does.
    const local = layout(rows, gameDate, entries, language, tx.locale);
    if (tx.locale === 'en-US')
        return local;
    const plain = layout(rows, gameDate, entries, language, 'en-US');
    return plain.shown > local.shown ? plain : local;
}
function layout(rows, gameDate, entries, language, numberLocale) {
    const tx = DIGEST_TEXTS[language] ?? DIGEST_TEXTS.en;
    const list = rows.slice(0, Math.max(0, entries)).map((r) => ({ ...r, name: cleanName(r.name) }));
    const num = new Intl.NumberFormat(numberLocale);
    const plural = new Intl.PluralRules(tx.locale);
    const head = (n) => [tx.title(digestDayLabel(gameDate, language)), tx.top(n)];
    const render = (n, width, minDots, maxName) => {
        const lines = head(n);
        list.slice(0, n).forEach((r, i) => {
            const chars = [...r.name];
            const name = chars.length > maxName ? `${chars.slice(0, Math.max(1, maxName - 1)).join('')}…` : r.name;
            const dots = '·'.repeat(Math.max(minDots, width - [...name].length));
            const word = tx.chests[plural.select(r.chests)] ?? tx.chests.other;
            const chests = `${num.format(r.chests)} ${word}`;
            lines.push(`${String(i + 1).padStart(2)}) ${name} ${dots} ${chests} (${num.format(r.points)})`);
        });
        return lines.join('\n');
    };
    if (!list.length)
        return { text: '', shown: 0 };
    for (let n = list.length; n >= 1; n--) {
        // 1. The hand-written layout.
        let text = render(n, 20, 2, Infinity);
        if (fits(text))
            return { text, shown: n };
        // 2. Shorter dot leaders.
        for (let width = 19; width >= 0; width--) {
            text = render(n, width, 1, Infinity);
            if (fits(text))
                return { text, shown: n };
        }
        // 3. Shorter names.
        for (let maxName = 20; maxName >= 8; maxName--) {
            text = render(n, 0, 1, maxName);
            if (fits(text))
                return { text, shown: n };
        }
        // 4. One entry fewer (the loop).
    }
    return { text: '', shown: 0 };
}
/** The digest day a moment belongs to: the game day that closed last. */
function digestSchedule(nowMs, rolloverUtcHour, postUtcMinute) {
    const sentGameDate = (0, game_day_js_1.gameDateFor)(nowMs, rolloverUtcHour);
    const dayEndMs = Date.parse(`${sentGameDate}T00:00:00Z`) + rolloverUtcHour * HOUR;
    const dayStartMs = dayEndMs - DAY;
    const offsetMin = (((postUtcMinute - rolloverUtcHour * 60) % 1440) + 1440) % 1440;
    return {
        gameDate: (0, game_day_js_1.gameDateFor)(dayStartMs, rolloverUtcHour),
        sentGameDate,
        dayStartMs,
        dayEndMs,
        postAtMs: dayEndMs + offsetMin * 60_000,
    };
}
/**
 * How well the scans covered a day: from the day's start through every scan
 * inside it to the first after it closed. A chest earned in the day is lost
 * only if no scan came within a gift's life of it, so the scan BEFORE the day
 * does not matter. `waiting` = the day's closing scan hasn't finished yet;
 * `gap` = some stretch was longer than the limit, so chests may be missing.
 */
function coverageOf(completedMs, dayStartMs, dayEndMs, maxGapH = exports.COVERAGE_MAX_GAP_H) {
    const times = [...completedMs].sort((a, b) => a - b);
    const after = times.find((t) => t >= dayEndMs);
    if (after === undefined)
        return { ok: false, waiting: true, maxGapMs: 0, reason: "the day's closing scan has not run yet", code: 'waiting' };
    const points = [dayStartMs, ...times.filter((t) => t >= dayStartMs && t < dayEndMs), after];
    let maxGapMs = 0;
    for (let i = 1; i < points.length; i++)
        maxGapMs = Math.max(maxGapMs, points[i] - points[i - 1]);
    if (maxGapMs > maxGapH * HOUR) {
        return { ok: false, waiting: false, maxGapMs, reason: `a ${(maxGapMs / HOUR).toFixed(1)} h gap between scans (more than ${maxGapH} h)`, code: 'gap' };
    }
    return { ok: true, waiting: false, maxGapMs, reason: null, code: 'ok' };
}
/** Completed (non-import) scans of a clan around a day, as epoch ms. */
function completedScanTimes(clanId, fromMs, toMs) {
    return (0, database_js_1.getDb)().prepare(`SELECT completed_at FROM scan_sessions
      WHERE clan_id = ? AND status = 'completed' AND trigger_source <> 'import' AND completed_at IS NOT NULL
        AND completed_at >= ? AND completed_at <= ?`).all(clanId, new Date(fromMs).toISOString(), new Date(toMs).toISOString())
        .map((r) => Date.parse(r.completed_at))
        .filter((t) => Number.isFinite(t));
}
/** The day's ranking: every member's chests and points (the Discord digest's numbers). */
function digestRows(clanId, dayStartMs, dayEndMs) {
    return (0, chest_repo_js_1.getDailyDigestData)(new Date(dayStartMs).toISOString(), new Date(dayEndMs).toISOString(), clanId)
        .topContributors.map((r) => ({ name: r.memberName, chests: r.chests, points: r.points }));
}
/** The group chat a clan's settings point at, among the chats its scanner account is in. */
function resolveTargetChannel(settings, channels) {
    if (settings.channelUrl)
        return channels.find((c) => c.url === settings.channelUrl) ?? null;
    const name = settings.channelName.trim();
    return name ? channels.find((c) => c.name.trim() === name) ?? null : null;
}
/** The warning key a resolved post clears (System → Needs attention). */
const digestWarningKey = (clanId) => `chat-digest:clan:${clanId}`;
exports.digestWarningKey = digestWarningKey;
// One warning per clan per digest day for a condition that repeats every scan.
const warnedDays = new Set();
function warnOncePerDay(clanId, gameDate, message) {
    const k = `${clanId}:${gameDate}:${message}`;
    if (warnedDays.has(k))
        return;
    warnedDays.add(k);
    log.warn({ resolveKey: (0, exports.digestWarningKey)(clanId) }, `Clan #${clanId} chat digest (${gameDate}): ${message}`);
}
/**
 * After a scan: refresh which group chats the scanner account is in, then post
 * the closed day's digest if it is due (or an admin asked for a test post) and
 * every rule allows it. Returns a short note for the scan log ('' = nothing to
 * say). Never throws.
 */
async function runChatDigest(clanId, opts) {
    try {
        return await runChatDigestInner(clanId, opts);
    }
    catch (err) {
        log.warn({ noAlert: true }, `Clan #${clanId} chat digest failed (the scan is unaffected): ${String(err)}`);
        return 'chat digest failed';
    }
}
async function runChatDigestInner(clanId, opts) {
    const now = opts.now ?? Date.now();
    let settings = (0, chat_digest_repo_js_1.getChatDigestSettings)(clanId);
    const test = settings.testRequestedAt !== null;
    if (!settings.enabled && !test)
        return '';
    const done = (note) => {
        if (test)
            (0, chat_digest_repo_js_1.clearTestRequest)(clanId);
        return note;
    };
    if ((0, chat_send_js_1.chatSendingDisabled)())
        return done('chat digest: sending is disabled (CHAT_SEND_DISABLED)');
    // Which group chats the scanner account is in — the only ones it may post into.
    const list = opts.listGroupChats ?? (async () => {
        const session = (0, chat_capture_js_1.chatSessionFor)(clanId);
        return session ? (0, chat_js_1.listChannels)(session, [...chat_send_js_1.POSTABLE_TYPES]) : null;
    });
    try {
        const channels = await list();
        if (channels)
            (0, chat_digest_repo_js_1.setPostableChannels)(clanId, channels, { userId: opts.client.suid, name: opts.client.nickname }, new Date(now).toISOString());
    }
    catch (err) {
        log.warn({ noAlert: true }, `Clan #${clanId} chat digest: could not list the account's group chats: ${String(err)}`);
    }
    // Posts with the first scan after the daily reset (user, Nov 2026: no
    // user-set time) — coverage below waits for that closing scan.
    const sch = digestSchedule(now, opts.rolloverUtcHour, opts.rolloverUtcHour * 60);
    if (!test && now < sch.postAtMs)
        return '';
    // Too late for this day: switching the digest on (or a long outage) must
    // never post a stale day — on Nov 17 2026, enabling it at midday posted the
    // 15 November digest the leaders had already posted by hand the evening
    // before. The next day posts on time. An admin's test post is exempt.
    if (!test && now > sch.postAtMs + exports.POST_LATE_LIMIT_MS)
        return '';
    // The game has the scanner account muted (chat-send-state-repo.ts): a post
    // would be refused, and trying only adds to it. A later scan posts it.
    const pausedUntil = (0, chat_send_state_repo_js_1.chatPausedUntil)(clanId, now);
    if (pausedUntil !== null) {
        return test ? done(`chat digest test not sent: the game muted the scanner account's chat until ${new Date(pausedUntil).toISOString()}`) : '';
    }
    const blocked = (0, chat_digest_repo_js_1.attemptBlocker)(clanId, sch.gameDate, sch.sentGameDate);
    if (blocked)
        return test ? done(`chat digest test not sent: ${blocked.message}`) : '';
    // Scan gaps never hold the post back (a day with chests is posted); only the
    // scheduled post waits for the day's closing scan — one sent by hand goes regardless.
    const coverage = coverageOf(completedScanTimes(clanId, sch.dayStartMs, now), sch.dayStartMs, sch.dayEndMs);
    if (coverage.waiting && !test)
        return '';
    const gapNote = coverage.code === 'gap' ? ` — ${coverage.reason}, so some chests may be missing` : '';
    const target = resolveTargetChannel(settings, (0, chat_digest_repo_js_1.getPostableChannels)(clanId));
    if (!target) {
        const who = opts.client.nickname || 'the scanner account';
        warnOncePerDay(clanId, sch.gameDate, `${who} is not a member of the group chat "${settings.channelName || settings.channelUrl}" — add the account to it, or pick another chat`);
        return done('chat digest: the account is not in the chosen chat');
    }
    try {
        (0, chat_send_js_1.assertPostableChannel)(target);
    }
    catch (err) {
        warnOncePerDay(clanId, sch.gameDate, `refused: ${err.message}`);
        return done(`chat digest refused: ${err.message}`);
    }
    if (!settings.channelUrl) {
        // Seeded by name: pin the resolved chat, so a renamed chat can't redirect the post.
        settings = (0, chat_digest_repo_js_1.saveChatDigestSettings)(clanId, { ...settings, channelUrl: target.url, channelName: target.name });
    }
    const rows = opts.rows ? opts.rows(sch.dayStartMs, sch.dayEndMs) : digestRows(clanId, sch.dayStartMs, sch.dayEndMs);
    const { text, shown } = formatChatDigest(rows, sch.gameDate, settings.entries, settings.language);
    if (!shown)
        return test ? done('chat digest test not sent: nothing collected that day') : '';
    // Muted (the game's text box would be disabled): nothing goes; a later scan posts it.
    const muteSession = (0, chat_capture_js_1.chatSessionFor)(clanId);
    const readMute = muteSession ? () => (0, chat_js_1.myMuteInfo)(muteSession, target.url) : undefined;
    if (await (0, chat_invites_js_1.mutedBeforeSend)(clanId, readMute, now)) {
        return test ? done('chat digest test not sent: the game has the scanner account\'s chat muted') : '';
    }
    const reserved = (0, chat_digest_repo_js_1.reserveDigestPost)({
        clanId, gameDate: sch.gameDate, sentGameDate: sch.sentGameDate, channelUrl: target.url, channelName: target.name,
        text, trigger: test ? 'test' : 'scheduled',
    }, new Date(now).toISOString());
    if ('blocked' in reserved)
        return done(`chat digest not sent: ${reserved.blocked}`);
    let token;
    try {
        token = await opts.client.chatToken();
    }
    catch (err) {
        // Nothing went out: a verified failure (one retry on a later scan).
        (0, chat_digest_repo_js_1.finishDigestPost)(reserved.id, { status: 'failed', error: `no chat token: ${String(err)}` });
        warnOncePerDay(clanId, sch.gameDate, `not posted: no chat token (${String(err)})`);
        return done('chat digest failed: no chat token');
    }
    const outcome = await (0, chat_send_js_1.postToGroupChat)({ userId: opts.client.suid, token, channel: target, text }, opts.send);
    await (0, chat_invites_js_1.noteSendOutcome)(clanId, outcome, now, readMute);
    if (outcome.status === 'sent') {
        (0, chat_digest_repo_js_1.finishDigestPost)(reserved.id, outcome);
        (0, log_buffer_js_1.resolveEntries)((0, exports.digestWarningKey)(clanId));
        log.info(`Clan #${clanId} chat digest for ${sch.gameDate} posted to "${target.name}" (${shown} entries, message ${outcome.messageId})${gapNote}`);
        return done(`chat digest posted to "${target.name}"`);
    }
    if (outcome.status === 'refused') {
        (0, chat_digest_repo_js_1.finishDigestPost)(reserved.id, { status: 'failed', error: outcome.error });
        warnOncePerDay(clanId, sch.gameDate, `not posted: ${outcome.error}`);
        return done(`chat digest refused: ${outcome.error}`);
    }
    (0, chat_digest_repo_js_1.finishDigestPost)(reserved.id, { status: 'unknown', error: outcome.error });
    warnOncePerDay(clanId, sch.gameDate, `may or may not have been posted (${outcome.error}) — it will not be resent`);
    return done(`chat digest outcome unknown: ${outcome.error}`);
}
/** What the next post would say, for the settings page (never sends). */
function previewChatDigest(clanId, rolloverUtcHour, now = Date.now()) {
    const settings = (0, chat_digest_repo_js_1.getChatDigestSettings)(clanId);
    const sch = digestSchedule(now, rolloverUtcHour, rolloverUtcHour * 60);
    const { text, shown } = formatChatDigest(digestRows(clanId, sch.dayStartMs, sch.dayEndMs), sch.gameDate, settings.entries, settings.language);
    return {
        gameDate: sch.gameDate,
        postAt: new Date(sch.postAtMs).toISOString(),
        text,
        shown,
        chars: text.length,
        bytes: Buffer.byteLength(text, 'utf8'),
        maxChars: chat_send_js_1.MAX_POST_CHARS,
        maxBytes: chat_send_js_1.MAX_POST_BYTES,
        blocked: (0, chat_digest_repo_js_1.attemptBlocker)(clanId, sch.gameDate, sch.sentGameDate),
        coverage: coverageOf(completedScanTimes(clanId, sch.dayStartMs, now), sch.dayStartMs, sch.dayEndMs),
    };
}
//# sourceMappingURL=chat-digest.js.map
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.TOO_ALIKE = exports.REPLY_VERSIONS = exports.VARIETY_WINDOW_MS = void 0;
exports.textShape = textShape;
exports.likeness = likeness;
exports.leastAlike = leastAlike;
exports.accountRecentTexts = accountRecentTexts;
/**
 * How alike two chat messages read (docs/chat-commands.md#every-reply-worded-differently).
 *
 * The scanner account sends many messages of the same kinds, and repeated
 * text is a spam signal: the game muted the account twice in Nov 2026, and
 * tbclanportal (Dec 2026) found the same. A chat command reply is drawn in
 * several versions (chat-command-variants.ts); the one least like what the
 * account sent in the last VARIETY_WINDOW_MS goes out — and when even that one
 * reads as a copy (TOO_ALIKE), it waits until the window has moved on.
 *
 * "Alike" is the text's shape: lower case, every number one mark (the figures
 * differ every time, the words are what repeats), compared as pairs of words
 * and punctuation marks (the Dice coefficient: 1 = the same words in the same
 * order, 0 = nothing shared).
 */
const database_js_1 = require("../data/database.js");
const chat_send_js_1 = require("../game-protocol/chat-send.js");
/** How far back the account's own messages count. */
exports.VARIETY_WINDOW_MS = 2 * 3600_000;
/** How many versions of a reply are drawn to pick from. */
exports.REPLY_VERSIONS = 8;
/** At least this alike to a recent message, a reply reads as a copy: it waits. */
exports.TOO_ALIKE = 0.9;
/** The text with its numbers masked, lower case, spaces collapsed. */
function textShape(text) {
    return String(text ?? '').normalize('NFC').toLowerCase()
        .replace(/\d+(?:[.,  ' ]\d+)*/gu, '#')
        .replace(/\s+/gu, ' ')
        .trim();
}
/** Word pairs of a shape; each punctuation mark is a word too (" · " and ", " read differently). */
function wordPairs(shape) {
    const words = shape.match(/[\p{L}\p{N}#]+|[^\s\p{L}\p{N}#]/gu) ?? [];
    const pairs = new Map();
    const add = (k) => pairs.set(k, (pairs.get(k) ?? 0) + 1);
    if (words.length < 2)
        words.forEach(add);
    for (let i = 1; i < words.length; i++)
        add(`${words[i - 1]} ${words[i]}`);
    return pairs;
}
/** How alike two messages read, 0–1 (1: the same shape). */
function likeness(a, b) {
    const sa = textShape(a);
    const sb = textShape(b);
    if (sa === sb)
        return 1;
    const pa = wordPairs(sa);
    const pb = wordPairs(sb);
    let shared = 0;
    let total = 0;
    for (const [k, n] of pa) {
        shared += Math.min(n, pb.get(k) ?? 0);
        total += n;
    }
    for (const n of pb.values())
        total += n;
    return total ? (2 * shared) / total : 0;
}
/**
 * The candidate least like any of `recent`, and how alike it is to the
 * closest one (0 when there is nothing recent). Ties keep the earlier
 * candidate.
 */
function leastAlike(candidates, recent) {
    let best = { text: candidates[0] ?? '', likeness: Infinity };
    for (const text of candidates) {
        let worst = 0;
        for (const r of recent) {
            worst = Math.max(worst, likeness(text, r));
            if (worst >= best.likeness)
                break;
        }
        if (worst < best.likeness)
            best = { text, likeness: worst };
    }
    return { text: best.text, likeness: Number.isFinite(best.likeness) ? best.likeness : 0 };
}
/**
 * What the scanner account (`chatUserId`) sent since `sinceMs`, in any chat of
 * any clan it scans: its messages the chat sync read back (every clan on the
 * same account), and what this process sent that the sync hasn't read yet.
 */
function accountRecentTexts(clanId, chatUserId, sinceMs) {
    const read = (0, database_js_1.getDb)().prepare(`SELECT m.message FROM chat_messages m
       JOIN clan_scan_accounts a ON a.clan_id = m.clan_id AND a.player_id = m.sender_player_id
      WHERE (a.clan_id = ? OR a.clan_id IN (SELECT b.clan_id FROM clan_scan_accounts x JOIN clan_scan_accounts b ON b.account = x.account
                                              WHERE x.clan_id = ?))
        AND m.sender_id = ? AND m.created_at >= ?`).all(clanId, clanId, chatUserId, sinceMs);
    return [...new Set([...read.map((r) => r.message ?? ''), ...(0, chat_send_js_1.sentTextsSince)(chatUserId, sinceMs)].filter(Boolean))];
}
//# sourceMappingURL=chat-variety.js.map
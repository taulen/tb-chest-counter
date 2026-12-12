"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MAX_MILESTONE_ATTEMPTS = exports.MILESTONE_KINDS = void 0;
exports.getLevelMilestoneSettings = getLevelMilestoneSettings;
exports.saveLevelMilestoneSettings = saveLevelMilestoneSettings;
exports.pinLevelMilestoneChannel = pinLevelMilestoneChannel;
exports.recordMilestones = recordMilestones;
exports.pendingMilestones = pendingMilestones;
exports.expireMilestones = expireMilestones;
exports.recentMilestones = recentMilestones;
exports.lastMilestonePostAt = lastMilestonePostAt;
exports.reserveMilestonePost = reserveMilestonePost;
exports.finishMilestonePost = finishMilestonePost;
exports.recentMilestonePosts = recentMilestonePosts;
/**
 * Level-ups in chat (v146, docs/level-milestones.md): per-clan settings, every
 * milestone seen (one row per member per milestone ever — the unique key is
 * what makes "posted once" hold), and every message, reserved as `sending`
 * BEFORE it goes out so a crash or redeploy can't repeat it.
 */
const database_js_1 = require("../database.js");
const chat_digest_repo_js_1 = require("./chat-digest-repo.js");
/** G / M / S / E tiers, the crypt level and the Dragon. */
exports.MILESTONE_KINDS = ['guardsmen', 'monsters', 'specialists', 'engineers', 'crypts', 'dragon'];
/** Sends for one milestone: the first, and one retry after a VERIFIED failure. */
exports.MAX_MILESTONE_ATTEMPTS = 2;
/** A clan's settings; a clan never configured is off. */
function getLevelMilestoneSettings(clanId) {
    const r = (0, database_js_1.getDb)().prepare('SELECT * FROM level_milestone_settings WHERE clan_id = ?').get(clanId);
    if (!r)
        return { clanId, enabled: false, enabledAt: null, channelUrl: null, channelName: '', language: 'en' };
    return {
        clanId,
        enabled: r.enabled === 1,
        enabledAt: r.enabled_at,
        channelUrl: r.channel_url,
        channelName: r.channel_name,
        language: (0, chat_digest_repo_js_1.isDigestLanguage)(r.language) ? r.language : 'en',
    };
}
/**
 * Save the admins' choices. Only stores — saving never posts. Switching on
 * stamps `enabled_at`: level-ups seen before it are never posted.
 */
function saveLevelMilestoneSettings(clanId, s, now = new Date().toISOString()) {
    const before = getLevelMilestoneSettings(clanId);
    const enabledAt = s.enabled ? (before.enabled && before.enabledAt ? before.enabledAt : now) : before.enabledAt;
    (0, database_js_1.getDb)().prepare(`INSERT INTO level_milestone_settings (clan_id, enabled, enabled_at, channel_url, channel_name, language, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (clan_id) DO UPDATE SET
       enabled = excluded.enabled, enabled_at = excluded.enabled_at, channel_url = excluded.channel_url,
       channel_name = excluded.channel_name, language = excluded.language, updated_at = excluded.updated_at`).run(clanId, s.enabled ? 1 : 0, enabledAt, s.channelUrl, s.channelName, s.language, now);
    return getLevelMilestoneSettings(clanId);
}
/** Pin the chat a name resolved to, so a renamed chat can't redirect the post. */
function pinLevelMilestoneChannel(clanId, channelUrl, channelName, now = new Date().toISOString()) {
    (0, database_js_1.getDb)().prepare('UPDATE level_milestone_settings SET channel_url = ?, channel_name = ?, updated_at = ? WHERE clan_id = ?')
        .run(channelUrl, channelName, now, clanId);
}
/**
 * Record milestones as seen. A member's milestone is recorded once, ever: a
 * second sighting (the next scan sees the same change) changes nothing.
 * Returns how many were new.
 */
function recordMilestones(clanId, found, now = new Date().toISOString()) {
    if (!found.length)
        return 0;
    const db = (0, database_js_1.getDb)();
    const ins = db.prepare(`INSERT OR IGNORE INTO level_milestones (clan_id, player_id, kind, from_level, to_level, seen_at, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`);
    let n = 0;
    db.transaction(() => {
        for (const m of found)
            n += ins.run(clanId, m.playerId, m.kind, m.from, m.to, m.at, now).changes;
    })();
    return n;
}
const toMilestone = (r) => ({
    id: r.id, clanId: r.clan_id, playerId: r.player_id, kind: r.kind, from: r.from_level, to: r.to_level,
    seenAt: r.seen_at, status: r.status, postId: r.post_id, attempts: r.attempts,
});
/** Milestones still waiting for a post, oldest first. */
function pendingMilestones(clanId) {
    return (0, database_js_1.getDb)().prepare("SELECT * FROM level_milestones WHERE clan_id = ? AND status = 'pending' ORDER BY seen_at, id").all(clanId).map(toMilestone);
}
/** Waiting milestones seen before `cutoffIso` are too old to post: they are never sent. Returns how many. */
function expireMilestones(clanId, cutoffIso) {
    return (0, database_js_1.getDb)().prepare("UPDATE level_milestones SET status = 'expired' WHERE clan_id = ? AND status = 'pending' AND seen_at < ?").run(clanId, cutoffIso).changes;
}
/** A clan's milestones seen since `sinceIso`, newest first, with their post's outcome. */
function recentMilestones(clanId, sinceIso) {
    return (0, database_js_1.getDb)().prepare(`SELECT l.*, p.status AS post_status FROM level_milestones l
       LEFT JOIN level_milestone_posts p ON p.id = l.post_id
      WHERE l.clan_id = ? AND l.seen_at >= ? ORDER BY l.seen_at DESC, l.id DESC`).all(clanId, sinceIso)
        .map((r) => ({ ...toMilestone(r), postStatus: r.post_status }));
}
/** When the clan's newest message that went out (or may have) was reserved, epoch ms; null when none. */
function lastMilestonePostAt(clanId) {
    const r = (0, database_js_1.getDb)().prepare("SELECT MAX(created_at) AS at FROM level_milestone_posts WHERE clan_id = ? AND status IN ('sending', 'sent', 'unknown')").get(clanId);
    return r?.at ? Date.parse(r.at) : null;
}
/**
 * Reserve a message BEFORE sending: in one transaction, check that no other
 * went out within `minGapMs`, write the post as `sending` and attach the
 * milestones it carries (only those still waiting). Returns the post id, or
 * why not.
 */
function reserveMilestonePost(p, nowMs = Date.now()) {
    const db = (0, database_js_1.getDb)();
    const now = new Date(nowMs).toISOString();
    return db.transaction(() => {
        const last = lastMilestonePostAt(p.clanId);
        if (last !== null && nowMs - last < p.minGapMs)
            return { blocked: `a level-up message went out less than ${Math.round(p.minGapMs / 60_000)} minutes ago` };
        const ids = p.milestoneIds;
        if (!ids.length)
            return { blocked: 'nothing to post' };
        const waiting = db.prepare(`SELECT COUNT(*) AS n FROM level_milestones WHERE clan_id = ? AND status = 'pending' AND id IN (${ids.map(() => '?').join(',')})`).get(p.clanId, ...ids);
        if (waiting.n !== ids.length)
            return { blocked: 'the level-ups changed meanwhile' };
        const r = db.prepare(`INSERT INTO level_milestone_posts (clan_id, channel_url, channel_name, status, text, created_at, updated_at)
       VALUES (?, ?, ?, 'sending', ?, ?, ?)`).run(p.clanId, p.channelUrl, p.channelName, p.text, now, now);
        const id = Number(r.lastInsertRowid);
        db.prepare(`UPDATE level_milestones SET status = 'posted', post_id = ?, attempts = attempts + 1
        WHERE clan_id = ? AND id IN (${ids.map(() => '?').join(',')})`).run(id, p.clanId, ...ids);
        return { id };
    })();
}
/**
 * Record how the send went. `sent` and `unknown` keep the milestones posted
 * (an unknown one may have gone out, so it is never resent); a VERIFIED
 * failure puts them back to waiting — or gives them up after their last try.
 * Returns how many were given up (0 unless a failure was their last try).
 */
function finishMilestonePost(id, outcome, now = new Date().toISOString()) {
    const db = (0, database_js_1.getDb)();
    return db.transaction(() => {
        db.prepare('UPDATE level_milestone_posts SET status = ?, message_id = ?, error = ?, updated_at = ? WHERE id = ?').run(outcome.status, outcome.status === 'sent' ? outcome.messageId : null, outcome.status === 'sent' ? null : outcome.error, now, id);
        if (outcome.status !== 'failed')
            return 0;
        const givenUp = db.prepare("SELECT COUNT(*) AS n FROM level_milestones WHERE post_id = ? AND attempts >= ?").get(id, exports.MAX_MILESTONE_ATTEMPTS).n;
        db.prepare(`UPDATE level_milestones SET status = CASE WHEN attempts >= ? THEN 'expired' ELSE 'pending' END, post_id = NULL
        WHERE post_id = ?`).run(exports.MAX_MILESTONE_ATTEMPTS, id);
        return givenUp;
    })();
}
function recentMilestonePosts(clanId, limit = 10) {
    return (0, database_js_1.getDb)().prepare('SELECT * FROM level_milestone_posts WHERE clan_id = ? ORDER BY id DESC LIMIT ?').all(clanId, limit)
        .map((r) => ({
        id: r.id, clanId: r.clan_id, channelUrl: r.channel_url, channelName: r.channel_name, status: r.status,
        messageId: r.message_id, text: r.text, error: r.error, createdAt: r.created_at, updatedAt: r.updated_at,
    }));
}
//# sourceMappingURL=level-milestone-repo.js.map
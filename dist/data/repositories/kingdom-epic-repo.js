"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.recordEpicSpawns = recordEpicSpawns;
exports.liveKingdomEpics = liveKingdomEpics;
exports.kingdomEpicsForPage = kingdomEpicsForPage;
exports.kingdomEpicsGoneBetween = kingdomEpicsGoneBetween;
exports.lastEpicReadAt = lastEpicReadAt;
exports.setEpicObject = setEpicObject;
exports.saveEpicRead = saveEpicRead;
exports.markEpicGone = markEpicGone;
exports.kingdomChatReadTo = kingdomChatReadTo;
exports.setKingdomChatReadTo = setKingdomChatReadTo;
exports.getClanGameRealm = getClanGameRealm;
exports.setClanGameRealm = setClanGameRealm;
exports.listEpicsToPost = listEpicsToPost;
exports.markEpicPosted = markEpicPosted;
exports.markEpicPostFailed = markEpicPostFailed;
exports.retryEpicPosts = retryEpicPosts;
exports.setClanEpicPostStatus = setClanEpicPostStatus;
/**
 * The epic watch's store (v159, docs/kingdom-epics.md): every epic the
 * kingdom chat announced, per kingdom (realm), with its last read; how far
 * each kingdom's chat was read; and each clan's Discord post of an epic.
 */
const zlib_1 = __importDefault(require("zlib"));
const database_js_1 = require("../database.js");
const COLS = 'id, realm, static_id, x, y, posted_at, object_id, created_at, expires_at, army, health, stacks_alive, checked_at, changed_at, gone_at, gone_reason';
function toRow(r) {
    let army = null;
    if (r.army) {
        try {
            army = JSON.parse(r.army);
        }
        catch {
            army = null;
        }
    }
    return {
        id: r.id, realm: r.realm, staticId: r.static_id, x: r.x, y: r.y, postedAt: r.posted_at, objectId: r.object_id,
        createdAt: r.created_at, expiresAt: r.expires_at, army, health: r.health, stacksAlive: r.stacks_alive,
        checkedAt: r.checked_at, changedAt: r.changed_at, goneAt: r.gone_at,
        goneReason: r.gone_reason ?? null,
    };
}
/** Record the kingdom chat's epic posts (a post already held is left as is). Returns how many were new. */
function recordEpicSpawns(posts) {
    const ins = (0, database_js_1.getDb)().prepare('INSERT OR IGNORE INTO kingdom_epics (realm, static_id, x, y, posted_at, message_id) VALUES (?, ?, ?, ?, ?, ?)');
    let n = 0;
    for (const p of posts)
        n += ins.run(p.realm, p.staticId, p.x, p.y, p.postedAt, p.messageId).changes;
    return n;
}
/** The epics of a kingdom not known to be gone, oldest post first. */
function liveKingdomEpics(realm) {
    return (0, database_js_1.getDb)().prepare(`SELECT ${COLS} FROM kingdom_epics WHERE realm = ? AND gone_at IS NULL ORDER BY posted_at, id`)
        .all(realm).map(toRow);
}
/** A kingdom's epics still standing plus those gone since `goneSinceMs`, oldest post first. */
function kingdomEpicsForPage(realm, goneSinceMs) {
    return (0, database_js_1.getDb)().prepare(`SELECT ${COLS} FROM kingdom_epics WHERE realm = ? AND (gone_at IS NULL OR gone_at >= ?) ORDER BY posted_at, id`).all(realm, goneSinceMs).map(toRow);
}
/** A kingdom's epics that went (taken down, ran out, never seen) between two times (epoch ms), in the order they went. */
function kingdomEpicsGoneBetween(realm, fromMs, toMs) {
    return (0, database_js_1.getDb)().prepare(`SELECT ${COLS} FROM kingdom_epics WHERE realm = ? AND gone_at >= ? AND gone_at < ? ORDER BY gone_at, id`).all(realm, fromMs, toMs).map(toRow);
}
/** Epoch ms of the kingdom's last epic read, or null before the first. */
function lastEpicReadAt(realm) {
    const r = (0, database_js_1.getDb)().prepare('SELECT MAX(checked_at) AS at FROM kingdom_epics WHERE realm = ?').get(realm);
    return r?.at ?? null;
}
/** The map object a posted epic is, found on its tile (created/expires as the tile gives them). */
function setEpicObject(id, objectId, expiresAt) {
    (0, database_js_1.getDb)().prepare('UPDATE kingdom_epics SET object_id = ?, expires_at = COALESCE(?, expires_at) WHERE id = ?')
        .run(objectId, expiresAt, id);
}
/** One read of an epic (message 601). `changed_at` moves only when its health did. */
function saveEpicRead(id, read, nowMs) {
    const raw = zlib_1.default.gzipSync(Buffer.from(JSON.stringify(read.record, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v)), 'utf8'));
    (0, database_js_1.getDb)().prepare(`
    UPDATE kingdom_epics SET
      changed_at = CASE WHEN health IS NOT NULL AND (? IS NULL OR ABS(health - ?) > 1e-12) THEN ? ELSE changed_at END,
      army = ?, health = ?, stacks_alive = ?, checked_at = ?,
      created_at = COALESCE(?, created_at), expires_at = COALESCE(?, expires_at), raw = ?
    WHERE id = ?
  `).run(read.health, read.health, nowMs, JSON.stringify(read.army), read.health, read.stacksAlive, nowMs, read.createdAt, read.expiresAt, raw, id);
}
/** The epic is no longer on the map. */
function markEpicGone(id, reason, nowMs) {
    (0, database_js_1.getDb)().prepare('UPDATE kingdom_epics SET gone_at = ?, gone_reason = ? WHERE id = ? AND gone_at IS NULL').run(nowMs, reason, id);
}
/** Epoch ms the kingdom's chat has been read up to, or null before its first read. */
function kingdomChatReadTo(realm) {
    const r = (0, database_js_1.getDb)().prepare('SELECT read_to_ms FROM kingdom_chat_reads WHERE realm = ?').get(realm);
    return r?.read_to_ms ?? null;
}
function setKingdomChatReadTo(realm, readToMs, nowIso) {
    (0, database_js_1.getDb)().prepare(`
    INSERT INTO kingdom_chat_reads (realm, read_to_ms, read_at) VALUES (?, ?, ?)
    ON CONFLICT(realm) DO UPDATE SET read_to_ms = MAX(read_to_ms, excluded.read_to_ms), read_at = excluded.read_at
  `).run(realm, readToMs, nowIso);
}
/** The kingdom the clan's game account is in (set by every scan), or null. */
function getClanGameRealm(clanId) {
    const r = (0, database_js_1.getDb)().prepare('SELECT game_realm FROM clans WHERE id = ?').get(clanId);
    return r?.game_realm ?? null;
}
function setClanGameRealm(clanId, realm) {
    (0, database_js_1.getDb)().prepare('UPDATE clans SET game_realm = ? WHERE id = ? AND (game_realm IS NULL OR game_realm <> ?)').run(realm, clanId, realm);
}
/**
 * The kingdom's epics the clan has not posted yet: announced since `sinceMs`
 * (the switch went on) and since `freshMs` (a Discord outage never posts a
 * backlog of old epics), still standing, oldest first.
 */
function listEpicsToPost(clanId, realm, sinceMs, freshMs, nowS, maxAttempts, limit) {
    const rows = (0, database_js_1.getDb)().prepare(`
    SELECT ${COLS.split(', ').map((c) => `e.${c}`).join(', ')}, p.attempts AS attempts, p.tried_at AS tried_at
      FROM kingdom_epics e
      LEFT JOIN kingdom_epic_posts p ON p.clan_id = ? AND p.epic_id = e.id
     WHERE e.realm = ? AND e.posted_at >= ? AND e.posted_at >= ? AND e.gone_at IS NULL
       AND (e.expires_at IS NULL OR e.expires_at > ?)
       AND p.posted_at IS NULL AND COALESCE(p.attempts, 0) < ?
     ORDER BY e.posted_at, e.id LIMIT ?
  `).all(clanId, realm, sinceMs, freshMs, nowS, maxAttempts, limit);
    return rows.map((r) => ({ epic: toRow(r), attempts: r.attempts ?? 0, triedAt: r.tried_at }));
}
function markEpicPosted(clanId, epicId, nowIso) {
    (0, database_js_1.getDb)().prepare(`
    INSERT INTO kingdom_epic_posts (clan_id, epic_id, posted_at) VALUES (?, ?, ?)
    ON CONFLICT(clan_id, epic_id) DO UPDATE SET posted_at = excluded.posted_at
  `).run(clanId, epicId, nowIso);
}
/** One more failed post; returns the failures so far. */
function markEpicPostFailed(clanId, epicId, nowMs) {
    const r = (0, database_js_1.getDb)().prepare(`
    INSERT INTO kingdom_epic_posts (clan_id, epic_id, attempts, tried_at) VALUES (?, ?, 1, ?)
    ON CONFLICT(clan_id, epic_id) DO UPDATE SET attempts = attempts + 1, tried_at = excluded.tried_at
    RETURNING attempts
  `).get(clanId, epicId, nowMs);
    return r?.attempts ?? 0;
}
/** Start the tries over for every epic post that failed (the settings were saved). */
function retryEpicPosts(clanId) {
    return (0, database_js_1.getDb)().prepare('DELETE FROM kingdom_epic_posts WHERE clan_id = ? AND posted_at IS NULL').run(clanId).changes;
}
/** The last epic post attempt, for the settings card: error '' = it went out. */
function setClanEpicPostStatus(clanId, status) {
    (0, database_js_1.getDb)().prepare('UPDATE clans SET last_epic_post_at = ?, last_epic_post_error = ? WHERE id = ?').run(status.at, status.error, clanId);
}
//# sourceMappingURL=kingdom-epic-repo.js.map
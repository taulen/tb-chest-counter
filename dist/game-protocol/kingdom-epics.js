"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.KINGDOM_CHANNEL_PREFIX = void 0;
exports.kingdomChannelUrl = kingdomChannelUrl;
exports.realmOfKingdomChannel = realmOfKingdomChannel;
exports.epicSpawnOf = epicSpawnOf;
exports.epicRecordOf = epicRecordOf;
exports.parseEpicRecord = parseEpicRecord;
exports.epicState = epicState;
exports.epicEnds = epicEnds;
exports.epicTarget = epicTarget;
const chat_text_js_1 = require("./chat-text.js");
/** The kingdom chat's channel: one per kingdom, every player of it a member. */
exports.KINGDOM_CHANNEL_PREFIX = 'triumph_realm_channel_';
function kingdomChannelUrl(realm) {
    return `${exports.KINGDOM_CHANNEL_PREFIX}${realm}`;
}
/** The kingdom a kingdom-chat channel belongs to, or null for any other channel. */
function realmOfKingdomChannel(url) {
    if (!url.startsWith(exports.KINGDOM_CHANNEL_PREFIX))
        return null;
    const n = Number(url.slice(exports.KINGDOM_CHANNEL_PREFIX.length));
    return Number.isInteger(n) && n > 0 ? n : null;
}
/**
 * The epic a kingdom-chat line announces, or null. Only the game's own posts
 * count (`service`): a player sharing an epic's location sends entryType
 * `poi`, never `spawn`.
 */
function epicSpawnOf(m) {
    if (m.customType !== 'service')
        return null;
    for (const sub of Object.values((0, chat_text_js_1.parseChatSubs)(m.data))) {
        if (sub.type !== 'coord' || sub.entryType !== 'spawn')
            continue;
        const realm = Number(sub.realmId);
        const x = Number(sub.x);
        const y = Number(sub.y);
        const staticId = Number(sub.staticId);
        if (![realm, x, y, staticId].every(Number.isInteger) || realm <= 0 || staticId <= 0)
            continue;
        return { messageId: m.messageId, postedAt: m.createdAt, realm, x, y, staticId };
    }
    return null;
}
const arr = (v) => (Array.isArray(v) ? v : []);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** The record inside one 601 reply body (splitCityReply's `[[[record], []]]`, or the reply's own body). */
function epicRecordOf(body) {
    let root = body;
    while (Array.isArray(root) && root.length === 1)
        root = root[0];
    const rec = arr(arr(root)[0])[0];
    return Array.isArray(rec) && Array.isArray(rec[0]) && Array.isArray(rec[1]) ? rec : null;
}
/** An epic's record (one 601 reply body), or null when it isn't one with an army. */
function parseEpicRecord(body) {
    const rec = epicRecordOf(body);
    if (!rec)
        return null;
    const objectId = num(arr(rec[0])[0]);
    const head = arr(rec[1]);
    const type = num(head[2]);
    const pos = arr(head[13]);
    const army = arr(rec[30]);
    if (objectId === null || type === null || pos.length !== 3 || !Array.isArray(rec[30]))
        return null;
    const [realm, x, y] = pos.map((p) => num(p));
    if (realm === null || x === null || y === null)
        return null;
    const stacks = [];
    for (const s of army) {
        const unit = num(arr(s)[0]);
        const count = num(arr(s)[1]);
        if (unit !== null && count !== null)
            stacks.push([unit, count]);
    }
    return {
        objectId, type, realm, x, y,
        createdAt: num(head[3]) || null,
        expiresAt: num(head[4]) || null,
        clanId: num(arr(rec[28])[0]) || null,
        army: stacks,
    };
}
/**
 * The epic's state from the army it stands with and its full army (the T7
 * target). Health is the army's health — units × each unit's health — over
 * the full army's; a chest drops each time it crosses another 1/chests, so
 * the chests left are the steps above zero still to cross, and the points
 * left (what a hit can still earn) follow the health. Null when a unit's
 * health is unknown (a game patch's new unit before the next static build).
 */
function epicState(army, target, units) {
    let full = 0;
    const started = new Map();
    for (const [u, n] of target.army) {
        const hp = units[String(u)]?.hp;
        if (!hp)
            return null;
        full += hp * n;
        started.set(u, (started.get(u) ?? 0) + n);
    }
    let now = 0;
    let alive = 0;
    let weakest;
    for (const [u, n] of army) {
        if (n <= 0)
            continue;
        const hp = units[String(u)]?.hp;
        if (!hp)
            return null;
        now += hp * n;
        alive++;
        const from = started.get(u);
        if (from)
            weakest = Math.min(weakest ?? 1, Math.min(1, n / from));
    }
    if (!(full > 0))
        return null;
    const health = Math.min(1, Math.max(0, now / full));
    const out = { health, stacksAlive: alive, stacksTotal: target.army.length };
    if (weakest !== undefined)
        out.weakestStack = weakest;
    const r = target.reward;
    if (r?.chests) {
        // ceil, with a hair of slack: 5/7 exactly left means the 6th already dropped.
        out.chests = r.chests;
        out.chestsLeft = Math.min(r.chests, Math.max(0, Math.ceil(health * r.chests - 1e-9)));
        if (out.chestsLeft > 0)
            out.nextChestAt = (out.chestsLeft - 1) / r.chests;
    }
    if (r?.points) {
        out.points = r.points;
        out.pointsLeft = Math.round(r.points * health);
    }
    return out;
}
/**
 * When an epic leaves the map (epoch ms): the game's expiry (unix s), unless
 * its kind usually goes early — an event's epics leave when the event ends
 * (Doomtree after 2 hours, long before the 26 h the game gives each) — then
 * its creation + that usual lifetime (`usualLife`, seconds), `endsEstimated`.
 */
function epicEnds(e, usualLife) {
    const expires = e.expiresAt !== null ? e.expiresAt * 1000 : null;
    if (!usualLife)
        return { endsAt: expires, endsEstimated: false };
    const usual = (e.createdAt !== null ? e.createdAt * 1000 : e.postedAt) + usualLife * 1000;
    return expires !== null && expires <= usual ? { endsAt: expires, endsEstimated: false } : { endsAt: usual, endsEstimated: true };
}
const targetsByType = new WeakMap();
/** The battle-data target an epic's T7 type belongs to (any of its versions' ids). */
function epicTarget(data, type) {
    let m = targetsByType.get(data);
    if (!m) {
        m = new Map();
        for (const t of data.targets)
            for (const id of t.ids)
                m.set(id, t);
        targetsByType.set(data, m);
    }
    return m.get(type) ?? null;
}
//# sourceMappingURL=kingdom-epics.js.map
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.HISTORY_DAYS = void 0;
exports.epicBoss = epicBoss;
exports.epicView = epicView;
exports.createKingdomRouter = createKingdomRouter;
/**
 * The epic watch (docs/kingdom-epics.md): the epics of the active clan's
 * kingdom. requireAuth + requireClanContext; every member reads it — it is the
 * kingdom's map, nothing of the clan's own.
 *
 *   GET /api/kingdom/epics              standing epics + those gone this game day
 *   GET /api/kingdom/epics/history?offset=N   the epics that went N game days ago
 */
const express_1 = require("express");
const index_js_1 = require("../../config/index.js");
const game_day_js_1 = require("../../utils/game-day.js");
const battle_data_js_1 = require("../../data/battle-data.js");
const kingdom_epics_js_1 = require("../../game-protocol/kingdom-epics.js");
const kingdom_epic_repo_js_1 = require("../../data/repositories/kingdom-epic-repo.js");
const item_icons_js_1 = require("../../game-art/item-icons.js");
/** How far back History goes (game days). */
exports.HISTORY_DAYS = 60;
const EPIC_CLASSES = new Set([5, 7]);
/** The strongest unit's name when the epic's name is shared with another epic's army (EpicKind.boss). */
function epicBoss(data, t) {
    const top = (x) => data.units[String(x.army[0]?.[0])]?.name ?? null;
    const mine = top(t);
    if (!mine)
        return null;
    return data.targets.some((o) => o !== t && o.name === t.name && EPIC_CLASSES.has(o.cls) && top(o) !== mine) ? mine : null;
}
function epicView(e, data, usualLives = new Map()) {
    const target = data ? (0, kingdom_epics_js_1.epicTarget)(data, e.staticId) : null;
    const state = data && target && e.army ? (0, kingdom_epics_js_1.epicState)(e.army, target, data.units) : null;
    return {
        ...(0, kingdom_epics_js_1.epicEnds)(e, usualLives.get(e.staticId)),
        id: e.id,
        staticId: e.staticId,
        name: target?.name ?? null,
        realm: e.realm,
        x: e.x,
        y: e.y,
        postedAt: e.postedAt,
        createdAt: e.createdAt !== null ? e.createdAt * 1000 : null,
        expiresAt: e.expiresAt !== null ? e.expiresAt * 1000 : null,
        health: state?.health ?? e.health,
        stacksAlive: state?.stacksAlive ?? e.stacksAlive,
        stacksTotal: target?.army.length ?? null,
        nextStack: state?.weakestStack ?? null,
        points: target?.reward?.points ?? null,
        pointsLeft: state?.pointsLeft ?? null,
        chests: target?.reward?.chests ?? null,
        chestsLeft: state?.chestsLeft ?? null,
        nextChestAt: state?.nextChestAt ?? null,
        checkedAt: e.checkedAt,
        changedAt: e.changedAt,
        goneAt: e.goneAt,
        goneReason: e.goneReason,
    };
}
async function kindsOf(rows, data) {
    const types = [...new Set(rows.map((r) => r.staticId))];
    const targets = new Map(types.map((t) => [t, data ? (0, kingdom_epics_js_1.epicTarget)(data, t) : null]));
    const items = [...targets.values()].flatMap((t) => [t?.reward?.pointsItem, t?.reward?.chestItem]).filter((i) => typeof i === 'number');
    const icons = items.length ? await (0, item_icons_js_1.itemIconUrls)([...new Set(items)]) : new Map();
    const out = {};
    for (const [type, t] of targets) {
        out[type] = {
            name: t?.name ?? null,
            boss: data && t ? epicBoss(data, t) : null,
            pointsIcon: t?.reward?.pointsItem !== undefined ? icons.get(t.reward.pointsItem) ?? null : null,
            chestIcon: t?.reward?.chestItem !== undefined ? icons.get(t.reward.chestItem) ?? null : null,
        };
    }
    return out;
}
function createKingdomRouter() {
    const router = (0, express_1.Router)();
    router.get('/epics', async (req, res) => {
        const realm = (0, kingdom_epic_repo_js_1.getClanGameRealm)(req.clanId);
        const now = Date.now();
        if (!realm) {
            res.json({ realm: null, now, lastReadAt: null, dayStart: null, epics: [], gone: [], kinds: {} });
            return;
        }
        const day = (0, game_day_js_1.gameWindow)('daily', 0, (0, index_js_1.loadConfig)().gameDayRolloverUtcHour, 'sunday', now);
        const dayStart = Date.parse(day.from);
        const rows = (0, kingdom_epic_repo_js_1.kingdomEpicsForPage)(realm, dayStart);
        const data = (0, battle_data_js_1.loadBattleData)();
        const lives = (0, kingdom_epic_repo_js_1.typicalEarlyLifetimes)(realm, now);
        const views = rows.map((r) => epicView(r, data, lives));
        res.json({
            realm,
            now,
            lastReadAt: (0, kingdom_epic_repo_js_1.lastEpicReadAt)(realm),
            dayStart,
            epics: views.filter((v) => v.goneAt === null),
            gone: views.filter((v) => v.goneAt !== null),
            kinds: await kindsOf(rows, data),
        });
    });
    router.get('/epics/history', async (req, res) => {
        const realm = (0, kingdom_epic_repo_js_1.getClanGameRealm)(req.clanId);
        const offset = Math.min(Math.max(Number.parseInt(String(req.query.offset ?? '1'), 10) || 0, 0), exports.HISTORY_DAYS);
        const now = Date.now();
        const day = (0, game_day_js_1.gameWindow)('daily', offset, (0, index_js_1.loadConfig)().gameDayRolloverUtcHour, 'sunday', now);
        if (!realm) {
            res.json({ realm: null, now, offset, from: day.from, to: day.to, epics: [], kinds: {}, maxOffset: exports.HISTORY_DAYS });
            return;
        }
        const rows = (0, kingdom_epic_repo_js_1.kingdomEpicsGoneBetween)(realm, Date.parse(day.from), Date.parse(day.to));
        const data = (0, battle_data_js_1.loadBattleData)();
        res.json({
            realm, now, offset, from: day.from, to: day.to, maxOffset: exports.HISTORY_DAYS,
            epics: rows.map((r) => epicView(r, data)),
            kinds: await kindsOf(rows, data),
        });
    });
    return router;
}
//# sourceMappingURL=kingdom.js.map
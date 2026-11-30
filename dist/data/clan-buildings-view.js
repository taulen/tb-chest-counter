"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.clanBuildingsView = clanBuildingsView;
const clan_buildings_js_1 = require("../game-protocol/clan-buildings.js");
const game_clan_buildings_repo_js_1 = require("./repositories/game-clan-buildings-repo.js");
const index_js_1 = require("../game-art/index.js");
const selection_js_1 = require("../game-art/selection.js");
const item_icons_js_1 = require("../game-art/item-icons.js");
/** CLAN_OBJECT_TYPES by T7 id → the page's key. */
const KIND_OF = Object.fromEntries(Object.entries(clan_buildings_js_1.CLAN_OBJECT_TYPES).map(([k, v]) => [v, k]));
/** Events of the last this many days. */
const EVENT_DAYS = 90;
const artUrl = (icon) => (icon ? (0, index_js_1.gameArtUrl)((0, selection_js_1.safeArtName)(icon)) : null);
/** An effect's lines with the game's labels (names.cityStats), e.g. the Altar's "Valor points bonus after victory +16%". */
function bonusLines(names, effectId) {
    const cs = names?.cityStats;
    if (!cs || effectId === null)
        return [];
    return (cs.effects[String(effectId)] ?? [])
        .map(([k, pct, flat]) => ({ label: cs.labels[cs.keys[k]] ?? '', pct, flat }))
        .filter((l) => l.label);
}
async function clanBuildingsView(clanId, names) {
    const cb = names?.clanBuildings;
    const rows = (0, game_clan_buildings_repo_js_1.getClanObjects)(clanId);
    const now = Math.floor(Date.now() / 1000);
    // Every item the page names: what each building makes and uses, the Altar's essence, objects' items.
    const itemIds = new Set();
    for (const r of rows) {
        const mine = r.mineId !== null && r.type !== clan_buildings_js_1.CLAN_OBJECT_TYPES.altar ? cb?.mines[String(r.mineId)] : undefined;
        if (mine) {
            itemIds.add(mine.produces);
            itemIds.add(mine.consumes);
        }
        const altar = r.type === clan_buildings_js_1.CLAN_OBJECT_TYPES.altar && r.mineId !== null ? cb?.altars[String(r.mineId)] : undefined;
        if (altar)
            itemIds.add(altar.consumes);
        for (const id of Object.keys(r.items))
            itemIds.add(Number(id));
    }
    const icons = await (0, item_icons_js_1.itemIconUrls)([...itemIds]);
    const item = (id) => ({ id, name: names?.gifts?.[String(id)]?.chest ?? '', iconUrl: icons.get(id) ?? null });
    const objects = rows.map((r) => {
        const type = cb?.types[String(r.type)];
        const isAltar = r.type === clan_buildings_js_1.CLAN_OBJECT_TYPES.altar;
        const mineRow = !isAltar && r.mineId !== null ? cb?.mines[String(r.mineId)] : undefined;
        const altarRow = isAltar && r.mineId !== null ? cb?.altars[String(r.mineId)] : undefined;
        let mine = null;
        if (mineRow && r.stock !== null) {
            const v = (0, clan_buildings_js_1.mineView)(mineRow, r.stock);
            mine = {
                stock: r.stock,
                stockAt: r.stockAt,
                previousStock: r.previousStock,
                previousDate: r.previousDate,
                mode: v.mode,
                modes: v.modes,
                producePerHour: v.producePerHour,
                consumePerHour: v.consumePerHour,
                daysLeft: v.daysLeft,
                produces: item(v.produces),
                consumes: item(v.consumes),
                table: v.table,
            };
        }
        let altar = null;
        if (altarRow) {
            // The tier the essence stood in when read (the game's LevelStorage bands).
            let tier = 0;
            if (r.stock !== null && r.stock > 0)
                altarRow.tiers.forEach((t, i) => { if (r.stock >= t[0])
                    tier = i + 1; });
            altar = {
                stock: r.stock,
                stockAt: r.stockAt,
                dryAt: r.dryAt,
                tier,
                tiers: altarRow.tiers.length,
                bonus: tier ? bonusLines(names, altarRow.tiers[tier - 1][2]) : [],
                consumes: item(altarRow.consumes),
                table: altarRow.tiers.map((t) => ({
                    from: t[0],
                    consumePerHour: Math.round((t[1] / clan_buildings_js_1.SPEED_SCALE) * 3600),
                    bonus: bonusLines(names, t[2]),
                })),
            };
        }
        return {
            objectId: r.objectId,
            type: r.type,
            kind: KIND_OF[r.type] ?? 'other',
            name: type?.name ?? names?.objects?.[String(r.type)] ?? '',
            iconUrl: type ? artUrl((0, clan_buildings_js_1.iconForLevel)(type.icons, r.level)) : null,
            level: r.level,
            realm: r.realm,
            x: r.x,
            y: r.y,
            createdAt: r.createdAt,
            onFire: r.onFire,
            conflagration: (0, clan_buildings_js_1.inConflagration)(r, now),
            conflagrationUntil: r.conflagrationUntil,
            shielded: (0, clan_buildings_js_1.isShielded)(r, now),
            shieldEnd: r.shieldEnd,
            guests: r.guests,
            garrison: r.garrison.map((g) => {
                const u = cb?.units[String(g.unitId)];
                return { unitId: g.unitId, count: g.count, name: u?.name ?? '', iconUrl: u ? artUrl(u.icon) : null };
            }),
            items: Object.entries(r.items).map(([id, amount]) => ({ ...item(Number(id)), amount })),
            mine,
            altar,
            firstSeen: r.firstSeen,
            lastSeen: r.lastSeen,
        };
    });
    const since = new Date(Date.now() - EVENT_DAYS * 86_400_000).toISOString();
    const events = (0, game_clan_buildings_repo_js_1.getClanObjectEvents)(clanId, since).map((e) => ({
        ...e,
        kind: KIND_OF[e.type] ?? 'other',
        name: cb?.types[String(e.type)]?.name ?? names?.objects?.[String(e.type)] ?? '',
    }));
    return { readAt: (0, game_clan_buildings_repo_js_1.clanObjectsReadAt)(clanId), now, objects, events };
}
//# sourceMappingURL=clan-buildings-view.js.map
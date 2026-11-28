"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MARCH_LABELS = exports.EPIC_STRENGTH_LABEL = exports.TRAINING_COST_LABELS = void 0;
exports.playerMarch = playerMarch;
exports.playerEconomy = playerEconomy;
/**
 * What a player's losses cost them, from their city as the last scan read it
 * (game_city_snapshots: `stats` from city-stats.ts, `buildings` `{slot: {type,
 * level}}`) — for Tools → Citadel and → Monsters, which plan for one of the
 * viewer's own linked players:
 *
 *  - training discounts per troop kind (the game's "Guardsmen's training
 *    cost" −78 % …): a guardsman, specialist or siege engine lost is trained
 *    again with Silver (the user, Nov 28 2026), and the discounts differ per
 *    kind, so they change which loss is cheaper. Checked in the game: Heavy
 *    Halberdier VII 1,500 × (1 − 0.78) = 330 Silver, the training window's price.
 *  - the Temple's level: a mercenary or monster lost is revived with Gold,
 *    divided by the Temple's factor (battle-data.json `temple`, 5.91 at 45).
 *  - the strength bonus against epic monsters, which the page names when a
 *    battle against an epic is the source of a plan against something else.
 *  - what a march can hold (the user, Nov 28 2026: "a captain can only lead so
 *    much"): the Hero's and each captain's Leadership / Dominance / Authority
 *    at their level (the Heroes table, hero-levels.ts) and the city's bonus to
 *    each — research, VIP, the dragon (its level and stage: taulen's +24.5 %
 *    of +49.5 % Leadership). A march holds its leaders' sum × (1 + bonus):
 *    every one of taulen's 21 shared battles fits inside it with that march's
 *    own bonus, up to 98.6 % full (docs/monster-simulator.md, "March limits").
 *
 * Pure; tests/data/player-economy.test.ts.
 */
const city_stats_js_1 = require("../game-protocol/city-stats.js");
const hero_levels_js_1 = require("../game-protocol/hero-levels.js");
const equipment_js_1 = require("../game-protocol/equipment.js");
/** The game's own labels (English) of the lines read, by what they are. */
exports.TRAINING_COST_LABELS = {
    guardsmen: "Guardsmen's training cost",
    specialists: "Specialists' training cost",
    siege: "Siege engines' training cost",
};
exports.EPIC_STRENGTH_LABEL = 'Strength of your entire army against epic monsters';
/** The march's three capacities, by the city stat that raises each (the game's English labels). */
exports.MARCH_LABELS = { leadership: 'Leadership', dominance: 'Dominance', authority: 'Authority' };
/** A label's percent among a city's stats (any effect kind), or null. */
function statPercent(stats, label) {
    let found = null;
    for (const [key, v] of Object.entries(stats)) {
        if ((0, city_stats_js_1.splitStatKey)(key).label !== label || !Array.isArray(v))
            continue;
        const pct = Number(v[0]);
        if (Number.isFinite(pct))
            found = (found ?? 0) + pct;
    }
    return found;
}
/**
 * Who can lead the player's marches and the city's bonus to what they hold.
 * `leaders` from game_player_captains (latestLeaders); a leader the Heroes
 * table has no level for is left out. Null without any leader.
 */
function playerMarch(stats, leaders, names) {
    const out = [];
    for (const l of leaders ?? []) {
        const view = (0, hero_levels_js_1.heroLevelView)(names, l.id, l.level, l.stars);
        if (!view?.stats)
            continue;
        out.push({
            id: l.id, level: l.level, name: l.id === equipment_js_1.HERO_ENTRY_ID ? null : names?.captains?.[String(l.id)]?.name ?? null,
            leadership: view.stats.leadership, dominance: view.stats.dominance, authority: view.stats.authority,
        });
    }
    if (!out.length)
        return null;
    const s = stats ?? {};
    const bonus = Object.fromEntries(Object.keys(exports.MARCH_LABELS).map((k) => [k, statPercent(s, exports.MARCH_LABELS[k]) ?? 0]));
    return {
        bonus,
        hero: out.find((l) => l.id === equipment_js_1.HERO_ENTRY_ID) ?? null,
        captains: out.filter((l) => l.id !== equipment_js_1.HERO_ENTRY_ID).sort((a, b) => b.leadership - a.leadership || b.level - a.level || a.id - b.id),
    };
}
function playerEconomy(stats, buildings, templeType) {
    const s = stats ?? {};
    const training = Object.fromEntries(Object.keys(exports.TRAINING_COST_LABELS).map((k) => [k, statPercent(s, exports.TRAINING_COST_LABELS[k])]));
    let templeLevel = null;
    if (templeType !== null && buildings && typeof buildings === 'object') {
        for (const b of Object.values(buildings)) {
            if (b && Number(b.type) === templeType && Number.isFinite(Number(b.level)))
                templeLevel = Math.max(templeLevel ?? 0, Number(b.level));
        }
    }
    return { training, templeLevel, epicStrength: statPercent(s, exports.EPIC_STRENGTH_LABEL) ?? 0 };
}
//# sourceMappingURL=player-economy.js.map
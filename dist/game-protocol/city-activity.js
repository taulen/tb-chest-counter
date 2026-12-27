"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.activeVipLevel = activeVipLevel;
exports.cityActivity = cityActivity;
exports.paidLevels = paidLevels;
const city_speeds_js_1 = require("./city-speeds.js");
const city_stats_js_1 = require("./city-stats.js");
/** VIP's level effects (T21 tech 1000's levels) → the level. */
function vipLevels(speeds) {
    return new Map(Object.entries(speeds.techs[String(city_speeds_js_1.VIP_TECH_ID)] ?? {}).map(([level, effect]) => [effect, Number(level)]));
}
/**
 * The VIP level whose bonuses a city has at `readAt` (unix seconds): the level
 * of VIP's own effect running in field 16, null when none runs (the status
 * ran out). Without field 16 or the speeds table nothing can be told: the
 * player record's level, as before.
 */
function activeVipLevel(timedEffects, speeds, readAt, recordVip) {
    if (timedEffects === null || !speeds)
        return recordVip;
    const levels = vipLevels(speeds);
    let level = null;
    for (const e of timedEffects) {
        const lv = levels.get(e.id);
        if (lv !== undefined && e.endsAt > readAt && (level === null || lv > level))
            level = lv;
    }
    return level;
}
/**
 * The activity of one city read at `readAt` (unix seconds). Null when names.json
 * has no factory table yet (an older build): nothing can be named then.
 */
function cityActivity(city, names, readAt) {
    const factory = names.factory;
    if (!factory)
        return null;
    const out = { research: null, training: [], forge: [], buildings: [], unknown: 0, boosts: [] };
    for (const q of city.queue) {
        const key = String(q.factoryPosId);
        const research = factory.research[key];
        if (research) {
            // One research at a time; were there ever two, the one ending first is shown.
            if (!out.research || q.endsAt < out.research.endsAt) {
                out.research = { techId: research[0], level: research[1], startedAt: q.startedAt, endsAt: q.endsAt };
            }
        }
        else if (factory.units[key] !== undefined) {
            out.training.push({ unitId: factory.units[key], count: q.count, startedAt: q.startedAt, endsAt: q.endsAt });
        }
        else if (factory.forge[key] !== undefined) {
            out.forge.push({ equipmentId: factory.forge[key], startedAt: q.startedAt, endsAt: q.endsAt });
        }
        else {
            out.unknown++;
        }
    }
    for (const u of city.upgrades) {
        out.buildings.push({ type: u.type, level: u.level + 1, startedAt: u.startedAt, endsAt: u.endsAt });
    }
    const vip = names.speeds ? vipLevels(names.speeds) : new Map();
    for (const e of city.timedEffects ?? []) {
        const speeds = names.speeds?.effects[String(e.id)];
        if (!speeds || vip.has(e.id) || e.endsAt <= readAt)
            continue;
        out.boosts.push({ effectId: e.id, endsAt: e.endsAt, speeds: [...speeds] });
    }
    if (names.cityStats) {
        out.bonusBoosts = [];
        for (const e of city.timedEffects ?? []) {
            if (vip.has(e.id) || e.endsAt <= readAt)
                continue;
            const stats = (0, city_stats_js_1.cityStats)([{ id: e.id, count: 1 }], names.cityStats);
            if (stats && Object.keys(stats).length)
                out.bonusBoosts.push({ effectId: e.id, endsAt: e.endsAt, stats });
        }
        out.bonusBoosts.sort((a, b) => a.endsAt - b.endsAt);
    }
    if (city.timedEffects !== null && names.speeds)
        out.vip = activeVipLevel(city.timedEffects, names.speeds, readAt, null);
    const byEnd = (a, b) => a.endsAt - b.endsAt;
    out.training.sort(byEnd);
    out.forge.sort(byEnd);
    out.buildings.sort(byEnd);
    out.boosts.sort(byEnd);
    return out;
}
/**
 * The research levels a player has PAID for: their levels with the one in
 * progress counted — the game takes a level's cost when it starts. Tools →
 * Costs takes these off what is left; their tier still goes by what they have.
 */
function paidLevels(levels, research) {
    if (!research)
        return levels;
    const key = String(research.techId);
    return (levels[key] ?? 0) >= research.level ? levels : { ...levels, [key]: research.level };
}
//# sourceMappingURL=city-activity.js.map
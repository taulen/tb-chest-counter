"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isShielded = exports.inConflagration = exports.SPEED_SCALE = exports.TABLE_CLAN_ALTARS = exports.TABLE_CLAN_ALTAR_BY_LEVEL = exports.TABLE_CLAN_MINES = exports.CLAN_OBJECT_TYPES = void 0;
exports.gameNumber = gameNumber;
exports.buildClanBuildings = buildClanBuildings;
exports.parseClanObject = parseClanObject;
exports.parseClanMines = parseClanMines;
exports.iconForLevel = iconForLevel;
exports.mineView = mineView;
exports.altarView = altarView;
// ─── Static data ──────────────────────────────────────────────────────────
/** T7 ids of the clan's own object types (Atoms; names.objects names them). */
exports.CLAN_OBJECT_TYPES = {
    altar: 10000,
    capital: 10001,
    fort: 10002,
    university: 10003,
    timber: 10004,
    foundry: 10005,
    masons: 10006,
    temple: 10007,
};
exports.TABLE_CLAN_MINES = 32;
exports.TABLE_CLAN_ALTAR_BY_LEVEL = 127;
exports.TABLE_CLAN_ALTARS = 128;
/** The production modes' speeds are items per second × this. */
exports.SPEED_SCALE = 1_000_000;
const isMap = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && !('$pairs' in v) && !('$bin' in v);
/** A game number: number, bigint (past 2^53) or the decimal string an archive kept it as. */
function gameNumber(v) {
    if (typeof v === 'number')
        return Number.isFinite(v) ? v : null;
    if (typeof v === 'bigint')
        return Number(v);
    if (typeof v === 'string' && /^-?\d+n?$/.test(v))
        return Number(v.replace(/n$/, ''));
    return null;
}
/** Rows sorted by their numeric key (a mode table keyed by its warehouse threshold). */
function byKey(m) {
    return Object.entries(m)
        .filter((e) => Array.isArray(e[1]))
        .sort((a, b) => Number(a[0]) - Number(b[0]))
        .map((e) => e[1]);
}
/**
 * The clan building tables for names.json. `name` turns a T7/T9 name vector
 * into English (the names build's vecText), `str` a string-pool ref.
 */
function buildClanBuildings(tables, str, name, nameKey) {
    const types = {};
    const atoms = tables.get(7);
    for (const id of Object.values(exports.CLAN_OBJECT_TYPES)) {
        const row = atoms?.[String(id)];
        if (!Array.isArray(row))
            continue;
        const n = name(row[3]);
        if (!n)
            continue;
        const icons = [];
        try {
            const visual = JSON.parse(str(row[5]) ?? '{}');
            for (const [from, icon] of Object.entries(visual.icon ?? {})) {
                if (typeof icon === 'string' && /^\d+$/.test(from))
                    icons.push({ from: Number(from), icon });
            }
        }
        catch { /* no visual */ }
        icons.sort((a, b) => a.from - b.from);
        types[String(id)] = { name: n, icons };
    }
    const mines = {};
    for (const [id, row] of Object.entries(tables.get(exports.TABLE_CLAN_MINES) ?? {})) {
        if (!Array.isArray(row) || !isMap(row[3]))
            continue;
        const produces = gameNumber(row[1]);
        const consumes = gameNumber(row[2]);
        if (produces === null || consumes === null)
            continue;
        const modes = byKey(row[3])
            .map((m) => [gameNumber(m[0]) ?? 0, gameNumber(m[1]) ?? 0, gameNumber(m[2]) ?? 0]);
        if (modes.length)
            mines[id] = { produces, consumes, modes };
    }
    const altarByLevel = {};
    for (const [id, row] of Object.entries(tables.get(exports.TABLE_CLAN_ALTAR_BY_LEVEL) ?? {})) {
        if (!Array.isArray(row) || !isMap(row[1]))
            continue;
        const levels = {};
        for (const [lv, altar] of Object.entries(row[1])) {
            const a = gameNumber(altar);
            if (a !== null)
                levels[lv] = a;
        }
        altarByLevel[id] = levels;
    }
    const altars = {};
    for (const [id, row] of Object.entries(tables.get(exports.TABLE_CLAN_ALTARS) ?? {})) {
        if (!Array.isArray(row) || !isMap(row[3]))
            continue;
        const consumes = gameNumber(row[1]);
        if (consumes === null)
            continue;
        const tiers = byKey(row[3])
            .map((t) => [gameNumber(t[0]) ?? 0, gameNumber(t[1]) ?? 0, gameNumber(t[2]) ?? 0]);
        if (tiers.length)
            altars[id] = { consumes, tiers };
    }
    const units = {};
    for (const [id, row] of Object.entries(tables.get(9) ?? {})) {
        if (!Array.isArray(row) || !/^unit\.name\.(?:new_)?clanwall/.test(nameKey(row[1]) ?? ''))
            continue;
        const n = name(row[1]);
        if (n)
            units[id] = { name: n, icon: str(row[4]) ?? '' };
    }
    return { types, mines, altarByLevel, altars, units };
}
const arr = (v) => (Array.isArray(v) ? v : []);
const ts = (v) => {
    const n = gameNumber(v);
    return n && n > 0 ? n : null;
};
/** The record inside a single-object 601 body (`[[[record], []]]`, splitCityReply's shape). */
function recordOf(body) {
    let root = body;
    while (Array.isArray(root) && root.length === 1)
        root = root[0];
    return arr(arr(arr(root)[0])[0]);
}
/** One clan object's 601 body → what it is, where, and its state. Null when it isn't one. */
function parseClanObject(body) {
    const r = recordOf(body);
    const objectId = gameNumber(arr(r[0])[0]);
    const info = arr(r[1]);
    const type = gameNumber(info[2]);
    if (objectId === null || type === null)
        return null;
    const pos = arr(info[13]);
    const flags = gameNumber(info[20]) ?? 0;
    let level = null;
    if (isMap(r[12])) {
        for (const v of Object.values(r[12])) {
            const row = arr(v);
            if (gameNumber(row[1]) === type)
                level = gameNumber(row[2]);
        }
    }
    const items = {};
    if (isMap(r[5])) {
        for (const [k, v] of Object.entries(r[5])) {
            const amount = gameNumber(arr(v)[1]);
            if (amount !== null)
                items[k] = amount;
        }
    }
    return {
        objectId,
        type,
        level,
        realm: gameNumber(pos[0]),
        x: gameNumber(pos[1]),
        y: gameNumber(pos[2]),
        createdAt: ts(info[3]),
        placedAt: ts(info[23]),
        flags,
        onFire: (flags & 1) !== 0,
        conflagrationUntil: ts(info[19]),
        shieldActive: r[32] === true,
        shieldStart: ts(info[17]),
        shieldEnd: ts(info[18]),
        guests: arr(r[4]).length,
        garrison: arr(r[30])
            .map((e) => arr(e))
            .map((e) => ({ unitId: gameNumber(e[0]) ?? 0, count: gameNumber(e[1]) ?? 0 }))
            .filter((u) => u.unitId > 0 && u.count > 0),
        items,
        buffs: arr(r[16])
            .map((e) => arr(e))
            .map((e) => [gameNumber(e[0]) ?? 0, gameNumber(e[2]) ?? 0, gameNumber(e[3]) ?? 0])
            .filter((b) => b[0] > 0),
    };
}
/** The Capital's ClanMines (field 20): every production building's warehouse. */
function parseClanMines(capitalBody) {
    const m = recordOf(capitalBody)[20];
    const pairs = m && typeof m === 'object' && '$pairs' in m ? m.$pairs : [];
    const out = [];
    for (const [, v] of pairs) {
        const d = arr(v);
        const objectId = gameNumber(arr(d[0])[0]);
        const type = gameNumber(d[1]);
        const mineId = gameNumber(d[2]);
        const itemsLeft = gameNumber(d[3]);
        if (objectId === null || type === null || mineId === null || itemsLeft === null)
            continue;
        out.push({
            objectId, type, mineId, itemsLeft,
            recountAt: ts(d[4]),
            terreff: gameNumber(d[7]),
            productionStop: ts(d[8]),
        });
    }
    return out;
}
// ─── What it means ────────────────────────────────────────────────────────
/** The icon for a level: the band whose first level is the highest at or below it. */
function iconForLevel(icons, level) {
    let pick = icons[0]?.icon ?? '';
    for (const b of icons)
        if (level !== null && b.from <= level)
            pick = b.icon;
    return pick;
}
const perHour = (speed) => Math.round((speed / exports.SPEED_SCALE) * 3600);
/** A production building's warehouse against its T32 row. */
function mineView(mine, itemsLeft) {
    let at = 0;
    mine.modes.forEach((m, i) => { if (itemsLeft >= m[0])
        at = i; });
    const cur = mine.modes[at];
    const consumePerHour = perHour(cur[2]);
    return {
        produces: mine.produces,
        consumes: mine.consumes,
        mode: at + 1,
        modes: mine.modes.length,
        producePerHour: perHour(cur[1]),
        consumePerHour,
        daysLeft: consumePerHour > 0 ? itemsLeft / (consumePerHour * 24) : null,
        table: mine.modes.map((m) => ({ from: m[0], producePerHour: perHour(m[1]), consumePerHour: perHour(m[2]) })),
    };
}
/**
 * The Clan Altar from the Capital's BuffEffects: the game schedules one buff
 * per tier the warehouse will pass through as it drains (tier 3 lasted
 * 54,376 s at 1,594,444 ⇒ exactly its 86,700 band), so what is left at `at`
 * is each remaining window's length × its tier's speed.
 */
function altarView(cb, level, buffs, at) {
    const altarId = level === null ? undefined : cb.altarByLevel[String(exports.CLAN_OBJECT_TYPES.altar)]?.[String(level)];
    const altar = altarId === undefined ? undefined : cb.altars[String(altarId)];
    if (altarId === undefined || !altar)
        return null;
    const tierOf = new Map(altar.tiers.map((t, i) => [t[2], i]));
    const windows = buffs.filter((b) => tierOf.has(b[0]) && b[2] > at);
    let left = 0;
    let dryAt = null;
    let tier = 0;
    let effectId = null;
    for (const [effect, start, end] of windows) {
        const i = tierOf.get(effect);
        left += (altar.tiers[i][1] / exports.SPEED_SCALE) * (end - Math.max(start, at));
        if (dryAt === null || end > dryAt)
            dryAt = end;
        if (start <= at) {
            tier = i + 1;
            effectId = effect;
        }
    }
    return {
        altarId,
        consumes: altar.consumes,
        itemsLeft: windows.length ? Math.round(left) : null,
        tier,
        tiers: altar.tiers.length,
        effectId,
        dryAt,
        table: altar.tiers.map((t) => ({ from: t[0], consumePerHour: perHour(t[1]), effectId: t[2] })),
    };
}
/** A Fort's Conflagration is on while its end is still ahead. */
const inConflagration = (o, at) => o.conflagrationUntil !== null && o.conflagrationUntil > at;
exports.inConflagration = inConflagration;
/** A shield is up when the game says so, or its window holds `at`. */
const isShielded = (o, at) => o.shieldActive || (o.shieldEnd !== null && o.shieldEnd > at && (o.shieldStart === null || o.shieldStart <= at));
exports.isShielded = isShielded;
//# sourceMappingURL=clan-buildings.js.map
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.BATTLE_DATA_FORMAT = exports.BATTLE_DATA_FILE = void 0;
exports.eventRewards = eventRewards;
exports.scoreItemIds = scoreItemIds;
exports.epicReward = epicReward;
exports.trainingSilver = trainingSilver;
exports.templeRevival = templeRevival;
exports.buildBattleData = buildBattleData;
exports.battleUnitNames = battleUnitNames;
exports.BATTLE_DATA_FILE = 'battle-data.json';
/** Bump when the file's shape changes (2: who may lead a target; 3: revival gold; 4: training silver; 5: the Temple; 6: epics' rewards; 7: points for every epic — event rewards and own items too; 8: the Tin Man's chests). */
exports.BATTLE_DATA_FORMAT = 8;
/** The building level line "Troop revival cost is decreased by" (the Temple's), in a level's props. */
const REVIVAL_PROP = 'building_level.client_info.n0006';
/** T12 (the game's buy table) item id of Silver in a price. */
const SILVER = '2';
/** T7 f1 of an army on the map (monster squads, citadels, enemy cities, vaults). */
const MAP_ARMY = 6;
/** T7 f18 of a citadel (and an enemy city). */
const CLASS_CITADEL = 4;
/** T8 f1 of a chest (a reward's chest item). */
const ITEM_KIND_CHEST = 10;
/** T7 f18 classes whose reward the epic watch reads: Epic, group raid. */
const EPIC_CLASSES = new Set([5, 7]);
/** An f19 event reward counts as an epic's points only when this few kinds give it. */
const EVENT_POINTS_MAX_GIVERS = 3;
/** T8 f1 of a plain item (points, coins). */
const ITEM_KIND_PLAIN = 1;
/** The `{itemId: amount}` maps of an f19 value (`{key: [reward, …]}`). */
function eventRewards(f19) {
    if (!f19 || typeof f19 !== 'object' || Array.isArray(f19))
        return [];
    return Object.values(f19)
        .map((v) => (Array.isArray(v) ? v[0] : undefined))
        .filter((r) => !!r && typeof r === 'object' && !Array.isArray(r));
}
/** Every `"scoreItemId": n` in the string pool (event configs are JSON strings in it). */
function scoreItemIds(strings) {
    const out = new Set();
    for (const s of strings) {
        if (typeof s !== 'string' || !s.includes('scoreItemId'))
            continue;
        for (const m of s.matchAll(/"scoreItemId"\s*:\s*(\d+)/g))
            out.add(Number(m[1]));
    }
    return out;
}
/**
 * An epic's chests and points from its T7 reward (f7[0]) and event rewards
 * (f19) — the rule in EpicReward's doc. `givers` counts how many epic kinds
 * give each item.
 */
function epicReward(reward, input, givers, events = [], 
/** T7 f27: what the clan gets for the kill (the Tin Man). */
killReward) {
    if (!reward || typeof reward !== 'object' || Array.isArray(reward))
        return undefined;
    const out = {};
    const kindOf = (item) => (Array.isArray(input.t8?.[item]) ? input.t8[item][1] : undefined);
    const scored = [];
    const own = [];
    for (const [k, v] of Object.entries(reward)) {
        const item = Number(k);
        const amount = num(v);
        if (!(amount > 0))
            continue;
        if (kindOf(k) === ITEM_KIND_CHEST) {
            if (out.chestItem === undefined) {
                out.chestItem = item;
                out.chests = amount;
            }
        }
        else if (input.scoreItems.has(item)) {
            scored.push([item, amount]);
        }
        else if (kindOf(k) === ITEM_KIND_PLAIN && (givers.reward.get(item) ?? 0) <= givers.kinds / 4) {
            own.push([item, amount]);
        }
    }
    if (out.chestItem === undefined) {
        for (const r of eventRewards(killReward)) {
            for (const [k, v] of Object.entries(r)) {
                if (out.chestItem !== undefined || kindOf(k) !== ITEM_KIND_CHEST || !(num(v) > 0))
                    continue;
                out.chestItem = Number(k);
                out.chests = num(v);
            }
        }
    }
    const byFewestGivers = (m) => (a, b) => (m.get(a[0]) ?? 0) - (m.get(b[0]) ?? 0) || a[0] - b[0];
    if (scored.length) {
        [out.pointsItem, out.points] = scored.sort(byFewestGivers(givers.reward))[0];
    }
    else {
        const fromEvents = new Map();
        for (const r of events) {
            for (const [k, v] of Object.entries(r)) {
                const item = Number(k);
                const amount = num(v);
                if (amount > 0 && input.scoreItems.has(item) && (givers.events.get(item) ?? 0) <= EVENT_POINTS_MAX_GIVERS) {
                    fromEvents.set(item, Math.max(fromEvents.get(item) ?? 0, amount));
                }
            }
        }
        if (fromEvents.size) {
            [out.pointsItem, out.points] = [...fromEvents].sort(byFewestGivers(givers.events))[0];
        }
        else if (own.length) {
            [out.pointsItem, out.points] = own.sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
        }
    }
    return out.chests !== undefined || out.points !== undefined ? out : undefined;
}
/** A citadel's name key: `atom.name.<kind>_stronghold` (the citadels the names build keeps, static-data.ts). */
const CITADEL_KEY = /^atom\.name\.[a-z]+_stronghold$/;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const isRow = (r) => Array.isArray(r);
const nonEmpty = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0;
function rowsOf(t) {
    return Object.entries(t ?? {})
        .filter((e) => isRow(e[1]))
        .map(([id, row]) => [Number(id), row])
        .sort((a, b) => a[0] - b[0]);
}
/** How a player fields a priced unit: its march cost decides, then its tags. */
function kindOf(tags, lead, dom, auth) {
    if (auth > 0)
        return 'mercenaries';
    if (dom > 0)
        return 'monsters';
    if (lead <= 0)
        return null;
    if (tags.has('engine') || tags.has('siege'))
        return 'siege';
    if (tags.has('guardsmen'))
        return 'guardsmen';
    if (tags.has('specialist'))
        return 'specialists';
    return null;
}
/**
 * Silver to train one of each unit, from T12 — the game's buy table: f2[0] the
 * price `{itemId: amount}`, f4[1] the product `{unitId: count}` (a row's own id
 * is NOT the unit's). The lowest-id row selling exactly one unit for Silver.
 */
function trainingSilver(t12) {
    const out = new Map();
    for (const [, row] of rowsOf(t12)) {
        const price = Array.isArray(row[2]) ? row[2][0] : undefined;
        const product = Array.isArray(row[4]) ? row[4][1] : undefined;
        if (!nonEmpty(price) || !nonEmpty(product))
            continue;
        const silver = num(price[SILVER]);
        const items = Object.entries(product);
        if (!(silver > 0) || items.length !== 1 || num(items[0][1]) !== 1)
            continue;
        const unitId = Number(items[0][0]);
        if (!out.has(unitId))
            out.set(unitId, silver);
    }
    return out;
}
/**
 * The Temple's revival discount per level, from T14 (buildings: f6 `{level:
 * [level, …]}`). A level points at its window text — a JSON string with
 * `props: [{propText, propValue}]` — and the Temple is the building whose
 * levels carry the revival line (`times(value=5.91)`), found by that text key
 * rather than by its type id.
 */
function templeRevival(t14, str) {
    for (const [type, row] of rowsOf(t14)) {
        const levels = row[6];
        if (!levels || typeof levels !== 'object' || Array.isArray(levels))
            continue;
        const times = {};
        for (const [level, entry] of Object.entries(levels)) {
            if (!Array.isArray(entry))
                continue;
            for (const ref of entry) {
                const text = typeof ref === 'number' ? str(ref) : undefined;
                if (!text || !text.includes(REVIVAL_PROP))
                    continue;
                try {
                    const props = JSON.parse(text).props ?? [];
                    const value = Number(/value=([\d.]+)/.exec(props.find((p) => p.propText === REVIVAL_PROP)?.propValue ?? '')?.[1]);
                    if (value > 0)
                        times[level] = value;
                }
                catch { /* not a props text */ }
            }
        }
        if (Object.keys(times).length)
            return { type, times };
    }
    return undefined;
}
function buildBattleData(t7, t9, look, version, t12, t14, epics) {
    const tagList = (v) => (Array.isArray(v) ? v : []).map((r) => look.str(r)?.toLowerCase()).filter((s) => !!s);
    const trainPrice = trainingSilver(t12);
    // Every unit that can fight, by id.
    const all = new Map();
    for (const [id, row] of rowsOf(t9)) {
        const str = num(row[10]);
        const hp = num(row[12]);
        const name = look.name(row[1]);
        if (!(str > 0) || !(hp > 0) || !name)
            continue;
        const tags = tagList(row[23]);
        const vs = [];
        for (const f of Array.isArray(row[38]) ? row[38] : []) {
            if (!Array.isArray(f) || !Array.isArray(f[0]))
                continue;
            const on = tagList(f[0]);
            const pct = num(f[1]);
            const mult = num(f[2]) > 0 ? num(f[2]) / 100 : 1;
            if (on.length && (pct || mult !== 1))
                vs.push([on, pct, mult]);
        }
        const lead = num(row[16]) / 100;
        const auth = num(row[17]) / 100;
        const dom = num(row[18]) / 100;
        const priced = Array.isArray(row[6]) && nonEmpty(row[6][0]);
        const unit = { name, tier: num(row[2]), str, hp, tags, vs, icon: look.str(row[4]) ?? '', priced };
        const kind = priced ? kindOf(new Set(tags), lead, dom, auth) : null;
        if (kind) {
            unit.kind = kind;
            const gold = num(row[6][0] && typeof row[6][0] === 'object' ? row[6][0]['1'] : undefined);
            if (gold > 0)
                unit.revive = gold;
            const silver = trainPrice.get(id);
            if (silver && kind !== 'mercenaries')
                unit.train = silver;
            if (kind === 'mercenaries')
                unit.auth = auth;
            else if (kind === 'monsters')
                unit.dom = dom;
            else
                unit.lead = lead;
        }
        all.set(id, unit);
    }
    // A trained troop or mercenary appears again under a higher id with the same
    // numbers and no march cost (75xxx): the lowest id is the one armies carry.
    const seen = new Map();
    const fieldable = new Set();
    for (const [id, u] of all) {
        if (!u.kind)
            continue;
        const key = `${u.name}|${u.str}|${u.hp}|${u.kind}`;
        const kept = seen.get(key);
        if (kept) {
            // Should the shop sell the copy, the one armies carry takes its price.
            if (u.train && !kept.train)
                kept.train = u.train;
            delete u.kind;
            delete u.train;
            continue;
        }
        seen.set(key, u);
        fieldable.add(id);
    }
    const groups = new Map();
    const citadelNames = new Set();
    // Per item, the epic kinds (names) that give it — in their reward and in
    // their event rewards: an event-wide trophy or rating is given by many, an
    // epic's own points by its kind alone (epicReward).
    const rewardGivers = new Map();
    const eventGivers = new Map();
    const epicKinds = new Set();
    const count = (m, item, kind) => {
        const set = m.get(item) ?? new Set();
        set.add(kind);
        m.set(item, set);
    };
    for (const [id, row] of rowsOf(t7)) {
        if (row[1] !== MAP_ARMY)
            continue;
        const name = look.name(row[3]);
        const raw = Array.isArray(row[6]) ? row[6][1] : undefined;
        if (!name || !nonEmpty(raw))
            continue;
        if (CITADEL_KEY.test(look.key?.(row[3]) ?? ''))
            citadelNames.add(name);
        const army = Object.entries(raw)
            .map(([u, n]) => [Number(u), num(n)])
            .filter(([, n]) => n > 0);
        if (!army.length || army.some(([u]) => !all.has(u)))
            continue;
        army.sort((a, b) => all.get(b[0]).str * b[1] - all.get(a[0]).str * a[1] || a[0] - b[0]);
        const level = num(row[15]);
        const g = `${name}|${level}`;
        if (!groups.has(g))
            groups.set(g, []);
        const hero = row[10] === 1;
        const captains = num(row[11]);
        const cls = num(row[18]);
        const reward = EPIC_CLASSES.has(cls) && Array.isArray(row[7]) ? row[7][0] : undefined;
        const events = EPIC_CLASSES.has(cls) ? eventRewards(row[19]) : [];
        if (epics && reward && typeof reward === 'object' && !Array.isArray(reward)) {
            epicKinds.add(name);
            for (const k of Object.keys(reward))
                count(rewardGivers, Number(k), name);
            for (const r of events)
                for (const k of Object.keys(r))
                    count(eventGivers, Number(k), name);
        }
        // Who may lead is part of a target's identity: one version can be the Hero's, another a captain's.
        groups.get(g).push({ id, name, level, cls, hero, captains, army, reward, events, killReward: EPIC_CLASSES.has(cls) ? row[27] : undefined, key: JSON.stringify([hero, captains, [...army].sort((a, b) => a[0] - b[0])]) });
    }
    const sizes = (m) => new Map([...m].map(([item, kinds]) => [item, kinds.size]));
    const givers = { reward: sizes(rewardGivers), events: sizes(eventGivers), kinds: epicKinds.size };
    // Which class of a family is the live one. Class 0 never is (older versions:
    // a "Common Elf squad" of legacy Inferno units, the old Legendary and Epic
    // Elf/Barbarian/Cursed squads — no shared report ever hit one, Nov 28 2026).
    // A citadel family keeps its citadels (class 4; its class-2 objects are the
    // old citadels, 0 of 29 hits); any other its main class (Common Elf squad:
    // 30 of class 1, 5 stray class-2 objects).
    const liveClass = new Map();
    {
        const counts = new Map();
        for (const list of groups.values()) {
            for (const c of list) {
                if (c.cls === 0)
                    continue;
                const m = counts.get(c.name) ?? new Map();
                m.set(c.cls, (m.get(c.cls) ?? 0) + 1);
                counts.set(c.name, m);
            }
        }
        for (const [name, m] of counts) {
            // A citadel is live only as class 4: Barbarian 25 and Inferno 15 exist only as
            // class 2 and are not in the game (the user, Nov 28 2026: Elven and Cursed only).
            if (citadelNames.has(name) || m.has(CLASS_CITADEL)) {
                if (m.has(CLASS_CITADEL))
                    liveClass.set(name, CLASS_CITADEL);
                continue;
            }
            liveClass.set(name, [...m].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0]);
        }
    }
    const targets = [];
    const used = new Set(fieldable);
    for (const list of groups.values()) {
        const pick = list.filter((c) => c.cls !== 0 && c.cls === liveClass.get(c.name));
        const byArmy = new Map();
        for (const c of pick) {
            const t = byArmy.get(c.key);
            if (t) {
                t.ids.push(c.id);
                continue;
            }
            // An epic's versions share their army and their amounts (Hellforge's
            // chest item differs between versions, never its count): the first one's.
            const reward = epics && c.reward !== undefined ? epicReward(c.reward, epics, givers, c.events, c.killReward) : undefined;
            byArmy.set(c.key, { ids: [c.id], name: c.name, level: c.level, cls: c.cls, hero: c.hero, captains: c.captains, army: c.army, ...(reward ? { reward } : {}) });
        }
        for (const t of byArmy.values()) {
            targets.push(t);
            for (const [u] of t.army)
                used.add(u);
        }
    }
    targets.sort((a, b) => a.name.localeCompare(b.name) || a.level - b.level || a.ids[0] - b.ids[0]);
    const units = {};
    for (const id of [...used].sort((a, b) => a - b)) {
        const { priced: _p, ...u } = all.get(id);
        units[String(id)] = u;
    }
    const temple = templeRevival(t14, look.str);
    return { format: exports.BATTLE_DATA_FORMAT, version, units, targets, ...(temple ? { temple } : {}) };
}
/** The English names of the units battle data carries, for names.json (and so the game's own text in every site language). */
function battleUnitNames(data) {
    return Object.fromEntries(Object.entries(data.units).map(([id, u]) => [id, u.name]));
}
//# sourceMappingURL=battle-data.js.map
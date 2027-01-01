"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.TABLE_CLAN_WEALTH = void 0;
exports.buildClanWealthLevels = buildClanWealthLevels;
exports.levelAt = levelAt;
exports.chestWealthValues = chestWealthValues;
exports.netPerDay = netPerDay;
exports.shareAtLevel = shareAtLevel;
exports.median = median;
exports.wealthGauge = wealthGauge;
exports.TABLE_CLAN_WEALTH = 37;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** T37's rows → the levels, lowest first. Rows that don't read are skipped. */
function buildClanWealthLevels(table) {
    const out = [];
    for (const row of Object.values(table ?? {})) {
        if (!Array.isArray(row))
            continue;
        const from = num(row[0]);
        const speed = num(row[1]);
        if (from === null || speed === null)
            continue;
        const reward = Array.isArray(row[4]) ? row[4] : [];
        const items = reward[0] && typeof reward[0] === 'object' && !Array.isArray(reward[0]) ? reward[0] : {};
        out.push({
            from,
            fasterFrom: num(row[3]) ?? from,
            decayPerHour: Math.round((speed * 3600) / 1e6),
            chests: Object.values(items).reduce((n, c) => n + (num(c) ?? 0), 0),
            items: Object.keys(items).map(Number).filter(Number.isInteger).sort((a, b) => a - b),
        });
    }
    return out.sort((a, b) => a.from - b.from);
}
/** The level whose decay applies at `wealth` (its index in `levels`). */
function levelAt(levels, wealth) {
    let at = 0;
    for (let i = 1; i < levels.length; i++)
        if (wealth >= levels[i].fasterFrom)
            at = i;
    return at;
}
/** How much more a likely reading counts than a less likely one, by decay seconds crossed. */
const SECOND_WEIGHTS = [1, 0.9, 0.4];
/**
 * A reading's possible per-chest values. The game takes its decay a whole
 * second at a time, so a window that crossed a second lost one second's decay
 * (556 at 300M, 5,556 at 3B): the value is the change plus 0, 1 or 2 seconds
 * of decay, over the batch.
 */
function candidates(s, levels) {
    const perSecond = (levels[levelAt(levels, s.before)]?.decayPerHour ?? 0) / 3600;
    const out = [];
    for (let k = 0; k < SECOND_WEIGHTS.length; k++) {
        const v = (s.after - s.before + k * perSecond) / Math.max(1, s.batch);
        if (v < -0.5)
            continue;
        out.push({ value: Math.max(0, Math.round(v)), weight: SECOND_WEIGHTS[k] });
        if (perSecond === 0)
            break;
    }
    return out;
}
/** The value most readings agree on (±1), with how many agree. */
function vote(readings) {
    let best = null;
    for (const r of readings) {
        for (const c of r) {
            let score = 0;
            let agreeing = 0;
            for (const other of readings) {
                const w = Math.max(0, ...other.filter((o) => Math.abs(o.value - c.value) <= 1).map((o) => o.weight));
                if (w > 0) {
                    score += w;
                    agreeing++;
                }
            }
            if (!best || score > best.score + 1e-9)
                best = { value: c.value, score, agreeing };
        }
    }
    return best && { value: best.value, agreeing: best.agreeing };
}
/**
 * What one opening of each chest kind adds to the clan's wealth, from the
 * measured claims. A reading can be off two ways: a decay second (above), or
 * another member opening their own copies inside the window (+28, +72,728).
 * So each kind takes the value most of its readings agree on, and a kind no
 * two readings agree on yet takes its source's agreed value (the source's
 * chests share one: every Level 25 Crypt chest adds 428) until a second
 * reading confirms its own — `fromGroup` when its own reading said otherwise.
 */
function chestWealthValues(samples, levels) {
    const byKey = new Map();
    const byGroup = new Map();
    const groupOf = new Map();
    for (const s of samples) {
        const c = candidates(s, levels);
        if (!c.length)
            continue;
        (byKey.get(s.key) ?? byKey.set(s.key, []).get(s.key)).push(c);
        (byGroup.get(s.group) ?? byGroup.set(s.group, []).get(s.group)).push(c);
        groupOf.set(s.key, s.group);
    }
    const groupValue = new Map();
    for (const [g, readings] of byGroup) {
        const v = vote(readings);
        if (v && v.agreeing >= 2)
            groupValue.set(g, v);
    }
    const out = new Map();
    for (const [key, readings] of byKey) {
        const own = vote(readings);
        if (!own)
            continue;
        const group = groupValue.get(groupOf.get(key));
        let value = own.value;
        let agreeing = own.agreeing;
        let fromGroup = false;
        if (own.agreeing < 2 && group) {
            // A reading that crossed a decay second can be the source's value too.
            const explains = readings.some((r) => r.some((c) => Math.abs(c.value - group.value) <= 1));
            value = group.value;
            if (!explains) {
                agreeing = 0;
                fromGroup = true;
            }
        }
        out.set(key, { value, samples: readings.length, agreeing, fromGroup });
    }
    return out;
}
/**
 * How close to a milestone counts as "at" it. A clan held at one sits on it:
 * every push past it burns back within seconds at the faster decay, so its
 * wealth reads the same whatever it gains — a held clan's pace is in its
 * chests, not in its wealth readings.
 */
const AT_MILESTONE = 0.02;
/** The wealth's change a day over the last day of readings (at least 12 hours of them), or null. */
function netPerDay(readings, now) {
    const day = readings.filter((r) => r.at >= now - 86_400_000 && r.at <= now);
    if (day.length < 2)
        return null;
    const a = day[0];
    const b = day[day.length - 1];
    const hours = (b.at - a.at) / 3_600_000;
    return hours >= 12 ? ((b.wealth - a.wealth) / hours) * 24 : null;
}
/** Readings further apart than this say nothing about the time between them. */
const MAX_READING_GAP_MS = 6 * 3_600_000;
/**
 * The part of the time since `from` the clan's wealth read at or above
 * `milestone` (0–1), each reading standing for half the time to its
 * neighbours — so a burst of manual scans doesn't outweigh a quiet night.
 * Null with less than 12 hours covered.
 */
function shareAtLevel(readings, milestone, from, now) {
    const window = readings.filter((r) => r.at >= from && r.at <= now);
    let covered = 0;
    let at = 0;
    for (let i = 1; i < window.length; i++) {
        const a = window[i - 1];
        const b = window[i];
        const ms = b.at - a.at;
        if (ms > MAX_READING_GAP_MS)
            continue;
        covered += ms;
        at += (ms / 2) * (Number(a.wealth >= milestone) + Number(b.wealth >= milestone));
    }
    return covered >= 12 * 3_600_000 ? at / covered : null;
}
/** The middle value (the mean of the middle two), or null for none. */
function median(values) {
    if (!values.length)
        return null;
    const s = [...values].sort((a, b) => a - b);
    const mid = s.length >> 1;
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
/**
 * The milestone gauge: where the clan is, what its chests add a day against
 * what climbing away takes, and the gap in chests and points. Every member
 * gets a copy of each chest a clanmate finds, and each copy opened adds the
 * chest's wealth: the chests' pace is their value × the members. A clan away
 * from its milestone climbs or slides by its readings (the decay there is
 * known); at it, it is held until the chests' pace beats the decay above.
 * Null without levels or a reading.
 */
function wealthGauge(input) {
    const { levels, readings, now, days, members } = input;
    const last = readings[readings.length - 1];
    if (!levels.length || !last)
        return null;
    const level = levelAt(levels, last.wealth);
    // The milestone: the highest threshold at or (just) under the clan's wealth.
    let m = 0;
    for (let i = 1; i < levels.length; i++)
        if (last.wealth >= levels[i].from * (1 - AT_MILESTONE))
            m = i;
    const milestone = levels[m].from;
    const next = levels[m + 1]?.from ?? null;
    const needPerDay = levels[m].decayPerHour * 24;
    const gain = members && input.openingWealth > 0 ? (input.openingWealth * members) / days : null;
    const typicalOpening = median(input.openingWealthByDay ?? []);
    const net = netPerDay(readings, now);
    const atMilestone = last.wealth <= levels[m].fasterFrom + milestone * AT_MILESTONE;
    let state = null;
    let daysTo = null;
    if (!atMilestone && net !== null) {
        state = net >= 0 ? 'climbing' : 'sliding';
        if (net > 0 && next !== null)
            daysTo = (next - last.wealth) / net;
        if (net < 0)
            daysTo = (last.wealth - milestone) / -net;
    }
    else if (atMilestone && gain !== null) {
        state = gain > needPerDay ? 'climbing' : 'held';
        if (state === 'climbing' && next !== null)
            daysTo = (next - last.wealth) / (gain - needPerDay);
    }
    const gapPerDay = gain === null ? null : Math.max(0, needPerDay - gain);
    const chestsPerDay = input.chestsFound / days;
    const perChestFound = gain !== null && chestsPerDay > 0 ? gain / chestsPerDay : null;
    const pointsPerDay = input.points / days;
    const perPoint = gain !== null && pointsPerDay > 0 ? gain / pointsPerDay : null;
    const neededPointsPerDay = perPoint ? needPerDay / perPoint : null;
    const holdPerDay = m > 0 ? levels[m - 1].decayPerHour * 24 : null;
    const perWeek = (perDay) => (perDay !== null && members ? (perDay * 7) / members : null);
    return {
        wealth: last.wealth,
        readAt: new Date(last.at).toISOString(),
        level,
        decayPerHour: levels[level].decayPerHour,
        milestone,
        next,
        needPerDay,
        hold: holdPerDay !== null ? {
            perDay: holdPerDay,
            perHour: levels[m - 1].decayPerHour,
            shareAt: shareAtLevel(readings, milestone, now - days * 86_400_000, now),
            chestsPerDay: perChestFound ? holdPerDay / perChestFound : null,
            pointsPerMemberWeek: perWeek(perPoint ? holdPerDay / perPoint : null),
        } : null,
        gainPerDay: gain,
        typicalPerDay: gain !== null && members && typicalOpening !== null ? typicalOpening * members : null,
        netPerDay: net,
        days,
        state,
        daysTo,
        gapPerDay,
        members,
        chestsPerDay,
        perChestFound,
        extraChestsPerDay: gapPerDay !== null && perChestFound ? gapPerDay / perChestFound : null,
        points: input.points > 0 ? {
            perDay: pointsPerDay,
            neededPerDay: neededPointsPerDay,
            perMemberWeek: perWeek(pointsPerDay),
            neededPerMemberWeek: perWeek(neededPointsPerDay),
            weeklyGoal: input.weeklyGoal,
        } : null,
        kinds: input.kinds.filter((k) => k.value > 0).map((k) => {
            const perChest = k.value * (members ?? 1);
            return { source: k.source, value: k.value, perChest, count: k.count, extraPerDay: gapPerDay !== null ? gapPerDay / perChest : null };
        }),
    };
}
//# sourceMappingURL=clan-wealth.js.map
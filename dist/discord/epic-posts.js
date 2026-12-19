"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ALERT_LINES = exports.FRESH_MS = exports.BATCH = void 0;
exports.epicPostWarningKey = epicPostWarningKey;
exports.epicsPageUrl = epicsPageUrl;
exports.compactNumber = compactNumber;
exports.describeEpic = describeEpic;
exports.epicEmbed = epicEmbed;
exports.resetEpicPostsForTests = resetEpicPostsForTests;
exports.postNewEpics = postNewEpics;
exports.epicsAtStackTarget = epicsAtStackTarget;
exports.stackAlertEmbed = stackAlertEmbed;
exports.postStackAlerts = postStackAlerts;
exports.resetStackAlertsForTests = resetStackAlertsForTests;
/**
 * New epics posted to Discord (the epic watch, docs/kingdom-epics.md). Opt-in
 * per clan: Clans → Integrations → Discord → "Post new epics", with a channel
 * of its own (blank = the clan's Discord channel).
 *
 *  - Each epic of the clan's kingdom once, as an embed: what it is, where
 *    (the game's own K:/X:/Y: form, so it can be typed into the map search),
 *    when it appeared and ends, its points, chests and stacks.
 *  - Only epics announced since the switch went on, and none older than
 *    FRESH_MS (a bot that was down doesn't post a day of dead epics), none
 *    already gone.
 *  - Run by the epic watch's tick (every 30 s, right after the map read, so
 *    the post carries its end and health) and when the bot connects or its
 *    settings are saved. Oldest first, at most BATCH a run.
 *  - The title links to the site's Epics page (the clan's public address, else
 *    WEB_EXTERNAL_URL; no link when neither is set), the stack alert's too.
 *  - Recorded only once Discord took it; a failed post is tried again after
 *    5, 10, 20… min (the announcements' back-off), the clan's later epics
 *    waiting behind it so the channel stays in order. Saving the Discord
 *    settings starts the tries over.
 *
 * Never throws.
 */
const discord_js_1 = require("discord.js");
const kingdom_epic_repo_js_1 = require("../data/repositories/kingdom-epic-repo.js");
const battle_data_js_1 = require("../data/battle-data.js");
const kingdom_epics_js_1 = require("../game-protocol/kingdom-epics.js");
const log_buffer_js_1 = require("../utils/log-buffer.js");
const logger_js_1 = require("../utils/logger.js");
const announcement_posts_js_1 = require("./announcement-posts.js");
const log = (0, logger_js_1.childLogger)('discord');
/** Epics a run posts at most (the rest follow on the next tick). */
exports.BATCH = 5;
/** An epic announced longer ago than this is no longer posted. */
exports.FRESH_MS = 2 * 3600_000;
/** The site's accent gold (--accent-gold). */
const EPIC_COLOR = 0xf0c040;
/** Discord's limit on an embed's description. */
const DESCRIPTION_MAX = 4096;
function epicPostWarningKey(clanId) {
    return `discord-epics:clan:${clanId}`;
}
/**
 * The Epics page on the site at `base` (clanPublicUrl), for the posts' title
 * link; undefined unless `base` is an http(s) address — setURL throws on
 * anything else, and a post must not fail over its link.
 */
function epicsPageUrl(base) {
    const b = base.trim().replace(/\/+$/, '');
    try {
        const u = new URL(b);
        if (u.protocol !== 'http:' && u.protocol !== 'https:')
            return undefined;
    }
    catch {
        return undefined;
    }
    return `${b}/#epics`;
}
/** 50 000 000 → "50M", 1 600 000 000 → "1.6B", 825 000 000 → "825M". */
function compactNumber(n) {
    const units = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
    for (const [v, s] of units) {
        if (Math.abs(n) >= v) {
            const x = n / v;
            return `${x >= 100 ? Math.round(x) : Number(x.toFixed(1))}${s}`;
        }
    }
    return String(Math.round(n));
}
/** What the post says about an epic, from the store and the game's files. */
function describeEpic(epic) {
    const data = (0, battle_data_js_1.loadBattleData)();
    const target = data ? (0, kingdom_epics_js_1.epicTarget)(data, epic.staticId) : null;
    const ends = (0, kingdom_epics_js_1.epicEnds)(epic, (0, kingdom_epic_repo_js_1.typicalEarlyLifetimes)(epic.realm, Date.now()).get(epic.staticId));
    const out = {
        epic, name: target?.name ?? `Epic ${epic.staticId}`,
        endsAt: ends.endsAt !== null ? Math.floor(ends.endsAt / 1000) : null, endsEstimated: ends.endsEstimated,
    };
    if (!target)
        return out;
    out.points = target.reward?.points;
    out.chests = target.reward?.chests;
    out.stacksTotal = target.army.length;
    if (data && epic.army) {
        const s = (0, kingdom_epics_js_1.epicState)(epic.army, target, data.units);
        if (s) {
            out.pointsLeft = s.pointsLeft;
            out.chestsLeft = s.chestsLeft;
        }
    }
    return out;
}
/** The embed for one new epic. `test` marks the settings page's test post; `url` (the Epics page) links the title. */
function epicEmbed(e, clanName, opts = {}) {
    const { epic } = e;
    const appeared = Math.floor((epic.createdAt ? epic.createdAt * 1000 : epic.postedAt) / 1000);
    const endsAt = e.endsAt !== undefined ? e.endsAt : epic.expiresAt;
    const ends = endsAt ? ` · ends ${e.endsEstimated ? 'about ' : ''}<t:${endsAt}:R>` : '';
    const lines = [`**K:${epic.realm} X:${epic.x} Y:${epic.y}**`, `Appeared <t:${appeared}:R>${ends}`];
    const embed = new discord_js_1.EmbedBuilder()
        .setTitle(`⚔️ ${e.name}`)
        .setDescription(lines.join('\n'))
        .setColor(EPIC_COLOR)
        .setFooter({ text: opts.test ? `${clanName} · epic watch · test post` : `${clanName} · epic watch` })
        .setTimestamp(new Date(epic.postedAt));
    if (opts.url)
        embed.setURL(opts.url);
    const fields = [];
    if (e.points) {
        fields.push({
            name: 'Points',
            value: e.pointsLeft !== undefined && e.pointsLeft < e.points ? `${compactNumber(e.pointsLeft)} / ${compactNumber(e.points)}` : compactNumber(e.points),
            inline: true,
        });
    }
    if (e.chests) {
        fields.push({
            name: 'Chests',
            value: e.chestsLeft !== undefined && e.chestsLeft < e.chests ? `${e.chestsLeft} / ${e.chests}` : String(e.chests),
            inline: true,
        });
    }
    if (e.stacksTotal) {
        const alive = epic.stacksAlive ?? e.stacksTotal;
        fields.push({ name: 'Stacks', value: `${alive} / ${e.stacksTotal}`, inline: true });
    }
    if (fields.length)
        embed.addFields(fields);
    return embed;
}
const running = new Set();
function resetEpicPostsForTests() {
    running.clear();
}
const shorten = (err, max = 200) => {
    const msg = String(err instanceof Error ? err.message : err);
    return msg.length > max ? `${msg.slice(0, max - 1)}…` : msg;
};
/**
 * Post the kingdom's epics the clan hasn't posted, announced since `sinceS`
 * (unix s), oldest first. Stops at the first one waiting out a failure or
 * failing now. Never throws.
 */
async function postNewEpics(clanId, realm, sinceS, deps) {
    if (running.has(clanId))
        return { posted: 0, error: null };
    running.add(clanId);
    const now = deps.now ?? Date.now;
    let posted = 0;
    try {
        const t = now();
        for (const p of (0, kingdom_epic_repo_js_1.listEpicsToPost)(clanId, realm, sinceS * 1000, t - exports.FRESH_MS, Math.floor(t / 1000), announcement_posts_js_1.MAX_ATTEMPTS, exports.BATCH)) {
            if (p.attempts > 0 && p.triedAt !== null && now() - p.triedAt < (0, announcement_posts_js_1.retryDelayMs)(p.attempts))
                break;
            try {
                await deps.send(describeEpic(p.epic));
            }
            catch (err) {
                const error = shorten(err);
                const attempts = (0, kingdom_epic_repo_js_1.markEpicPostFailed)(clanId, p.epic.id, now());
                const gaveUp = attempts >= announcement_posts_js_1.MAX_ATTEMPTS;
                const status = gaveUp ? `${error} (gave up after ${attempts} tries)` : error;
                (0, kingdom_epic_repo_js_1.setClanEpicPostStatus)(clanId, { at: new Date(now()).toISOString(), error: status });
                log.warn({ resolveKey: epicPostWarningKey(clanId) }, `Clan #${clanId}: epic ${p.epic.staticId} at ${p.epic.realm}:${p.epic.x}:${p.epic.y} not posted to Discord (try ${attempts} of ${announcement_posts_js_1.MAX_ATTEMPTS}${gaveUp ? ', giving up' : ''}): ${error}`);
                return { posted, error: status };
            }
            (0, kingdom_epic_repo_js_1.markEpicPosted)(clanId, p.epic.id, new Date(now()).toISOString());
            (0, kingdom_epic_repo_js_1.setClanEpicPostStatus)(clanId, { at: new Date(now()).toISOString(), error: '' });
            posted++;
        }
        if (posted) {
            (0, log_buffer_js_1.resolveEntries)(epicPostWarningKey(clanId));
            log.info(`Clan #${clanId}: ${posted} new epic${posted === 1 ? '' : 's'} posted to Discord`);
        }
        return { posted, error: null };
    }
    catch (err) {
        log.warn({ noAlert: true }, `Clan #${clanId}: epics not posted to Discord this time: ${String(err)}`);
        return { posted, error: null };
    }
    finally {
        running.delete(clanId);
    }
}
// ── Stack alerts ─────────────────────────────────────────────────────────────
//
// What most players want is to hit an epic once it has lost stacks (the user,
// Dec 19 2026). With the clan's switch on, each epic is posted once, the first
// time a read sees it with the clan's target — `drop` stacks fewer than it
// started with (1 = the first stack lost) — in the alerts channel. That came
// seconds before the epic died (the first live alert: 3 of 4 stacks, 19 %
// left), so it can come early: with `earlyPct` set, an epic one stack short of
// the target is posted once the next stack to go is down to that share of its
// units (epicState's weakestStack). Each epic is still posted once. Epics that
// reach it together go out in one message (at most ALERT_LINES; the rest
// follow on the next tick). A failed message backs off like the others; a
// settings save starts it over.
/** Epics one alert lists at most. */
exports.ALERT_LINES = 20;
/**
 * The epics among `candidates` at the clan's stack target: alive ≤ total −
 * drop (and still alive), or — early — alive = total − drop + 1 with the next
 * stack down to `earlyPct` % of its units.
 */
function epicsAtStackTarget(candidates, data, want) {
    const out = [];
    for (const c of candidates) {
        const target = (0, kingdom_epics_js_1.epicTarget)(data, c.epic.staticId);
        const alive = c.epic.stacksAlive;
        if (!target || alive === null || alive <= 0)
            continue;
        const total = target.army.length;
        const s = c.epic.army ? (0, kingdom_epics_js_1.epicState)(c.epic.army, target, data.units) : null;
        const reached = alive <= total - want.drop;
        const early = !reached && want.earlyPct > 0 && alive === total - want.drop + 1
            && s?.weakestStack !== undefined && s.weakestStack <= want.earlyPct / 100;
        if (!reached && !early)
            continue;
        out.push({
            ...c,
            line: {
                epic: c.epic, name: target.name, alive, total, nextStack: s?.weakestStack, early,
                points: target.reward?.points, pointsLeft: s?.pointsLeft, chests: target.reward?.chests, chestsLeft: s?.chestsLeft,
            },
        });
    }
    return out;
}
/** A stack's share as the line shows it: whole percent, "<1%" for a sliver. */
function stackShare(share) {
    return share > 0 && share < 0.005 ? '<1%' : `${Math.round(share * 100)}%`;
}
/** One message for every epic that reached the target: name, location, stacks, points and chests left; `url` (the Epics page) links the title. */
function stackAlertEmbed(lines, realm, drop, clanName, atMs, opts = {}) {
    const n = lines.length;
    const down = `down ${drop} stack${drop === 1 ? '' : 's'}`;
    const title = lines.some((l) => l.early)
        ? `🎯 ${n} epic${n === 1 ? '' : 's'} ${down} or about to be in K${realm}`
        : `🎯 ${n} epic${n === 1 ? '' : 's'} ${down} or more in K${realm}`;
    const body = lines.map((l) => {
        const stacks = `${l.alive} of ${l.total} stacks`;
        const parts = [`**${l.name}**`, `K:${l.epic.realm} X:${l.epic.x} Y:${l.epic.y}`,
            // "weakest stack", not "next at": that read as the next chest's mark (the user, Dec 19 2026).
            l.nextStack !== undefined && l.nextStack < 0.995 ? `${stacks} · weakest stack: ${stackShare(l.nextStack)} left` : stacks];
        if (l.points && l.pointsLeft !== undefined)
            parts.push(`${compactNumber(l.pointsLeft)} / ${compactNumber(l.points)} points`);
        if (l.chests && l.chestsLeft !== undefined)
            parts.push(`${l.chestsLeft}/${l.chests} chests`);
        return parts.join(' · ');
    }).join('\n');
    const embed = new discord_js_1.EmbedBuilder()
        .setTitle(title)
        .setDescription(body.length > DESCRIPTION_MAX ? `${body.slice(0, DESCRIPTION_MAX - 1)}…` : body)
        .setColor(EPIC_COLOR)
        .setFooter({ text: `${clanName} · epic watch` })
        .setTimestamp(new Date(atMs));
    if (opts.url)
        embed.setURL(opts.url);
    return embed;
}
const alerting = new Set();
/** Post the clan's stack alert for the kingdom's epics newly at its target. Never throws. */
async function postStackAlerts(clanId, realm, want, clanName, deps) {
    if (alerting.has(clanId))
        return { posted: 0, error: null };
    alerting.add(clanId);
    const now = deps.now ?? Date.now;
    try {
        const data = deps.data !== undefined ? deps.data : (0, battle_data_js_1.loadBattleData)();
        if (!data)
            return { posted: 0, error: null };
        const due = epicsAtStackTarget((0, kingdom_epic_repo_js_1.listEpicAlertCandidates)(clanId, realm, Math.floor(now() / 1000), announcement_posts_js_1.MAX_ATTEMPTS), data, want);
        if (!due.length)
            return { posted: 0, error: null };
        // They go together, so they wait together: any still backing off holds the message.
        if (due.some((d) => d.attempts > 0 && d.triedAt !== null && now() - d.triedAt < (0, announcement_posts_js_1.retryDelayMs)(d.attempts)))
            return { posted: 0, error: null };
        const batch = due.slice(0, exports.ALERT_LINES);
        const ids = batch.map((d) => d.epic.id);
        try {
            await deps.send(stackAlertEmbed(batch.map((d) => d.line), realm, want.drop, clanName, now(), { url: deps.pageUrl }));
        }
        catch (err) {
            const error = shorten(err);
            const attempts = (0, kingdom_epic_repo_js_1.markEpicAlertsFailed)(clanId, ids, now());
            (0, kingdom_epic_repo_js_1.setClanEpicPostStatus)(clanId, { at: new Date(now()).toISOString(), error });
            log.warn({ resolveKey: epicPostWarningKey(clanId) }, `Clan #${clanId}: stack alert for ${ids.length} epic${ids.length === 1 ? '' : 's'} not posted to Discord (try ${attempts} of ${announcement_posts_js_1.MAX_ATTEMPTS}): ${error}`);
            return { posted: 0, error };
        }
        (0, kingdom_epic_repo_js_1.markEpicsAlerted)(clanId, ids, new Date(now()).toISOString());
        (0, kingdom_epic_repo_js_1.setClanEpicPostStatus)(clanId, { at: new Date(now()).toISOString(), error: '' });
        (0, log_buffer_js_1.resolveEntries)(epicPostWarningKey(clanId));
        log.info(`Clan #${clanId}: stack alert posted to Discord (${ids.length} epic${ids.length === 1 ? '' : 's'})`);
        return { posted: ids.length, error: null };
    }
    catch (err) {
        log.warn({ noAlert: true }, `Clan #${clanId}: stack alerts not posted this time: ${String(err)}`);
        return { posted: 0, error: null };
    }
    finally {
        alerting.delete(clanId);
    }
}
function resetStackAlertsForTests() {
    alerting.clear();
}
//# sourceMappingURL=epic-posts.js.map
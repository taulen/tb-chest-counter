"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FRESH_MS = exports.BATCH = void 0;
exports.epicPostWarningKey = epicPostWarningKey;
exports.compactNumber = compactNumber;
exports.describeEpic = describeEpic;
exports.epicEmbed = epicEmbed;
exports.resetEpicPostsForTests = resetEpicPostsForTests;
exports.postNewEpics = postNewEpics;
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
function epicPostWarningKey(clanId) {
    return `discord-epics:clan:${clanId}`;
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
    const out = { epic, name: target?.name ?? `Epic ${epic.staticId}` };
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
/** The embed for one new epic. `test` marks the settings page's test post. */
function epicEmbed(e, clanName, opts = {}) {
    const { epic } = e;
    const appeared = Math.floor((epic.createdAt ? epic.createdAt * 1000 : epic.postedAt) / 1000);
    const lines = [`**K:${epic.realm} X:${epic.x} Y:${epic.y}**`, `Appeared <t:${appeared}:R>${epic.expiresAt ? ` · ends <t:${epic.expiresAt}:R>` : ''}`];
    const embed = new discord_js_1.EmbedBuilder()
        .setTitle(`⚔️ ${e.name}`)
        .setDescription(lines.join('\n'))
        .setColor(EPIC_COLOR)
        .setFooter({ text: opts.test ? `${clanName} · epic watch · test post` : `${clanName} · epic watch` })
        .setTimestamp(new Date(epic.postedAt));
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
//# sourceMappingURL=epic-posts.js.map
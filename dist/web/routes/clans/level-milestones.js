"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createLevelMilestonesRouter = createLevelMilestonesRouter;
const database_js_1 = require("../../../data/database.js");
const clan_repo_js_1 = require("../../../data/repositories/clan-repo.js");
const chat_digest_repo_js_1 = require("../../../data/repositories/chat-digest-repo.js");
const chat_send_state_repo_js_1 = require("../../../data/repositories/chat-send-state-repo.js");
const level_milestone_repo_js_1 = require("../../../data/repositories/level-milestone-repo.js");
const user_repo_js_1 = require("../../../data/repositories/user-repo.js");
const chat_send_js_1 = require("../../../game-protocol/chat-send.js");
const chat_digest_js_1 = require("../../../scheduler/chat-digest.js");
const level_milestones_js_1 = require("../../../scheduler/level-milestones.js");
const auth_js_1 = require("../../middleware/auth.js");
const _shared_js_1 = require("./_shared.js");
/** Only named group chats the scanner account is in — never the clan, kingdom or private chats. */
function pickableChannels(clanId) {
    return (0, chat_digest_repo_js_1.getPostableChannels)(clanId).filter((c) => {
        try {
            (0, chat_send_js_1.assertPostableChannel)(c);
            return true;
        }
        catch {
            return false;
        }
    });
}
/**
 * Level-ups in chat (scheduler/level-milestones.ts): members' new tiers, crypt
 * levels and Dragon evolutions posted into one of the clan's group chats by
 * its scanner account. Clan admins only (requireClanAdmin — a plain member
 * must not be able to make the account post). Saving never posts.
 */
function createLevelMilestonesRouter() {
    const router = (0, _shared_js_1.createClanSubRouter)();
    router.get('/:clanId/level-milestones', auth_js_1.requireClanAdmin, (req, res) => {
        const id = req.parsedClanId;
        if (!(0, clan_repo_js_1.getClanById)(id)) {
            res.status(404).json({ error: 'Clan not found' });
            return;
        }
        const settings = (0, level_milestone_repo_js_1.getLevelMilestoneSettings)(id);
        const channels = pickableChannels(id);
        const scanner = (0, database_js_1.getDb)().prepare(`SELECT (SELECT gp.name FROM game_players gp WHERE gp.player_id = a.player_id
                ORDER BY gp.clan_id = a.clan_id DESC, gp.last_seen DESC LIMIT 1) AS name
         FROM clan_scan_accounts a WHERE a.clan_id = ?`).get(id);
        const until = (0, chat_send_state_repo_js_1.chatPausedUntil)(id);
        const digest = (0, chat_digest_repo_js_1.getChatDigestSettings)(id);
        res.json({
            settings,
            channels: channels.map((c) => ({ url: c.url, name: c.name, memberCount: c.memberCount })),
            // The chosen chat is one the account is in (false: none picked, or not a member).
            targetFound: (0, chat_digest_js_1.resolveTargetChannel)(settings, channels) !== null,
            // Never set up: the digest's chat and language are the likely choice.
            suggested: { channelUrl: digest.channelUrl, language: digest.language },
            scannerPlayer: scanner?.name ?? digest.posterName ?? null,
            sendingDisabled: (0, chat_send_js_1.chatSendingDisabled)(),
            chatPause: until === null ? null : { until, mutedAt: (0, chat_send_state_repo_js_1.getChatSendState)(id).mutedAt },
            limits: { gapMinutes: level_milestones_js_1.MIN_POST_GAP_MS / 60_000, maxAgeHours: level_milestones_js_1.MAX_AGE_MS / 3_600_000, listDays: level_milestones_js_1.LIST_DAYS },
            preview: (0, level_milestones_js_1.previewLevelMilestones)(id),
            posts: (0, level_milestone_repo_js_1.recentMilestonePosts)(id, 10).map((p) => ({
                createdAt: p.createdAt, channelName: p.channelName, status: p.status, error: p.error, text: p.text,
            })),
        });
    });
    router.put('/:clanId/level-milestones', auth_js_1.requireClanAdmin, (req, res) => {
        const id = req.parsedClanId;
        if (!(0, clan_repo_js_1.getClanById)(id)) {
            res.status(404).json({ error: 'Clan not found' });
            return;
        }
        const body = req.body ?? {};
        const current = (0, level_milestone_repo_js_1.getLevelMilestoneSettings)(id);
        const language = body.language ?? current.language;
        if (!(0, chat_digest_repo_js_1.isDigestLanguage)(language)) {
            res.status(400).json({ error: `language must be one of ${chat_digest_repo_js_1.DIGEST_LANGUAGES.join(', ')}` });
            return;
        }
        // The chat must be one of the account's named group chats; the clan,
        // kingdom and private chats are never offered and never accepted.
        let channelUrl = current.channelUrl;
        let channelName = current.channelName;
        if (body.channelUrl !== undefined) {
            if (body.channelUrl === null || body.channelUrl === '') {
                channelUrl = null;
                channelName = '';
            }
            else {
                const chosen = pickableChannels(id).find((c) => c.url === body.channelUrl);
                if (!chosen) {
                    res.status(400).json({ error: 'Pick one of the group chats the scanner account is in' });
                    return;
                }
                channelUrl = chosen.url;
                channelName = chosen.name;
            }
        }
        const enabled = !!(body.enabled ?? current.enabled);
        if (enabled && !channelUrl) {
            res.status(400).json({ error: 'Pick a group chat the scanner account is in first' });
            return;
        }
        const saved = (0, level_milestone_repo_js_1.saveLevelMilestoneSettings)(id, { enabled, channelUrl, channelName, language });
        (0, user_repo_js_1.logAction)(req.user.id, 'clan.level_milestones.update', { clanId: id, enabled: saved.enabled, channel: saved.channelName, language });
        res.json({ ok: true, settings: saved });
    });
    return router;
}
//# sourceMappingURL=level-milestones.js.map
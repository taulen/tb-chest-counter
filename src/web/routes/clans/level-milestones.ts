import type { Router } from 'express';
import { getDb } from '../../../data/database.js';
import { getClanById } from '../../../data/repositories/clan-repo.js';
import { DIGEST_LANGUAGES, getChatDigestSettings, getPostableChannels, isDigestLanguage } from '../../../data/repositories/chat-digest-repo.js';
import { chatPausedUntil, getChatSendState } from '../../../data/repositories/chat-send-state-repo.js';
import { getLevelMilestoneSettings, recentMilestonePosts, saveLevelMilestoneSettings } from '../../../data/repositories/level-milestone-repo.js';
import { logAction } from '../../../data/repositories/user-repo.js';
import { assertPostableChannel, chatSendingDisabled } from '../../../game-protocol/chat-send.js';
import { resolveTargetChannel } from '../../../scheduler/chat-digest.js';
import { LIST_DAYS, MAX_AGE_MS, MIN_POST_GAP_MS, previewLevelMilestones } from '../../../scheduler/level-milestones.js';
import { requireClanAdmin } from '../../middleware/auth.js';
import { createClanSubRouter } from './_shared.js';

/** Only named group chats the scanner account is in — never the clan, kingdom or private chats. */
function pickableChannels(clanId: number) {
  return getPostableChannels(clanId).filter((c) => {
    try {
      assertPostableChannel(c);
      return true;
    } catch {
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
export function createLevelMilestonesRouter(): Router {
  const router = createClanSubRouter();

  router.get('/:clanId/level-milestones', requireClanAdmin, (req, res) => {
    const id = req.parsedClanId!;
    if (!getClanById(id)) {
      res.status(404).json({ error: 'Clan not found' });
      return;
    }
    const settings = getLevelMilestoneSettings(id);
    const channels = pickableChannels(id);
    const scanner = getDb().prepare(
      `SELECT (SELECT gp.name FROM game_players gp WHERE gp.player_id = a.player_id
                ORDER BY gp.clan_id = a.clan_id DESC, gp.last_seen DESC LIMIT 1) AS name
         FROM clan_scan_accounts a WHERE a.clan_id = ?`,
    ).get(id) as { name: string | null } | undefined;
    const until = chatPausedUntil(id);
    const digest = getChatDigestSettings(id);
    res.json({
      settings,
      channels: channels.map((c) => ({ url: c.url, name: c.name, memberCount: c.memberCount })),
      // The chosen chat is one the account is in (false: none picked, or not a member).
      targetFound: resolveTargetChannel(settings, channels) !== null,
      // Never set up: the digest's chat and language are the likely choice.
      suggested: { channelUrl: digest.channelUrl, language: digest.language },
      scannerPlayer: scanner?.name ?? digest.posterName ?? null,
      sendingDisabled: chatSendingDisabled(),
      chatPause: until === null ? null : { until, mutedAt: getChatSendState(id).mutedAt },
      limits: { gapMinutes: MIN_POST_GAP_MS / 60_000, maxAgeHours: MAX_AGE_MS / 3_600_000, listDays: LIST_DAYS },
      preview: previewLevelMilestones(id),
      posts: recentMilestonePosts(id, 10).map((p) => ({
        createdAt: p.createdAt, channelName: p.channelName, status: p.status, error: p.error, text: p.text,
      })),
    });
  });

  router.put('/:clanId/level-milestones', requireClanAdmin, (req, res) => {
    const id = req.parsedClanId!;
    if (!getClanById(id)) {
      res.status(404).json({ error: 'Clan not found' });
      return;
    }
    const body = req.body ?? {};
    const current = getLevelMilestoneSettings(id);
    const language = body.language ?? current.language;
    if (!isDigestLanguage(language)) {
      res.status(400).json({ error: `language must be one of ${DIGEST_LANGUAGES.join(', ')}` });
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
      } else {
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
    const saved = saveLevelMilestoneSettings(id, { enabled, channelUrl, channelName, language });
    logAction(req.user!.id, 'clan.level_milestones.update', { clanId: id, enabled: saved.enabled, channel: saved.channelName, language });
    res.json({ ok: true, settings: saved });
  });

  return router;
}

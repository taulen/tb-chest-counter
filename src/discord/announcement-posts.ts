/**
 * Clan announcements re-posted to Discord (v154, docs/battle-reports.md →
 * Re-posted to Discord). The site already keeps every announcement the game
 * puts in the scanner account's journal (scheduler/clan-announcements.ts);
 * with the clan's switch on, each one made since the switch went on is posted
 * once to the clan's announcements channel (else its Discord channel), oldest
 * first, as the leaders wrote it.
 *
 *  - Run by the between-scans chat poll right after the journal read (every
 *    minute), and when the bot connects or its settings are saved.
 *  - Recorded only once Discord took it. A failed post is tried again, backing
 *    off 5 → 80 min, up to MAX_ATTEMPTS times; the clan's later announcements
 *    wait behind it so the channel stays in order. Saving the Discord settings
 *    starts the tries over.
 *  - Game markup (a coordinates link) becomes its text, Discord's markdown is
 *    escaped so the text reads as it does in the game, and nobody is pinged.
 *
 * Never throws.
 */
import { EmbedBuilder, escapeMarkdown } from 'discord.js';
import {
  listAnnouncementsToRepost,
  markAnnouncementPosted,
  markAnnouncementPostFailed,
  type AnnouncementToRepost,
} from '../data/repositories/clan-announcement-repo.js';
import { setClanAnnouncementPostStatus } from '../data/repositories/clan-repo.js';
import { resolveEntries } from '../utils/log-buffer.js';
import { childLogger } from '../utils/logger.js';

const log = childLogger('discord');

/** Failed posts before an announcement is given up on (5 + 10 + 20 + 40 + 80 min of waits). */
export const MAX_ATTEMPTS = 6;
/** Announcements a run posts at most (the rest follow a minute later). */
export const BATCH = 5;
const RETRY_BASE_MS = 5 * 60_000;
/** Discord's limit on an embed's description. */
const DESCRIPTION_MAX = 4096;
/** The site's accent gold (--accent-gold). */
const ANNOUNCEMENT_COLOR = 0xf0c040;

/** How long after its `attempts`-th failed post an announcement is tried again. */
export function retryDelayMs(attempts: number): number {
  return RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1);
}

/** The System page entry a clan's failed re-posts are logged under; a post that goes out clears it. */
export function announcementPostWarningKey(clanId: number): string {
  return `discord-announcements:clan:${clanId}`;
}

const TAG = /<\/?(?:a|u|b|i|s|strong|em|font|color|size|span|p)\b[^>]*>/gi;
const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

/**
 * The announcement as plain text: the game's markup (`<a href="event:K:1071
 * X:887 Y:747"><u>Player's City … (K:1071 X:887 Y:747)</u></a>`, the one kind
 * seen by Dec 11 2026) reduced to the words it shows, runs of blank lines
 * folded.
 */
export function announcementPlainText(text: string): string {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(TAG, '')
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, (_, e: string) => ENTITY[e])
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export interface AnnouncementForDiscord {
  /** When it was announced (epoch ms). */
  atMs: number;
  author: string;
  text: string;
}

/** The Discord embed for one announcement. `test` marks the settings page's test post. */
export function announcementEmbed(a: AnnouncementForDiscord, clanName: string, opts: { test?: boolean } = {}): EmbedBuilder {
  let body = escapeMarkdown(announcementPlainText(a.text) || a.text.trim());
  if (body.length > DESCRIPTION_MAX) body = `${body.slice(0, DESCRIPTION_MAX - 1)}…`;
  const embed = new EmbedBuilder()
    .setTitle('📣 Clan announcement')
    .setDescription(body)
    .setColor(ANNOUNCEMENT_COLOR)
    .setFooter({ text: opts.test ? `${clanName} · test post` : clanName })
    .setTimestamp(new Date(a.atMs));
  if (a.author) embed.setAuthor({ name: a.author });
  return embed;
}

export interface RepostDeps {
  /** Post one announcement; throws when Discord didn't take it. */
  send: (a: AnnouncementToRepost) => Promise<void>;
  now?: () => number;
}

export interface RepostResult {
  posted: number;
  /** The failed post's error, or null. */
  error: string | null;
}

const running = new Set<number>();

/** Test seam. */
export function resetAnnouncementPostsForTests(): void {
  running.clear();
}

const shorten = (err: unknown, max = 200): string => {
  const msg = String(err instanceof Error ? err.message : err);
  return msg.length > max ? `${msg.slice(0, max - 1)}…` : msg;
};

/**
 * Post the clan's announcements made since `sinceS` (unix s) that are not on
 * Discord yet, oldest first. Stops at the first one still waiting out a
 * failure, or failing now. Never throws.
 */
export async function repostAnnouncements(clanId: number, sinceS: number, deps: RepostDeps): Promise<RepostResult> {
  if (running.has(clanId)) return { posted: 0, error: null };
  running.add(clanId);
  const now = deps.now ?? Date.now;
  let posted = 0;
  try {
    for (const a of listAnnouncementsToRepost(clanId, sinceS, MAX_ATTEMPTS, BATCH)) {
      if (a.attempts > 0 && a.triedAt !== null && now() - a.triedAt < retryDelayMs(a.attempts)) break;
      try {
        await deps.send(a);
      } catch (err) {
        const error = shorten(err);
        const attempts = markAnnouncementPostFailed(clanId, a.entryId, now());
        const gaveUp = attempts >= MAX_ATTEMPTS;
        const status = gaveUp ? `${error} (gave up after ${attempts} tries)` : error;
        setClanAnnouncementPostStatus(clanId, { at: new Date(now()).toISOString(), error: status });
        log.warn(
          { resolveKey: announcementPostWarningKey(clanId) },
          `Clan #${clanId}: announcement ${a.entryId} not posted to Discord (try ${attempts} of ${MAX_ATTEMPTS}${gaveUp ? ', giving up' : ''}): ${error}`,
        );
        return { posted, error: status };
      }
      markAnnouncementPosted(clanId, a.entryId, new Date(now()).toISOString());
      setClanAnnouncementPostStatus(clanId, { at: new Date(now()).toISOString(), error: '' });
      posted++;
    }
    if (posted) {
      resolveEntries(announcementPostWarningKey(clanId));
      log.info(`Clan #${clanId}: ${posted} announcement${posted === 1 ? '' : 's'} posted to Discord`);
    }
    return { posted, error: null };
  } catch (err) {
    // The store itself failed: the next run picks up where this one stood.
    log.warn({ noAlert: true }, `Clan #${clanId}: announcements not posted to Discord this time: ${String(err)}`);
    return { posted, error: null };
  } finally {
    running.delete(clanId);
  }
}

/**
 * Clan announcements re-posted to Discord (discord/announcement-posts.ts,
 * v154): only those made since the switch went on, oldest first, each once;
 * a failed post backs off and holds the later ones behind it, is given up on
 * after MAX_ATTEMPTS, and starts over when the settings are saved. The game's
 * markup becomes its text and Discord's markdown is escaped. Ids are made up;
 * the coordinates link is the one real markup seen (clan 5, Dec 2026).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '../../src/data/database.js';
import { retryAnnouncementPosts, saveAnnouncement } from '../../src/data/repositories/clan-announcement-repo.js';
import { getClanById, setClanDiscordSettings, type DiscordSettings } from '../../src/data/repositories/clan-repo.js';
import {
  BATCH, MAX_ATTEMPTS, announcementEmbed, announcementPlainText, repostAnnouncements, resetAnnouncementPostsForTests, retryDelayMs,
} from '../../src/discord/announcement-posts.js';
import type { AnnouncementToRepost } from '../../src/data/repositories/clan-announcement-repo.js';
import { makeTestDb, seedTwoClans } from '../helpers/test-db.js';

let cleanup: () => void;
beforeEach(() => { ({ cleanup } = makeTestDb()); seedTwoClans(); resetAnnouncementPostsForTests(); });
afterEach(() => cleanup());

const SINCE_S = 1_797_000_000;
const LEADER = 1_297_080_143_438;

function announce(clanId: number, n: number, atS: number, text = `Announcement ${n}`): string {
  const entryId = `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
  saveAnnouncement(clanId, { entryId, at: atS, authorPlayerId: LEADER, text, raw: null });
  return entryId;
}

/** A sender that records what it posted, failing while `fail` says so. */
function sender(fail: (a: AnnouncementToRepost) => boolean = () => false) {
  const sent: string[] = [];
  return {
    sent,
    send: async (a: AnnouncementToRepost) => {
      if (fail(a)) throw new Error('Missing Permissions');
      sent.push(a.entryId);
    },
  };
}

describe('announcementPlainText', () => {
  it('keeps the words of the game\'s coordinates link and folds runs of blank lines', () => {
    const text = ' <a href="event:K:1071 X:887 Y:747" target=""><u>Player\'s City Fiegleyl (K:1071 X:887 Y:747)</u></a>\n\n\n\nThis is a dear friend of ours.';
    expect(announcementPlainText(text)).toBe("Player's City Fiegleyl (K:1071 X:887 Y:747)\n\nThis is a dear friend of ours.");
  });

  it('turns <br> into a line and decodes entities, leaving text that only looks like markup', () => {
    expect(announcementPlainText('Rules<br>Fill &amp; hold &lt;3 levels&gt;\r\nI <3 you')).toBe('Rules\nFill & hold <3 levels>\nI <3 you');
  });
});

describe('announcementEmbed', () => {
  it('escapes Discord markdown so the text reads as in the game, with author, time and clan', () => {
    const e = announcementEmbed({ atMs: SINCE_S * 1000, author: 'Princess of Chaos', text: 'WELCOME:\n* Dirty_Goblin\n* Mikam_Chaosraven' }, 'CWB - Chaos').toJSON();
    expect(e.description).toBe('WELCOME:\n\\* Dirty\\_Goblin\n\\* Mikam\\_Chaosraven');
    expect(e.author?.name).toBe('Princess of Chaos');
    expect(e.footer?.text).toBe('CWB - Chaos');
    expect(e.timestamp).toBe(new Date(SINCE_S * 1000).toISOString());
  });

  it('marks a test post and leaves the author out when the clan does not know them', () => {
    const e = announcementEmbed({ atMs: SINCE_S * 1000, author: '', text: 'Hi' }, 'CWB', { test: true }).toJSON();
    expect(e.footer?.text).toBe('CWB · test post');
    expect(e.author).toBeUndefined();
  });
});

describe('the switch-on time', () => {
  const base: DiscordSettings = {
    enabled: true, token: 't', channelId: '1', guildId: '2', scanReportsEnabled: false, onlyNewChests: false,
    dailyDigestEnabled: false, dailyDigestShareUserId: '', commandsEnabled: false, weeklyDigestEnabled: false,
    announcementsEnabled: false, announcementsChannelId: '',
  };

  it('is set when the switch goes on, kept by later saves, and moved when it goes on again', () => {
    setClanDiscordSettings(1, base, 1_000_000);
    expect(getClanById(1)!.discordAnnouncementsSince).toBeNull();
    setClanDiscordSettings(1, { ...base, announcementsEnabled: true, announcementsChannelId: ' 99 ' }, 2_000_000);
    expect(getClanById(1)!.discordAnnouncementsSince).toBe(2_000);
    expect(getClanById(1)!.discordAnnouncementsEnabled).toBe(true);
    setClanDiscordSettings(1, { ...base, announcementsEnabled: true }, 3_000_000);
    expect(getClanById(1)!.discordAnnouncementsSince).toBe(2_000);
    setClanDiscordSettings(1, base, 4_000_000);
    expect(getClanById(1)!.discordAnnouncementsSince).toBe(2_000);
    setClanDiscordSettings(1, { ...base, announcementsEnabled: true }, 5_000_000);
    expect(getClanById(1)!.discordAnnouncementsSince).toBe(5_000);
  });

  it('moves when Discord itself goes back on with the switch already on', () => {
    setClanDiscordSettings(1, { ...base, announcementsEnabled: true }, 2_000_000);
    setClanDiscordSettings(1, { ...base, enabled: false, announcementsEnabled: true }, 3_000_000);
    expect(getClanById(1)!.discordAnnouncementsSince).toBe(2_000);
    setClanDiscordSettings(1, { ...base, announcementsEnabled: true }, 4_000_000);
    expect(getClanById(1)!.discordAnnouncementsSince).toBe(4_000);
  });
});

describe('repostAnnouncements', () => {
  it('posts only what was announced since the switch went on, oldest first, each once', async () => {
    announce(1, 1, SINCE_S - 60);
    const b = announce(1, 3, SINCE_S + 120);
    const a = announce(1, 2, SINCE_S + 60);
    announce(2, 4, SINCE_S + 60); // another clan's
    const s = sender();
    expect(await repostAnnouncements(1, SINCE_S, { send: s.send, now: () => SINCE_S * 1000 + 600_000 })).toEqual({ posted: 2, error: null });
    expect(s.sent).toEqual([a, b]);
    expect(getClanById(1)!.lastAnnouncementPostError).toBe('');
    expect(getClanById(1)!.lastAnnouncementPostAt).not.toBe('');

    const again = sender();
    expect((await repostAnnouncements(1, SINCE_S, { send: again.send })).posted).toBe(0);
    expect(again.sent).toEqual([]);
  });

  it('hands the sender the author\'s name from the roster', async () => {
    getDb().prepare(
      `INSERT INTO game_players (clan_id, player_id, name, first_seen, last_seen) VALUES (1, ?, 'Princess of Chaos', '2026-12-01', '2026-12-01')`,
    ).run(LEADER);
    announce(1, 1, SINCE_S + 1);
    const seen: AnnouncementToRepost[] = [];
    await repostAnnouncements(1, SINCE_S, { send: async (a) => { seen.push(a); } });
    expect(seen.map((a) => [a.author, a.atMs])).toEqual([['Princess of Chaos', (SINCE_S + 1) * 1000]]);
  });

  it('holds later announcements behind a failed one, backs off, then posts both in order', async () => {
    const a = announce(1, 1, SINCE_S + 1);
    const b = announce(1, 2, SINCE_S + 2);
    let failing = true;
    const s = sender(() => failing);
    let now = SINCE_S * 1000 + 60_000;

    const first = await repostAnnouncements(1, SINCE_S, { send: s.send, now: () => now });
    expect(first).toEqual({ posted: 0, error: 'Missing Permissions' });
    expect(getClanById(1)!.lastAnnouncementPostError).toBe('Missing Permissions');

    failing = false;
    now += retryDelayMs(1) - 1;
    expect((await repostAnnouncements(1, SINCE_S, { send: s.send, now: () => now })).posted).toBe(0);
    now += 1;
    expect((await repostAnnouncements(1, SINCE_S, { send: s.send, now: () => now })).posted).toBe(2);
    expect(s.sent).toEqual([a, b]);
    expect(getClanById(1)!.lastAnnouncementPostError).toBe('');
  });

  it(`gives up on one after ${MAX_ATTEMPTS} failed posts and moves on; a settings save tries it again`, async () => {
    const stuck = announce(1, 1, SINCE_S + 1);
    const next = announce(1, 2, SINCE_S + 2);
    const s = sender((a) => a.entryId === stuck);
    let now = SINCE_S * 1000;
    for (let i = 1; i <= MAX_ATTEMPTS; i++) {
      now += retryDelayMs(i);
      const r = await repostAnnouncements(1, SINCE_S, { send: s.send, now: () => now });
      expect(r.posted).toBe(0);
    }
    expect(getClanById(1)!.lastAnnouncementPostError).toMatch(/gave up after 6 tries/);
    expect((await repostAnnouncements(1, SINCE_S, { send: s.send, now: () => now })).posted).toBe(1);
    expect(s.sent).toEqual([next]);

    expect(retryAnnouncementPosts(1)).toBe(1);
    const fixed = sender();
    expect((await repostAnnouncements(1, SINCE_S, { send: fixed.send, now: () => now })).posted).toBe(1);
    expect(fixed.sent).toEqual([stuck]);
  });

  it(`posts at most ${BATCH} a run`, async () => {
    for (let n = 1; n <= BATCH + 2; n++) announce(1, n, SINCE_S + n);
    const s = sender();
    expect((await repostAnnouncements(1, SINCE_S, { send: s.send })).posted).toBe(BATCH);
    expect((await repostAnnouncements(1, SINCE_S, { send: s.send })).posted).toBe(2);
  });
});

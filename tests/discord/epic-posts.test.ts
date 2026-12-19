/**
 * New epics posted to Discord (discord/epic-posts.ts, v159): each epic of the
 * clan's kingdom once, only those announced since the switch went on and
 * still fresh and standing, oldest first; a failed post backs off and holds
 * the later ones, and a settings save starts the tries over. The embed says
 * where in the game's own K:/X:/Y: form.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  listEpicsToPost, liveKingdomEpics, markEpicGone, markEpicPostFailed, recordEpicSpawns, retryEpicPosts, setClanGameRealm,
  type KingdomEpicRow,
} from '../../src/data/repositories/kingdom-epic-repo.js';
import { getClanById, setClanDiscordSettings, type DiscordSettings } from '../../src/data/repositories/clan-repo.js';
import {
  BATCH, FRESH_MS, compactNumber, epicEmbed, postNewEpics, resetEpicPostsForTests, type EpicForDiscord,
} from '../../src/discord/epic-posts.js';
import { MAX_ATTEMPTS, retryDelayMs } from '../../src/discord/announcement-posts.js';
import { makeTestDb, seedTwoClans } from '../helpers/test-db.js';

let cleanup: () => void;
beforeEach(() => { ({ cleanup } = makeTestDb()); seedTwoClans(); resetEpicPostsForTests(); setClanGameRealm(2, 1071); });
afterEach(() => cleanup());

const NOW = 1797678540000;
const SINCE_S = Math.floor((NOW - 3600_000) / 1000);

function spawn(n: number, atMs: number, realm = 1071): void {
  recordEpicSpawns([{ messageId: n, postedAt: atMs, realm, x: 100 + n, y: 200 + n, staticId: 4102 }]);
}

function sender(fail: (e: EpicForDiscord) => boolean = () => false) {
  const sent: number[] = [];
  return {
    sent,
    send: async (e: EpicForDiscord) => {
      if (fail(e)) throw new Error('Missing Permissions');
      sent.push(e.epic.x - 100);
    },
  };
}

describe('the embed', () => {
  const epic: KingdomEpicRow = {
    id: 1, realm: 1071, staticId: 8890000, x: 629, y: 633, postedAt: 1797676919258, objectId: 4599935275338,
    createdAt: 1797676919, expiresAt: 1797770539, army: null, health: 0.67, stacksAlive: 4, checkedAt: NOW, changedAt: null,
    goneAt: null, goneReason: null,
  };

  it('names the epic and where it is as the game writes a location, with its appearance and end', () => {
    const e = epicEmbed({ epic, name: 'Argrimor, the Ice Colossus', points: 50_000_000, chests: 7, stacksTotal: 4 }, 'SIN CITY').toJSON();
    expect(e.title).toBe('⚔️ Argrimor, the Ice Colossus');
    expect(e.description).toBe('**K:1071 X:629 Y:633**\nAppeared <t:1797676919:R> · ends <t:1797770539:R>');
    expect(e.fields).toEqual([
      { name: 'Points', value: '50M', inline: true },
      { name: 'Chests', value: '7', inline: true },
      { name: 'Stacks', value: '4 / 4', inline: true },
    ]);
    expect(e.footer?.text).toBe('SIN CITY · epic watch');
  });

  it('says what is left once it was hit, and marks a test post', () => {
    const e = epicEmbed({ epic: { ...epic, expiresAt: null }, name: 'Argrimor', points: 50_000_000, pointsLeft: 33_684_391, chests: 7, chestsLeft: 5, stacksTotal: 4 }, 'SIN CITY', { test: true }).toJSON();
    expect(e.description).toBe('**K:1071 X:629 Y:633**\nAppeared <t:1797676919:R>');
    expect(e.fields?.slice(0, 2).map((f) => f.value)).toEqual(['33.7M / 50M', '5 / 7']);
    expect(e.footer?.text).toBe('SIN CITY · epic watch · test post');
  });

  it('writes amounts short', () => {
    expect([compactNumber(50_000_000), compactNumber(825_000_000), compactNumber(1_600_000_000), compactNumber(740_355_428), compactNumber(950)])
      .toEqual(['50M', '825M', '1.6B', '740M', '950']);
  });
});

describe('posting', () => {
  it('posts the epics announced since the switch, oldest first, each once', async () => {
    spawn(1, NOW - 2 * 3600_000); // before the switch went on
    spawn(2, NOW - 10 * 60_000);
    spawn(3, NOW - 5 * 60_000);
    spawn(4, NOW - 60_000, 260); // another kingdom
    const s = sender();
    expect(await postNewEpics(2, 1071, SINCE_S, { send: s.send, now: () => NOW })).toEqual({ posted: 2, error: null });
    expect(s.sent).toEqual([2, 3]);
    expect(await postNewEpics(2, 1071, SINCE_S, { send: s.send, now: () => NOW + 30_000 })).toEqual({ posted: 0, error: null });
    // Another clan of the kingdom posts them on its own.
    expect((await postNewEpics(1, 1071, SINCE_S, { send: sender().send, now: () => NOW })).posted).toBe(2);
  });

  it('never posts one already gone, or older than FRESH_MS (a bot that was down)', async () => {
    spawn(1, NOW - FRESH_MS - 60_000);
    spawn(2, NOW - 60_000);
    spawn(3, NOW - 30_000);
    markEpicGone(liveKingdomEpics(1071).find((e) => e.x === 102)!.id, 'killed', NOW - 10_000);
    const s = sender();
    await postNewEpics(2, 1071, 0, { send: s.send, now: () => NOW });
    expect(s.sent).toEqual([3]);
  });

  it('posts at most BATCH a run', async () => {
    for (let n = 1; n <= BATCH + 2; n++) spawn(n, NOW - 60_000 + n);
    const s = sender();
    await postNewEpics(2, 1071, SINCE_S, { send: s.send, now: () => NOW });
    expect(s.sent.length).toBe(BATCH);
  });

  it('a failed post backs off and holds the later ones; once Discord takes it, both go in order', async () => {
    spawn(1, NOW - 120_000);
    spawn(2, NOW - 60_000);
    let failing = true;
    const s = sender((e) => failing && e.epic.x === 101);
    const r = await postNewEpics(2, 1071, SINCE_S, { send: s.send, now: () => NOW });
    expect(r.posted).toBe(0);
    expect(r.error).toContain('Missing Permissions');
    expect(getClanById(2)?.lastEpicPostError).toContain('Missing Permissions');
    // Within the back-off: nothing tried, the later one waits behind it.
    failing = false;
    await postNewEpics(2, 1071, SINCE_S, { send: s.send, now: () => NOW + retryDelayMs(1) - 1 });
    expect(s.sent).toEqual([]);
    await postNewEpics(2, 1071, SINCE_S, { send: s.send, now: () => NOW + retryDelayMs(1) });
    expect(s.sent).toEqual([1, 2]);
    expect(getClanById(2)?.lastEpicPostError).toBe('');
  });

  it('a settings save starts the tries over: the failed one goes on the next run, without waiting out its back-off', async () => {
    spawn(1, NOW - 60_000);
    await postNewEpics(2, 1071, SINCE_S, { send: sender(() => true).send, now: () => NOW });
    expect(retryEpicPosts(2)).toBe(1);
    const ok = sender();
    await postNewEpics(2, 1071, SINCE_S, { send: ok.send, now: () => NOW + 1_000 });
    expect(ok.sent).toEqual([1]);
  });

  it('an epic that keeps failing past MAX_ATTEMPTS is no longer listed', () => {
    spawn(1, NOW - 60_000);
    const id = liveKingdomEpics(1071)[0].id;
    for (let a = 0; a < MAX_ATTEMPTS; a++) markEpicPostFailed(2, id, NOW);
    expect(listEpicsToPost(2, 1071, 0, 0, Math.floor(NOW / 1000), MAX_ATTEMPTS, 10)).toEqual([]);
    expect(retryEpicPosts(2)).toBe(1);
    expect(listEpicsToPost(2, 1071, 0, 0, Math.floor(NOW / 1000), MAX_ATTEMPTS, 10).length).toBe(1);
  });
});

describe('the switch', () => {
  const base: DiscordSettings = {
    enabled: true, token: 't', channelId: 'c', guildId: 'g', scanReportsEnabled: false, onlyNewChests: false,
    dailyDigestEnabled: false, dailyDigestShareUserId: '', commandsEnabled: false, weeklyDigestEnabled: false,
    announcementsEnabled: false, announcementsChannelId: '',
  };

  it('starts from the moment it goes on, keeps that start while on, and leaves it alone when not sent', () => {
    setClanDiscordSettings(2, { ...base, epicsEnabled: true, epicsChannelId: ' 123 '.trim() }, NOW);
    expect(getClanById(2)).toMatchObject({ discordEpicsEnabled: true, discordEpicsChannelId: '123', discordEpicsSince: Math.floor(NOW / 1000) });
    setClanDiscordSettings(2, { ...base, epicsEnabled: true, epicsChannelId: '123' }, NOW + 60_000);
    expect(getClanById(2)?.discordEpicsSince).toBe(Math.floor(NOW / 1000));
    // A save without the epic fields (an older page) changes nothing about them.
    setClanDiscordSettings(2, base, NOW + 120_000);
    expect(getClanById(2)).toMatchObject({ discordEpicsEnabled: true, discordEpicsChannelId: '123' });
    // Off and on again: a new start.
    setClanDiscordSettings(2, { ...base, epicsEnabled: false }, NOW + 180_000);
    setClanDiscordSettings(2, { ...base, epicsEnabled: true }, NOW + 240_000);
    expect(getClanById(2)?.discordEpicsSince).toBe(Math.floor((NOW + 240_000) / 1000));
  });
});

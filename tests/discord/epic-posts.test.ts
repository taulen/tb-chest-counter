/**
 * New epics posted to Discord (discord/epic-posts.ts, v159): each epic of the
 * clan's kingdom once, only those announced since the switch went on and
 * still fresh and standing, oldest first; a failed post backs off and holds
 * the later ones, and a settings save starts the tries over. The embed says
 * where in the game's own K:/X:/Y: form.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  listEpicAlertCandidates, listEpicsToPost, liveKingdomEpics, markEpicGone, markEpicPostFailed, recordEpicSpawns, retryEpicAlerts,
  retryEpicPosts, saveEpicRead, setClanGameRealm, type KingdomEpicRow,
} from '../../src/data/repositories/kingdom-epic-repo.js';
import type { BattleData } from '../../src/game-protocol/battle-data.js';
import { getClanById, setClanDiscordSettings, type DiscordSettings } from '../../src/data/repositories/clan-repo.js';
import {
  BATCH, FRESH_MS, compactNumber, epicEmbed, epicsAtStackTarget, epicsPageUrl, postNewEpics, postStackAlerts, resetEpicPostsForTests,
  resetStackAlertsForTests, stackAlertEmbed, type EpicForDiscord,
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
    expect(e.url).toBeUndefined();
  });

  it("links the title to the site's Epics page when the site's address is known", () => {
    const e = epicEmbed({ epic, name: 'Argrimor' }, 'SIN CITY', { url: 'https://chests.example.com/#epics' }).toJSON();
    expect(e.url).toBe('https://chests.example.com/#epics');
    const line = { epic, name: 'Argrimor', alive: 3, total: 4, early: false };
    const a = stackAlertEmbed([line], 1071, 1, 'SIN CITY', NOW, { url: 'https://chests.example.com/#epics' }).toJSON();
    expect(a.url).toBe('https://chests.example.com/#epics');
    expect(stackAlertEmbed([line], 1071, 1, 'SIN CITY', NOW).toJSON().url).toBeUndefined();
  });

  it("the Epics page's address: from an http(s) site address only, so a bad one never fails a post", () => {
    expect(epicsPageUrl('https://chests.example.com')).toBe('https://chests.example.com/#epics');
    expect(epicsPageUrl(' https://chests.example.com/// ')).toBe('https://chests.example.com/#epics');
    expect(epicsPageUrl('http://192.168.1.5:3000')).toBe('http://192.168.1.5:3000/#epics');
    expect(epicsPageUrl('')).toBeUndefined();
    expect(epicsPageUrl('chests.example.com')).toBeUndefined();
    expect(epicsPageUrl('ftp://chests.example.com')).toBeUndefined();
  });

  it('says what is left once it was hit, and marks a test post', () => {
    const e = epicEmbed({ epic: { ...epic, expiresAt: null }, name: 'Argrimor', points: 50_000_000, pointsLeft: 33_684_391, chests: 7, chestsLeft: 5, stacksTotal: 4 }, 'SIN CITY', { test: true }).toJSON();
    expect(e.description).toBe('**K:1071 X:629 Y:633**\nAppeared <t:1797676919:R>');
    expect(e.fields?.slice(0, 2).map((f) => f.value)).toEqual(['33.7M / 50M', '5 / 7']);
    expect(e.footer?.text).toBe('SIN CITY · epic watch · test post');
  });

  it("says 'about' when the end is its kind's usual early end (an event's epic), not the game's expiry", () => {
    const e = epicEmbed({ epic, name: 'Doomtree', endsAt: 1797681620, endsEstimated: true }, 'SIN CITY').toJSON();
    expect(e.description).toBe('**K:1071 X:629 Y:633**\nAppeared <t:1797676919:R> · ends about <t:1797681620:R>');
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
    dailyDigestEnabled: false, commandsEnabled: false, weeklyDigestEnabled: false,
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

  it('stack alerts keep their own switch, target and channel (v163), each left alone when not sent', () => {
    setClanDiscordSettings(2, { ...base, epicAlertsEnabled: true, epicAlertDrop: 2, epicAlertsChannelId: '777' }, NOW);
    expect(getClanById(2)).toMatchObject({ discordEpicAlertsEnabled: true, discordEpicAlertDrop: 2, discordEpicAlertsChannelId: '777' });
    setClanDiscordSettings(2, { ...base, epicsChannelId: '888' }, NOW);
    expect(getClanById(2)).toMatchObject({ discordEpicAlertsChannelId: '777', discordEpicsChannelId: '888' });
    // The target stays within 1–15.
    setClanDiscordSettings(2, { ...base, epicAlertDrop: 40 }, NOW);
    expect(getClanById(2)?.discordEpicAlertDrop).toBe(15);
  });

  it('the early warning is 10% until set, 0 switches it off, and it stays within 0–90', () => {
    expect(getClanById(2)?.discordEpicAlertEarlyPct).toBe(10);
    setClanDiscordSettings(2, { ...base, epicAlertEarlyPct: 0 }, NOW);
    expect(getClanById(2)?.discordEpicAlertEarlyPct).toBe(0);
    setClanDiscordSettings(2, { ...base, epicAlertDrop: 2 }, NOW);
    expect(getClanById(2)?.discordEpicAlertEarlyPct).toBe(0);
    setClanDiscordSettings(2, { ...base, epicAlertEarlyPct: 250 }, NOW);
    expect(getClanById(2)?.discordEpicAlertEarlyPct).toBe(90);
    setClanDiscordSettings(2, { ...base, epicAlertEarlyPct: -5 }, NOW);
    expect(getClanById(2)?.discordEpicAlertEarlyPct).toBe(0);
  });
});

describe('stack alerts', () => {
  const unit = (hp: number) => ({ name: '', tier: 0, str: 1, hp, tags: [], vs: [], icon: '' });
  const DATA: BattleData = {
    format: 6, version: 'test',
    units: { 7504: unit(19500), 7505: unit(132000), 7506: unit(150000), 7507: unit(300000) },
    targets: [{
      ids: [4102], name: 'Epic Inferno squad', level: 50, cls: 5, hero: false, captains: 3,
      army: [[7507, 12150000], [7505, 27500000], [7506, 24100000], [7504, 185375000]],
      reward: { chests: 35, points: 750_000_000 },
    }],
  };
  /** An epic read with `alive` of its 4 stacks (the lost ones at 0 units). */
  function epicWith(n: number, alive: number): void {
    spawn(n, NOW - 60_000);
    const e = liveKingdomEpics(1071).find((x) => x.x === 100 + n)!;
    const army = DATA.targets[0].army.map(([u, c], i) => [u, i < alive ? c : 0] as [number, number]);
    saveEpicRead(e.id, { army, health: alive / 4, stacksAlive: alive, createdAt: null, expiresAt: null, record: [] }, NOW - 30_000);
  }
  const embeds: string[] = [];
  const urls: Array<string | undefined> = [];
  const send = async (embed: { toJSON: () => { title?: string; description?: string; url?: string } }) => {
    const j = embed.toJSON();
    embeds.push(`${j.title}\n${j.description}`);
    urls.push(j.url);
  };
  beforeEach(() => { embeds.length = 0; urls.length = 0; resetStackAlertsForTests(); });

  it("links the alert's title to the Epics page it is given", async () => {
    epicWith(1, 3);
    await postStackAlerts(2, 1071, { drop: 1, earlyPct: 0 }, 'SIN CITY', { send, now: () => NOW, data: DATA, pageUrl: 'https://chests.example.com/#epics' });
    expect(urls).toEqual(['https://chests.example.com/#epics']);
  });

  it('one message for every epic at the target (1 stack fewer), each epic once', async () => {
    epicWith(1, 4);
    epicWith(2, 3);
    epicWith(3, 2);
    const r = await postStackAlerts(2, 1071, { drop: 1, earlyPct: 0 }, 'SIN CITY', { send, now: () => NOW, data: DATA });
    expect(r).toEqual({ posted: 2, error: null });
    expect(embeds).toHaveLength(1);
    expect(embeds[0].split('\n')[0]).toBe('🎯 2 epics down 1 stack or more in K1071');
    expect(embeds[0]).toContain('**Epic Inferno squad** · K:1071 X:102 Y:202 · 3 of 4 stacks');
    expect(embeds[0]).toContain('K:1071 X:103 Y:203 · 2 of 4 stacks');
    expect(embeds[0]).not.toContain('X:101');
    // Again: nothing new.
    expect((await postStackAlerts(2, 1071, { drop: 1, earlyPct: 0 }, 'SIN CITY', { send, now: () => NOW + 30_000, data: DATA })).posted).toBe(0);
    // The full one loses a stack later: alone in the next message.
    const e1 = liveKingdomEpics(1071).find((x) => x.x === 101)!;
    saveEpicRead(e1.id, { army: [], health: 0.7, stacksAlive: 3, createdAt: null, expiresAt: null, record: [] }, NOW + 60_000);
    await postStackAlerts(2, 1071, { drop: 1, earlyPct: 0 }, 'SIN CITY', { send, now: () => NOW + 60_000, data: DATA });
    expect(embeds[1]).toMatch(/^🎯 1 epic down 1 stack or more in K1071\n\*\*Epic Inferno squad\*\* · K:1071 X:101 Y:201 · 3 of 4 stacks/);
  });

  it('a deeper target waits for more lost stacks; a gone epic is never alerted', async () => {
    epicWith(1, 3);
    epicWith(2, 2);
    epicWith(3, 1);
    markEpicGone(liveKingdomEpics(1071).find((x) => x.x === 103)!.id, 'killed', NOW - 10_000);
    await postStackAlerts(2, 1071, { drop: 2, earlyPct: 0 }, 'SIN CITY', { send, now: () => NOW, data: DATA });
    expect(embeds).toHaveLength(1);
    expect(embeds[0]).toContain('X:102');
    expect(embeds[0]).not.toContain('X:101');
    expect(embeds[0]).not.toContain('X:103');
  });

  it('a failed message backs off as one, and a settings save starts it over', async () => {
    epicWith(1, 3);
    epicWith(2, 3);
    const failing = async () => { throw new Error('Missing Access'); };
    expect((await postStackAlerts(2, 1071, { drop: 1, earlyPct: 0 }, 'SIN CITY', { send: failing, now: () => NOW, data: DATA })).error).toContain('Missing Access');
    expect(getClanById(2)?.lastEpicPostError).toContain('Missing Access');
    await postStackAlerts(2, 1071, { drop: 1, earlyPct: 0 }, 'SIN CITY', { send, now: () => NOW + retryDelayMs(1) - 1, data: DATA });
    expect(embeds).toHaveLength(0);
    expect(retryEpicAlerts(2)).toBe(2);
    await postStackAlerts(2, 1071, { drop: 1, earlyPct: 0 }, 'SIN CITY', { send, now: () => NOW + 1_000, data: DATA });
    expect(embeds).toHaveLength(1);
    expect(getClanById(2)?.lastEpicPostError).toBe('');
  });

  /** An epic read with all 4 stacks standing, its first at `share` of its units. */
  function epicHitTo(n: number, share: number, alive = 4): void {
    spawn(n, NOW - 60_000);
    const e = liveKingdomEpics(1071).find((x) => x.x === 100 + n)!;
    const army = DATA.targets[0].army.map(([u, c], i) => [u, i >= alive ? 0 : i === 0 ? Math.round(c * share) : c] as [number, number]);
    saveEpicRead(e.id, { army, health: 0.5, stacksAlive: alive, createdAt: null, expiresAt: null, record: [] }, NOW - 30_000);
  }

  it('early: an epic one stack short of the target goes out once its next stack is down to the share set', async () => {
    epicHitTo(1, 0.08); // 4 of 4, the first stack at 8%
    epicHitTo(2, 0.12); // 4 of 4, at 12%: not yet
    await postStackAlerts(2, 1071, { drop: 1, earlyPct: 10 }, 'SIN CITY', { send, now: () => NOW, data: DATA });
    expect(embeds).toHaveLength(1);
    expect(embeds[0].split('\n')[0]).toBe('🎯 1 epic down 1 stack or about to be in K1071');
    expect(embeds[0]).toContain('K:1071 X:101 Y:201 · 4 of 4 stacks · weakest stack: 8% left');
    expect(embeds[0]).not.toContain('X:102');
    // Once only: the stack going later posts nothing more.
    const e1 = liveKingdomEpics(1071).find((x) => x.x === 101)!;
    saveEpicRead(e1.id, { army: [], health: 0.4, stacksAlive: 3, createdAt: null, expiresAt: null, record: [] }, NOW + 30_000);
    await postStackAlerts(2, 1071, { drop: 1, earlyPct: 10 }, 'SIN CITY', { send, now: () => NOW + 30_000, data: DATA });
    expect(embeds).toHaveLength(1);
  });

  it('early is off at 0, and never more than one stack ahead of the target', async () => {
    epicHitTo(1, 0.05);
    await postStackAlerts(2, 1071, { drop: 1, earlyPct: 0 }, 'SIN CITY', { send, now: () => NOW, data: DATA });
    expect(embeds).toHaveLength(0);
    // Target 2 stacks: 4 of 4 is two short — nothing; 3 of 4 with the next at 5% goes.
    await postStackAlerts(2, 1071, { drop: 2, earlyPct: 10 }, 'SIN CITY', { send, now: () => NOW, data: DATA });
    expect(embeds).toHaveLength(0);
    epicHitTo(2, 0.05, 3);
    await postStackAlerts(2, 1071, { drop: 2, earlyPct: 10 }, 'SIN CITY', { send, now: () => NOW, data: DATA });
    expect(embeds).toHaveLength(1);
    expect(embeds[0]).toContain('X:102 Y:202 · 3 of 4 stacks · weakest stack: 5% left');
    expect(embeds[0]).not.toContain('X:101');
  });

  it('a line at the target shows how near the next stack is; an untouched one says nothing', () => {
    epicHitTo(1, 0.004, 3);
    epicWith(2, 3);
    const c = listEpicAlertCandidates(2, 1071, Math.floor(NOW / 1000), MAX_ATTEMPTS);
    const due = epicsAtStackTarget(c, DATA, { drop: 1, earlyPct: 10 });
    expect(due.map((d) => [d.line.early, d.line.nextStack])).toEqual([[false, 0.004], [false, 1]]);
  });

  it('lists who is at the target from the full army in the game\'s files', () => {
    epicWith(1, 3);
    const c = listEpicAlertCandidates(2, 1071, Math.floor(NOW / 1000), MAX_ATTEMPTS);
    expect(epicsAtStackTarget(c, DATA, { drop: 1, earlyPct: 0 }).map((d) => [d.line.alive, d.line.total, d.line.chests])).toEqual([[3, 4, 35]]);
    expect(epicsAtStackTarget(c, DATA, { drop: 2, earlyPct: 0 })).toEqual([]);
    expect(epicsAtStackTarget(c, { ...DATA, targets: [] }, { drop: 1, earlyPct: 0 })).toEqual([]);
  });
});

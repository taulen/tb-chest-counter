/**
 * The epic watch's reading of the game (game-protocol/kingdom-epics.ts, the
 * epics' rewards in battle-data.ts). Pinned to the recording of Dec 19 2026
 * (SK7, kingdom 1071): the kingdom chat's two spawn posts and the two epics
 * opened on the map — Fire Hydra (Epic Inferno squad 4102) eight minutes old,
 * Argrimor (8890000) eighteen minutes old and being hit. Armies and unit
 * health are the game's own (battle-data.json, Dec 2026).
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  epicRecordOf, epicSpawnOf, epicState, epicTarget, kingdomChannelUrl, parseEpicRecord, realmOfKingdomChannel,
} from '../../src/game-protocol/kingdom-epics.js';
import { buildBattleData, epicReward, scoreItemIds, type BattleData, type BattleTarget, type EpicGivers } from '../../src/game-protocol/battle-data.js';
import type { Wire } from '../../src/game-protocol/codec.js';

const FIX = path.join(__dirname, '..', 'fixtures', 'kingdom-epics');
const bodies = JSON.parse(fs.readFileSync(path.join(FIX, 'epic-601-bodies.json'), 'utf8')) as Record<string, Wire>;
const lines = JSON.parse(fs.readFileSync(path.join(FIX, 'kingdom-chat-lines.json'), 'utf8')) as Array<{ messageId: number; createdAt: number; customType: string; data: string }>;

/** The two epics as battle-data.json holds them (armies and unit health from the game's files). */
const ARGRIMOR: BattleTarget = {
  ids: [8890000], name: 'Argrimor, the Ice Colossus', level: 50, cls: 5, hero: false, captains: 1,
  army: [[8890000, 2250000], [7515, 2506000], [7514, 2635500], [7513, 16289000]],
  reward: { chestItem: 8890101, chests: 7, pointsItem: 8890100, points: 50_000_000 },
};
const HYDRA: BattleTarget = {
  ids: [4002, 4102, 4402], name: 'Epic Inferno squad', level: 50, cls: 5, hero: false, captains: 3,
  army: [[7507, 12150000], [7505, 27500000], [7506, 24100000], [7504, 185375000]],
  reward: { chestItem: 2066, chests: 35, pointsItem: 2065, points: 750_000_000 },
};
const unit = (hp: number) => ({ name: '', tier: 0, str: 1, hp, tags: [], vs: [], icon: '' });
const DATA: BattleData = {
  format: 6, version: 'test',
  units: {
    8890000: unit(450000), 7515: unit(250200), 7514: unit(237900), 7513: unit(38400),
    7507: unit(300000), 7505: unit(132000), 7506: unit(150000), 7504: unit(19500),
  },
  targets: [ARGRIMOR, HYDRA],
};

describe('the kingdom chat', () => {
  it('names its channel by kingdom, and only its own', () => {
    expect(kingdomChannelUrl(1071)).toBe('triumph_realm_channel_1071');
    expect(realmOfKingdomChannel('triumph_realm_channel_1071')).toBe(1071);
    expect(realmOfKingdomChannel('triumph_clan_channel_4599909974038')).toBeNull();
    expect(realmOfKingdomChannel('triumph_realm_channel_x')).toBeNull();
  });

  it('reads the game\'s spawn posts as epics, the second each appeared', () => {
    const posts = lines.map(epicSpawnOf).filter((p) => p !== null);
    expect(posts).toEqual([
      { messageId: 17027971758, postedAt: 1797678056160, realm: 1071, x: 495, y: 519, staticId: 4102 },
      { messageId: 17027881460, postedAt: 1797676919258, realm: 1071, x: 629, y: 633, staticId: 8890000 },
    ]);
  });

  it('ignores a player sharing an epic\'s location (entryType poi), even a Doomtree', () => {
    const shared = lines.filter((l) => l.customType === 'user');
    expect(shared.length).toBe(2);
    for (const l of shared) expect(epicSpawnOf(l)).toBeNull();
    // A service post that isn't a spawn (a clan raid) is no epic either.
    expect(epicSpawnOf({ messageId: 1, createdAt: 1, customType: 'service', data: '{"subs":{"/%0%/":{"type":"raid","entryType":"created","targetStaticId":4300}}}' })).toBeNull();
    // A spawn post shared by a player (never seen, but not the game's) neither.
    expect(epicSpawnOf({ ...lines[0], customType: 'user' })).toBeNull();
  });
});

describe('an epic\'s record (message 601)', () => {
  it('reads Argrimor: map object, where, created and expiring (26 h), the army as it stands', () => {
    const r = parseEpicRecord(bodies['8890000']);
    expect(r).toEqual({
      objectId: 4599935275338, type: 8890000, realm: 1071, x: 629, y: 633,
      createdAt: 1797676919, expiresAt: 1797770539, clanId: null,
      army: [[7513, 10389194], [7514, 2162579], [7515, 1671776], [8890000, 1370208]],
    });
    // The creation is the chat post's second.
    expect(r!.createdAt).toBe(Math.floor(1797676919258 / 1000));
    expect(r!.expiresAt! - r!.createdAt!).toBe(26 * 3600 + 20);
  });

  it('reads the Fire Hydra', () => {
    const r = parseEpicRecord(bodies['4102'])!;
    expect([r.objectId, r.type, r.x, r.y, r.createdAt]).toEqual([4599935281168, 4102, 495, 519, 1797678056]);
    expect(r.army).toEqual([[7504, 183054147], [7505, 27282674], [7506, 23556087], [7507, 12046690]]);
  });

  it('is not fooled by a city or an empty reply', () => {
    expect(parseEpicRecord([])).toBeNull();
    expect(parseEpicRecord([[[], []]])).toBeNull();
    // A record without an army field (a city's has one, but a short record has none).
    const rec = epicRecordOf(bodies['4102'])!;
    expect(parseEpicRecord([[[rec.slice(0, 20)], []]])).toBeNull();
  });
});

describe('what an epic has left', () => {
  it('Argrimor at 67.4% of its health: 5 of 7 chests, the next at 4/7, 33.7M of its 50M points', () => {
    const s = epicState(parseEpicRecord(bodies['8890000'])!.army, ARGRIMOR, DATA.units)!;
    expect(s.health).toBeCloseTo(0.6736878144823921, 12);
    expect(s.stacksAlive).toBe(4);
    expect(s.stacksTotal).toBe(4);
    expect(s.chestsLeft).toBe(5);
    expect(s.nextChestAt).toBeCloseTo(4 / 7, 12);
    expect(s.pointsLeft).toBe(Math.round(50_000_000 * 0.6736878144823921));
  });

  it('the next stack to go: Argrimor runs down unevenly, the Colossus itself lowest at 60.9%', () => {
    // 7513 at 63.8%, 7514 at 82.1%, 7515 at 66.7%, the Colossus (8890000) 1,370,208 of 2,250,000.
    const s = epicState(parseEpicRecord(bodies['8890000'])!.army, ARGRIMOR, DATA.units)!;
    expect(s.weakestStack).toBeCloseTo(1370208 / 2250000, 12);
    // The Hydra: its 7506 stack, 23,556,087 of 24,100,000.
    expect(epicState(parseEpicRecord(bodies['4102'])!.army, HYDRA, DATA.units)!.weakestStack).toBeCloseTo(23556087 / 24100000, 12);
    // Stacks that are gone don't count; with none left there is no next one.
    expect(epicState([[8890000, 0], [7515, 0], [7514, 0], [7513, 16289000]], ARGRIMOR, DATA.units)!.weakestStack).toBe(1);
    expect(epicState([], ARGRIMOR, DATA.units)!.weakestStack).toBeUndefined();
  });

  it('the Hydra eight minutes in: 98.7%, every chest still there', () => {
    const s = epicState(parseEpicRecord(bodies['4102'])!.army, HYDRA, DATA.units)!;
    expect(s.health).toBeCloseTo(0.9871405703796585, 12);
    expect(s.chestsLeft).toBe(35);
    expect(s.nextChestAt).toBeCloseTo(34 / 35, 12);
    expect(s.pointsLeft).toBe(740_355_428);
  });

  it('matches tbclanportal\'s reading of the same rule (Argrimor 77.0% → 6/7, next at 35.7M)', () => {
    // Scale the full army to 77%: every stack the same share.
    const army = ARGRIMOR.army.map(([u, n]) => [u, n * 0.77] as [number, number]);
    const s = epicState(army, ARGRIMOR, DATA.units)!;
    expect(s.chestsLeft).toBe(6);
    expect(Math.round(s.nextChestAt! * 50_000_000 / 1e5) / 10).toBe(35.7);
  });

  it('counts a stack with no units left as gone, and a chest exactly at its step as dropped', () => {
    const army: Array<[number, number]> = [[8890000, 0], [7515, 0], [7514, 0], [7513, 16289000]];
    const s = epicState(army, ARGRIMOR, DATA.units)!;
    expect(s.stacksAlive).toBe(1);
    // Exactly 3/7 of the health (to float precision) → 3 chests left, not 4.
    const full = 2250000 * 450000 + 2506000 * 250200 + 2635500 * 237900 + 16289000 * 38400;
    const at = epicState([[7513, (full * 3) / 7 / 38400]], ARGRIMOR, DATA.units)!;
    expect(at.chestsLeft).toBe(3);
    expect(epicState([], ARGRIMOR, DATA.units)).toMatchObject({ health: 0, chestsLeft: 0, stacksAlive: 0 });
    expect(epicState([], ARGRIMOR, DATA.units)!.nextChestAt).toBeUndefined();
  });

  it('gives no state when a unit\'s health is unknown (a patch\'s new unit before the next build)', () => {
    expect(epicState([[9999, 5]], ARGRIMOR, DATA.units)).toBeNull();
    expect(epicState([[7513, 5]], { ...ARGRIMOR, army: [[9999, 1]] }, DATA.units)).toBeNull();
  });

  it('finds a target by any of its versions\' ids', () => {
    expect(epicTarget(DATA, 4402)?.name).toBe('Epic Inferno squad');
    expect(epicTarget(DATA, 8890000)?.name).toBe('Argrimor, the Ice Colossus');
    expect(epicTarget(DATA, 1)).toBeNull();
  });
});

describe('an epic\'s whole reward (T7 f7[0], f19)', () => {
  // T8 rows: only f1 (kind) matters — 10 is a chest, 1 a plain item.
  const t8: Record<string, Wire> = {
    2066: [2066, 10], 2065: [2065, 1], 8: [8, 1], 602001: [602001, 1], 2061: [2061, 1],
    2084: [2084, 10], 2086: [2086, 1], 2088: [2088, 1], 2079: [2079, 10],
    187: [187, 1], 185: [185, 1], 703001: [703001, 1], 703028: [703028, 2], 703030: [703030, 10],
  };
  const scoreItems = new Set([2065, 2086, 2088, 187, 185]);
  /** Forty epic kinds; hero XP, dragon feed and the info marker from nearly all of them. */
  const givers = (reward: Record<number, number> = {}, events: Record<number, number> = {}): EpicGivers => ({
    reward: new Map(Object.entries({ 8: 38, 602001: 40, 2061: 30, ...reward }).map(([k, v]) => [Number(k), v])),
    events: new Map(Object.entries(events).map(([k, v]) => [Number(k), v])),
    kinds: 40,
  });

  it('finds the items events score by in the string pool', () => {
    expect(scoreItemIds(['x', 7, '{"dropItemIds":[8890100],"scoreItemId":8890100}', '{"a":{"scoreItemId": 2065},"b":{"scoreItemId":198}}']))
      .toEqual(new Set([8890100, 2065, 198]));
  });

  it('chests = the reward\'s chest; points = what an event scores by (not hero XP, dragon feed or the info marker)', () => {
    expect(epicReward({ 8: 8125000000000, 2061: 1, 2065: 750000000, 2066: 35, 602001: 2437500000000 }, { t8, scoreItems }, givers({ 2065: 1 })))
      .toEqual({ chestItem: 2066, chests: 35, pointsItem: 2065, points: 750000000 });
  });

  it('an event-wide trophy loses to the epic\'s own (Fenrir: fenrir_trophy over ragnarok_rating_trophy)', () => {
    expect(epicReward({ 2084: 125, 2086: 250000000, 2088: 250000000 }, { t8, scoreItems }, givers({ 2086: 1, 2088: 2 })))
      .toEqual({ chestItem: 2084, chests: 125, pointsItem: 2086, points: 250000000 });
  });

  it('Hellforge: points from its event rewards (f19) — Hellforge points 150M, the in-game window\'s 89,616,805 at 59.7 %', () => {
    // f19 as the game has it: two keys give Hellforge points, others shared ratings and coins.
    const events: Array<Record<string, Wire>> = [{ 61: 4203494662500 }, { 185: 1050000000000 }, { 187: 150000000 }, { 187: 150000000 }];
    const r = epicReward({ 2079: 7, 602001: 420349466250 }, { t8, scoreItems }, givers({}, { 187: 1, 185: 39, 61: 39 }), events);
    expect(r).toEqual({ chestItem: 2079, chests: 7, pointsItem: 187, points: 150_000_000 });
    expect(Math.round(r!.points! * 0.5974453667)).toBe(89_616_805);
  });

  it('a shared event rating (39 kinds give it) is never an epic\'s points', () => {
    // The Tin Man (level 112): his points in the reward, his chests in what the kill gives (T7 f27).
    expect(epicReward({ 8: 5930000000000, 2083: 182000000, 602001: 1780000000000 },
      { t8: { 6701: [6701, 10], 2083: [2083, 1] }, scoreItems: new Set([2083]) }, givers({ 2083: 1 }), [], { 0: [{ 6701: 487 }, {}] }))
      .toEqual({ chestItem: 6701, chests: 487, pointsItem: 2083, points: 182000000 });
    expect(epicReward({ 2079: 7 }, { t8, scoreItems }, givers({}, { 185: 39 }), [{ 185: 1050000000000 }]))
      .toEqual({ chestItem: 2079, chests: 7 });
  });

  it('the Arcanomancer: no event-scored item, so its own largest item — Omen Sigils 800M (not the Merit, a kind-2 item)', () => {
    expect(epicReward({ 8: 26000000000000, 2061: 10, 602001: 7800000000000, 703001: 800000000, 703028: 800000000, 703030: 52 }, { t8, scoreItems }, givers({ 703001: 1, 703028: 8 })))
      .toEqual({ chestItem: 703030, chests: 52, pointsItem: 703001, points: 800000000 });
  });

  it('chests only when nothing fits; nothing at all is no reward', () => {
    expect(epicReward({ 2079: 7, 602001: 420349466250 }, { t8, scoreItems }, givers())).toEqual({ chestItem: 2079, chests: 7 });
    expect(epicReward({ 602001: 1 }, { t8, scoreItems }, givers())).toBeUndefined();
  });

  it('battle data carries the reward on class 5 and 7 targets only', () => {
    // T7 rows: f1 6 (army), f3 name vector, f6 [_, army], f7 [reward], f15 level, f18 class.
    const row = (name: number, cls: number, reward: Record<string, number>): Wire[] => {
      const r: Wire[] = [];
      r[1] = 6; r[3] = name; r[6] = [{}, { 7513: 10 }]; r[7] = [reward]; r[10] = 0; r[11] = 1; r[15] = 50; r[18] = cls;
      return r;
    };
    const t7 = { 4102: row(0, 5, { 2065: 750000000, 2066: 35 }), 1699: row(1, 2, { 2065: 5, 2066: 1 }) };
    const t9 = { 7513: Object.assign([], { 1: 2, 2: 1, 10: 10, 12: 38400 }) as unknown as Wire };
    const names = ['Epic Inferno squad', 'Rare Inferno squad'];
    const data = buildBattleData(t7, t9, {
      str: () => undefined,
      name: (v) => (v === 2 ? 'Goblin Archer' : typeof v === 'number' ? names[v] : undefined),
    }, 'test', undefined, undefined, { t8, scoreItems });
    expect(data.targets.find((t) => t.ids.includes(4102))?.reward).toEqual({ chestItem: 2066, chests: 35, pointsItem: 2065, points: 750000000 });
    expect(data.targets.find((t) => t.ids.includes(1699))?.reward).toBeUndefined();
  });
});

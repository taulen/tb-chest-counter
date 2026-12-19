/**
 * The epic watch's store and reads (scheduler/kingdom-epics.ts,
 * data/repositories/kingdom-epic-repo.ts, v159): the kingdom chat's spawn
 * posts become epics once; a new epic is found on its map tile; every standing
 * epic is read by id (601) for its health; one the read misses is gone only
 * when its tile no longer holds it — taken down before its expiry, run out
 * after it, or never seen at all. The epics, armies and records are the Dec 19
 * 2026 recording's (kingdom 1071); the game client is a fake that answers from
 * a map the test sets.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { Frame, Wire } from '../../src/game-protocol/codec.js';
import type { BattleData } from '../../src/game-protocol/battle-data.js';
import { epicEnds, epicSpawnOf, epicRecordOf } from '../../src/game-protocol/kingdom-epics.js';
import {
  kingdomChatReadTo, kingdomEpicsForPage, kingdomEpicsGoneBetween, liveKingdomEpics, markEpicGone, recordEpicSpawns, saveEpicRead,
  typicalEarlyLifetimes, type KingdomEpicRow,
} from '../../src/data/repositories/kingdom-epic-repo.js';
import { makeTestDb, seedTwoClans } from '../helpers/test-db.js';

const chatMock = vi.hoisted(() => ({
  readMessages: vi.fn(),
  readMessagesBefore: vi.fn(),
}));
vi.mock('../../src/game-protocol/chat.js', async (orig) => ({ ...(await orig<object>()), ...chatMock }));

const { readKingdomChat, refreshKingdomEpics, goneReason, KILLED_MAX_HEALTH, FIRST_READ_BACK_MS } = await import('../../src/scheduler/kingdom-epics.js');

const FIX = path.join(__dirname, '..', 'fixtures', 'kingdom-epics');
const bodies = JSON.parse(fs.readFileSync(path.join(FIX, 'epic-601-bodies.json'), 'utf8')) as Record<string, Wire>;
const lines = JSON.parse(fs.readFileSync(path.join(FIX, 'kingdom-chat-lines.json'), 'utf8')) as Array<{ messageId: number; createdAt: number; customType: string; data: string }>;
const posts = lines.map(epicSpawnOf).filter((p) => p !== null);
const HYDRA_POST = posts.find((p) => p.staticId === 4102)!;
const ARGRIMOR_POST = posts.find((p) => p.staticId === 8890000)!;
const HYDRA_ID = 4599935281168;
const ARGRIMOR_ID = 4599935275338;
/** 11:09 UTC on Dec 19 2026, when the two were read. */
const NOW = 1797678540000;

const unit = (hp: number) => ({ name: '', tier: 0, str: 1, hp, tags: [], vs: [], icon: '' });
const DATA: BattleData = {
  format: 6, version: 'test',
  units: {
    8890000: unit(450000), 7515: unit(250200), 7514: unit(237900), 7513: unit(38400),
    7507: unit(300000), 7505: unit(132000), 7506: unit(150000), 7504: unit(19500),
  },
  targets: [
    { ids: [8890000], name: 'Argrimor, the Ice Colossus', level: 50, cls: 5, hero: false, captains: 1,
      army: [[8890000, 2250000], [7515, 2506000], [7514, 2635500], [7513, 16289000]], reward: { chests: 7, points: 50_000_000 } },
    { ids: [4002, 4102, 4402], name: 'Epic Inferno squad', level: 50, cls: 5, hero: false, captains: 3,
      army: [[7507, 12150000], [7505, 27500000], [7506, 24100000], [7504, 185375000]], reward: { chests: 35, points: 750_000_000 } },
  ],
};

const frame = (type: number, body: Wire[]): Frame => ({ type, seq: 0, head: [type, 0], body, children: [], events: [] });
/** A map object as a 312 tile reply carries it. */
const mapObject = (objectId: number, type: number, x: number, y: number, expiresAt: number): Wire[] =>
  [[objectId], type, 0, 2, 0, 50, 0, 0, [1071, x, y], [4599909974017], expiresAt, false];

/** A game client answering from `map` (what stands on the map) and `records` (what 601 returns by id). */
function fakeClient(state: { map: Wire[][]; records: Map<number, Wire[]>; failCities?: boolean }) {
  const calls: string[] = [];
  return {
    calls,
    client: {
      realmId: 1071,
      mapTiles: async (tiles: number[]) => {
        calls.push(`312:${tiles.join(',')}`);
        return frame(312, [[[[1, 0, {}, 0, state.map]]]]);
      },
      cities: async (ids: number[]) => {
        calls.push(`601:${ids.join(',')}`);
        if (state.failCities) throw new Error('no 601 reply');
        const recs = ids.map((id) => state.records.get(id)).filter((r): r is Wire[] => !!r);
        return frame(601, [[recs, []]]);
      },
    },
  };
}

const rec = (type: string): Wire[] => epicRecordOf(bodies[type]) as Wire[];
const noGap = async () => {};

let cleanup: () => void;
beforeEach(() => { ({ cleanup } = makeTestDb()); seedTwoClans(); chatMock.readMessages.mockReset(); chatMock.readMessagesBefore.mockReset(); });
afterEach(() => cleanup());

describe('the kingdom chat', () => {
  it('reads back 27 h the first time, then on from where it stopped, each epic once', async () => {
    const session = { appId: 'a', userId: 'tb:1', key: 'k' };
    chatMock.readMessagesBefore.mockResolvedValue({ messages: lines, reachedStart: false });
    expect(await readKingdomChat(session, 1071, NOW)).toBe(2);
    expect(chatMock.readMessagesBefore).toHaveBeenCalledWith(session, 'triumph_realm_channel_1071', NOW, 20_000, NOW - FIRST_READ_BACK_MS);
    expect(kingdomChatReadTo(1071)).toBe(HYDRA_POST.postedAt);

    // Next read: forward from the newest line; the same lines again change nothing.
    chatMock.readMessages.mockResolvedValue(lines);
    expect(await readKingdomChat(session, 1071, NOW + 30_000)).toBe(0);
    expect(chatMock.readMessages).toHaveBeenCalledWith(session, 'triumph_realm_channel_1071', HYDRA_POST.postedAt, 2_000);
    expect(liveKingdomEpics(1071).map((e) => e.staticId)).toEqual([8890000, 4102]);
  });

  it('keeps another kingdom\'s post out (a link from elsewhere never makes an epic here)', async () => {
    const elsewhere = { ...lines[0], messageId: 99, data: lines[0].data.replace('"realmId":1071', '"realmId":260') };
    chatMock.readMessagesBefore.mockResolvedValue({ messages: [elsewhere], reachedStart: true });
    expect(await readKingdomChat({ appId: 'a', userId: 'u', key: 'k' }, 1071, NOW)).toBe(0);
    expect(liveKingdomEpics(260)).toEqual([]);
  });

  it('starts the cursor on an empty first read, so the next goes forward', async () => {
    chatMock.readMessagesBefore.mockResolvedValue({ messages: [], reachedStart: true });
    await readKingdomChat({ appId: 'a', userId: 'u', key: 'k' }, 1071, NOW);
    expect(kingdomChatReadTo(1071)).toBe(NOW);
  });
});

describe('reading the standing epics', () => {
  beforeEach(() => { recordEpicSpawns([ARGRIMOR_POST, HYDRA_POST]); });

  it('finds new epics on their tiles, then reads both in one request', async () => {
    const { client, calls } = fakeClient({
      map: [mapObject(ARGRIMOR_ID, 8890000, 629, 633, 1797770539), mapObject(HYDRA_ID, 4102, 495, 519, 1797771676), mapObject(77, 1699, 495, 519, 1797771676)],
      records: new Map([[ARGRIMOR_ID, rec('8890000')], [HYDRA_ID, rec('4102')]]),
    });
    const r = await refreshKingdomEpics(client, { nowMs: NOW, gap: noGap, data: DATA });
    expect(r).toEqual({ found: 2, read: 2, gone: 0, requests: 2 });
    expect(calls).toEqual(['312:1581,1274', `601:${ARGRIMOR_ID},${HYDRA_ID}`]);
    const [argrimor, hydra] = liveKingdomEpics(1071);
    expect(argrimor).toMatchObject({ objectId: ARGRIMOR_ID, createdAt: 1797676919, expiresAt: 1797770539, stacksAlive: 4, checkedAt: NOW, changedAt: null });
    expect(argrimor.health).toBeCloseTo(0.6736878144823921, 12);
    expect(hydra.health).toBeCloseTo(0.9871405703796585, 12);
    expect(hydra.army).toEqual([[7504, 183054147], [7505, 27282674], [7506, 23556087], [7507, 12046690]]);
  });

  it('marks when the health last moved (a hit), not every read', async () => {
    const state = {
      map: [mapObject(ARGRIMOR_ID, 8890000, 629, 633, 1797770539), mapObject(HYDRA_ID, 4102, 495, 519, 1797771676)],
      records: new Map([[ARGRIMOR_ID, rec('8890000')], [HYDRA_ID, rec('4102')]]),
    };
    const { client } = fakeClient(state);
    await refreshKingdomEpics(client, { nowMs: NOW, gap: noGap, data: DATA });
    await refreshKingdomEpics(client, { nowMs: NOW + 30_000, gap: noGap, data: DATA });
    expect(liveKingdomEpics(1071).map((e) => e.changedAt)).toEqual([null, null]);
    // Argrimor takes a hit: one stack lower.
    const hit = structuredClone(rec('8890000'));
    (hit[30] as Wire[][])[0][1] = 9_000_000;
    state.records.set(ARGRIMOR_ID, hit);
    await refreshKingdomEpics(client, { nowMs: NOW + 60_000, gap: noGap, data: DATA });
    const [argrimor, hydra] = liveKingdomEpics(1071);
    expect(argrimor.changedAt).toBe(NOW + 60_000);
    expect(argrimor.checkedAt).toBe(NOW + 60_000);
    expect(hydra.changedAt).toBeNull();
  });

  it('an epic the read misses and its tile no longer holds is gone — early, with 67 % left at its last read', async () => {
    const state = {
      map: [mapObject(ARGRIMOR_ID, 8890000, 629, 633, 1797770539), mapObject(HYDRA_ID, 4102, 495, 519, 1797771676)],
      records: new Map([[ARGRIMOR_ID, rec('8890000')], [HYDRA_ID, rec('4102')]]),
    };
    const { client, calls } = fakeClient(state);
    await refreshKingdomEpics(client, { nowMs: NOW, gap: noGap, data: DATA });
    state.records.delete(ARGRIMOR_ID);
    state.map = [mapObject(HYDRA_ID, 4102, 495, 519, 1797771676)];
    calls.length = 0;
    const r = await refreshKingdomEpics(client, { nowMs: NOW + 30_000, gap: noGap, data: DATA });
    expect(r).toMatchObject({ read: 1, gone: 1 });
    expect(calls).toEqual([`601:${ARGRIMOR_ID},${HYDRA_ID}`, '312:1581']);
    expect(liveKingdomEpics(1071).map((e) => e.staticId)).toEqual([4102]);
    const gone = kingdomEpicsGoneBetween(1071, NOW, NOW + 60_000);
    expect(gone).toMatchObject([{ staticId: 8890000, goneAt: NOW + 30_000, goneReason: 'early', checkedAt: NOW }]);
    // Its last read stays: the health it was last seen at.
    expect(gone[0].health).toBeCloseTo(0.6736878144823921, 12);
  });

  it('… and killed when its last read had a quarter of its health or less', async () => {
    const low = structuredClone(rec('8890000'));
    // Every stack down to a fifth of its full count: 20 % of its health.
    for (const s of low[30] as Wire[][]) s[1] = Math.round(({ 7513: 16289000, 7514: 2635500, 7515: 2506000, 8890000: 2250000 } as Record<number, number>)[s[0] as number] * 0.2);
    const state = {
      map: [mapObject(ARGRIMOR_ID, 8890000, 629, 633, 1797770539), mapObject(HYDRA_ID, 4102, 495, 519, 1797771676)],
      records: new Map([[ARGRIMOR_ID, low], [HYDRA_ID, rec('4102')]]),
    };
    const { client } = fakeClient(state);
    await refreshKingdomEpics(client, { nowMs: NOW, gap: noGap, data: DATA });
    state.records.delete(ARGRIMOR_ID);
    state.map = [mapObject(HYDRA_ID, 4102, 495, 519, 1797771676)];
    await refreshKingdomEpics(client, { nowMs: NOW + 30_000, gap: noGap, data: DATA });
    expect(kingdomEpicsGoneBetween(1071, NOW, NOW + 60_000)).toMatchObject([{ staticId: 8890000, goneReason: 'killed' }]);
  });

  it('a read with no units left is killed at once, though the game still answers for the object', async () => {
    const state = {
      map: [mapObject(ARGRIMOR_ID, 8890000, 629, 633, 1797770539), mapObject(HYDRA_ID, 4102, 495, 519, 1797771676)],
      records: new Map([[ARGRIMOR_ID, rec('8890000')], [HYDRA_ID, rec('4102')]]),
    };
    const { client, calls } = fakeClient(state);
    await refreshKingdomEpics(client, { nowMs: NOW, gap: noGap, data: DATA });
    // What 601 gave for a dead Argrimor (K1071, Dec 19 2026): its record, army [].
    const dead = structuredClone(rec('8890000'));
    dead[30] = [];
    state.records.set(ARGRIMOR_ID, dead);
    calls.length = 0;
    const r = await refreshKingdomEpics(client, { nowMs: NOW + 30_000, gap: noGap, data: DATA });
    expect(r).toMatchObject({ read: 2, gone: 1 });
    expect(calls).toEqual([`601:${ARGRIMOR_ID},${HYDRA_ID}`]);
    expect(liveKingdomEpics(1071).map((e) => e.staticId)).toEqual([4102]);
    expect(kingdomEpicsGoneBetween(1071, NOW, NOW + 60_000)).toMatchObject([
      { staticId: 8890000, goneAt: NOW + 30_000, goneReason: 'killed', health: 0, stacksAlive: 0, checkedAt: NOW + 30_000 },
    ]);
  });

  it('a missed read whose tile still holds the epic keeps it standing (never gone on one bad reply)', async () => {
    const state = {
      map: [mapObject(ARGRIMOR_ID, 8890000, 629, 633, 1797770539), mapObject(HYDRA_ID, 4102, 495, 519, 1797771676)],
      records: new Map([[ARGRIMOR_ID, rec('8890000')], [HYDRA_ID, rec('4102')]]),
      failCities: false,
    };
    const { client } = fakeClient(state);
    await refreshKingdomEpics(client, { nowMs: NOW, gap: noGap, data: DATA });
    state.failCities = true;
    const r = await refreshKingdomEpics(client, { nowMs: NOW + 30_000, gap: noGap, data: DATA });
    expect(r).toMatchObject({ read: 0, gone: 0 });
    expect(liveKingdomEpics(1071).length).toBe(2);
  });

  it('gone at its expiry ran out of time — and past it, nothing is asked', async () => {
    const state = {
      map: [mapObject(ARGRIMOR_ID, 8890000, 629, 633, 1797770539), mapObject(HYDRA_ID, 4102, 495, 519, 1797771676)],
      records: new Map([[ARGRIMOR_ID, rec('8890000')], [HYDRA_ID, rec('4102')]]),
    };
    const { client, calls } = fakeClient(state);
    await refreshKingdomEpics(client, { nowMs: NOW, gap: noGap, data: DATA });
    // 30 s before Argrimor's expiry it is gone: ran out (within the slack), not taken down.
    state.records.delete(ARGRIMOR_ID);
    state.map = [mapObject(HYDRA_ID, 4102, 495, 519, 1797771676)];
    await refreshKingdomEpics(client, { nowMs: (1797770539 - 30) * 1000, gap: noGap, data: DATA });
    expect(kingdomEpicsForPage(1071, 0).find((e) => e.staticId === 8890000)?.goneReason).toBe('expired');
    // Past the Hydra's expiry: marked without a request.
    calls.length = 0;
    await refreshKingdomEpics(client, { nowMs: (1797771676 + 5) * 1000, gap: noGap, data: DATA });
    expect(calls).toEqual([]);
    expect(kingdomEpicsForPage(1071, 0).find((e) => e.staticId === 4102)?.goneReason).toBe('expired');
  });

  it('an announced epic not on its tile is looked for again at first, then called never seen', async () => {
    const { client } = fakeClient({ map: [], records: new Map() });
    // 90 s after Hydra's post, 11 min after Argrimor's.
    const at = HYDRA_POST.postedAt + 90_000;
    await refreshKingdomEpics(client, { nowMs: at, gap: noGap, data: DATA });
    expect(liveKingdomEpics(1071).map((e) => e.staticId)).toEqual([4102]);
    expect(kingdomEpicsForPage(1071, 0).find((e) => e.staticId === 8890000)?.goneReason).toBe('unseen');
  });

  it('keeps the last record gzipped and the army without battle data (the health then waits)', async () => {
    const { client } = fakeClient({
      map: [mapObject(ARGRIMOR_ID, 8890000, 629, 633, 1797770539), mapObject(HYDRA_ID, 4102, 495, 519, 1797771676)],
      records: new Map([[ARGRIMOR_ID, rec('8890000')], [HYDRA_ID, rec('4102')]]),
    });
    await refreshKingdomEpics(client, { nowMs: NOW, gap: noGap, data: null });
    const [argrimor] = liveKingdomEpics(1071);
    expect(argrimor.health).toBeNull();
    expect(argrimor.stacksAlive).toBe(4);
    expect(argrimor.army?.length).toBe(4);
  });
});

describe('how an epic went', () => {
  const row = (over: Partial<KingdomEpicRow>): KingdomEpicRow => ({
    id: 1, realm: 1071, staticId: 4300, x: 1, y: 1, postedAt: 0, objectId: 1, createdAt: 1797674402, expiresAt: 1797768022,
    army: null, health: 1, stacksAlive: 16, checkedAt: NOW - 30_000, changedAt: null, goneAt: null, goneReason: null, ...over,
  });

  it('the ten Doomtrees of Dec 19 2026: gone at 12:00 at 98–100 % — early, not killed (their event ended)', () => {
    expect(goneReason(row({ health: 0.99 }), NOW)).toBe('early');
    expect(goneReason(row({ health: 0.444, changedAt: NOW - 30_000 }), NOW)).toBe('early');
  });

  it('killed at a quarter of its health or less', () => {
    expect(goneReason(row({ health: KILLED_MAX_HEALTH }), NOW)).toBe('killed');
    expect(goneReason(row({ health: 0.031 }), NOW)).toBe('killed');
  });

  it('ran out at (or within a minute of) its expiry, whatever its health', () => {
    expect(goneReason(row({ health: 0.99, expiresAt: Math.floor(NOW / 1000) + 30 }), NOW)).toBe('expired');
    expect(goneReason(row({ health: 0.01, expiresAt: Math.floor(NOW / 1000) - 5 }), NOW)).toBe('expired');
  });

  it('after a long gap between reads, one still being hit at its last read counts as killed (nobody saw the end)', () => {
    const last = NOW - 20 * 60_000;
    expect(goneReason(row({ health: 0.6, checkedAt: last, changedAt: last - 30_000 }), NOW)).toBe('killed');
    expect(goneReason(row({ health: 0.6, checkedAt: last, changedAt: null }), NOW)).toBe('early');
    expect(goneReason(row({ health: 0.6, checkedAt: last, changedAt: last - 60 * 60_000 }), NOW)).toBe('early');
  });
});

describe('when an epic ends', () => {
  it("is the game's expiry until its kind has gone early often enough, then creation + its usual lifetime", () => {
    // Four Doomtrees that went early after 2 h (and one after 2 h 2 min).
    const day = NOW;
    for (let i = 0; i < 4; i++) {
      recordEpicSpawns([{ messageId: 900 + i, postedAt: day - 3 * 3600_000, realm: 1071, x: 400 + i, y: 400, staticId: 4300 }]);
    }
    const rows = liveKingdomEpics(1071);
    rows.forEach((e, i) => {
      saveEpicRead(e.id, { army: [], health: 0.99, stacksAlive: 16, createdAt: Math.floor((day - 3 * 3600_000) / 1000), expiresAt: Math.floor((day + 23 * 3600_000) / 1000), record: [] }, day - 3600_000);
      if (i < 3) markEpicGone(e.id, 'early', day - 3600_000 + (i === 2 ? 120_000 : 0));
    });
    const lives = typicalEarlyLifetimes(1071, day);
    expect(lives.get(4300)).toBe(2 * 3600);
    const standing = liveKingdomEpics(1071)[0];
    expect(epicEnds(standing, lives.get(4300))).toEqual({ endsAt: (standing.createdAt! + 2 * 3600) * 1000, endsEstimated: true });
    expect(epicEnds(standing, undefined)).toEqual({ endsAt: standing.expiresAt! * 1000, endsEstimated: false });
    // Two samples are not enough to trust: two Argrimors gone early after an hour.
    recordEpicSpawns([1, 2].map((i) => ({ messageId: 950 + i, postedAt: day - 2 * 3600_000, realm: 1071, x: 600 + i, y: 600, staticId: 8890000 })));
    for (const e of liveKingdomEpics(1071).filter((x) => x.staticId === 8890000)) {
      saveEpicRead(e.id, { army: [], health: 0.9, stacksAlive: 4, createdAt: Math.floor((day - 2 * 3600_000) / 1000), expiresAt: null, record: [] }, day - 3600_000);
      markEpicGone(e.id, 'early', day - 3600_000);
    }
    expect(typicalEarlyLifetimes(1071, day).get(8890000)).toBeUndefined();
    expect(typicalEarlyLifetimes(1071, day).get(4300)).toBe(2 * 3600);
  });
});

describe('the store', () => {
  it('records a post once, by kingdom and message', () => {
    expect(recordEpicSpawns([ARGRIMOR_POST, HYDRA_POST])).toBe(2);
    expect(recordEpicSpawns([ARGRIMOR_POST])).toBe(0);
    expect(liveKingdomEpics(1071).length).toBe(2);
  });

  it('serves standing epics and those gone since a time', () => {
    recordEpicSpawns([ARGRIMOR_POST, HYDRA_POST]);
    const [a] = liveKingdomEpics(1071);
    saveEpicRead(a.id, { army: [], health: 0.5, stacksAlive: 4, createdAt: null, expiresAt: null, record: [] }, NOW);
    expect(kingdomEpicsForPage(1071, NOW).length).toBe(2);
  });
});

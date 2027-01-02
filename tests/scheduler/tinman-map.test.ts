/** The Tin Man followed on the map alone — scheduler/tinman-map.ts. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Frame, Wire } from '../../src/game-protocol/codec.js';
import type { GameClient } from '../../src/game-protocol/client.js';
import { tileOf, tilesInBox } from '../../src/game-protocol/messages.js';
import { getDb } from '../../src/data/database.js';
import { listBossReads, type BossRead } from '../../src/data/repositories/game-event-repo.js';
import { SEARCH_RADIUS, readTinmanOnMap, trackBoss } from '../../src/scheduler/tinman-map.js';
import { makeTestDb } from '../helpers/test-db.js';

const NOW = Date.parse('2027-01-02T02:50:00Z');
const SEC = NOW / 1000;
const at = (s: number) => new Date(NOW + s * 1000).toISOString();

describe('trackBoss', () => {
  const read = { readAt: at(-600), bossId: 7112, bossObject: 0, bossEndsAt: null, summonsLeft: 2 };
  const look = (s: number, bossId: number, objectId: number): BossRead => ({ readAt: at(s), bossId, objectId, health: 0.5, stacks: 4, endsAt: objectId ? SEC + 300 : null });
  it('starts from the header and moves on with the map, one summon per Tin Man seen', () => {
    expect(trackBoss(null, [], NOW)).toBeNull();
    expect(trackBoss(read, [], NOW)).toEqual({ bossId: 7112, objectId: 0, endsAt: null, left: 2 });
    expect(trackBoss(read, [look(-60, 7112, 5), look(-30, 7112, 5)], NOW)).toMatchObject({ bossId: 7112, objectId: 5, left: 1 });
    expect(trackBoss(read, [look(-60, 7112, 5), look(-30, 7113, 0)], NOW)).toMatchObject({ bossId: 7113, objectId: 0, left: 1 });
  });
  it('does not take a summon off for the one the header already counted, nor use looks older than the header', () => {
    expect(trackBoss({ ...read, bossObject: 5, bossEndsAt: SEC + 300 }, [look(-60, 7112, 5)], NOW)).toMatchObject({ objectId: 5, left: 2 });
    expect(trackBoss(read, [look(-900, 7111, 4)], NOW)).toMatchObject({ bossId: 7112, objectId: 0, left: 2 });
  });
  it('is done with him when his time is up', () => {
    expect(trackBoss({ ...read, bossObject: 5, bossEndsAt: SEC - 1 }, [], NOW)).toMatchObject({ bossId: 7112, objectId: 0 });
  });
});

describe('tilesInBox', () => {
  it('covers the box, on the map only', () => {
    const t = tilesInBox(554, 526, SEARCH_RADIUS);
    expect(t).toHaveLength(36);
    for (const [x, y] of [[573, 505], [592, 500], [561, 491], [504, 476], [604, 576]]) expect(t).toContain(tileOf(x, y));
    expect(tilesInBox(5, 995, 20).every((n) => n >= 0 && n < 2500)).toBe(true);
  });
});

describe('readTinmanOnMap', () => {
  const KEY = { eventType: 1024, run: 2, occurrence: 107 };
  const OURS = 4599909974038;
  let cleanup: () => void;
  beforeEach(() => {
    ({ cleanup } = makeTestDb());
    getDb().prepare(`INSERT INTO game_clan_info (clan_id, game_clan_id, tag, name, capital_x, capital_y, realm, updated_at) VALUES (1, ?, 'T', 'T', 554, 526, 1071, 'x')`).run(OURS);
  });
  afterEach(() => cleanup());

  const frame = (type: number, body: Wire[]): Frame => ({ type, seq: 1, head: [type, 1], body, children: [], events: [] });
  type Tin = { id: number; type: number; clan: number; x: number; y: number; army?: Array<[number, number]> };
  /** The map as the game answers it: objects by tile (312) and by id (601). */
  function client(objects: Tin[], opts: { no601?: boolean; no312?: boolean } = {}) {
    const asked: number[] = [];
    return {
      asked,
      client: {
        clanId: OURS,
        async mapTiles(tiles: number[]): Promise<Frame> {
          asked.push(312);
          if (opts.no312) throw new Error('no 312 reply');
          return frame(312, [objects.filter((o) => tiles.includes(tileOf(o.x, o.y))).map((o) => [[o.id], o.type, 0, 1, 0, 112, 0, 0, [1071, o.x, o.y], [4599909974017], SEC + 300, false])]);
        },
        async cities(ids: number[]): Promise<Frame> {
          asked.push(601);
          const o = objects.find((x) => x.id === ids[0]);
          if (!o || opts.no601) throw new Error('no 601 reply');
          const rec: Wire[] = Array.from({ length: 31 }, () => null);
          rec[0] = [o.id];
          rec[1] = [[4599909974017], [0], o.type, SEC - 600, SEC + 300, 0, 0, 0, 1071, 1071, [0], 1, 2, [1071, o.x, o.y]];
          rec[28] = [o.clan];
          rec[30] = (o.army ?? [[7540, 9], [7541, 9]]).map(([u, n]) => [u, n, 0]);
          return frame(601, [[[rec], []]]);
        },
      } as unknown as GameClient,
    };
  }
  const idle = { bossId: 7112, objectId: 0, endsAt: null, left: 2 };
  const up = { bossId: 7112, objectId: 5, endsAt: SEC + 300, left: 1 };
  const him: Tin = { id: 5, type: 7112, clan: OURS, x: 573, y: 505 };
  const go = (c: GameClient, track: typeof idle | typeof up, nowMs = NOW) => readTinmanOnMap(1, c, KEY, track, { nowMs });

  it('finds the next summon near the Capital by its level, never another clan\'s', async () => {
    const other: Tin = { ...him, id: 4, clan: 4599909974040, x: 540, y: 500 };
    const wrongLevel: Tin = { ...him, id: 3, type: 7100 };
    expect(await go(client([other, wrongLevel]).client, idle)).toBeNull();
    expect(await go(client([other, wrongLevel, him]).client, idle)).toMatchObject({ objectId: 5, bossId: 7112, stacks: 2, endsAt: SEC + 300 });
    expect(listBossReads(1, KEY)).toHaveLength(1);
  });
  it('asks nothing with no summon left', async () => {
    const c = client([him]);
    expect(await go(c.client, { ...idle, left: 0 })).toBeNull();
    expect(c.asked).toEqual([]);
  });
  it('reads him with one request while he stands', async () => {
    const c = client([him]);
    expect(await go(c.client, up)).toMatchObject({ objectId: 5 });
    expect(c.asked).toEqual([601]);
  });
  it('gone before his time is a kill, gone at its end is not', async () => {
    expect(await go(client([]).client, up)).toMatchObject({ objectId: 0, bossId: 7113 });
    expect(await go(client([{ ...him, army: [[7540, 0]] }]).client, up)).toMatchObject({ objectId: 0, bossId: 7113 });
    expect(await go(client([]).client, up, NOW + 297_000)).toMatchObject({ objectId: 0, bossId: 7112 });
  });
  it('a failed read is never a kill: he is still on the map, or the map does not answer', async () => {
    expect(await go(client([him], { no601: true }).client, up)).toBeNull();
    await expect(go(client([], { no312: true }).client, up)).rejects.toThrow('no 312 reply');
    expect(listBossReads(1, KEY)).toEqual([]);
  });
});

/** What a summon was (level, kills, chests) and the Tin Man standing now — data/ancients-game.ts. */
import { describe, expect, it } from 'vitest';
import { standingTinman, summonOutcome } from '../../src/data/ancients-game.js';
import { tinmanLevel } from '../../src/game-protocol/ancients.js';
import type { BattleData } from '../../src/game-protocol/battle-data.js';
import type { EventRead } from '../../src/data/repositories/game-event-repo.js';

// SK7, Jan 2 2027: chests 468 and 487 came in the second levels 111 and 112 died.
const target = (id: number, level: number, chests: number, points: number) => ({
  ids: [id], name: 'Epic Ancient squad', level, cls: 5, hero: false, captains: 1,
  army: [[7540, 1], [7541, 1], [7542, 1], [7543, 1]], reward: { chests, points },
});
const DATA = { format: 8, version: 'x', units: {}, targets: [target(7110, 111, 468, 175_000_000), target(7111, 112, 487, 182_000_000)] } as unknown as BattleData;
const read = (bossId: number | null, more: Partial<EventRead> = {}): EventRead => ({
  readAt: '2027-01-02T02:54:00.000Z', source: 'poll', members: 99, totalPoints: 0, changed: 0,
  summonsLeft: 2, summonsMax: 8, summonsUsed: 6, bossId, ...more,
});

describe('tinmanLevel', () => {
  it('is the place in its run of 250 ids, and nothing outside them', () => {
    expect([6000, 7111, 8249].map(tinmanLevel)).toEqual([1, 112, 250]);
    expect([null, 0, 5999, 6250, 9000].map(tinmanLevel)).toEqual([null, null, null, null, null]);
  });
});

describe('summonOutcome', () => {
  const one = { first: 6, last: 6, from: 0, to: 1 };
  it('is a kill with its chests when the next level is up', () => {
    expect(summonOutcome(one, [read(7111), read(7112)], DATA)).toEqual({ level: 112, kills: 1, chests: 487 });
  });
  it('gives no chests without a kill', () => {
    expect(summonOutcome(one, [read(7111), read(7111)], DATA)).toEqual({ level: 112, kills: 0, chests: 0 });
  });
  it('adds up a group, and says nothing it cannot know', () => {
    expect(summonOutcome({ ...one, last: 7 }, [read(7110), read(7112)], DATA)).toEqual({ level: 111, kills: 2, chests: 955 });
    expect(summonOutcome(one, [read(7110), read(7112)], DATA)).toEqual({ level: 111, kills: null, chests: null }); // two kills in one summon
    expect(summonOutcome({ ...one, from: null, to: 0 }, [read(7112)], DATA)).toEqual({ level: null, kills: null, chests: null });
    expect(summonOutcome(one, [read(7111), read(7112)], null)).toEqual({ level: 112, kills: 1, chests: null });
  });
});

describe('a kill only the map has seen', () => {
  const one = { first: 6, last: 6, from: 0, to: 1 };
  it('counts for its own summon, and a later summon\'s kill does not', () => {
    expect(summonOutcome(one, [read(7111), read(7111)], DATA, 7112)).toEqual({ level: 112, kills: 1, chests: 487 });
    expect(summonOutcome(one, [read(7111), read(7111)], DATA, 7113)).toEqual({ level: 112, kills: 1, chests: 487 });
    expect(summonOutcome(one, [read(7111), read(7111)], DATA, 7111)).toEqual({ level: 112, kills: 0, chests: 0 });
  });
  it('the map\'s newer look is what stands', () => {
    const ends = Date.parse('2027-01-02T03:01:29Z') / 1000;
    const m = { readAt: '2027-01-02T02:55:00.000Z', bossId: 7111, objectId: 5, health: 0.2, stacks: 3, endsAt: ends };
    expect(standingTinman([read(7111, { bossObject: 0, tomeLevel: 23 })], DATA, (ends - 60) * 1000, m)).toMatchObject({ level: 112, health: 0.2, stacks: 3, tomeLevel: 23 });
    expect(standingTinman([read(7111, { bossObject: 5, bossEndsAt: ends })], DATA, (ends - 60) * 1000, { ...m, objectId: 0 })).toBeNull();
  });
});

describe('standingTinman', () => {
  const ends = Date.parse('2027-01-02T03:01:29Z') / 1000;
  const up = read(7111, { bossObject: 4599941581572, bossEndsAt: ends, bossHealth: 0.51, bossStacks: 4, tomeLevel: 23 });
  it('is the newest read\'s, until his time is up or he is gone', () => {
    expect(standingTinman([up], DATA, (ends - 60) * 1000)).toEqual({
      level: 112, health: 0.51, stacks: 4, stacksTotal: 4, endsAt: '2027-01-02T03:01:29.000Z', chests: 487, points: 182_000_000, tomeLevel: 23,
    });
    expect(standingTinman([up], DATA, ends * 1000)).toBeNull();
    expect(standingTinman([up, read(7112, { bossObject: 0 })], DATA, (ends - 60) * 1000)).toBeNull();
  });
});

// Crypts (src/game-protocol/crypts.ts): names.json `crypts` from the static
// tables, the city's part of a Crypt march and a captain's own. Rows are shaped
// like the game's (T7, T10, T11, T20, T22, T28, T75); the numbers are the real
// ones of a Common 25 Crypt and Carter's (Dec 3 2026).

import { describe, expect, it } from 'vitest';
import {
  artifactCrypt, buildCrypts, captainCrypt, cryptCity, familyTotal, lockedCryptLevels, sumBonus, CAPTAIN_SOURCE_BITS,
} from '../../src/game-protocol/crypts.js';
import type { Wire } from '../../src/game-protocol/codec.js';

// Vectors: 0 = no target, 1 = the Common Crypts, 2 = every Crypt listed, 3 = a few event Crypts,
// 4 = the Epic Crypts, 5 = Common, Rare and Epic but not Tartaros.
const COMMON = [2501, 2502, 2503];
const RARE = [3501, 3502];
const EPIC = [2523, 2524];
const TARTAROS = [170105];
const vectors: Wire[][] = [[], COMMON, [...COMMON, ...RARE, ...EPIC, ...TARTAROS], [41001], EPIC, [...COMMON, ...RARE, ...EPIC]];
const strings: string[] = [
  '{"maxOilCount":60000,"order":""}', '{"maxOilCount":40000,"order":""}', '{"maxOilCount":40000}', '{"prize":{}}', '{"maxOilCount":60000}',
  '{"maxOilCount":62000}',
  '{"icon":"monster_cave_72","visual":"monster_cave_128"}', '{"icon":"item_smola_72","medium_icon":"item_smola_62"}',
  '{"icon":{"1":"icon_multistage_crypt"}}', '{"icon":"icon_multistage_progress_item_72"}',
  // 10–13: T22 f12 conditions — the research a level needs (the game's: Level 25 = 1017, Level 30 = 1032).
  'HasTech(1017,1,1)', 'Enabled()', 'HasTech(1032,1,1)&&HasBuildingLevel(1,20,1)', 'HasTech(1017,1,1)||HasTech(9999,1,1)',
];
const atom = (id: number, level: number, hp: number): Wire[] => [id, 7, 0, 0, 0, 0, [{ 69: hp }, {}], [], 1, [], 0, 1, 0, 51, [], level];
const crypt = (id: number, strike: number, step: number, tar: number, cfg: number, cond = 10): Wire[] => [id, 2, 1, 69, strike, step, tar, strike, 0, [], [], cfg, [cond]];
const eff = (id: number, ...lines: Array<[number, number, number]>): Wire[] => [id, 1, 1, lines.map(([kind, target, value]) => [kind, target, [], [2786], 0, value, 0])];

const tables = new Map<number, Record<string, Wire>>([
  [7, {
    // f5: the map picture (string 6).
    2501: [...atom(2501, 25, 489300).slice(0, 5), 6, ...atom(2501, 25, 489300).slice(6)], 2502: atom(2502, 25, 489300), 2503: atom(2503, 25, 489300),
    // An event Crypt of the same level: not the regular one.
    41005: atom(41005, 25, 978600),
    3501: atom(3501, 25, 320000), 3502: atom(3502, 25, 320000),
    2523: atom(2523, 25, 320000), 2524: atom(2524, 25, 320000),
    // A Tar object with a prize instead of a march load.
    9002: atom(9002, 35, 100000),
    // A Tartaros Crypt (Lava Oil).
    170105: [...atom(170105, 30, 405000).slice(0, 5), 8, ...atom(170105, 30, 405000).slice(6)],
  }],
  // T8: Tar (f6 → string 7) and the Olympian Sigil (string 9).
  [8, { 13: [13, 1, 0, 0, 0, 0, 7], 702044: [702044, 1, 0, 0, 0, 0, 9] }],
  [22, {
    2501: crypt(2501, 4500, 4500, 13, 0), 2502: crypt(2502, 4500, 4500, 13, 0), 2503: crypt(2503, 4500, 4500, 13, 0),
    // An event Crypt the game opens to everyone: not the regular one, so not the level's condition.
    41005: crypt(41005, 4500, 4500, 13, 4, 11),
    // Rare: an "||" condition — one of two would do, so nothing is known to be needed.
    3501: crypt(3501, 3000, 3000, 34, 1, 13), 3502: crypt(3502, 3000, 3000, 34, 1, 13),
    2523: crypt(2523, 2600, 5200, 32, 2), 2524: crypt(2524, 2600, 5200, 32, 2),
    9002: crypt(9002, 400, 400, 13, 3, 11),
    // Its step reward: 102 Olympian Sigils (702044); research 1032 and a building level (not checked) to explore it.
    170105: [170105, 2, 1, 69, 7200, 7200, 702021, 7200, 0, [], [{ 702044: 102, 702034: 1 }, {}], 5, [12]],
  }],
  [20, {
    // Research: +50 % every Crypt (no target), +50 % every Crypt listed, +110 % Common; −15 % and −20 % Common cost.
    100: eff(100, [11, 0, 15000], [10, 0, 8500]),
    101: eff(101, [11, 2, 15000]),
    102: eff(102, [11, 1, 21000], [10, 1, 8000]),
    // Aimed at one event Crypt only: left out.
    103: eff(103, [11, 3, 30000]),
    // Not a Crypt line at all.
    104: eff(104, [17, 0, 16000]),
    // Common, Rare and Epic listed, Tartaros not: one line per family it reaches.
    105: eff(105, [11, 5, 11000]),
    // Carter's level 244 and 300, star 7; a gear piece (+65 % all, +65 % Epic); Amber; Pioneer Enchantment.
    200: eff(200, [11, 0, 34400]), 201: eff(201, [11, 0, 40000]), 202: eff(202, [11, 0, 17000]),
    300: eff(300, [11, 0, 16500], [11, 4, 16500]),
    301: eff(301, [11, 0, 18000]), 302: eff(302, [11, 0, 14000]),
    // A Torch of Olympus: level 50 (+130 %), star 24 (+166 %), rolls +50 % all, +100 % Epic.
    400: eff(400, [11, 0, 23000]), 401: eff(401, [11, 0, 26600]), 402: eff(402, [11, 0, 15000]), 403: eff(403, [11, 4, 20000]),
  }],
  // T10: Carter's levels [level, xp, …, [6] effect].
  [10, { 8: [8, 1, 0, 0, 0, 0, 0, [[244, 0, 0, 0, 0, 0, 200], [300, 0, 0, 0, 0, 0, 201], [400, 0, 0, 0, 0, 0, 201]]] }],
  // T75: Carter's star 7 ([6] effect); another captain without Crypt stars.
  [75, { 8: [8, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, { 7: [7, [], [], 0, 0, 0, 202] }], 9: [9, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, { 7: [7, [], [], 0, 0, 0, 104] }] }],
  [11, { 5415: [5415, 0, 0, 0, 0, 6, 300], 1: [1, 0, 0, 0, 0, 1, 104] }],
  [28, { 277: [277, 8, [], [], 301], 8708: [8708, 109, [], [], 302] }],
]);

const str = (r: Wire): string | undefined => (typeof r === 'number' ? strings[r] : undefined);
const vec = (r: Wire): Wire[] | undefined => (typeof r === 'number' ? vectors[r] : undefined);
const table = buildCrypts(tables, str, vec)!;

describe('buildCrypts', () => {
  it('keeps each family\'s regular Crypt per level, the game\'s own numbers', () => {
    expect(table.families.common).toEqual({ 25: [489300, 4500, 4500, 4500, 60000] });
    expect(table.families.rare).toEqual({ 25: [320000, 3000, 3000, 3000, 40000] });
    expect(table.families.epic).toEqual({ 25: [320000, 2600, 5200, 2600, 40000] });
    expect(table.families.tartaros).toEqual({ 30: [405000, 7200, 7200, 7200, 62000] });
    expect(table.sigils).toEqual({ 30: 102 });
  });

  it('keeps the pictures: every family\'s Crypt, its Tar, the Sigil', () => {
    expect(table.art.crypts.common).toEqual({ icon: 'monster_cave_72' });
    expect(table.art.crypts.tartaros).toEqual({ icon: 'icon_multistage_crypt' });
    expect(table.art.tar.common).toEqual({ icon: 'item_smola_72' });
    expect(table.art.tar.rare).toBeUndefined();
    expect(table.art.sigil).toEqual({ icon: 'icon_multistage_progress_item_72' });
  });

  it('reads Crypt efficiency (kind 11) and cost (kind 10) by the Crypts they reach', () => {
    expect(table.effects['100']).toEqual([[0, 0, 50], [0, 1, -15]]);
    expect(table.effects['101']).toEqual([[0, 0, 50]]);
    expect(table.effects['102']).toEqual([[1, 0, 110], [1, 1, -20]]);
    expect(table.effects['300']).toEqual([[0, 0, 65], [3, 0, 65]]);
    expect(table.effects['105']).toEqual([[1, 0, 10], [2, 0, 10], [3, 0, 10]]);
    expect(table.effects['103']).toBeUndefined();
    expect(table.effects['104']).toBeUndefined();
  });

  it('keeps a captain\'s level line as corners, his Crypt stars, gear and inserts', () => {
    expect(table.captainLevels).toEqual({ 8: { 0: [[244, 244], [300, 300], [400, 300]] } });
    expect(table.captainStars).toEqual({ 8: { 7: 202 } });
    expect(table.items).toEqual({ 5415: 300 });
    expect(table.inserts).toEqual({ 277: 301, 8708: 302 });
  });

  it('keeps the research each regular level needs, from its condition', () => {
    expect(table.unlocks).toEqual({
      common: { 25: [[1017, 1]] },
      // "||": the level is left open, never closed on a guess.
      rare: {},
      epic: { 25: [[1017, 1]] },
      // Only the HasTech terms of an "&&" condition: the building level isn't checked.
      tartaros: { 30: [[1032, 1]] },
    });
  });
});

describe('lockedCryptLevels', () => {
  it('locks each level whose research the player lacks', () => {
    expect(lockedCryptLevels(table.unlocks, {})).toEqual({ common: [25], rare: [], epic: [25], tartaros: [30] });
    // Crypts V but not VI: Level 25 opens, Tartaros 30 stays locked.
    expect(lockedCryptLevels(table.unlocks, { 1017: 1 })).toEqual({ common: [], rare: [], epic: [], tartaros: [30] });
    expect(lockedCryptLevels(table.unlocks, { 1017: 1, 1032: 1 })).toEqual({ common: [], rare: [], epic: [], tartaros: [] });
  });

  it('holds the research to the level the condition asks for', () => {
    expect(lockedCryptLevels({ common: { 35: [[1043, 2]] }, rare: {}, epic: {}, tartaros: {} }, { 1043: 1 }).common).toEqual([35]);
    expect(lockedCryptLevels({ common: { 35: [[1043, 2]] }, rare: {}, epic: {}, tartaros: {} }, { 1043: 2 }).common).toEqual([]);
  });

  it('locks nothing without the game\'s conditions (a names.json from before format 29)', () => {
    expect(lockedCryptLevels(undefined, {})).toEqual({ common: [], rare: [], epic: [], tartaros: [] });
  });
});

describe('cryptCity', () => {
  it('adds the city\'s lines and leaves the captains\' own sources out', () => {
    const city = cryptCity([
      { id: 100, source: 2, count: 1 }, { id: 101, source: 2, count: 1 }, { id: 102, source: 2, count: 1 },
      { id: 300, source: 16, count: 1 }, { id: 200, source: 128, count: 1 }, { id: 400, source: 16384, count: 1 },
      // A line-up captain's Amber and Pioneer Enchantment (source 32): his, not the city's.
      { id: 301, source: 32, count: 2 }, { id: 302, source: 32, count: 1 },
    ], table, undefined)!;
    expect(city).toEqual({ eff: [100, 110, 0, 0, 0], cost: [-15, -20, 0, 0, 0] });
    expect(CAPTAIN_SOURCE_BITS & 2).toBe(0);
    expect(CAPTAIN_SOURCE_BITS & 32).toBe(32);
  });

  it('adds the clan\'s research only to lines the city has', () => {
    const techs = { 1000: { 21: 104 }, 7001: { 3: 101 }, 7002: { 1: 403 } };
    const city = cryptCity([{ id: 100, source: 2, count: 1 }], table, techs, { vip: 21, clanLevels: { 7001: 3, 7002: 1 } })!;
    // +50 % to every Crypt (the city has that line); the clan's +100 % Epic is not.
    expect(city.eff).toEqual([100, 0, 0, 0, 0]);
  });

  it('is null for a reply without effects', () => {
    expect(cryptCity([], table, undefined)).toBeNull();
  });
});

describe('a captain\'s own part', () => {
  it('adds level, stars, gear and inserts — Carter\'s numbers', () => {
    const own = captainCrypt({ id: 8, level: 244, stars: 7 }, [{ type: 5415, enchantment: 8708, gems: [277] }], table);
    expect(own.level.eff).toEqual([244, 0, 0, 0, 0]);
    expect(own.stars.eff).toEqual([70, 0, 0, 0, 0]);
    expect(own.gear.eff).toEqual([65, 0, 0, 65, 0]);
    expect(own.inserts.eff).toEqual([120, 0, 0, 0, 0]);
    // Past level 300 the line is flat.
    expect(captainCrypt({ id: 8, level: 350, stars: 0 }, [], table).level.eff[0]).toBe(300);
    // A captain without Crypt lines adds nothing.
    expect(captainCrypt({ id: 9, level: 300, stars: 7 }, [{ type: 1, enchantment: 0, gems: [] }], table).level.eff).toEqual([0, 0, 0, 0, 0]);
  });

  it('reads an artifact at its level and star level with its rolls', () => {
    const torch = { levels: { 400: [50, []] as [number, unknown] }, stars: { 401: [24, []] as [number, unknown] } };
    const b = artifactCrypt({ level: 50, star: 24, bonuses: [402, 403] }, torch, table);
    expect(b.eff).toEqual([346, 0, 0, 100, 0]);
  });

  it('totals a family: lines for every Crypt plus its own', () => {
    const total = sumBonus({ eff: [1000, 130, 130, 390, 0], cost: [-24, -20, -20, -20, 0] }, { eff: [249, 0, 0, 0, 0], cost: [0, 0, 0, 0, 0] });
    expect(familyTotal(total, 'common')).toEqual({ eff: 1379, cost: -44 });
    expect(familyTotal(total, 'epic')).toEqual({ eff: 1639, cost: -44 });
    // Tartaros: only the lines for every Crypt.
    expect(familyTotal(total, 'tartaros')).toEqual({ eff: 1249, cost: -24 });
  });
});

import { describe, expect, it } from 'vitest';
import type { Frame, Wire } from '../../src/game-protocol/codec.js';
import { parseCityRecord } from '../../src/game-protocol/messages.js';
import { activeVipLevel, cityActivity, paidLevels } from '../../src/game-protocol/city-activity.js';
import { buildBuildingIcons, buildFactory, buildingIconAt, type GameFactory, type GameSpeeds } from '../../src/game-protocol/static-data.js';

const frame = (body: Wire[]): Frame => ({ type: 601, seq: 1, head: [601, 1], body, children: [], events: [] });

/** Rows as a member's city carried them on Dec 27 2026 (the archive's raw reply). */
function city(): Wire[] {
  const c: Wire[] = [];
  c[0] = [4599917708552];
  c[1] = [[4599909976661]];
  // Field 11: research (Factory row 31161), 18,500 troops (row 183), a forge item, one nothing names.
  c[11] = {
    146: [146, 31161, 1, 1798391989, 1823405333, 98113],
    147: [147, 183, 18500, 1798392068, 1799013066, 98119],
    2: [2, 13143, 1, 1798212727, 1799095345, 94486],
    9: [9, 777777, 1, 1798212727, 1799095345, 94490],
  };
  // Field 12: an idle building (0, 0) and one being upgraded from level 30.
  c[12] = {
    1: [1, 11, 19, 0, 0, 20, 18, 0],
    64: [64, 2, 30, 1798391981, 1799164106, 35, 38, 98111],
  };
  // Field 16: VIP 16's own effect, the kingdom's +25 % training, a boost with no speed, one that ran out.
  c[16] = [
    [4015, 0, 1794405436, 1823777836],
    [50101, 0, 1798300000, 1798438560],
    [7800, 0, 1798300000, 1798438560],
    [4024, 0, 1790000000, 1798000000],
  ];
  return c;
}

const READ = 1798392406; // 2026-12-27 17:26:46 UTC
const factory: GameFactory = { research: { 31161: [1607, 10] }, units: { 183: 83 }, forge: { 13143: 4247 } };
const speeds: GameSpeeds = {
  effects: { 4015: [20, 0, 20], 4024: [45, 0, 45], 50101: [0, 25, 0] },
  techs: { 1000: { 16: 4015, 25: 4024 } },
};

describe('city fields 11, 12 and 16', () => {
  const rec = parseCityRecord(frame([[[city()], []]]))!;

  it('reads the queue, the upgrades and the timed effects', () => {
    expect(rec.queue).toContainEqual({ factoryPosId: 183, count: 18500, startedAt: 1798392068, endsAt: 1799013066 });
    expect(rec.queue).toHaveLength(4);
    expect(rec.upgrades).toEqual([{ slot: 64, type: 2, level: 30, startedAt: 1798391981, endsAt: 1799164106 }]);
    // Buildings keep their shape: the timer is not part of a level.
    expect(rec.buildings).toEqual({ 1: { type: 11, level: 19 }, 64: { type: 2, level: 30 } });
    expect(rec.timedEffects?.map((e) => e.id)).toEqual([4015, 50101, 7800, 4024]);
  });

  it('names what the city is doing: the level researched, the unit trained, the level built', () => {
    const a = cityActivity(rec, { factory, speeds }, READ)!;
    expect(a.research).toEqual({ techId: 1607, level: 10, startedAt: 1798391989, endsAt: 1823405333 });
    // Row 183 trains unit 83, not unit 183.
    expect(a.training).toEqual([{ unitId: 83, count: 18500, startedAt: 1798392068, endsAt: 1799013066 }]);
    expect(a.forge).toEqual([{ equipmentId: 4247, startedAt: 1798212727, endsAt: 1799095345 }]);
    expect(a.buildings).toEqual([{ type: 2, level: 31, startedAt: 1798391981, endsAt: 1799164106 }]);
    expect(a.unknown).toBe(1);
  });

  it('keeps the speed boosts still running, never VIP (it is added by level)', () => {
    const a = cityActivity(rec, { factory, speeds }, READ)!;
    expect(a.boosts).toEqual([{ effectId: 50101, endsAt: 1798438560, speeds: [0, 25, 0] }]);
  });

  it('is null without the factory table (an older names.json)', () => {
    expect(cityActivity(rec, { speeds }, READ)).toBeNull();
  });

  it('says which VIP level runs: the running level effect, not the one that ended', () => {
    expect(cityActivity(rec, { factory, speeds }, READ)!.vip).toBe(16);
  });

  it('names every running boost as "Every bonus" names lasting ones; VIP, ended and unnamed ones left out', () => {
    // 50101 the kingdom's +25 % training, 7800 a boost item's +100 % experience; 4015 is VIP's, 4024 ran out.
    const table = {
      labels: { 'k.train': 'Troop training speed', 'k.xp': 'Experience points bonus', 'k.vip': 'Research speed' },
      kinds: { 'k.train': 2, 'k.xp': 19, 'k.vip': 17 },
      keys: ['k.train', 'k.xp', 'k.vip'],
      effects: { 50101: [[0, 25, 0]], 7800: [[1, 100, 0]], 4015: [[2, 20, 0]], 4024: [[2, 45, 0]] } as Record<string, Array<[number, number, number]>>,
      techs: {},
    };
    const a = cityActivity(rec, { factory, speeds, cityStats: table }, READ)!;
    expect(a.bonusBoosts).toEqual([
      { effectId: 50101, endsAt: 1798438560, stats: { '2:Troop training speed': [25, 0] } },
      { effectId: 7800, endsAt: 1798438560, stats: { '19:Experience points bonus': [100, 0] } },
    ]);
    // Without the table nothing is named: no list at all.
    expect(cityActivity(rec, { factory, speeds }, READ)!.bonusBoosts).toBeUndefined();
  });
});

describe('activeVipLevel', () => {
  const fx = (id: number, endsAt: number) => ({ id, startedAt: 0, endsAt });

  it("counts VIP at its running effect's level", () => {
    expect(activeVipLevel([fx(4015, READ + 60), fx(50101, READ + 60)], speeds, READ, 16)).toBe(16);
  });

  it('counts no VIP once the status ran out, whatever level the record keeps', () => {
    // 55 of 192 members on Dec 27 2026: a level on record, no VIP effect.
    expect(activeVipLevel([fx(50101, READ + 60)], speeds, READ, 16)).toBeNull();
    expect(activeVipLevel([fx(4015, READ - 1)], speeds, READ, 16)).toBeNull();
    expect(activeVipLevel([], speeds, READ, 25)).toBeNull();
  });

  it("keeps the record's level when nothing can be told (no field 16, no speeds table)", () => {
    expect(activeVipLevel(null, speeds, READ, 16)).toBe(16);
    expect(activeVipLevel([fx(50101, READ + 60)], undefined, READ, 16)).toBe(16);
  });
});

describe('city fields 11, 12 and 16 (no field 16)', () => {
  it('leaves VIP unknown in the activity', () => {
    const c = city();
    delete c[16];
    const rec = parseCityRecord(frame([[[c], []]]))!;
    expect(rec.timedEffects).toBeNull();
    const a = cityActivity(rec, { factory, speeds }, READ)!;
    expect(a.vip).toBeUndefined();
    expect(a.boosts).toEqual([]);
  });

  it('counts the level in progress as paid', () => {
    const research = { techId: 1607, level: 10, startedAt: 0, endsAt: 1 };
    expect(paidLevels({ 1607: 9, 1: 3 }, research)).toEqual({ 1607: 10, 1: 3 });
    expect(paidLevels({ 1607: 10 }, research)).toEqual({ 1607: 10 });
    expect(paidLevels({ 1: 3 }, null)).toEqual({ 1: 3 });
  });
});

describe('buildFactory', () => {
  it('maps research levels, trained units and forge items to their Factory rows', () => {
    const techRows: Array<[string, Wire[]]> = [['1607', [1607, 0, 0, 0, 0, { 9: [9, 5554, 31160], 10: [10, 5555, 31161] }]]];
    const t12: Record<string, Wire> = {
      183: [183, 0, [{ 2: 100 }, {}, 1], [{}, {}, 2], [{}, { 83: 1 }, [], []]],
      184: [184, 0, [{ 2: 100 }, {}, 1], [{}, {}, 2], [{}, { 999: 1 }, [], []]], // no unit the site names
      13143: [13143, 2, [{}, {}, 2], [{}, {}, 2], [{}, {}, [], [[4247, 51, 51, 0]]]],
      31161: [31161, 1, [{ 9: 56400000000 }, {}, 1], [{}, {}, 2], [{}, {}, [], []]],
    };
    const out = buildFactory(t12, techRows, { 83: 'Heavy halberdier VII' }, { 4247: { name: 'Magnificent Cloak of Harmony', icon: '', grade: 8, lines: [] } });
    expect(out).toEqual({ research: { 31160: [1607, 9], 31161: [1607, 10] }, units: { 183: 83 }, forge: { 13143: 4247 } });
  });
});

describe('buildBuildingIcons', () => {
  // T14 level rows carry the picture at f10 (a string-pool ref): one look per few levels.
  const pool = ['academy_1_72', 'academy_2_72', '{"props":[]}'];
  const str = (ref: Wire) => (typeof ref === 'number' ? pool[ref] : undefined);
  const lv = (level: number, icon: number): Wire[] => [level, 0, 0, 0, 0, [], [], [], [], 0, icon, 2];

  it('keeps the level each picture starts at, and finds the one for any level', () => {
    const rows: Array<[string, Wire[]]> = [['1', [1, 0, 0, 0, 0, 0, { 1: lv(1, 0), 2: lv(2, 0), 5: lv(5, 1), 6: lv(6, 1), 3: lv(3, 0) }]]];
    const icons = buildBuildingIcons(rows, str);
    expect(icons).toEqual({ 1: [{ from: 1, icon: 'academy_1_72' }, { from: 5, icon: 'academy_2_72' }] });
    expect(buildingIconAt(icons['1'], 4)).toBe('academy_1_72');
    expect(buildingIconAt(icons['1'], 45)).toBe('academy_2_72');
    expect(buildingIconAt(undefined, 4)).toBeNull();
  });

  it('skips a level row whose f10 is not a sprite name', () => {
    const rows: Array<[string, Wire[]]> = [['9', [9, 0, 0, 0, 0, 0, { 1: lv(1, 2) }]]];
    expect(buildBuildingIcons(rows, str)).toEqual({});
  });
});

/**
 * The clan's buildings (v148, My Clan → Buildings): clan-object 601 records
 * parsed by the game's own field names (AtomClientDyn / AtomInfoDyn), the
 * Capital's ClanMines, the production modes (T32) and the Clan Altar's
 * essence worked out from its bonus schedule — from hand-written records
 * shaped like the live ones (CWB and SK7, Nov 29 2026) — and the repository:
 * the first read is the baseline, later reads log level-ups, fire, shields and
 * buildings that are gone.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Wire } from '../../src/game-protocol/codec.js';
import {
  CLAN_OBJECT_TYPES,
  altarView,
  buildClanBuildings,
  iconForLevel,
  inConflagration,
  isShielded,
  mineView,
  parseClanMines,
  parseClanObject,
  type GameClanBuildings,
} from '../../src/game-protocol/clan-buildings.js';
import {
  getClanObjectEvents,
  getClanObjects,
  hasClanObjects,
  saveClanObjects,
  type ClanObjectInput,
} from '../../src/data/repositories/game-clan-buildings-repo.js';
import { makeTestDb } from '../helpers/test-db.js';

/** A 36-field clan object record wrapped like one object of a 601 reply. */
function objectBody(info: Wire[], fields: Record<number, Wire>): Wire[] {
  const r: Wire[] = new Array(36).fill(null);
  r[0] = [info[0] as number];
  r[1] = info.slice(1);
  for (const [i, v] of Object.entries(fields)) r[Number(i)] = v;
  return [[[r], []]];
}

/** AtomInfoDyn: [objectId, then the 24 header fields]. */
function info(id: number, type: number, coord: [number, number, number], extra: { fire?: number; flags?: number; shield?: [number, number] } = {}): Wire[] {
  return [id,
    [0], [1297080123906], type, 1777151567, 0, 0, 1213389, 1276, coord[0], coord[0], [0], 1, 2, coord, coord, 0, 0,
    extra.shield?.[0] ?? 0, extra.shield?.[1] ?? 0, extra.fire ?? 0, extra.flags ?? 0, 1777151567, 0, 1786140415];
}

const FORT = objectBody(info(1297124056660, 10002, [260, 813, 121], { fire: 1785985782, flags: 2 }), {
  4: [[1116918417396]],
  5: { 9: [9, 91942] },
  12: { 1: [1, 10002, 25, 0, 0, 1, 1, 0] },
  14: [[9002, 8, 4], [9005, 8, 5]],
  30: [[10100, 3200, 0], [10105, 2000, 0], [10110, 5600, 0]],
  31: 10002,
  32: false,
});

const CAPITAL = objectBody(info(1297120550815, 10001, [260, 801, 171]), {
  5: { 20: [20, 197463001], 24: [24, 24208904] },
  12: { 1: [1, 10001, 25, 0, 0, 1, 1, 0] },
  16: [[74030, 0, 1796123773, 1796397802], [74031, 0, 1796048173, 1796123772], [74032, 0, 1795993797, 1796048172],
    [74033, 0, 1795968436, 1795993796], [313, 0, 1795920074, 1796015114]],
  20: { $pairs: [
    [[1297120823372], [[1297120823372], 10007, 425, 24500023578, 1795973945, 291400, 304550, 1900, null]],
    [[1297120827212], [[1297120827212], 10004, 119, 5564369284, 1795973945, 459628, 422130, 1900, null]],
  ] },
  30: [[10100, 1550, 0]],
  32: false,
});

/** The static tables as names.json carries them (T32 rows 119 and 425, T127, T128 altar 7). */
const CB: GameClanBuildings = {
  types: {
    10000: { name: 'Clan Altar', icons: [{ from: 1, icon: 'clan_altar_1_72' }, { from: 4, icon: 'clan_altar_4_72' }] },
    10002: { name: 'Clan Fort', icons: [{ from: 1, icon: 'clan_fort_1_72' }, { from: 5, icon: 'clan_fort_2_72' }, { from: 25, icon: 'clan_fort_6_72' }] },
  },
  mines: {
    119: { produces: 21, consumes: 3, modes: [[0, 2166667, 69444444], [3000000, 4444444, 69444444], [50000000, 21666667, 69444444]] },
    425: { produces: 24, consumes: 6, modes: [[0, 41667, 138888889], [6000000, 83333, 138888889], [100000000, 1388889, 138888889]] },
  },
  altarByLevel: { 10000: { 1: 1, 7: 7 } },
  altars: {
    7: { consumes: 74285, tiers: [[0, 186111, 74030], [51000, 472222, 74031], [86700, 1594444, 74032], [173400, 4000000, 74033], [346800, 6875000, 74034]] },
  },
  units: { 10100: { name: 'Ballista III', icon: 'clan_unit_ballista_72_3' } },
};

describe('clan objects (601)', () => {
  it('reads a Fort by the game\'s own fields', () => {
    const o = parseClanObject(FORT)!;
    expect(o).toMatchObject({
      objectId: 1297124056660,
      type: CLAN_OBJECT_TYPES.fort,
      level: 25,
      realm: 260, x: 813, y: 121,
      flags: 2,
      onFire: false,
      conflagrationUntil: 1785985782,
      shieldActive: false,
      guests: 1,
      items: { 9: 91942 },
      garrison: [{ unitId: 10100, count: 3200 }, { unitId: 10105, count: 2000 }, { unitId: 10110, count: 5600 }],
    });
    // The August Conflagration is long over; it stays in the record.
    expect(inConflagration(o, 1795972304)).toBe(false);
    expect(inConflagration(o, 1785985000)).toBe(true);
  });

  it('reads fire (Flags 1) and a shield window', () => {
    const o = parseClanObject(objectBody(info(5, 10001, [260, 1, 1], { flags: 3, shield: [1795970000, 1796042000] }), { 12: { 1: [1, 10001, 20] } }))!;
    expect(o.onFire).toBe(true);
    expect(o.guests).toBe(0);
    expect(isShielded(o, 1795972304)).toBe(true);
    expect(isShielded(o, 1796050000)).toBe(false);
    expect(isShielded({ ...o, shieldActive: true }, 1796050000)).toBe(true);
  });

  it('is not an object without an id and type', () => {
    expect(parseClanObject([[[[null, []]], []]])).toBeNull();
  });

  it('reads every production building\'s warehouse from the Capital (field 20)', () => {
    expect(parseClanMines(CAPITAL)).toEqual([
      { objectId: 1297120823372, type: 10007, mineId: 425, itemsLeft: 24500023578, recountAt: 1795973945, terreff: 1900, productionStop: null },
      { objectId: 1297120827212, type: 10004, mineId: 119, itemsLeft: 5564369284, recountAt: 1795973945, terreff: 1900, productionStop: null },
    ]);
    expect(parseClanMines(FORT)).toEqual([]);
  });

  it('keeps numbers the archive stored as strings', () => {
    const body = objectBody(info(7, 10004, [260, 2, 2]), { 12: { 1: [1, 10004, '19'] } });
    expect(parseClanObject(body)?.level).toBe(19);
  });
});

describe('what the static tables say', () => {
  it('picks the production mode by the warehouse and gives the game\'s per-hour figures', () => {
    const top = mineView(CB.mines[425], 24500023578);
    expect(top).toMatchObject({ produces: 24, consumes: 6, mode: 3, modes: 3, producePerHour: 5000, consumePerHour: 500000 });
    // 12M Food a day: 24.5 billion lasts 2,041 days.
    expect(Math.round(top.daysLeft!)).toBe(2042);
    expect(mineView(CB.mines[119], 2999999).mode).toBe(1);
    expect(mineView(CB.mines[119], 3000000)).toMatchObject({ mode: 2, producePerHour: 16000, consumePerHour: 250000 });
    expect(mineView(CB.mines[119], 0).table[2]).toEqual({ from: 50000000, producePerHour: 78000, consumePerHour: 250000 });
  });

  it('works out the Altar\'s essence and its dry time from the bonus schedule', () => {
    const v = altarView(CB, 7, parseClanObject(CAPITAL)!.buffs, 1795972304)!;
    expect(v.altarId).toBe(7);
    expect(v.consumes).toBe(74285);
    expect(v.tier).toBe(4);
    expect(v.effectId).toBe(74033);
    expect(v.dryAt).toBe(1796397802);
    // 4.0/s for 21,492 s still in tier 4, then the bands below it: 86,700 + 35,700 + 51,000.
    expect(v.itemsLeft).toBeGreaterThan(259300);
    expect(v.itemsLeft).toBeLessThan(259400);
    expect(altarView(CB, 3, [], 0)).toBeNull();
    expect(altarView(CB, 7, [], 1795972304)).toMatchObject({ itemsLeft: null, tier: 0, dryAt: null });
  });

  it('picks the icon for a level band', () => {
    const icons = CB.types[10002].icons;
    expect(iconForLevel(icons, 1)).toBe('clan_fort_1_72');
    expect(iconForLevel(icons, 24)).toBe('clan_fort_2_72');
    expect(iconForLevel(icons, 25)).toBe('clan_fort_6_72');
    expect(iconForLevel(icons, null)).toBe('clan_fort_1_72');
  });

  it('builds the tables from T7, T9, T32, T127 and T128', () => {
    const strings: Record<number, string> = {
      1: '{"icon":{"1":"clan_fort_1_72","5":"clan_fort_2_72"}}',
      2: 'clan_unit_ballista_72_3',
    };
    const vectors: Record<number, string[]> = { 10: ['atom.name.clanfort'], 11: ['unit.name.new_clanwalls_ballista'], 12: ['unit.name.knight'] };
    const english: Record<string, string> = { 'atom.name.clanfort': 'Clan Fort', 'unit.name.new_clanwalls_ballista': 'Ballista III', 'unit.name.knight': 'Knight' };
    const tables = new Map<number, Record<string, Wire>>([
      [7, { 10002: [10002, 0, 0, 10, 0, 1] }],
      [9, { 10100: [10100, 11, 0, 0, 2], 1: [1, 12, 0, 0, 2] }],
      [32, { 425: [425, 24, 6, { 100000000: [100000000, 1388889, 138888889, 3], 0: [0, 41667, 138888889, 1] }] }],
      [127, { 10000: [10000, { 1: 1, 7: 7 }] }],
      [128, { 7: [7, 74285, 19, { 0: [0, 186111, 74030, 31], 51000: [51000, 472222, 74031, 32] }] }],
    ]);
    const str = (ref: Wire): string | undefined => (typeof ref === 'number' ? strings[ref] : undefined);
    const vecKey = (ref: Wire): string | undefined => (typeof ref === 'number' ? vectors[ref]?.[0] : undefined);
    const name = (ref: Wire): string | undefined => { const k = vecKey(ref); return k ? english[k] : undefined; };
    const cb = buildClanBuildings(tables, str, name, vecKey);
    expect(cb.types).toEqual({ 10002: { name: 'Clan Fort', icons: [{ from: 1, icon: 'clan_fort_1_72' }, { from: 5, icon: 'clan_fort_2_72' }] } });
    expect(cb.mines[425]).toEqual({ produces: 24, consumes: 6, modes: [[0, 41667, 138888889], [100000000, 1388889, 138888889]] });
    expect(cb.altarByLevel).toEqual({ 10000: { 1: 1, 7: 7 } });
    expect(cb.altars[7]).toEqual({ consumes: 74285, tiers: [[0, 186111, 74030], [51000, 472222, 74031]] });
    // Only the clan walls' units, not every troop.
    expect(cb.units).toEqual({ 10100: { name: 'Ballista III', icon: 'clan_unit_ballista_72_3' } });
  });
});

describe('clan buildings repository', () => {
  let cleanup: () => void;
  beforeEach(() => { ({ cleanup } = makeTestDb()); });
  afterEach(() => cleanup());

  const fort = (over: Partial<ClanObjectInput> = {}): ClanObjectInput => ({
    ...parseClanObject(FORT)!, mineId: null, stock: null, stockAt: null, dryAt: null, ...over,
  });
  const temple = (stock: number, over: Partial<ClanObjectInput> = {}): ClanObjectInput => ({
    ...fort(), objectId: 1297120823372, type: 10007, level: 24, guests: 0, garrison: [], items: {}, flags: 0,
    conflagrationUntil: null, mineId: 424, stock, stockAt: 1795973945, ...over,
  });

  it('takes the first read as the baseline, then logs what moves', () => {
    expect(hasClanObjects(1)).toBe(false);
    expect(saveClanObjects(1, '2026-11-28', [fort(), temple(24512493162)], { now: '2026-11-28T17:00:00.000Z', listed: [1297124056660, 1297120823372] }).events).toBe(0);
    expect(hasClanObjects(1)).toBe(true);

    // A day later: the Temple is level 25, the Fort on fire, a new Fort stands.
    const fresh = fort({ objectId: 1116875204268, level: 1, conflagrationUntil: null });
    const r = saveClanObjects(1, '2026-11-29', [fort({ onFire: true, flags: 1 }), temple(24500023578, { level: 25, mineId: 425 }), fresh],
      { now: '2026-11-29T17:00:00.000Z', listed: [1297124056660, 1297120823372, 1116875204268] });
    expect(r.events).toBe(3);
    const events = getClanObjectEvents(1, '2026-11-01T00:00:00.000Z');
    expect(events.map((e) => [e.objectId, e.event, e.level])).toEqual(expect.arrayContaining([
      [1297124056660, 'fire', 25],
      [1297120823372, 'level', 25],
      [1116875204268, 'built', 1],
    ]));

    // Warehouse today beside the day before, newest level kept.
    const rows = getClanObjects(1);
    const t = rows.find((o) => o.objectId === 1297120823372)!;
    expect(t).toMatchObject({ level: 25, mineId: 425, stock: 24500023578, previousStock: 24512493162, previousDate: '2026-11-28' });
    expect(rows.find((o) => o.objectId === 1297124056660)).toMatchObject({ onFire: true, guests: 1, items: { 9: 91942 } });

    // The fire goes out; the new Fort is gone from the clan's list.
    const r2 = saveClanObjects(1, '2026-11-29', [fort(), temple(24400000000, { level: 25, mineId: 425 })],
      { now: '2026-11-29T18:00:00.000Z', listed: [1297124056660, 1297120823372] });
    expect(r2.events).toBe(2);
    expect(getClanObjects(1).map((o) => o.objectId).sort()).toEqual([1297120823372, 1297124056660]);
    const latest = getClanObjectEvents(1, '2026-11-29T17:30:00.000Z').map((e) => [e.objectId, e.event]);
    expect(latest).toEqual(expect.arrayContaining([[1297124056660, 'fire_out'], [1116875204268, 'gone']]));
    // The same game day keeps one warehouse row: the last read.
    expect(getClanObjects(1).find((o) => o.objectId === 1297120823372)).toMatchObject({ stock: 24400000000, previousStock: 24512493162 });
  });

  it('never calls anything gone from a partial read', () => {
    saveClanObjects(1, '2026-11-28', [fort(), temple(1)], { now: '2026-11-28T17:00:00.000Z' });
    saveClanObjects(1, '2026-11-29', [fort()], { now: '2026-11-29T17:00:00.000Z' });
    expect(getClanObjects(1)).toHaveLength(2);
    expect(getClanObjectEvents(1, '2026-11-01T00:00:00.000Z')).toEqual([]);
  });

  it('logs a shield going up with its end', () => {
    saveClanObjects(1, '2026-11-28', [fort()], { now: '2026-11-29T00:00:00.000Z' });
    const at = Math.floor(Date.parse('2026-11-29T01:00:00.000Z') / 1000);
    saveClanObjects(1, '2026-11-29', [fort({ shieldStart: at - 60, shieldEnd: at + 72000 })], { now: '2026-11-29T01:00:00.000Z' });
    expect(getClanObjectEvents(1, '2026-11-01T00:00:00.000Z')).toMatchObject([{ event: 'shield', untilAt: at + 72000 }]);
  });
});

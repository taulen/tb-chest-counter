// Saved armies for Tools → Monsters (v145): the shape check refuses rather than
// clamps, and keeps a missing bonus (null: "not hit yet") apart from 0.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  deleteMonsterPreset,
  listMonsterPresets,
  parseMonsterPreset,
  saveMonsterPreset,
  type MonsterPresetData,
} from '../../../src/data/repositories/monster-preset-repo.js';
import * as userRepo from '../../../src/data/repositories/user-repo.js';
import { makeTestDb, seedTwoClans } from '../../helpers/test-db.js';

const ROW = { unitId: '206', count: 1200, strengthPct: 412.345, healthPct: null, cap: null };
const DATA = {
  target: { name: 'Epic Fenrir squad', level: 25, variant: 2 },
  rows: [ROW, { unitId: '7540', count: 0, strengthPct: -12.5, healthPct: 380, cap: 5000 }],
  eventPct: 15.555,
};

const errorsOf = (body: unknown): string[] => {
  const r = parseMonsterPreset(body);
  return r.ok ? [] : r.errors;
};

describe('parseMonsterPreset', () => {
  it('accepts a full army, rounding the percents to 0.01 and keeping null bonuses null', () => {
    const r = parseMonsterPreset({ name: '  Fenrir   25 ', data: DATA });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.name).toBe('Fenrir 25');
    expect(r.value.data).toEqual({
      target: { name: 'Epic Fenrir squad', level: 25, variant: 2 },
      rows: [
        { unitId: '206', count: 1200, strengthPct: 412.35, healthPct: null, cap: null },
        { unitId: '7540', count: 0, strengthPct: -12.5, healthPct: 380, cap: 5000 },
      ],
      eventPct: 15.56,
    });
  });

  it('reads a left-out bonus, cap or event bonus as null (JSON drops undefined), never as 0', () => {
    const r = parseMonsterPreset({
      name: 'X',
      data: { target: DATA.target, rows: [{ unitId: '206', count: 5 }] },
    });
    expect(r.ok && r.value.data).toEqual({
      target: DATA.target,
      rows: [{ unitId: '206', count: 5, strengthPct: null, healthPct: null, cap: null }],
      eventPct: null,
    });
  });

  it('keeps a real 0 as 0', () => {
    const r = parseMonsterPreset({ name: 'X', data: { ...DATA, rows: [{ ...ROW, strengthPct: 0, healthPct: 0, cap: 0 }], eventPct: 0 } });
    expect(r.ok && r.value.data.rows[0]).toMatchObject({ strengthPct: 0, healthPct: 0, cap: 0 });
    expect(r.ok && r.value.data.eventPct).toBe(0);
  });

  it('trims the target name but keeps it otherwise as the game writes it', () => {
    const r = parseMonsterPreset({ name: 'X', data: { ...DATA, target: { ...DATA.target, name: '  Epic Ancient squad ' } } });
    expect(r.ok && r.value.data.target.name).toBe('Epic Ancient squad');
  });

  it('refuses bad names, targets, unit ids and numbers', () => {
    const bad: Array<[unknown, RegExp]> = [
      [{ name: '', data: DATA }, /^name/],
      [{ name: 'x'.repeat(41), data: DATA }, /^name/],
      [{ name: 'Ma​in', data: DATA }, /^name/],
      [{ name: 'X', data: { ...DATA, target: null } }, /data\.target must be an object/],
      [{ name: 'X', data: { ...DATA, target: 'Epic Fenrir squad' } }, /data\.target must be an object/],
      [{ name: 'X', data: { ...DATA, target: { ...DATA.target, name: '' } } }, /data\.target\.name/],
      [{ name: 'X', data: { ...DATA, target: { ...DATA.target, name: '   ' } } }, /data\.target\.name/],
      [{ name: 'X', data: { ...DATA, target: { ...DATA.target, name: 'x'.repeat(101) } } }, /data\.target\.name/],
      [{ name: 'X', data: { ...DATA, target: { ...DATA.target, name: 'Epic‮Fenrir' } } }, /data\.target\.name/],
      [{ name: 'X', data: { ...DATA, target: { ...DATA.target, name: 42 } } }, /data\.target\.name/],
      [{ name: 'X', data: { ...DATA, target: { ...DATA.target, level: 1000 } } }, /data\.target\.level/],
      [{ name: 'X', data: { ...DATA, target: { ...DATA.target, level: 2.5 } } }, /data\.target\.level/],
      [{ name: 'X', data: { ...DATA, target: { ...DATA.target, level: '25' } } }, /data\.target\.level/],
      [{ name: 'X', data: { ...DATA, target: { ...DATA.target, variant: 51 } } }, /data\.target\.variant/],
      [{ name: 'X', data: { ...DATA, target: { ...DATA.target, variant: -1 } } }, /data\.target\.variant/],
      [{ name: 'X', data: { ...DATA, rows: 'all' } }, /data\.rows must be a list/],
      [{ name: 'X', data: { ...DATA, rows: Array.from({ length: 201 }, () => ROW) } }, /at most 200/],
      [{ name: 'X', data: { ...DATA, rows: [{ ...ROW, unitId: 206 }] } }, /unitId/],
      [{ name: 'X', data: { ...DATA, rows: [{ ...ROW, unitId: 'corax-1' }] } }, /unitId/],
      [{ name: 'X', data: { ...DATA, rows: [{ ...ROW, unitId: '12345678' }] } }, /unitId/],
      [{ name: 'X', data: { ...DATA, rows: [{ ...ROW, unitId: '' }] } }, /unitId/],
      [{ name: 'X', data: { ...DATA, rows: [{ ...ROW, count: -1 }] } }, /count/],
      [{ name: 'X', data: { ...DATA, rows: [{ ...ROW, count: 1.5 }] } }, /count/],
      [{ name: 'X', data: { ...DATA, rows: [{ ...ROW, count: 100_000_001 }] } }, /count/],
      [{ name: 'X', data: { ...DATA, rows: [{ ...ROW, count: '5' }] } }, /count/],
      [{ name: 'X', data: { ...DATA, rows: [{ ...ROW, count: null }] } }, /count/],
      [{ name: 'X', data: { ...DATA, rows: [{ ...ROW, strengthPct: -101 }] } }, /strengthPct/],
      [{ name: 'X', data: { ...DATA, rows: [{ ...ROW, strengthPct: 'lots' }] } }, /strengthPct/],
      [{ name: 'X', data: { ...DATA, rows: [{ ...ROW, healthPct: '' }] } }, /healthPct/],
      [{ name: 'X', data: { ...DATA, rows: [{ ...ROW, healthPct: false }] } }, /healthPct/],
      [{ name: 'X', data: { ...DATA, rows: [{ ...ROW, healthPct: 1_000_001 }] } }, /healthPct/],
      [{ name: 'X', data: { ...DATA, rows: [{ ...ROW, cap: 2.5 }] } }, /cap/],
      [{ name: 'X', data: { ...DATA, rows: [{ ...ROW, cap: -1 }] } }, /cap/],
      [{ name: 'X', data: { ...DATA, eventPct: -1 } }, /eventPct/],
      [{ name: 'X', data: { ...DATA, eventPct: 1_000_001 } }, /eventPct/],
      [{ name: 'X', data: { ...DATA, eventPct: '15' } }, /eventPct/],
      [{ name: 'X', data: 'fenrir' }, /data\.target/],
      [[], /^name/],
      [null, /^name/],
    ];
    for (const [body, re] of bad) {
      const errors = errorsOf(body);
      expect(errors.some((e) => re.test(e)), `${JSON.stringify(body)?.slice(0, 100)} → ${errors.join('; ')}`).toBe(true);
    }
  });
});

describe('monster preset storage', () => {
  let cleanup: () => void;
  let u1: number;
  let u2: number;

  beforeEach(() => {
    cleanup = makeTestDb().cleanup;
    seedTwoClans();
    const su = userRepo.createUser('su', 'Test1234!aA', 'superadmin');
    u1 = userRepo.createUser('u1', 'Test1234!aA', 'user', su.id, 1).id;
    u2 = userRepo.createUser('u2', 'Test1234!aA', 'user', su.id, 1).id;
  });

  afterEach(() => cleanup());

  const parsed = (name: string, data: unknown = DATA): { name: string; data: MonsterPresetData } => {
    const r = parseMonsterPreset({ name, data });
    if (!r.ok) throw new Error(r.errors.join('; '));
    return r.value;
  };

  it('round-trips nulls as nulls, overwrites by name and keeps each account to itself', () => {
    const a = parsed('Fenrir');
    const saved = saveMonsterPreset(u1, a.name, a.data)!;
    expect(saved.data.rows[0].healthPct).toBeNull();
    expect(saved.data.rows[0].cap).toBeNull();
    expect(listMonsterPresets(u1)).toHaveLength(1);
    expect(listMonsterPresets(u1)[0].data).toEqual(a.data);
    expect(listMonsterPresets(u2)).toEqual([]);

    const b = parsed('Fenrir', { ...DATA, eventPct: null });
    const again = saveMonsterPreset(u1, b.name, b.data)!;
    expect(again.id).toBe(saved.id);
    expect(listMonsterPresets(u1)).toHaveLength(1);
    expect(listMonsterPresets(u1)[0].data.eventPct).toBeNull();

    expect(deleteMonsterPreset(u2, saved.id)).toBe(false);
    expect(deleteMonsterPreset(u1, saved.id)).toBe(true);
    expect(listMonsterPresets(u1)).toEqual([]);
  });

  it('refuses a 51st army but still overwrites one', () => {
    const a = parsed('x');
    for (let i = 0; i < 50; i++) expect(saveMonsterPreset(u1, `M${i}`, a.data)).not.toBeNull();
    expect(saveMonsterPreset(u1, 'One more', a.data)).toBeNull();
    expect(saveMonsterPreset(u1, 'M7', a.data)).not.toBeNull();
    // Another account still has room.
    expect(saveMonsterPreset(u2, 'Mine', a.data)).not.toBeNull();
  });

  it('goes with the account', () => {
    const a = parsed('Fenrir');
    saveMonsterPreset(u1, a.name, a.data);
    userRepo.deleteUser(u1);
    expect(listMonsterPresets(u1)).toEqual([]);
  });
});

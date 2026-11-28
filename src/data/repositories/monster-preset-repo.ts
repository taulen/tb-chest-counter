/**
 * Saved armies for Tools → Monsters, one set per account (migration v145).
 *
 * The battle runs in the browser (web/public/lib/battle-sim.js); the server
 * only keeps what a player saved under a name — the target, the army with its
 * bonuses and caps, and the event bonus — so it opens the same on any device.
 * As with the citadel and stack presets (citadel-preset-repo.ts, whose name
 * checks and limits this shares), the server checks the SHAPE strictly and the
 * page ignores unit ids and targets it doesn't know.
 *
 * Unlike those two, a row's bonuses may be NULL: on this page a missing health
 * bonus means "not hit yet", which is not the same as 0, so a null is kept as
 * null — never run through pct(), which would turn it into 0.
 */
import { getDb } from '../database.js';
import {
  MAX_PRESETS_PER_USER,
  MAX_PRESET_ROWS,
  UNSAFE_NAME_RE,
  parsePresetName,
  pct,
} from './citadel-preset-repo.js';

/** A target's name as the game writes it, e.g. "Epic Fenrir squad". */
export const TARGET_NAME_MAX = 100;
/** battle-data.json's unit ids: the game's own numbers, e.g. "206". */
const UNIT_ID_RE = /^\d{1,7}$/;
const MAX_COUNT = 100_000_000;

export interface MonsterPresetTarget {
  name: string;
  level: number;
  variant: number;
}
export interface MonsterPresetRow {
  unitId: string;
  count: number;
  /** Null = not entered (kept apart from 0). */
  strengthPct: number | null;
  /** Null = not hit yet (kept apart from 0). */
  healthPct: number | null;
  /** Null = no cap. */
  cap: number | null;
}
export interface MonsterPresetData {
  target: MonsterPresetTarget;
  rows: MonsterPresetRow[];
  /** The event's bonus percent; null = none entered. */
  eventPct: number | null;
}
export interface MonsterPreset {
  id: number;
  name: string;
  updatedAt: string;
  data: MonsterPresetData;
}

type Parsed<T> = { ok: true; value: T } | { ok: false; errors: string[] };

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function int(value: unknown, field: string, min: number, max: number, errors: string[]): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    errors.push(`${field} must be a whole number ${min}-${max}`);
    return min;
  }
  return value;
}

/** Null (or left out: JSON drops undefined) stays null; anything else must be a whole number. */
function nullableInt(value: unknown, field: string, min: number, max: number, errors: string[]): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    errors.push(`${field} must be a whole number ${min}-${max}, or null`);
    return null;
  }
  return value;
}

/**
 * A bonus percent through pct(), or null. A number only: pct() alone would
 * read '' or false as 0.
 */
function nullablePct(value: unknown, field: string, errors: string[]): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number') {
    errors.push(`${field} must be a number between -100 and 1000000, or null`);
    return null;
  }
  return pct(value, field, errors);
}

/** Validate a save request: { name, data: { target, rows[], eventPct } }. Refuses, never clamps. */
export function parseMonsterPreset(body: unknown): Parsed<{ name: string; data: MonsterPresetData }> {
  const errors: string[] = [];
  const b = isObject(body) ? body : {};
  const name = parsePresetName(b.name, errors);
  const d = isObject(b.data) ? b.data : {};

  const t = isObject(d.target) ? d.target : null;
  if (!t) errors.push('data.target must be an object');
  const tv = t ?? {};
  const targetName = typeof tv.name === 'string' ? tv.name.trim() : '';
  if (t) {
    if (!targetName || targetName.length > TARGET_NAME_MAX) errors.push(`data.target.name must be 1-${TARGET_NAME_MAX} characters`);
    else if (UNSAFE_NAME_RE.test(targetName)) errors.push('data.target.name holds control or invisible characters');
  }
  const target: MonsterPresetTarget = {
    name: targetName,
    level: t ? int(tv.level, 'data.target.level', 0, 999, errors) : 0,
    variant: t ? int(tv.variant, 'data.target.variant', 0, 50, errors) : 0,
  };

  const rawRows = Array.isArray(d.rows) ? d.rows : null;
  if (!rawRows) errors.push('data.rows must be a list');
  else if (rawRows.length > MAX_PRESET_ROWS) errors.push(`data.rows holds at most ${MAX_PRESET_ROWS} units`);
  const rows: MonsterPresetRow[] = [];
  for (const [i, raw] of (rawRows ?? []).slice(0, MAX_PRESET_ROWS).entries()) {
    const r = isObject(raw) ? raw : {};
    const unitId = typeof r.unitId === 'string' ? r.unitId : '';
    if (!UNIT_ID_RE.test(unitId)) errors.push(`data.rows[${i}].unitId is not a unit id`);
    rows.push({
      unitId,
      count: int(r.count, `data.rows[${i}].count`, 0, MAX_COUNT, errors),
      strengthPct: nullablePct(r.strengthPct, `data.rows[${i}].strengthPct`, errors),
      healthPct: nullablePct(r.healthPct, `data.rows[${i}].healthPct`, errors),
      cap: nullableInt(r.cap, `data.rows[${i}].cap`, 0, MAX_COUNT, errors),
    });
  }

  let eventPct: number | null = null;
  if (d.eventPct !== null && d.eventPct !== undefined) {
    if (typeof d.eventPct !== 'number' || !Number.isFinite(d.eventPct) || d.eventPct < 0 || d.eventPct > 1_000_000) {
      errors.push('data.eventPct must be a number 0-1000000, or null');
    } else {
      eventPct = Math.round(d.eventPct * 100) / 100;
    }
  }

  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { name, data: { target, rows, eventPct } } };
}

type DbRow = { id: number; name: string; data: string; updated_at: string };

function toPreset(row: DbRow): MonsterPreset | null {
  try {
    return { id: row.id, name: row.name, updatedAt: row.updated_at, data: JSON.parse(row.data) as MonsterPresetData };
  } catch {
    return null;
  }
}

export function listMonsterPresets(userId: number): MonsterPreset[] {
  const rows = getDb().prepare(
    'SELECT id, name, data, updated_at FROM monster_presets WHERE user_id = ? ORDER BY name COLLATE NOCASE',
  ).all(userId) as DbRow[];
  return rows.map(toPreset).filter((p): p is MonsterPreset => p !== null);
}

/** Save under a name; the same name overwrites. Null when the account is full. */
export function saveMonsterPreset(userId: number, name: string, data: MonsterPresetData): MonsterPreset | null {
  const db = getDb();
  const now = new Date().toISOString();
  return db.transaction(() => {
    const existing = db.prepare('SELECT id FROM monster_presets WHERE user_id = ? AND name = ?').get(userId, name);
    if (!existing) {
      const { c } = db.prepare('SELECT COUNT(*) AS c FROM monster_presets WHERE user_id = ?').get(userId) as { c: number };
      if (c >= MAX_PRESETS_PER_USER) return null;
    }
    const row = db.prepare(
      `INSERT INTO monster_presets (user_id, name, data, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id, name) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at
       RETURNING id, name, data, updated_at`,
    ).get(userId, name, JSON.stringify(data), now) as DbRow;
    return toPreset(row);
  })();
}

/** Delete one of the account's own presets. False when it isn't theirs or doesn't exist. */
export function deleteMonsterPreset(userId: number, id: number): boolean {
  return getDb().prepare('DELETE FROM monster_presets WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
}

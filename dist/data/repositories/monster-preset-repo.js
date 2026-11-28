"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.TARGET_NAME_MAX = void 0;
exports.parseMonsterPreset = parseMonsterPreset;
exports.listMonsterPresets = listMonsterPresets;
exports.saveMonsterPreset = saveMonsterPreset;
exports.deleteMonsterPreset = deleteMonsterPreset;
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
const database_js_1 = require("../database.js");
const citadel_preset_repo_js_1 = require("./citadel-preset-repo.js");
/** A target's name as the game writes it, e.g. "Epic Fenrir squad". */
exports.TARGET_NAME_MAX = 100;
/** battle-data.json's unit ids: the game's own numbers, e.g. "206". */
const UNIT_ID_RE = /^\d{1,7}$/;
const MAX_COUNT = 100_000_000;
function isObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}
function int(value, field, min, max, errors) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
        errors.push(`${field} must be a whole number ${min}-${max}`);
        return min;
    }
    return value;
}
/** Null (or left out: JSON drops undefined) stays null; anything else must be a whole number. */
function nullableInt(value, field, min, max, errors) {
    if (value === null || value === undefined)
        return null;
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
function nullablePct(value, field, errors) {
    if (value === null || value === undefined)
        return null;
    if (typeof value !== 'number') {
        errors.push(`${field} must be a number between -100 and 1000000, or null`);
        return null;
    }
    return (0, citadel_preset_repo_js_1.pct)(value, field, errors);
}
/** Validate a save request: { name, data: { target, rows[], eventPct } }. Refuses, never clamps. */
function parseMonsterPreset(body) {
    const errors = [];
    const b = isObject(body) ? body : {};
    const name = (0, citadel_preset_repo_js_1.parsePresetName)(b.name, errors);
    const d = isObject(b.data) ? b.data : {};
    const t = isObject(d.target) ? d.target : null;
    if (!t)
        errors.push('data.target must be an object');
    const tv = t ?? {};
    const targetName = typeof tv.name === 'string' ? tv.name.trim() : '';
    if (t) {
        if (!targetName || targetName.length > exports.TARGET_NAME_MAX)
            errors.push(`data.target.name must be 1-${exports.TARGET_NAME_MAX} characters`);
        else if (citadel_preset_repo_js_1.UNSAFE_NAME_RE.test(targetName))
            errors.push('data.target.name holds control or invisible characters');
    }
    const target = {
        name: targetName,
        level: t ? int(tv.level, 'data.target.level', 0, 999, errors) : 0,
        variant: t ? int(tv.variant, 'data.target.variant', 0, 50, errors) : 0,
    };
    const rawRows = Array.isArray(d.rows) ? d.rows : null;
    if (!rawRows)
        errors.push('data.rows must be a list');
    else if (rawRows.length > citadel_preset_repo_js_1.MAX_PRESET_ROWS)
        errors.push(`data.rows holds at most ${citadel_preset_repo_js_1.MAX_PRESET_ROWS} units`);
    const rows = [];
    for (const [i, raw] of (rawRows ?? []).slice(0, citadel_preset_repo_js_1.MAX_PRESET_ROWS).entries()) {
        const r = isObject(raw) ? raw : {};
        const unitId = typeof r.unitId === 'string' ? r.unitId : '';
        if (!UNIT_ID_RE.test(unitId))
            errors.push(`data.rows[${i}].unitId is not a unit id`);
        rows.push({
            unitId,
            count: int(r.count, `data.rows[${i}].count`, 0, MAX_COUNT, errors),
            strengthPct: nullablePct(r.strengthPct, `data.rows[${i}].strengthPct`, errors),
            healthPct: nullablePct(r.healthPct, `data.rows[${i}].healthPct`, errors),
            cap: nullableInt(r.cap, `data.rows[${i}].cap`, 0, MAX_COUNT, errors),
        });
    }
    let eventPct = null;
    if (d.eventPct !== null && d.eventPct !== undefined) {
        if (typeof d.eventPct !== 'number' || !Number.isFinite(d.eventPct) || d.eventPct < 0 || d.eventPct > 1_000_000) {
            errors.push('data.eventPct must be a number 0-1000000, or null');
        }
        else {
            eventPct = Math.round(d.eventPct * 100) / 100;
        }
    }
    if (errors.length)
        return { ok: false, errors };
    return { ok: true, value: { name, data: { target, rows, eventPct } } };
}
function toPreset(row) {
    try {
        return { id: row.id, name: row.name, updatedAt: row.updated_at, data: JSON.parse(row.data) };
    }
    catch {
        return null;
    }
}
function listMonsterPresets(userId) {
    const rows = (0, database_js_1.getDb)().prepare('SELECT id, name, data, updated_at FROM monster_presets WHERE user_id = ? ORDER BY name COLLATE NOCASE').all(userId);
    return rows.map(toPreset).filter((p) => p !== null);
}
/** Save under a name; the same name overwrites. Null when the account is full. */
function saveMonsterPreset(userId, name, data) {
    const db = (0, database_js_1.getDb)();
    const now = new Date().toISOString();
    return db.transaction(() => {
        const existing = db.prepare('SELECT id FROM monster_presets WHERE user_id = ? AND name = ?').get(userId, name);
        if (!existing) {
            const { c } = db.prepare('SELECT COUNT(*) AS c FROM monster_presets WHERE user_id = ?').get(userId);
            if (c >= citadel_preset_repo_js_1.MAX_PRESETS_PER_USER)
                return null;
        }
        const row = db.prepare(`INSERT INTO monster_presets (user_id, name, data, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id, name) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at
       RETURNING id, name, data, updated_at`).get(userId, name, JSON.stringify(data), now);
        return toPreset(row);
    })();
}
/** Delete one of the account's own presets. False when it isn't theirs or doesn't exist. */
function deleteMonsterPreset(userId, id) {
    return (0, database_js_1.getDb)().prepare('DELETE FROM monster_presets WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
}
//# sourceMappingURL=monster-preset-repo.js.map
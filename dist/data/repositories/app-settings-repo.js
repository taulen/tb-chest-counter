"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.INVITE_SITE_NAME_KEY = exports.SCAN_INTERVAL_KEY = void 0;
exports.getAppSetting = getAppSetting;
exports.setAppSetting = setAppSetting;
exports.deleteAppSetting = deleteAppSetting;
exports.getGlobalScanIntervalMs = getGlobalScanIntervalMs;
exports.setGlobalScanIntervalMs = setGlobalScanIntervalMs;
exports.getInviteSiteName = getInviteSiteName;
exports.setInviteSiteName = setInviteSiteName;
exports.importAppEnvSettings = importAppEnvSettings;
/**
 * Instance-wide settings (v149 app_settings): what a superadmin sets for the
 * whole site rather than for one clan — the global scan interval (System
 * page) and how invite messages name the site. Per-clan settings have their
 * own tables.
 *
 * Until Nov 30 2026 both sat in data/app.env, which the in-app backup (a copy
 * of the database) doesn't carry: a restore on a new host quietly dropped
 * them, and `tb-read sql` couldn't see them. app.env keeps only what is
 * needed before the database opens (DB_PATH, WEB_PORT, LOG_LEVEL…).
 */
const database_js_1 = require("../database.js");
const index_js_1 = require("../../config/index.js");
const persistent_env_js_1 = require("../../config/persistent-env.js");
exports.SCAN_INTERVAL_KEY = 'scan_interval_ms';
exports.INVITE_SITE_NAME_KEY = 'invite_site_name';
/** The scan loop's floor — the config schema's minimum for SCAN_INTERVAL_MS. */
const MIN_SCAN_INTERVAL_MS = 30_000;
function getAppSetting(key) {
    const row = (0, database_js_1.getDb)().prepare('SELECT value FROM app_settings WHERE key = ?').get(key);
    return row?.value ?? null;
}
function setAppSetting(key, value) {
    (0, database_js_1.getDb)().prepare(`INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(key, value, new Date().toISOString());
}
function deleteAppSetting(key) {
    (0, database_js_1.getDb)().prepare('DELETE FROM app_settings WHERE key = ?').run(key);
}
function validScanInterval(raw) {
    if (raw === null || raw === undefined || raw.trim() === '')
        return null;
    const n = Number(raw);
    return Number.isInteger(n) && n >= MIN_SCAN_INTERVAL_MS ? n : null;
}
/**
 * The global scan interval: every clan without one of its own (scan-due.ts).
 * The one saved on the System page, else SCAN_INTERVAL_MS from the
 * environment (docker-compose), else 2 h.
 */
function getGlobalScanIntervalMs() {
    return validScanInterval(getAppSetting(exports.SCAN_INTERVAL_KEY)) ?? (0, index_js_1.loadConfig)().scanIntervalMs;
}
function setGlobalScanIntervalMs(ms) {
    setAppSetting(exports.SCAN_INTERVAL_KEY, String(ms));
}
/** The instance-wide override of the site name in messages, as typed ("cwb.fyi"); '' when unset. */
function getInviteSiteName() {
    return (getAppSetting(exports.INVITE_SITE_NAME_KEY) ?? '').trim();
}
/** Save the override; an empty name removes it (messages follow the public address again). */
function setInviteSiteName(name) {
    if (name.trim())
        setAppSetting(exports.INVITE_SITE_NAME_KEY, name.trim());
    else
        deleteAppSetting(exports.INVITE_SITE_NAME_KEY);
}
/**
 * Move the settings that used to live in data/app.env into the table: a key
 * the table doesn't hold yet takes app.env's value, and the line then leaves
 * app.env either way, so each setting lives in one place. A no-op once moved.
 * Called at startup only (index.ts), never from initDatabase — tests run that
 * against a fresh file next to the developer's own data/app.env.
 * Returns the keys it copied.
 */
function importAppEnvSettings() {
    const legacy = [
        { envKey: 'SCAN_INTERVAL_MS', key: exports.SCAN_INTERVAL_KEY, valid: (v) => validScanInterval(v) !== null },
        { envKey: 'INVITE_SITE_NAME', key: exports.INVITE_SITE_NAME_KEY, valid: (v) => v !== '' },
    ];
    const copied = [];
    for (const { envKey, key, valid } of legacy) {
        const raw = (0, persistent_env_js_1.readEnvValue)(envKey);
        if (raw === null)
            continue;
        const value = raw.trim();
        if (valid(value) && getAppSetting(key) === null) {
            setAppSetting(key, value);
            copied.push(key);
        }
        (0, persistent_env_js_1.deleteEnvValue)(envKey);
    }
    return copied;
}
//# sourceMappingURL=app-settings-repo.js.map
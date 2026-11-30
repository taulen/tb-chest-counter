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
import { getDb } from '../database.js';
import { loadConfig } from '../../config/index.js';
import { deleteEnvValue, readEnvValue } from '../../config/persistent-env.js';

export const SCAN_INTERVAL_KEY = 'scan_interval_ms';
export const INVITE_SITE_NAME_KEY = 'invite_site_name';

/** The scan loop's floor — the config schema's minimum for SCAN_INTERVAL_MS. */
const MIN_SCAN_INTERVAL_MS = 30_000;

export function getAppSetting(key: string): string | null {
  const row = getDb().prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setAppSetting(key: string, value: string): void {
  getDb().prepare(
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, value, new Date().toISOString());
}

export function deleteAppSetting(key: string): void {
  getDb().prepare('DELETE FROM app_settings WHERE key = ?').run(key);
}

function validScanInterval(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined || raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= MIN_SCAN_INTERVAL_MS ? n : null;
}

/**
 * The global scan interval: every clan without one of its own (scan-due.ts).
 * The one saved on the System page, else SCAN_INTERVAL_MS from the
 * environment (docker-compose), else 2 h.
 */
export function getGlobalScanIntervalMs(): number {
  return validScanInterval(getAppSetting(SCAN_INTERVAL_KEY)) ?? loadConfig().scanIntervalMs;
}

export function setGlobalScanIntervalMs(ms: number): void {
  setAppSetting(SCAN_INTERVAL_KEY, String(ms));
}

/** The instance-wide override of the site name in messages, as typed ("cwb.fyi"); '' when unset. */
export function getInviteSiteName(): string {
  return (getAppSetting(INVITE_SITE_NAME_KEY) ?? '').trim();
}

/** Save the override; an empty name removes it (messages follow the public address again). */
export function setInviteSiteName(name: string): void {
  if (name.trim()) setAppSetting(INVITE_SITE_NAME_KEY, name.trim());
  else deleteAppSetting(INVITE_SITE_NAME_KEY);
}

/**
 * Move the settings that used to live in data/app.env into the table: a key
 * the table doesn't hold yet takes app.env's value, and the line then leaves
 * app.env either way, so each setting lives in one place. A no-op once moved.
 * Called at startup only (index.ts), never from initDatabase — tests run that
 * against a fresh file next to the developer's own data/app.env.
 * Returns the keys it copied.
 */
export function importAppEnvSettings(): string[] {
  const legacy: { envKey: string; key: string; valid: (v: string) => boolean }[] = [
    { envKey: 'SCAN_INTERVAL_MS', key: SCAN_INTERVAL_KEY, valid: (v) => validScanInterval(v) !== null },
    { envKey: 'INVITE_SITE_NAME', key: INVITE_SITE_NAME_KEY, valid: (v) => v !== '' },
  ];
  const copied: string[] = [];
  for (const { envKey, key, valid } of legacy) {
    const raw = readEnvValue(envKey);
    if (raw === null) continue;
    const value = raw.trim();
    if (valid(value) && getAppSetting(key) === null) {
      setAppSetting(key, value);
      copied.push(key);
    }
    deleteEnvValue(envKey);
  }
  return copied;
}

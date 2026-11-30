import fs from 'fs';
import path from 'path';

/**
 * data/app.env holds only what is needed before the database opens (DB_PATH,
 * WEB_PORT, LOG_LEVEL…), written whole by setup. Settings changed from the
 * site live in the database (app_settings, v149); this module only reads the
 * two keys that used to sit here so startup can move them over
 * (importAppEnvSettings in repositories/app-settings-repo.ts).
 */

/**
 * Resolve the persistent env file path. APP_CONFIG_PATH overrides; otherwise
 * defaults to data/app.env on the mounted volume.
 */
export function getPersistentEnvPath(): string {
  const configured = process.env.APP_CONFIG_PATH?.trim();
  return configured ? path.resolve(configured) : path.resolve('data', 'app.env');
}

/**
 * Read a value from the persistent env file. Returns null if the file
 * doesn't exist or the key isn't present.
 */
export function readEnvValue(key: string): string | null {
  const envPath = getPersistentEnvPath();
  if (!fs.existsSync(envPath)) return null;

  const content = fs.readFileSync(envPath, 'utf8');
  const regex = new RegExp(`^${key}=(.*)$`, 'm');
  const match = content.match(regex);
  return match ? match[1] : null;
}

/**
 * Remove a key from the persistent env file (no-op if missing). Written to a
 * temp file and renamed over, so a crash mid-write never leaves app.env
 * empty — setup decides whether to run again from that file.
 */
export function deleteEnvValue(key: string): void {
  const envPath = getPersistentEnvPath();
  if (!fs.existsSync(envPath)) return;

  const content = fs.readFileSync(envPath, 'utf8');
  const regex = new RegExp(`^${key}=.*$\\r?\\n?`, 'm');
  if (!regex.test(content)) return;
  const tmp = `${envPath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, content.replace(regex, ''), { mode: 0o600 });
  fs.renameSync(tmp, envPath);
}

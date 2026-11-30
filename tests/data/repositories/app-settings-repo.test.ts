import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/config/index.js', () => ({
  loadConfig: () => ({ scanIntervalMs: 7_200_000 }),
}));

import {
  getAppSetting,
  getGlobalScanIntervalMs,
  getInviteSiteName,
  importAppEnvSettings,
  INVITE_SITE_NAME_KEY,
  SCAN_INTERVAL_KEY,
  setAppSetting,
  setGlobalScanIntervalMs,
  setInviteSiteName,
} from '../../../src/data/repositories/app-settings-repo.js';
import { makeTestDb } from '../../helpers/test-db.js';

let cleanup: () => void;
let envDir: string;
let envPath: string;
const savedConfigPath = process.env.APP_CONFIG_PATH;

beforeEach(() => {
  ({ cleanup } = makeTestDb());
  envDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tbcc-appenv-'));
  envPath = path.join(envDir, 'app.env');
  process.env.APP_CONFIG_PATH = envPath;
});

afterEach(() => {
  cleanup();
  fs.rmSync(envDir, { recursive: true, force: true });
  if (savedConfigPath === undefined) delete process.env.APP_CONFIG_PATH;
  else process.env.APP_CONFIG_PATH = savedConfigPath;
});

describe('app settings', () => {
  it('falls back to the environment interval until one is saved', () => {
    expect(getGlobalScanIntervalMs()).toBe(7_200_000);
    setGlobalScanIntervalMs(45 * 60_000);
    expect(getGlobalScanIntervalMs()).toBe(45 * 60_000);
  });

  it('ignores a stored interval below the floor', () => {
    setAppSetting(SCAN_INTERVAL_KEY, '1000');
    expect(getGlobalScanIntervalMs()).toBe(7_200_000);
  });

  it('an empty site name removes the override', () => {
    setInviteSiteName('cwb.fyi');
    expect(getInviteSiteName()).toBe('cwb.fyi');
    setInviteSiteName('');
    expect(getAppSetting(INVITE_SITE_NAME_KEY)).toBeNull();
    expect(getInviteSiteName()).toBe('');
  });
});

describe('importAppEnvSettings', () => {
  it('moves both keys out of app.env and keeps the rest', () => {
    fs.writeFileSync(envPath, 'WEB_PORT=3000\r\nSCAN_INTERVAL_MS=1800000\r\nINVITE_SITE_NAME=cwb.fyi\r\nLOG_LEVEL=info\r\n');
    expect(importAppEnvSettings().sort()).toEqual([INVITE_SITE_NAME_KEY, SCAN_INTERVAL_KEY]);
    expect(getGlobalScanIntervalMs()).toBe(1_800_000);
    expect(getInviteSiteName()).toBe('cwb.fyi');
    expect(fs.readFileSync(envPath, 'utf8')).toBe('WEB_PORT=3000\r\nLOG_LEVEL=info\r\n');
    expect(importAppEnvSettings()).toEqual([]);
  });

  it('never overwrites a value the database already holds', () => {
    setGlobalScanIntervalMs(600_000);
    fs.writeFileSync(envPath, 'SCAN_INTERVAL_MS=1800000\n');
    expect(importAppEnvSettings()).toEqual([]);
    expect(getGlobalScanIntervalMs()).toBe(600_000);
    expect(fs.readFileSync(envPath, 'utf8')).toBe('');
  });

  it('does nothing without an app.env', () => {
    expect(importAppEnvSettings()).toEqual([]);
    expect(fs.existsSync(envPath)).toBe(false);
  });
});

import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { markCleanShutdown, consumeCleanRestart } from '../../src/scheduler/restart-marker.js';

const NOW = Date.parse('2027-01-02T12:00:00Z');
const MIN = 60_000;

function tmpMarker(): string {
  return path.join(os.tmpdir(), `clean-restart-${process.pid}-${Math.random().toString(36).slice(2)}.marker`);
}

describe('restart-marker', () => {
  const made: string[] = [];
  const file = (): string => { const f = tmpMarker(); made.push(f); return f; };
  afterEach(() => { for (const f of made.splice(0)) { try { fs.unlinkSync(f); } catch { /* gone */ } } });

  it('no marker: not a clean restart (a crash, or first ever start)', () => {
    expect(consumeCleanRestart(NOW, file())).toBe(false);
  });

  it('a marker written just now: a clean restart', () => {
    const f = file();
    markCleanShutdown(f);
    expect(consumeCleanRestart(Date.parse(fs.readFileSync(f, 'utf8')) + 5_000, f)).toBe(true);
  });

  it('consumes the marker: only the first restart after a clean shutdown is fast', () => {
    const f = file();
    markCleanShutdown(f);
    expect(consumeCleanRestart(undefined, f)).toBe(true);
    expect(fs.existsSync(f)).toBe(false);
    expect(consumeCleanRestart(undefined, f)).toBe(false); // nothing left to read
  });

  it('a stale marker (machine sat powered off) is ignored, and cleared', () => {
    const f = file();
    fs.writeFileSync(f, new Date(NOW - 31 * MIN).toISOString());
    expect(consumeCleanRestart(NOW, f)).toBe(false);
    expect(fs.existsSync(f)).toBe(false);
  });

  it('a marker within 30 min still counts', () => {
    const f = file();
    fs.writeFileSync(f, new Date(NOW - 29 * MIN).toISOString());
    expect(consumeCleanRestart(NOW, f)).toBe(true);
  });

  it('a future or unparseable timestamp is not a clean restart', () => {
    const f = file();
    fs.writeFileSync(f, new Date(NOW + 5 * MIN).toISOString());
    expect(consumeCleanRestart(NOW, f)).toBe(false);
    fs.writeFileSync(f, 'not a date');
    expect(consumeCleanRestart(NOW, f)).toBe(false);
  });
});

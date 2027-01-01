/** A vault gone after the event closed was not taken down (data/vault-outcome.ts). */
import { describe, expect, it } from 'vitest';
import { settleByChests, vaultChestLevels, vaultOutcome, type VaultOutcome } from '../../src/data/vault-outcome.js';

const sec = (iso: string) => Date.parse(iso) / 1000;
// A normal kingdom's run: it closes at 16:30, half an hour before the reset.
const RUNS = [{ startsAt: sec('2026-12-27T17:00:47Z'), endsAt: sec('2026-12-28T16:30:00Z') }];
const v = (lastSeen: string, goneAt: string | null = null) => ({ raisedAt: '2026-12-27T18:00:00.000Z', firstSeen: '2026-12-27T18:05:00.000Z', lastSeen, goneAt });
const AFTER = Date.parse('2026-12-29T10:00:00Z');

describe('vaultOutcome', () => {
  it('is down only when it was gone before the event closed', () => {
    expect(vaultOutcome(v('2026-12-28T12:00:00.000Z', '2026-12-28T12:01:00.000Z'), RUNS, AFTER)).toBe('down');
    expect(vaultOutcome(v('2026-12-28T16:29:10.000Z', '2026-12-28T16:30:10.000Z'), RUNS, AFTER)).toBe('stood');
    expect(vaultOutcome(v('2026-12-28T16:24:56.000Z'), RUNS, AFTER)).toBe('stood');
  });
  it('says unknown when nobody looked near the close', () => {
    expect(vaultOutcome(v('2026-12-28T10:45:00.000Z'), RUNS, AFTER)).toBe('unknown');
    expect(vaultOutcome(v('2026-12-28T10:45:00.000Z', '2026-12-28T17:10:00.000Z'), RUNS, AFTER)).toBe('unknown');
  });
  it('stands while the event runs', () => {
    expect(vaultOutcome(v('2026-12-28T12:00:00.000Z'), RUNS, Date.parse('2026-12-28T12:01:00Z'))).toBe('standing');
  });
});

describe('settleByChests', () => {
  const up = (level: number, outcome: VaultOutcome = 'stood') => ({ raisedAt: '2027-01-01T06:00:00.000Z', firstSeen: '2027-01-01T06:05:00.000Z', lastSeen: '2027-01-01T16:42:15.000Z', level, outcome });
  const chest = (at: string, source: string) => ({ at: Date.parse(at), ...vaultChestLevels(source)! });
  const L45 = 'Level 45 Vault of the Ancients';
  const outcomes = (v: ReturnType<typeof up>[], c: ReturnType<typeof chest>[]) => settleByChests(v, c).map((x) => x.outcome);

  it('reads the levels off the chest’s source', () => {
    expect(vaultChestLevels('Level 40–44 Vault of the Ancients')).toEqual({ from: 40, to: 44 });
    expect(vaultChestLevels(L45)).toEqual({ from: 45, to: 45 });
  });
  it('a chest for each vault after it was last seen: taken down (SK7, Dec 31 2026)', () => {
    expect(outcomes([up(45), up(45)], [chest('2027-01-01T16:53:01Z', L45), chest('2027-01-01T16:54:58Z', L45)])).toEqual(['down', 'down']);
  });
  it('no chest of its level after that: it stood, even when last seen hours before', () => {
    expect(outcomes([up(45, 'unknown')], [chest('2027-01-01T16:41:00Z', L45), chest('2027-01-01T16:53:00Z', 'Level 40–44 Vault of the Ancients')])).toEqual(['stood']);
  });
  it('fewer chests than vaults: unknown; one seen gone stays down', () => {
    expect(outcomes([up(45), up(45), up(45, 'down')], [chest('2027-01-01T16:53:01Z', L45)])).toEqual(['unknown', 'unknown', 'down']);
  });
});

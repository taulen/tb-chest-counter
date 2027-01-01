/** A vault gone after the event closed was not taken down (data/vault-outcome.ts). */
import { describe, expect, it } from 'vitest';
import { vaultOutcome } from '../../src/data/vault-outcome.js';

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

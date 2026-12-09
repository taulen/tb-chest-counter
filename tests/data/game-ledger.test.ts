/**
 * The stored Clan Capital ledger (saveLedger): the game raises an entry when
 * the member donates again (Dec 9 2026, Dark Omens' Omen Essence — bostero 2's
 * entry read at 55,000, credited 455,000 in the game's members ranking), so a
 * re-read entry takes the new amounts; a payout keeps what was first read,
 * since a Dragon Coins send is confirmed by its payout's exact amount.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveLedger } from '../../src/data/repositories/game-protocol-repo.js';
import { getDb } from '../../src/data/database.js';
import { makeTestDb } from '../helpers/test-db.js';
import type { LedgerEntry } from '../../src/game-protocol/messages.js';

describe('saveLedger', () => {
  let cleanup: () => void;
  beforeEach(() => { ({ cleanup } = makeTestDb()); });
  afterEach(() => cleanup());

  const at = Date.parse('2026-12-09T01:08:22Z') / 1000;
  const entry = (entryId: number, kind: number, amount: number): LedgerEntry =>
    ({ entryId, playerId: 4445291156766, kind, resource: 703005, occurredAt: at, amounts: { 703005: amount } });
  const stored = (entryId: number) => getDb().prepare('SELECT amounts, occurred_at FROM game_ledger WHERE clan_id = 1 AND entry_id = ?').get(entryId);

  it('stores new entries and takes the raised amounts of one read before, keeping its time', () => {
    expect(saveLedger(1, [entry(26154, 3, 55000)], '2026-12-09T01:25:25Z')).toEqual({ added: 1, updated: 0 });
    expect(saveLedger(1, [entry(26154, 3, 55000)], '2026-12-09T02:25:00Z')).toEqual({ added: 0, updated: 0 }); // unchanged
    expect(saveLedger(1, [entry(26154, 3, 455000)], '2026-12-09T12:26:15Z')).toEqual({ added: 0, updated: 1 });
    expect(stored(26154)).toEqual({ amounts: '{"703005":455000}', occurred_at: at });
  });

  it('keeps a payout (kind 1) as first read: a Dragon Coins send is matched by its exact amount', () => {
    saveLedger(1, [entry(30001, 1, 1200)]);
    expect(saveLedger(1, [entry(30001, 1, 2400)])).toEqual({ added: 0, updated: 0 });
    expect(stored(30001)).toEqual({ amounts: '{"703005":1200}', occurred_at: at });
  });
});

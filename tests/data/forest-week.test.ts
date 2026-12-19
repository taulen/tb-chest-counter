import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Guards levels come from research and the game's trees; here, the levels
// themselves (guards-repo.ts is what reads them).
vi.mock('../../src/data/repositories/guards-repo.js', () => ({
  getGuardsLevels: vi.fn(() => new Map()),
}));

import { getDb } from '../../src/data/database.js';
import { forestWeek } from '../../src/data/forest-week.js';
import { getGuardsLevels } from '../../src/data/repositories/guards-repo.js';
import { createBatch, insertTransactions } from '../../src/data/repositories/resource-repo.js';
import { makeTestDb } from '../helpers/test-db.js';

const CLAN = 1;
const ROLLOVER = 17;
// One Gifts of the Forest run, as the Events tab sends it (resets both ends).
const WEEK = { from: '2026-12-08T17:00:00.000Z', to: '2026-12-15T17:00:00.000Z' };

let cleanup: () => void;

function member(name: string, active = true): number {
  const now = new Date().toISOString();
  return (getDb().prepare(
    `INSERT INTO members (clan_id, name, normalized_name, first_seen, last_seen, is_active)
     VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
  ).get(CLAN, name, name.toLowerCase(), now, now, active ? 1 : 0) as { id: number }).id;
}

/** Ledger rows as the scan imports them: [member, game day, amount, resource slug]. */
function ledger(rows: Array<[number, string, number, string?]>): void {
  const types = new Map((getDb().prepare('SELECT id, slug FROM resource_types').all() as Array<{ id: number; slug: string }>)
    .map((t) => [t.slug, t.id]));
  const batch = createBatch({ clanId: CLAN, uploadedBy: null, uploadDate: '2026-12-19', fileCount: 0, rowCount: rows.length, errorCount: 0, notes: '', source: 'scan' });
  insertTransactions(rows.map(([memberId, day, amount, slug = 'magic-seeds']) => ({
    clanId: CLAN, batchId: batch.id, memberId, resourceTypeId: types.get(slug)!, direction: 1 as const,
    amount, transactionDate: day, rawPlayerName: '',
  })));
}

const level = (current: number, levelUps: Array<{ from: number; to: number; by: string }> = []) =>
  ({ level: current, asOf: '2026-12-19', firstSeen: '2026-11-17', levelUps: levelUps.map((u) => ({ ...u, after: u.by })), t9: false, t9By: null });

beforeEach(() => {
  cleanup = makeTestDb().cleanup;
});
afterEach(() => {
  cleanup();
  vi.mocked(getGuardsLevels).mockReset().mockReturnValue(new Map());
});

describe("a Gifts of the Forest week's Magic Seeds", () => {
  it("sums each member's seeds over the run's game days, the closing reset's day not included", () => {
    const ace = member('Ace');
    ledger([
      [ace, '2026-12-07', 6_200],  // the week before
      [ace, '2026-12-08', 8_600],  // the run's first game day (Dec 8 17:00 on)
      [ace, '2026-12-09', 17_200],
      [ace, '2026-12-15', 8_600],  // the next run's first game day
      [ace, '2026-12-10', 900_000, 'forest-essence'],  // another resource
    ]);
    const w = forestWeek(CLAN, ROLLOVER, { ...WEEK, isRun: true });
    expect(w.chestLimit).toBe(10);
    expect(w.seeds.find((s) => s.memberId === ace)?.sent).toBe(8_600 + 17_200);
  });

  it('judges a full week at the guards level the member went into the week with', () => {
    const g7 = member('Seven');
    const climber = member('Climber');  // G5 → G6 on Dec 11, partway through
    // Mozuru, SK7's Dec 1 week, a week later: the first chest opened at G6
    // (6,200) just after the reset, the next two at G7 (17,200) — and the read
    // that first saw G7 is dated the week's first game day.
    const mozuru = member('Mozuru');
    const levelledLastWeek = member('Earlier');  // G6 → G7 seen the day before the week
    const unread = member('Unread');    // research never read: no amount to hold them to
    vi.mocked(getGuardsLevels).mockReturnValue(new Map([
      [g7, level(7)],
      [climber, level(6, [{ from: 5, to: 6, by: '2026-12-11' }])],
      [mozuru, level(7, [{ from: 6, to: 7, by: '2026-12-08' }])],
      [levelledLastWeek, level(7, [{ from: 6, to: 7, by: '2026-12-07' }])],
    ]) as never);
    ledger([
      [g7, '2026-12-09', 8_600],
      [climber, '2026-12-09', 4_400], [climber, '2026-12-12', 12_400],
      [mozuru, '2026-12-08', 6_200], [mozuru, '2026-12-09', 17_200],
      [levelledLastWeek, '2026-12-09', 25_800],
    ]);

    const byId = new Map(forestWeek(CLAN, ROLLOVER, { ...WEEK, isRun: true }).seeds.map((s) => [s.memberId, s]));
    expect(byId.get(g7)).toEqual({ memberId: g7, name: 'Seven', sent: 8_600, full: 25_800 });
    // Held to G5's 13,200 — the level they started the week at — not G6's 18,600.
    expect(byId.get(climber)).toEqual({ memberId: climber, name: 'Climber', sent: 16_800, full: 13_200 });
    // Held to G6's 18,600, which they more than sent; at G7 it read 23,400 of 25,800.
    expect(byId.get(mozuru)).toEqual({ memberId: mozuru, name: 'Mozuru', sent: 23_400, full: 18_600 });
    // A level-up seen before the week began counts for all of it.
    expect(byId.get(levelledLastWeek)).toEqual({ memberId: levelledLastWeek, name: 'Earlier', sent: 25_800, full: 25_800 });
    expect(byId.get(unread)).toEqual({ memberId: unread, name: 'Unread', sent: 0, full: null });
  });

  it('judges nothing outside one of the game\'s runs (All time, or a window that is no run)', () => {
    const g7 = member('Seven');
    vi.mocked(getGuardsLevels).mockReturnValue(new Map([[g7, level(7)]]) as never);
    ledger([[g7, '2026-12-01', 25_800], [g7, '2026-12-09', 25_800]]);

    const all = forestWeek(CLAN, ROLLOVER, { isRun: false });
    expect(all.judged).toBe(false);
    expect(all.seeds).toEqual([{ memberId: g7, name: 'Seven', sent: 51_600, full: null }]);

    const notRun = forestWeek(CLAN, ROLLOVER, { ...WEEK, isRun: false });
    expect(notRun.judged).toBe(false);
    expect(notRun.seeds[0].full).toBeNull();
  });

  it('lists every active member, and a departed one only when they sent seeds', () => {
    const here = member('Here');
    const gone = member('Gone', false);
    const goneQuiet = member('Gone quiet', false);
    ledger([[gone, '2026-12-09', 8_600]]);
    const seeds = forestWeek(CLAN, ROLLOVER, { ...WEEK, isRun: true }).seeds;
    const ids = seeds.map((s) => s.memberId);
    expect(ids).toContain(here);
    expect(ids).toContain(gone);
    expect(ids).not.toContain(goneQuiet);
    // Named, so the tab can list a departed member who sent seeds and bought no chest.
    expect(seeds.find((s) => s.memberId === gone)?.name).toBe('Gone');
  });
});

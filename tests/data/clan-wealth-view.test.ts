/**
 * My Clan → Wealth's view (clanWealthView): the measured claims joined to
 * their chests (CROSS JOIN — the plain JOIN's plan took minutes on prod), the
 * week's chests by source with unmeasured kinds estimated, the Chests of
 * Wealth left out whole, and the chests' pace = one member's openings × the
 * members.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '../../src/data/database.js';
import { clanWealthView } from '../../src/data/clan-wealth-view.js';
import type { GameNames } from '../../src/game-protocol/static-data.js';
import { makeTestDb } from '../helpers/test-db.js';

const NOW = Date.parse('2026-12-30T21:00:00Z');
const H = 3_600_000;

const names = {
  // The sources' chests as the game's items: Bone Chest of Level 25 Crypt is grade 6.
  gifts: { 5512: { chest: 'Bone Chest', source: 'Level 25 Crypt' } },
  items: { 5512: { kind: 1, quality: 6 } },
  clanWealth: [
    { from: 0, fasterFrom: 0, decayPerHour: 200, chests: 0 },
    { from: 3e7, fasterFrom: 30_010_000, decayPerHour: 200_000, chests: 3 },
    { from: 3e8, fasterFrom: 300_010_000, decayPerHour: 2_000_000, chests: 4 },
    { from: 3e9, fasterFrom: 3_000_010_000, decayPerHour: 20_000_000, chests: 5 },
  ],
} as unknown as GameNames;

function seed(): void {
  const db = getDb();
  const iso = new Date(NOW).toISOString();
  const session = (db.prepare(`INSERT INTO scan_sessions (clan_id, started_at, completed_at, status, trigger_source)
    VALUES (1, ?, ?, 'completed', 'manual') RETURNING id`).get(iso, iso) as { id: number }).id;
  const member = (db.prepare(`INSERT INTO members (clan_id, name, normalized_name, first_seen, last_seen, is_active)
    VALUES (1, 'M', 'm', ?, ?, 1) RETURNING id`).get(iso, iso) as { id: number }).id;
  const chest = (name: string): number => (db.prepare(`INSERT INTO chests (name, chest_type) VALUES (?, 'x')
    ON CONFLICT(name) DO UPDATE SET chest_type = excluded.chest_type RETURNING id`).get(name) as { id: number }).id;
  const source = (s: string): number => (db.prepare(`INSERT INTO chest_sources (source) VALUES (?)
    ON CONFLICT(source) DO UPDATE SET source = excluded.source RETURNING id`).get(s) as { id: number }).id;
  let at = NOW - 24 * H;
  let gift = 1000;
  const record = (name: string, src: string, n: number, points: number): number[] => {
    const ids: number[] = [];
    for (let i = 0; i < n; i++) {
      ids.push(++gift);
      db.prepare(`INSERT INTO chest_records (clan_id, session_id, member_id, chest_id, chest_source_id, point_value, captured_at, confidence, game_gift_id)
        VALUES (1, ?, ?, ?, ?, ?, ?, 90, ?)`).run(session, member, chest(name), source(src), points, at++, gift);
    }
    return ids;
  };
  const claim = (giftId: number, before: number, after: number): void => {
    db.prepare(`INSERT INTO game_claims (clan_id, session_id, gift_id, gift_type, tab, rewards, claimed_at, batch_size, wealth_before, wealth_after, wealth_ms)
      VALUES (1, ?, ?, 5640, 1, '{}', ?, 1, ?, ?, 350)`).run(session, giftId, new Date(NOW - 2 * H).toISOString(), before, after);
  };
  const fire = record('Fire Chest', 'Level 25 Crypt', 4, 400);
  record('Bone Chest', 'Level 25 Crypt', 6, 400); // not measured: the source's 428
  record('Mystery Chest', 'Some Event', 2, 100); // no chest of its source measured: every measured chest's mean
  const cow = record('Common Chest of Wealth', 'Clan wealth', 1, 1);
  record('Epic Chest of Wealth', 'Clan wealth', 1, 1); // not measured, but its source adds 0: left out
  // Under 300,010,000: −56 a second. One reading clean, one across a second.
  claim(fire[0], 299_990_000, 299_990_428);
  claim(fire[1], 299_990_428, 299_990_800);
  claim(cow[0], 299_990_800, 299_990_744);
  for (let h = 48; h >= 0; h -= 2) {
    const t = new Date(NOW - h * H).toISOString();
    db.prepare(`INSERT INTO game_clan_stats (clan_id, captured_at, game_date, members, member_limit, might, wealth, help_points, wealth_rank, raw)
      VALUES (1, ?, ?, 10, 100, 1, 299990000, 0, 12, '{}')`).run(t, t.slice(0, 10));
  }
}

describe('clanWealthView', () => {
  let cleanup: () => void;
  beforeEach(() => { ({ cleanup } = makeTestDb()); seed(); });
  afterEach(() => cleanup());

  it('values each source, leaves the Chests of Wealth out and paces the week’s chests by the members', async () => {
    const v = await clanWealthView(1, names, 12000, NOW);
    expect(v.sources.map((s) => s.source)).toEqual(['Level 25 Crypt', 'Some Event']);
    // Its picture: the chest found most (6 Bone against 4 Fire).
    expect(v.sources[0]).toMatchObject({ value: 428, count: 10, kinds: 2, measuredKinds: 1, share: 1, topChest: 'Bone Chest', topChestQuality: 6 });
    // A chest the game's data doesn't list: no grade (the plain tile).
    expect(v.sources[1]).toMatchObject({ topChestQuality: 0, topChestIcon: null });
    // The chart: one reading a game day.
    expect(v.history.map((d) => d.gameDate)).toEqual(['2026-12-28', '2026-12-29', '2026-12-30']);
    expect(v.history.every((d) => d.wealth === 299_990_000)).toBe(true);
    expect(v.sources[1]).toMatchObject({ value: null, count: 2, share: null, extraPerDay: null });
    // 4 of the 12 chests found are of a measured kind.
    expect(v.measuredShare).toBeCloseTo(4 / 12, 6);
    // One member opening all 12 adds 12 × 428; × 10 members over 7 days.
    expect(v.gauge?.gainPerDay).toBeCloseTo((12 * 428 * 10) / 7, 6);
    // All twelve came on one day of the seven: the typical day brought nothing.
    expect(v.gauge?.typicalPerDay).toBe(0);
    expect(v.gauge?.hold).toMatchObject({ perHour: 200_000, shareAt: 0 });
    expect(v.gauge).toMatchObject({ milestone: 3e8, state: 'held', members: 10, needPerDay: 48e6 });
    expect(v.gauge?.points?.weeklyGoal).toBe(12000);
    expect(v.sources[0].extraPerDay).toBeCloseTo((48e6 - (12 * 428 * 10) / 7) / (428 * 10), 6);
  });

  it('without the game’s levels: no gauge', async () => {
    expect(await clanWealthView(1, null, null, NOW)).toMatchObject({ levels: [], gauge: null, rewardChests: [] });
  });
});

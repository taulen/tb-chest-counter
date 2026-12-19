/**
 * Gifts of the Forest's numbers (config/forest-pass.ts), hand-copied from the
 * game's files, against what SK7's ledger and gifts showed (Nov 17 – Dec 19
 * 2026). If a season changes them, these break with the season's numbers.
 */
import { describe, expect, it } from 'vitest';
import {
  FOREST_CHEST_WEEKLY_LIMIT,
  MAGIC_SEEDS_CHESTS_PER_WEEK,
  MAGIC_SEEDS_PER_CHEST_BY_GUARDS_LEVEL,
  magicSeedsForWeek,
} from '../../src/config/forest-pass.js';

describe('Gifts of the Forest', () => {
  it('sells 10 Forest Chests a week: two shelves of 5', () => {
    // 76–94 members of SK7 at exactly 10 in every finished week, none above.
    expect(FOREST_CHEST_WEEKLY_LIMIT).toBe(5 + 5);
  });

  it("gives a week's Magic Seeds as three chests of the guards level's amount", () => {
    expect(MAGIC_SEEDS_CHESTS_PER_WEEK).toBe(3);
    // SK7's weekly ledger pairs: one chest at milestone 3, two at milestone 7.
    // 2,600 + 5,200 (G3), 4,400 + 8,800 (G5), 6,200 + 12,400 (G6),
    // 8,600 + 17,200 (G7), 12,000 + 24,000 (G8); one member merged into 36,000.
    expect(magicSeedsForWeek(3)).toBe(2600 + 5200);
    expect(magicSeedsForWeek(5)).toBe(4400 + 8800);
    expect(magicSeedsForWeek(6)).toBe(6200 + 12400);
    expect(magicSeedsForWeek(7)).toBe(8600 + 17200);
    expect(magicSeedsForWeek(8)).toBe(36000);
    expect(magicSeedsForWeek(9)).toBe(16800 * 3);
  });

  it('judges nobody the chest gives nothing (G1, or a level it has no row for)', () => {
    expect(magicSeedsForWeek(1)).toBeNull();
    expect(magicSeedsForWeek(10)).toBeNull();
  });

  it('rises with every guards level', () => {
    const levels = Object.keys(MAGIC_SEEDS_PER_CHEST_BY_GUARDS_LEVEL).map(Number).sort((a, b) => a - b);
    expect(levels).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
    for (let i = 1; i < levels.length; i++) {
      expect(MAGIC_SEEDS_PER_CHEST_BY_GUARDS_LEVEL[levels[i]]).toBeGreaterThan(MAGIC_SEEDS_PER_CHEST_BY_GUARDS_LEVEL[levels[i - 1]]);
    }
  });
});

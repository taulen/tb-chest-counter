/**
 * The Trial of Tartaros's last personal goal per Guardsmen tier
 * (config/tartaros-goals.ts), hand-copied from the game's files: pinned to the
 * numbers the game's Personal goals window showed (G8: 402,900, Dec 21 2026),
 * every tier from G1 to G9 present, and a higher tier never asked for less.
 */
import { describe, expect, it } from 'vitest';
import { TARTAROS_LAST_GOAL_BY_GUARDS_LEVEL, tartarosLastGoal } from '../../src/config/tartaros-goals.js';

describe('Trial of Tartaros personal goals', () => {
  it("matches the game's Personal goals window at G8", () => {
    expect(tartarosLastGoal(8)).toBe(402_900);
  });

  it('has every Guardsmen tier, and a higher tier is never asked for less', () => {
    const tiers = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    expect(Object.keys(TARTAROS_LAST_GOAL_BY_GUARDS_LEVEL).map(Number)).toEqual(tiers);
    for (const t of tiers.slice(1)) {
      expect(tartarosLastGoal(t)!).toBeGreaterThanOrEqual(tartarosLastGoal(t - 1)!);
    }
  });

  it('has no goal without a tier', () => {
    expect(tartarosLastGoal(null)).toBeNull();
    expect(tartarosLastGoal(0)).toBeNull();
    expect(tartarosLastGoal(10)).toBeNull();
  });
});

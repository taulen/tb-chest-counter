// Tar for a full Crypt exploration (src/web/public/lib/crypt-tar.js), pinned to
// what the game did and showed (Dec 3 2026, docs/crypts.md). Crypt numbers are
// the game's own (T7 health, T22 strike / step / Tar per strike / max load).

import { describe, expect, it } from 'vitest';
import { cheapestMix, cryptSigils, cryptTar, nextCryptStep, EXPLORE_BONUS } from '../../src/web/public/lib/crypt-tar.js';

// [health, strike, step, tarPerStrike, maxTar]
const COMMON_10: [number, number, number, number, number] = [7200, 200, 200, 200, 3000];
const COMMON_15: [number, number, number, number, number] = [29200, 400, 400, 400, 7000];
const COMMON_25: [number, number, number, number, number] = [489300, 4500, 4500, 4500, 60000];
const EPIC_30: [number, number, number, number, number] = [675000, 4000, 8000, 4000, 62000];
const MAX_COST = -44; // −24 % general research + −20 % Common

describe('cryptTar', () => {
  it('is the 10 % Bonus button', () => {
    expect(EXPLORE_BONUS).toBe(1.1);
  });

  it('matches a real full exploration: Common 15 at 1,379 % used 1,120 Tar (5 steps)', () => {
    // Nov 27 2026: the march carried the 3,920 maximum (7,000 × 0.56) and spent 1,120.
    expect(cryptTar(COMMON_15, 1379, MAX_COST)).toEqual({ tar: 1120, steps: 5, marches: 1 });
  });

  it('matches a real full exploration: Common 10 at ~1,390 % used 336 Tar (3 steps)', () => {
    // Dec 3 2026. The efficiencies ADD; multiplying general × Common would have made it 2 steps (224).
    expect(cryptTar(COMMON_10, 1390, MAX_COST)).toEqual({ tar: 336, steps: 3, marches: 1 });
    expect(cryptTar(COMMON_10, 1360, MAX_COST).tar).toBe(336);
    expect(cryptTar(COMMON_10, 1420, MAX_COST).tar).toBe(336);
  });

  it('reproduces the community Common 25 table row for row, and one percent less costs a step more', () => {
    const rows: Array<[number, number]> = [
      [799, 27720], [889, 25200], [999, 22680], [1136, 20160], [1313, 17640],
      [1548, 15120], [1877, 12600], [2372, 10080], [3195, 7560],
    ];
    for (const [eff, tar] of rows) {
      expect(cryptTar(COMMON_25, eff, MAX_COST).tar).toBe(tar);
      expect(cryptTar(COMMON_25, eff - 1, MAX_COST).tar).toBe(tar + 2520);
    }
  });

  it('prices the steps with the cost reduction', () => {
    expect(cryptTar(COMMON_25, 799, 0).tar).toBe(49500);
    expect(cryptTar(COMMON_25, 799, -24).tar).toBe(37620);
  });

  it('moves Epic Crypts in whole steps (two strikes)', () => {
    // 675,000 / (8,000 × 1.1 × 17.5) = 4.38 → 5 steps of 8,000.
    expect(cryptTar(EPIC_30, 1650, MAX_COST)).toEqual({ tar: 22400, steps: 5, marches: 1 });
  });

  it('spends whole loads when one march cannot finish the Crypt', () => {
    // 500 %: one 60,000 load explores 396,000; 93,300 left → 4 steps of 4,500.
    expect(cryptTar(COMMON_25, 500, MAX_COST)).toEqual({ tar: Math.round(78000 * 0.56), steps: 17, marches: 2 });
  });
});

describe('nextCryptStep', () => {
  it('names the next efficiency and its Tar', () => {
    expect(nextCryptStep(COMMON_25, 799, MAX_COST)).toEqual({ eff: 889, tar: 25200, steps: 10, marches: 1 });
    expect(nextCryptStep(COMMON_25, 850, MAX_COST)).toEqual({ eff: 889, tar: 25200, steps: 10, marches: 1 });
    expect(nextCryptStep(COMMON_25, 1390, MAX_COST)).toEqual({ eff: 1548, tar: 15120, steps: 6, marches: 1 });
  });

  it('is null once a single step does it', () => {
    expect(nextCryptStep(COMMON_10, 4000, MAX_COST)).toBeNull();
  });

  it('walks up through several marches', () => {
    const now = cryptTar(COMMON_25, 500, MAX_COST);
    const next = nextCryptStep(COMMON_25, 500, MAX_COST);
    expect(next).not.toBeNull();
    expect(next!.tar).toBeLessThan(now.tar);
    expect(cryptTar(COMMON_25, next!.eff - 1, MAX_COST).tar).toBe(now.tar);
  });
});

describe('cryptSigils', () => {
  it('pays a full Tartaros Crypt by its health, a step at a time', () => {
    // Tartaros 35: 870,000 health, 7,300 a step, 119 Sigils a step.
    expect(cryptSigils([870000, 7300, 7300, 7300, 95000], 119)).toBe(14182);
    expect(cryptSigils([10500, 660, 660, 660, 6000], 10)).toBe(159);
  });
});

describe('cheapestMix', () => {
  // Tartaros at 1,290 % efficiency and −24 % cost: Sigils and Lava Oil per full Crypt.
  const TARTAROS = [
    { level: 10, sigils: 159, oil: 1003 }, { level: 15, sigils: 307, oil: 2082 }, { level: 20, sigils: 1159, oil: 4910 },
    { level: 25, sigils: 3009, oil: 11058 }, { level: 30, sigils: 5738, oil: 21888 }, { level: 35, sigils: 14182, oil: 44384 },
  ];

  it('mixes levels when that costs less: 14,500 Sigils = 1 × Level 35 + 2 × Level 10', () => {
    expect(cheapestMix(TARTAROS, 14500)).toEqual({ counts: [{ level: 35, n: 1 }, { level: 10, n: 2 }], oil: 46390, sigils: 14500, crypts: 3 });
    // 5 × Level 25, the thriftiest single level here, would take 55,290.
  });

  it('never costs more than any single level, and always pays the target', () => {
    for (const need of [1, 159, 160, 5000, 40000, 120000]) {
      const mix = cheapestMix(TARTAROS, need)!;
      expect(mix.sigils).toBeGreaterThanOrEqual(need);
      for (const o of TARTAROS) expect(mix.oil).toBeLessThanOrEqual(Math.ceil(need / o.sigils) * o.oil);
    }
  });

  it('takes the bulk of a big target from the thriftiest Crypt', () => {
    const mix = cheapestMix(TARTAROS, 5_000_000)!;
    expect(mix.sigils).toBeGreaterThanOrEqual(5_000_000);
    expect(mix.counts[0]).toMatchObject({ level: 35 });
    expect(mix.oil).toBeLessThanOrEqual(Math.ceil(5_000_000 / 14182) * 44384);
  });

  it('is null without a target or without Crypts that pay', () => {
    expect(cheapestMix(TARTAROS, 0)).toBeNull();
    expect(cheapestMix([], 100)).toBeNull();
  });
});

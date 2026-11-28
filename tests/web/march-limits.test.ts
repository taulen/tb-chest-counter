/**
 * What a march holds (lib/march-limits.js) and the count search keeping to it
 * (battle-sim.js `limits`): the user, Nov 28 2026 — Monsters suggested 16,000
 * Corax I for a Common squad, about twice what taulen's strongest captain leads.
 */
import { describe, it, expect } from 'vitest';
import { marchLimits, marchUsed } from '../../src/web/public/lib/march-limits.js';
import { optimizeArmy } from '../../src/web/public/lib/battle-sim.js';
import { DEFENDERS, CITADELS, troopById } from '../../src/web/public/lib/citadel-sim.js';

// taulen, Nov 28 2026: the Hero 284 and his three strongest captains, the city's bonuses.
const march = {
  bonus: { leadership: 49.5, dominance: 38.5, authority: 44.5 },
  hero: { id: 1, level: 284, name: null, leadership: 147200, dominance: 36800, authority: 73600 },
  captains: [
    { id: 31, level: 365, name: 'Heimdall', leadership: 107500, dominance: 26875, authority: 53750 },
    { id: 27, level: 315, name: 'Hercules', leadership: 86000, dominance: 21500, authority: 43000 },
    { id: 30, level: 314, name: 'Skadi', leadership: 85600, dominance: 21400, authority: 42800 },
  ],
};

describe('what a march holds', () => {
  it('a Common squad: the strongest captain alone, with the city\'s bonus — about 8,000 Corax I', () => {
    const m = marchLimits(march, 'captains', 1);
    expect(m).toMatchObject({ lead: 160712, dom: 37221, auth: 77668 });
    expect(m?.leaders.map((l) => l.name)).toEqual(['Heimdall']);
    expect(Math.floor(m!.lead / 20)).toBe(8035); // Corax I takes 20 Leadership
  });

  it('a Rare squad: the Hero alone; a Heroic squad: the Hero and up to three captains', () => {
    expect(marchLimits(march, 'hero', 0)?.lead).toBe(Math.floor(147200 * 1.495));
    expect(marchLimits(march, 'both', 3)?.lead).toBe(Math.floor((147200 + 107500 + 86000 + 85600) * 1.495));
    expect(marchLimits(march, 'both', 3)?.leaders.map((l) => l.id)).toEqual([1, 31, 27, 30]);
  });

  it('says nothing without a march or the leaders the target needs', () => {
    expect(marchLimits(null, 'captains', 1)).toBeNull();
    expect(marchLimits({ ...march, hero: null }, 'hero', 0)).toBeNull();
    expect(marchLimits({ ...march, captains: [] }, 'captains', 1)).toBeNull();
  });

  it('adds up what an army takes of each', () => {
    expect(marchUsed([
      { def: { lead: 20 }, count: 8000 },
      { def: { dom: 54 }, count: 10 },
      { def: { auth: 63 }, count: 2 },
      { def: { lead: 20 }, count: 0 },
    ])).toEqual({ lead: 160000, dom: 540, auth: 126 });
  });
});

describe('the count search keeps to the march', () => {
  // The user's Elven 25 cards and Citadel's data: a known army against a known enemy.
  const cards: Array<[string, number, number]> = [
    ['siege-ballistae-7', 2277, 1616.75], ['corax-1', 5226.5, 3936.75], ['fire-phoenix-1', 3736.5, 2794.75],
    ['royal-lion-1', 3736.5, 2794.75], ['griffin-7', 5326.5, 4036.75], ['vulture-7', 3636.5, 2694.75],
  ];
  const cost: Record<string, [string, number]> = {
    'siege-ballistae-7': ['lead', 10], 'corax-1': ['lead', 20], 'fire-phoenix-1': ['dom', 54],
    'royal-lion-1': ['lead', 20], 'griffin-7': ['lead', 18], 'vulture-7': ['lead', 18],
  };
  const army = cards.map(([id, strengthPct, healthPct]) => {
    const def = troopById(id)!;
    return { def, strengthPct, healthPct, protected: def.group === 'monsters', pool: cost[id][0], march: cost[id][1] };
  });
  const e25 = CITADELS.find((c) => c.id === 'elven-25')!;
  const enemy = [...(e25.units as Array<[string, number]>).map(([id, n]) => ({ def: DEFENDERS[id], count: n })), { def: DEFENDERS.walls, count: e25.walls }];
  const used = (counts: number[], pool: string) => counts.reduce((a, n, i) => a + (army[i].pool === pool ? n * army[i].march : 0), 0);
  const base = { army, enemy, enemySide: 'citadel', explore: true, work: 3e6, scoreWeaker: false, starts: [army.map(() => 5000)] };

  it('never takes more Leadership or Dominance than the march holds, even from a start that does', () => {
    const free = optimizeArmy(base);
    expect(free.ok).toBe(true);
    // Half what the unlimited army takes: it still finds a winning army, within the march.
    const lead = Math.floor(used(free.counts, 'lead') * 0.5);
    const res = optimizeArmy({ ...base, limits: { lead, dom: 54 * 2 } });
    expect(res.ok).toBe(true);
    expect(used(res.counts, 'lead')).toBeLessThanOrEqual(lead);
    expect(used(res.counts, 'dom')).toBeLessThanOrEqual(108);
  });

  it('says so when no army within the march can win', () => {
    const res = optimizeArmy({ ...base, limits: { lead: 50, dom: 0 } });
    expect(res.ok).toBe(false);
  });

  it('a pool with no limit is free: the same army as without limits', () => {
    const free = optimizeArmy(base);
    const res = optimizeArmy({ ...base, limits: { auth: 10 } });
    expect(res.counts).toEqual(free.counts);
  });
});

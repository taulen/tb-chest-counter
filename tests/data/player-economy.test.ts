import { describe, it, expect } from 'vitest';
import { playerEconomy, playerMarch } from '../../src/data/player-economy.js';

describe('what a player\'s losses cost them, from their city', () => {
  // The user's own city on Nov 27 2026 (taulen): the lines as the scan stores them.
  const stats = {
    "3:Guardsmen's training cost": [-78, 0],
    "3:Specialists' training cost": [-75, 0],
    "3:Siege engines' training cost": [-76.3, 0],
    "3:Monsters' cost": [-83, 0],
    '4:Strength of entire army': [444.5, 0],
  } as Record<string, [number, number]>;
  const buildings = { 1: { type: 18, level: 44 }, 8: { type: 9, level: 45 }, 9: { type: 11, level: 45 } };

  it('reads the training discount per kind and the Temple\'s level', () => {
    expect(playerEconomy(stats, buildings, 9)).toEqual({
      training: { guardsmen: -78, specialists: -75, siege: -76.3 },
      templeLevel: 45,
      epicStrength: 0,
    });
  });

  it('reads the strength bonus against epic monsters under any effect kind', () => {
    expect(playerEconomy({ '113:Strength of your entire army against epic monsters': [544, 0] }, {}, 9).epicStrength).toBe(544);
  });

  it('leaves out what the city doesn\'t show: no line, no Temple, no Temple type known', () => {
    const e = playerEconomy({}, buildings, null);
    expect(e.training).toEqual({ guardsmen: null, specialists: null, siege: null });
    expect(e.templeLevel).toBeNull();
    expect(playerEconomy(null, { 1: { type: 18, level: 44 } }, 9).templeLevel).toBeNull();
  });
});

describe('what a player\'s marches hold: their leaders and the city\'s bonuses', () => {
  // The Heroes table's shape (hero-levels.ts): one curve per stat, indexed by level − 1. taulen's
  // Hero is level 284 (147,200 Leadership), Heimdall 365 (107,500), Hercules 315 (86,000), Nov 28 2026.
  const curve = (at: Record<number, number>) => Array.from({ length: 400 }, (_, i) => at[i + 1] ?? (i + 1) * 100);
  const names = {
    heroLevels: {
      series: [
        Array.from({ length: 400 }, (_, i) => i * 1000),
        curve({ 284: 147200, 365: 107500, 315: 86000 }),
        curve({ 284: 73600, 365: 53750, 315: 43000 }),
        curve({ 284: 36800, 365: 26875, 315: 21500 }),
        Array.from({ length: 400 }, () => 10),
      ],
      heroes: Object.fromEntries(['1', '31', '27'].map((id) => [id, { xp: 0, leadership: 1, authority: 2, dominance: 3, might: 4 }])),
    },
    captains: { 31: { name: 'Heimdall' }, 27: { name: 'Hercules' } },
  } as never;
  // The city's lines for the three (taulen, Nov 28 2026: the dragon is +24.5 of the +49.5 % Leadership).
  const stats = { '67:Leadership': [49.5, 0], '75:Dominance': [38.5, 0], '84:Authority': [44.5, 0] } as Record<string, [number, number]>;

  it('lists the Hero and the captains, strongest first, with what each leads and the city\'s bonus', () => {
    const m = playerMarch(stats, [{ id: 27, level: 315, stars: 3 }, { id: 1, level: 284, stars: 0 }, { id: 31, level: 365, stars: 1 }], names);
    expect(m?.bonus).toEqual({ leadership: 49.5, dominance: 38.5, authority: 44.5 });
    expect(m?.hero).toEqual({ id: 1, level: 284, name: null, leadership: 147200, dominance: 36800, authority: 73600 });
    expect(m?.captains.map((c) => [c.name, c.level, c.leadership])).toEqual([['Heimdall', 365, 107500], ['Hercules', 315, 86000]]);
  });

  it('is null without a leader the Heroes table knows, and gives 0 % where the city shows no bonus', () => {
    expect(playerMarch(stats, [], names)).toBeNull();
    expect(playerMarch(stats, [{ id: 99, level: 10, stars: 0 }], names)).toBeNull();
    expect(playerMarch(null, [{ id: 31, level: 365, stars: 1 }], names)?.bonus).toEqual({ leadership: 0, dominance: 0, authority: 0 });
  });
});

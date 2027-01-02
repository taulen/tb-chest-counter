/** Events → Ancients → Hits (pages/ancients-hits.js): who hit the Tin Man at 4 stacks, per level. */
import { describe, expect, it } from 'vitest';
// @ts-ignore — plain browser JS module, no types
import { hitLevels, hitMembers, hitPlayersCount } from '../../src/web/public/pages/ancients-hits.js';

const hit = (playerId: number, level: number, stacks: number, at = '2027-01-01T17:10:00.000Z') => ({
  playerId, memberId: playerId, name: `P${playerId}`, level, stacks, at,
});

describe('hitPlayersCount', () => {
  it('counts players, not hits', () => {
    expect(hitPlayersCount({ hits: [hit(1, 107, 4), hit(1, 108, 4), hit(2, 107, 3)] })).toBe(2);
    expect(hitPlayersCount(null)).toBe(0);
  });
});

describe('hitLevels', () => {
  it('lists each level once, first summon first, with its players', () => {
    expect(hitLevels([hit(1, 108, 4), hit(1, 107, 4), hit(1, 107, 4), hit(2, 107, 3)])).toEqual([
      { level: 107, players: 2 }, { level: 108, players: 1 },
    ]);
  });
});

describe('hitMembers', () => {
  it('takes one hit at 4 stacks as enough, whatever else was shared', () => {
    const [m] = hitMembers([hit(1, 107, 4), hit(1, 108, 2), hit(1, 108, 3)]);
    expect(m).toMatchObject({ ok: 1, best: 4 });
    // Each level on its own: no hit at 4 on level 108.
    expect([...m.levels]).toEqual([[107, 4], [108, 3]]);
  });

  it('keeps a member without any hit at 4 stacks below the rule', () => {
    expect(hitMembers([hit(1, 107, 2), hit(1, 107, 3)])[0]).toMatchObject({ ok: 0, best: 3 });
  });

  it('leaves out a player who is not on the roster', () => {
    expect(hitMembers([{ ...hit(1, 107, 4), memberId: null }])).toEqual([]);
  });
});

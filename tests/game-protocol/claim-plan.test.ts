import { describe, expect, it } from 'vitest';
import { pickWealthProbes } from '../../src/game-protocol/claim-plan.js';

describe('pickWealthProbes', () => {
  it('picks requests until each chest type has its samples', () => {
    // Type 1 already measured 7 of 8 times: one more. Type 2 never: both requests.
    expect([...pickWealthProbes([1, 1, 2, 2], new Map([[1, 7]]), 8, 20)]).toEqual([0, 2, 3]);
  });

  it('skips a type measured enough, and never picks more than the cap', () => {
    expect([...pickWealthProbes([1, 2, 3, 4], new Map([[2, 8]]), 8, 2)]).toEqual([0, 2]);
    expect(pickWealthProbes([1, 2], new Map(), 8, 0).size).toBe(0);
  });

  it('the least-measured type first: every type a reading before any gets another', () => {
    // Crypt chests 1 and 2 (3 readings each) come first in the plan, many of them;
    // the epic squad chest 9 (never measured) comes last. With room for 3, it is in.
    const types = [1, 1, 1, 2, 2, 2, 9];
    expect([...pickWealthProbes(types, new Map([[1, 3], [2, 3]]), 8, 3)]).toEqual([0, 3, 6]);
    // Then round by round: 9 (0) → 9 has no more; 1 and 2 (3 each) → 1 and 2 (4 each).
    expect([...pickWealthProbes(types, new Map([[1, 3], [2, 3]]), 8, 5)]).toEqual([0, 1, 3, 4, 6]);
  });
});

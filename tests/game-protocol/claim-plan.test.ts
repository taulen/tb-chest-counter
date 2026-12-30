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
});

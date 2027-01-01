/** Vaults raised = one per member per run (pages/ancients-vaults.js), from the map or a link. */
import { describe, expect, it } from 'vitest';
// @ts-ignore — plain browser JS module, no types
import { vaultsCount } from '../../src/web/public/pages/ancients-vaults.js';

const seen = (memberId: number, firstSeen: string) => ({ memberId, firstSeen });
const post = (memberId: number, at: string, objectId: number | null = null, x = 1) => ({ memberId, at, objectId, x, y: 1, objectType: 150344 });

describe('vaultsCount', () => {
  it('counts a member once a run, however many links they posted', () => {
    expect(vaultsCount({
      raised: [seen(1, '2026-12-31T19:00:00.000Z')],
      posts: [
        post(1, '2026-12-31T20:00:00.000Z'), // on the map already
        post(2, '2026-12-31T17:10:00.000Z'), post(2, '2026-12-31T18:00:00.000Z', null, 2),
      ],
    })).toBe(2);
  });

  it('counts a member’s vault in another run', () => {
    expect(vaultsCount({
      raised: [seen(1, '2026-12-26T19:00:00.000Z')],
      posts: [post(1, '2026-12-31T20:00:00.000Z')],
    })).toBe(2);
  });

  it('counts a vault of an unknown raiser once, however often it was linked', () => {
    const unknown = (at: string, x: number) => ({ ...post(0, at, null, x), memberId: null, raiser: 'unknown' });
    expect(vaultsCount({
      raised: [seen(1, '2026-12-31T19:00:00.000Z')],
      posts: [unknown('2026-12-31T20:00:00.000Z', 5), unknown('2026-12-31T20:02:00.000Z', 5), unknown('2026-12-31T20:00:00.000Z', 6)],
    })).toBe(3);
  });
});

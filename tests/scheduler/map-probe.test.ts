/**
 * The map probe (Jan 2 2027): a session-less 312 is refused, and the sweep
 * reads every tile of the kingdom on a live session. Proof that map reads need
 * a logged-in session — there is no anonymous tile endpoint.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GameClient } from '../../src/game-protocol/client.js';
import * as messages from '../../src/game-protocol/messages.js';
import { census, probeWithoutSession, sweepKingdom } from '../../src/scheduler/map-probe.js';

afterEach(() => vi.restoreAllMocks());

function live(mapTiles: (ids: number[]) => Promise<unknown>) {
  return { url: 'https://g/rubens-realm1071', realmId: 1071, playerId: 77, mapTiles: vi.fn(mapTiles) } as unknown as GameClient;
}

describe('probeWithoutSession', () => {
  it('reports refused when the session-less 312 throws', async () => {
    const shared = live(async () => { throw new Error('Session is expired'); });
    vi.spyOn(GameClient, 'onSharedSession').mockReturnValue(shared);
    const r = await probeWithoutSession(live(async () => ({})));
    expect(r.refused).toBe(true);
    expect(r.detail).toContain('Session is expired');
    // Built with an empty session and token — no identity presented.
    expect(GameClient.onSharedSession).toHaveBeenCalledWith(expect.objectContaining({ session: '', accessToken: '' }));
  });

  it('reports answered if the game ever returns tiles without a session', async () => {
    vi.spyOn(GameClient, 'onSharedSession').mockReturnValue(live(async () => ({ body: [] })));
    vi.spyOn(messages, 'parseMapObjects').mockReturnValue([{ objectId: 1 } as never]);
    const r = await probeWithoutSession(live(async () => ({})));
    expect(r.refused).toBe(false);
    expect(r.detail).toContain('ANSWERED');
  });
});

describe('sweepKingdom', () => {
  it('reads all 2500 tiles in batches of 9 and dedupes by id', async () => {
    const asked: number[][] = [];
    const client = live(async (ids) => { asked.push(ids); return { tiles: ids }; });
    vi.spyOn(messages, 'parseMapObjects').mockImplementation((f) => (f as unknown as { tiles: number[] }).tiles.map((t) => ({ objectId: t % 5, type: 10000 } as never)));
    vi.spyOn(messages, 'parseMapCities').mockReturnValue([]);
    const r = await sweepKingdom(client, undefined, () => Promise.resolve());
    expect(r.tilesRead).toBe(2500);
    expect(asked.flat()).toEqual(Array.from({ length: 2500 }, (_, i) => i)); // tiles 0..2499
    expect(asked.every((b) => b.length <= 9)).toBe(true);
    expect(r.objects.length).toBe(5); // 0..4, deduped
    expect(r.kingdom).toBe(1071);
  });
});

describe('census', () => {
  it('counts objects by type and cities by state', () => {
    const r = {
      kingdom: 1071, tilesRead: 2500,
      objects: [{ type: 10000 }, { type: 10000 }, { type: 554 }] as never[],
      cities: [{ shielded: true, burning: false, clanId: 9 }, { shielded: false, burning: true, clanId: 9 }, { shielded: false, burning: false, clanId: null }] as never[],
    };
    const s = census(r);
    expect(s).toContain('type 10000×2');
    expect(s).toContain('3 cities (1 shielded, 1 burning, 1 clans)');
  });
});

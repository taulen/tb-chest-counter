/**
 * The map probe (Jan 2 2027): the session-less test reads tiles KNOWN to be
 * populated (an empty corner answering "0 objects" proves nothing), and the
 * sweep reads every tile of the kingdom on a live session.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GameClient } from '../../src/game-protocol/client.js';
import * as messages from '../../src/game-protocol/messages.js';
import { census, probeWithoutSession, sweepKingdom } from '../../src/scheduler/map-probe.js';

afterEach(() => vi.restoreAllMocks());

function stub(mapTiles: (ids: number[]) => Promise<unknown>) {
  return { url: 'https://g/rubens-realm1071', realmId: 1071, playerId: 77, mapTiles: vi.fn(mapTiles) } as unknown as GameClient;
}
const objects = (n: number) => Array.from({ length: n }, (_, i) => ({ objectId: i }) as never);

describe('probeWithoutSession', () => {
  it('verdict answered-with-data when the session-less read returns objects', async () => {
    const shared = stub(async () => ({}));
    vi.spyOn(GameClient, 'onSharedSession').mockReturnValue(shared);
    vi.spyOn(messages, 'parseMapObjects').mockReturnValue(objects(7));
    const r = await probeWithoutSession(stub(async () => ({})), [1275], 12);
    expect(r).toMatchObject({ refused: false, verdict: 'answered-with-data', anonymousObjects: 7, liveObjects: 12 });
    // An empty session and token — no identity presented.
    expect(GameClient.onSharedSession).toHaveBeenCalledWith(expect.objectContaining({ session: '', accessToken: '' }));
  });

  it('verdict answered-empty when it answers but returns nothing where the live session has objects', async () => {
    vi.spyOn(GameClient, 'onSharedSession').mockReturnValue(stub(async () => ({})));
    vi.spyOn(messages, 'parseMapObjects').mockReturnValue(objects(0));
    const r = await probeWithoutSession(stub(async () => ({})), [1275], 12);
    expect(r).toMatchObject({ refused: false, verdict: 'answered-empty', anonymousObjects: 0, liveObjects: 12 });
  });

  it('verdict refused when the session-less read throws', async () => {
    vi.spyOn(GameClient, 'onSharedSession').mockReturnValue(stub(async () => { throw new Error('Session is expired'); }));
    const r = await probeWithoutSession(stub(async () => ({})), [1275], 12);
    expect(r).toMatchObject({ refused: true, verdict: 'refused' });
    expect(r.detail).toContain('Session is expired');
  });
});

describe('sweepKingdom', () => {
  it('reads all 2500 tiles in batches of 9 and dedupes by id', async () => {
    const asked: number[][] = [];
    const client = stub(async (ids) => { asked.push(ids); return { tiles: ids }; });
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

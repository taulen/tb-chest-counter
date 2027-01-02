/**
 * Which game session a scan runs on (Jan 2 2027, user: "re-use existing active
 * session whenever we can"): the live one, and a sign-in only when the game no
 * longer takes it. A sign-in ends whatever else plays on the account.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '../../src/data/database.js';
import { GameClient, GameProtocolError, SessionExpiredError } from '../../src/game-protocol/client.js';
import * as messages from '../../src/game-protocol/messages.js';
import { dropAllGameSessions, keepGameSession, reusableGameSession } from '../../src/scheduler/event-poller.js';
import { NoSessionToReuseError, openScanSession } from '../../src/scheduler/game-protocol-phase.js';
import { makeTestDb } from '../helpers/test-db.js';

let cleanup: () => void;
beforeEach(() => {
  ({ cleanup } = makeTestDb());
  getDb().prepare(`INSERT OR IGNORE INTO clans (id, name, slug, game_url, is_active, created_at) VALUES (5, 'C', 'c', 'https://totalbattle.com', 1, 'x')`).run();
  getDb().prepare(`INSERT INTO game_event_runs (clan_id, event_type, run, occurrence, starts_at, ends_at, first_seen, last_read) VALUES (5, 1024, 2, 107, 1, 2, 'x', 'x')`).run();
  vi.spyOn(messages, 'parseClanRecord').mockImplementation((f) => f as never);
});
afterEach(() => { vi.restoreAllMocks(); dropAllGameSessions(); cleanup(); });

const RECORD = { members: [{}] };
function client(event: () => Promise<unknown>, record: () => Promise<unknown> = async () => RECORD) {
  return { signedInAt: Date.now(), eventProgress: vi.fn(event), clanRecord: vi.fn(record) } as unknown as GameClient;
}
const ok = async () => ({});
const expired = async () => { throw new SessionExpiredError('Session is expired'); };

describe('openScanSession', () => {
  it('scans on the live session without signing in', async () => {
    const connect = vi.spyOn(GameClient, 'connect');
    const live = client(ok);
    expect(await openScanSession(5, { reuse: live })).toMatchObject({ client: live, reused: true });
    expect(live.eventProgress).toHaveBeenCalledWith(1024, 2);
    expect(connect).not.toHaveBeenCalled();
  });

  it('takes "no header for this run" as a live session', async () => {
    const live = client(async () => { throw new GameProtocolError('no 38000 reply'); });
    expect((await openScanSession(5, { reuse: live })).reused).toBe(true);
  });

  it.each([
    ['the event service refuses it, though the clan record still answers', client(expired)],
    ['the clan record is refused', client(ok, expired)],
    ['it has no members (the account left the clan)', client(ok, async () => ({ members: [] }))],
    ['the network fails', client(async () => { throw new TypeError('fetch failed'); })],
  ])('signs in when %s', async (_why, dead) => {
    const fresh = client(ok);
    const connect = vi.spyOn(GameClient, 'connect').mockResolvedValue(fresh);
    const beforeSignIn = vi.fn(async () => { expect(connect).not.toHaveBeenCalled(); });
    expect(await openScanSession(5, { reuse: dead, beforeSignIn })).toMatchObject({ client: fresh, reused: false });
    expect(beforeSignIn).toHaveBeenCalledOnce();
  });

  it('never signs in over the login bridge', async () => {
    const connect = vi.spyOn(GameClient, 'connect');
    await expect(openScanSession(5, { reuse: client(expired), mustReuse: true })).rejects.toThrow(NoSessionToReuseError);
    await expect(openScanSession(5, { mustReuse: true })).rejects.toThrow(NoSessionToReuseError);
    await expect(openScanSession(5, { beforeSignIn: async () => { throw new NoSessionToReuseError('opened meanwhile'); } })).rejects.toThrow(NoSessionToReuseError);
    expect(connect).not.toHaveBeenCalled();
  });
});

describe('reusableGameSession', () => {
  it('is the kept one, up to a day after its sign-in', () => {
    expect(reusableGameSession(5)).toBeUndefined();
    const c = client(ok);
    keepGameSession(5, c);
    keepGameSession(5, c); // after a scan on it
    expect(reusableGameSession(5)).toBe(c);
    expect(reusableGameSession(5, c.signedInAt + 25 * 3600_000)).toBeUndefined();
  });
});

describe('a shared session', () => {
  it("gets the servers' addresses from the same player's last sign-in, and only theirs", () => {
    const last = (GameClient as unknown as { lastSignIn: Map<number, unknown> }).lastSignIn;
    last.set(77, { realmId: 1071, suid: 'tb:5', nickname: 'Ann', ratingUrl: 'https://r', servers: { realmUrls: new Map(), ratingProxyUrl: null, regUrl: null } });
    const s = { url: 'https://g', realmId: 1071, playerId: 77, clanId: 9, session: 'a', accessToken: 't' };
    expect(GameClient.onSharedSession(s)).toMatchObject({ suid: 'tb:5', nickname: 'Ann', ratingUrl: 'https://r', journalToken: 't' });
    expect(GameClient.onSharedSession({ ...s, playerId: 78 }).suid).toBe('');
    expect(GameClient.onSharedSession({ ...s, realmId: 1 }).suid).toBe('');
    last.delete(77);
  });
});

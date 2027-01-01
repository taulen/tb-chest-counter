/** A linked vault's tile is read once, as the link arrives, and names its owner (scheduler/vault-links.ts). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Wire } from '../../src/game-protocol/codec.js';
import { getDb } from '../../src/data/database.js';
import { saveChatMessages } from '../../src/data/repositories/chat-repo.js';
import { setReportChats } from '../../src/data/repositories/battle-report-repo.js';
import { saveEventRun } from '../../src/data/repositories/game-event-repo.js';
import { listRaisedVaults } from '../../src/data/repositories/game-protocol-repo.js';
import { listVaultPosts } from '../../src/data/vault-posts.js';
import { makeTestDb, seedTwoClans } from '../helpers/test-db.js';

const session = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('../../src/scheduler/event-poller.js', () => ({
  keptSessionClans: () => (session.client ? [1] : []),
  withKeptGameSession: async (_clanId: number, job: (c: unknown) => Promise<unknown>) => (session.client ? job(session.client) : undefined),
}));
const { hasWaitingVaultLinks, lookUpLinkedVaults, vaultWatchTick } = await import('../../src/scheduler/vault-links.js');

const CHAT = 'sendbird_group_channel_9_vaults';
const POSTER = 4599909974017;
const RAISER = 4599909974018;
let cleanup: () => void;
let messageId = 100; // the module remembers what it read, by message

beforeEach(() => {
  ({ cleanup } = makeTestDb());
  seedTwoClans();
  messageId++;
  session.client = null;
  getDb().prepare("INSERT INTO members (clan_id, name, normalized_name, first_seen, last_seen, is_active, game_player_id) VALUES (1, 'raiser', 'raiser', '2026-11-01', '2026-11-27', 1, ?)").run(RAISER);
  setReportChats(1, [{ url: CHAT, name: 'VAULTS', purpose: 'vaults' }]);
});
afterEach(() => cleanup());

function link(agoMs: number): void {
  saveChatMessages(1, [{
    messageId, channelUrl: CHAT, createdAt: Date.now() - agoMs, customType: 'user', senderId: 'tb:1', senderName: 'poster',
    senderInfo: `104,${POSTER.toString(16)},41d0000001b,0,2,CWB`, message: '/%0%/', updatedAt: 0, translations: '',
    data: JSON.stringify({ subs: { '/%0%/': { type: 'coord', entryType: 'poi', x: 544, y: 534, realmId: 1071, staticId: 150344, name: '', v: 1 } } }),
  }]);
}
function game(raisedAgoMs: number) {
  const expires = Math.floor((Date.now() - raisedAgoMs) / 1000) + 86_400;
  const object: Wire[] = [[77], 150344, 0, 2, 0, 44, 0, 0, [1071, 544, 534], [RAISER], expires, false];
  const mapTiles = vi.fn(async () => ({ type: 312, seq: 0, head: [312, 0], body: [[[[1], [object]]]] as Wire[], children: [], events: [] }));
  return { realmId: 1071, mapTiles };
}

describe('a vault linked in the vault chat', () => {
  it('waits for a game session, then is read once', async () => {
    link(30_000);
    expect(await lookUpLinkedVaults(1)).toBe('');
    expect(hasWaitingVaultLinks(1)).toBe(true);
    const client = game(60_000);
    session.client = client;
    expect(await lookUpLinkedVaults(1)).toContain('1 looked up on 1 tiles');
    expect(hasWaitingVaultLinks(1)).toBe(false);
    await lookUpLinkedVaults(1);
    expect(client.mapTiles).toHaveBeenCalledTimes(1);
  });

  it('leaves an old link alone', async () => {
    link(2 * 60 * 60_000);
    const client = game(60_000);
    session.client = client;
    await lookUpLinkedVaults(1);
    expect(client.mapTiles).not.toHaveBeenCalled();
  });

  it('counts for who raised it, though another member posted it before any scan', async () => {
    link(30_000);
    session.client = game(60_000);
    await lookUpLinkedVaults(1);
    const vaults = listRaisedVaults(1);
    expect(vaults).toMatchObject([{ objectId: 77, ownerId: RAISER, ownerName: 'raiser', level: 44 }]);
    expect(listVaultPosts(1, null, null, vaults)).toMatchObject([{ raiser: 'map', objectId: 77, name: 'raiser', postedBy: 'poster' }]);
  });

  it('is checked every minute while the event runs, and marked gone once its tile no longer holds it', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const run = (endsAt: number) => saveEventRun(1, { type: 1023, run: 1, occurrence: 1, state: 1, startsAt: nowSec - 7200, endsAt }, { code: 'clandoom_preparation', title: "Ancients' Treasure" });
    link(30_000);
    const client = game(60_000);
    session.client = client;
    await lookUpLinkedVaults(1);
    await vaultWatchTick(); // no event on: nothing asked
    expect(client.mapTiles).toHaveBeenCalledTimes(1);
    run(nowSec + 3600);
    await vaultWatchTick();
    expect(client.mapTiles).toHaveBeenCalledTimes(2);
    expect(listRaisedVaults(1)[0].goneAt).toBeNull();
    client.mapTiles.mockResolvedValue({ type: 312, seq: 0, head: [312, 0], body: [[[[1], []]]], children: [], events: [] });
    await vaultWatchTick();
    expect(listRaisedVaults(1)[0].goneAt).not.toBeNull();
    await vaultWatchTick(); // gone: not asked again
    expect(client.mapTiles).toHaveBeenCalledTimes(3);
  });
});

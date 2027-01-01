/**
 * Vault links members post in the clan's vault chat (v144, data/vault-posts.ts),
 * matched to the Vaults of the Ancients the map pass saw. The shapes are CWB's
 * from Nov 21–22 2026 (one tile held three vaults in a day); ids are made up.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '../../src/data/database.js';
import { saveChatMessages } from '../../src/data/repositories/chat-repo.js';
import { getReportChats, setReportChats, vaultChats } from '../../src/data/repositories/battle-report-repo.js';
import { isVaultType, listVaultPosts, matchVault, vaultLevel } from '../../src/data/vault-posts.js';
import type { RaisedVault } from '../../src/data/repositories/game-protocol-repo.js';
import type { ChatMessage } from '../../src/game-protocol/chat.js';
import { makeTestDb, seedTwoClans } from '../helpers/test-db.js';

let cleanup: () => void;
beforeEach(() => { ({ cleanup } = makeTestDb()); seedTwoClans(); });
afterEach(() => cleanup());

const VAULT_CHAT = 'sendbird_group_channel_9_vaults';
const ME = 1241245577338;
const OTHER = 1297080313077;
const ms = (iso: string) => Date.parse(iso);

function vault(objectId: number, objectType: number, owner: number, firstSeen: string, lastSeen = firstSeen, x = 790, y = 162): RaisedVault {
  return {
    objectId, objectType, level: objectType % 100, realm: 260, x, y, ownerId: owner, memberId: null, ownerName: null, inClan: true,
    raisedAt: null, goneAt: null, firstSeen, lastSeen,
  };
}

// 790:162 in a day: a level 39, then the poster's level 44, then another 39.
const TILE = [
  vault(1, 150239, OTHER, '2026-11-21T18:14:00.000Z'),
  vault(2, 150244, ME, '2026-11-21T19:31:00.000Z'),
  vault(3, 150239, 4428111283115, '2026-11-22T09:44:00.000Z', '2026-11-22T14:07:00.000Z'),
];

describe('matching a vault link to the map', () => {
  const link = { realm: 260, x: 790, y: 162, playerId: ME };

  it('matches the same tile, the same level, at a time that fits', () => {
    expect(matchVault({ ...link, objectType: 150244, atMs: ms('2026-11-21T19:26:18.000Z') }, TILE)?.objectId).toBe(2);
    // The level 39 the next morning is the third vault, not the first.
    expect(matchVault({ ...link, playerId: null, objectType: 150239, atMs: ms('2026-11-22T10:00:00.000Z') }, TILE)?.objectId).toBe(3);
  });

  it('prefers the poster’s own vault, and finds nothing at another tile, level or day', () => {
    const twin = [vault(7, 150239, OTHER, '2026-11-21T18:14:00.000Z'), vault(8, 150239, ME, '2026-11-21T20:00:00.000Z')];
    expect(matchVault({ ...link, objectType: 150239, atMs: ms('2026-11-21T18:15:00.000Z') }, twin)?.objectId).toBe(8);
    expect(matchVault({ ...link, x: 791, objectType: 150244, atMs: ms('2026-11-21T19:26:00.000Z') }, TILE)).toBeNull();
    expect(matchVault({ ...link, objectType: 150245, atMs: ms('2026-11-21T19:26:00.000Z') }, TILE)).toBeNull();
    expect(matchVault({ ...link, objectType: 150244, atMs: ms('2026-11-25T19:26:00.000Z') }, TILE)).toBeNull();
  });

  it('never takes another player’s vault on a reused tile for the poster’s (SK7, Dec 31 2026)', () => {
    const at = { ...link, objectType: 150239, atMs: ms('2026-11-21T19:00:00.000Z') };
    expect(matchVault(at, TILE)).toBeNull();
    expect(matchVault({ ...at, playerId: OTHER }, TILE)?.objectId).toBe(1);
  });

  it('reads a vault’s level from its type', () => {
    expect(vaultLevel(150244)).toBe(44);
    expect(vaultLevel(150314)).toBe(14);
    expect(isVaultType(150244)).toBe(true);
    expect(isVaultType(6054)).toBe(false);
  });
});

describe('vault links in the vault chat', () => {
  const coord = (x: number, y: number, staticId: number) => JSON.stringify({ subs: { '/%0%/': {
    type: 'coord', entryType: 'poi', x, y, realmId: 260, staticId, name: 'Vault of the Ancients', v: 1,
  } } });
  function msg(id: number, channelUrl: string, at: string, data: string, sender = ME): ChatMessage {
    return {
      messageId: id, channelUrl, createdAt: ms(at), customType: 'user', senderId: 'tb:1', senderName: 'taulen',
      senderInfo: `104,${sender.toString(16)},41d0000001b,0,2,CWB`, message: '/%0%/', data, updatedAt: 0, translations: '',
    };
  }

  beforeEach(() => {
    getDb().prepare(
      "INSERT INTO members (clan_id, name, normalized_name, first_seen, last_seen, is_active, game_player_id) VALUES (1, 'taulen', 'taulen', '2026-11-01', '2026-11-27', 1, ?)",
    ).run(ME);
    saveChatMessages(1, [
      msg(1, VAULT_CHAT, '2026-11-21T19:26:18.000Z', coord(790, 162, 150244)),
      msg(2, VAULT_CHAT, '2026-11-21T20:00:00.000Z', coord(500, 500, 150245)),
      msg(3, 'triumph_clan_channel_1', '2026-11-21T19:27:00.000Z', coord(790, 162, 150244)),
      msg(4, VAULT_CHAT, '2026-11-21T20:05:00.000Z', 'no link here'),
      msg(5, VAULT_CHAT, '2026-11-10T20:00:00.000Z', coord(790, 162, 150244)),
    ]);
  });

  it('is nothing until a chat is picked for vaults', () => {
    setReportChats(1, [{ url: VAULT_CHAT, name: '-CWB VAULTS-', purpose: 'reports' }]);
    expect(listVaultPosts(1, null, null, TILE)).toEqual([]);
  });

  it('lists the window’s links from the vault chat only, matched to the map or not', () => {
    setReportChats(1, [{ url: VAULT_CHAT, name: '-CWB VAULTS-', purpose: 'vaults' }]);
    const posts = listVaultPosts(1, '2026-11-21T17:00:00.000Z', '2026-11-22T17:00:00.000Z', TILE);
    expect(posts.map((p) => [p.messageId, p.level, p.objectId])).toEqual([[1, 44, 2], [2, 45, null]]);
    expect(posts[0]).toMatchObject({ chatName: '-CWB VAULTS-', name: 'taulen', x: 790, y: 162, realm: 260 });
    expect(posts[0].memberId).not.toBeNull();
    expect(listVaultPosts(2, null, null, TILE)).toEqual([]);
  });

  it('counts the battle report of attacking the vault as posting it (RIDE, WarChild SK on Nov 26)', () => {
    const report = (entryId: string) => JSON.stringify({ subs: { '/%0%/': {
      type: 'journal', entryType: 'attack', guid: [260, 117], staticId: 150244, name: 'Vault of the Ancients', v: 1, journalV2EntryId: entryId, source: 'mob_v2',
    } } });
    saveChatMessages(1, [msg(6, VAULT_CHAT, '2026-11-21T19:40:00.000Z', report('eeeeeeee-0000-4000-8000-000000000001'))]);
    setReportChats(1, [{ url: VAULT_CHAT, name: '-CWB VAULTS-', purpose: 'vaults' }]);
    const posts = listVaultPosts(1, '2026-11-21T17:00:00.000Z', '2026-11-22T17:00:00.000Z', TILE);
    const viaReport = posts.find((p) => p.messageId === 6)!;
    // Not read yet: no tile, matched to the poster's own vault of that level.
    expect(viaReport).toMatchObject({ via: 'report', x: null, y: null, level: 44, objectId: 2 });
    // Another player's vault of that level isn't taken for it.
    expect(matchVault({ realm: 260, x: null, y: null, objectType: 150239, atMs: ms('2026-11-21T18:20:00.000Z'), playerId: ME }, TILE)).toBeNull();
  });

  it('counts a link to another member’s standing vault for its owner, not the poster', () => {
    const standing = [{ ...vault(9, 150244, OTHER, '2026-11-21T18:00:00.000Z', '2026-11-21T22:00:00.000Z'), memberId: 77, ownerName: 'raiser' }];
    setReportChats(1, [{ url: VAULT_CHAT, name: '-CWB VAULTS-', purpose: 'vaults' }]);
    const [p] = listVaultPosts(1, '2026-11-21T17:00:00.000Z', '2026-11-22T17:00:00.000Z', standing);
    expect(p).toMatchObject({ messageId: 1, objectId: 9, playerId: OTHER, memberId: 77, name: 'raiser' });
  });

  it('matches another member’s vault by when it was raised, so one raised later is not it', () => {
    const at = { realm: 260, x: 790, y: 162, playerId: ME, objectType: 150239, atMs: ms('2026-11-21T18:00:00.000Z') };
    const v = (raisedAt: string) => [{ ...vault(5, 150239, OTHER, '2026-11-21T18:40:00.000Z'), raisedAt }];
    expect(matchVault(at, v('2026-11-21T17:58:00.000Z'))?.objectId).toBe(5); // raised before, first scanned after
    expect(matchVault(at, v('2026-11-21T18:20:00.000Z'))).toBeNull();
  });

  describe('a vault the map never saw', () => {
    const list = (vaults: RaisedVault[] = []) => listVaultPosts(1, '2026-11-21T17:00:00.000Z', '2026-11-22T17:00:00.000Z', vaults)
      .map((p) => [p.messageId, p.raiser, p.name, p.postedBy]);
    beforeEach(() => {
      getDb().prepare('DELETE FROM chat_messages WHERE clan_id = 1').run();
      setReportChats(1, [{ url: VAULT_CHAT, name: '-CWB VAULTS-', purpose: 'vaults' }]);
    });

    it('goes to its poster when it is the only one they posted that run, linked once or twice', () => {
      saveChatMessages(1, [
        msg(11, VAULT_CHAT, '2026-11-21T19:00:00.000Z', coord(500, 500, 150244)),
        msg(12, VAULT_CHAT, '2026-11-21T19:01:00.000Z', coord(500, 500, 150244)),
      ]);
      expect(list()).toEqual([[11, 'poster', 'taulen', 'taulen'], [12, 'poster', 'taulen', 'taulen']]);
    });

    it('is unknown when they posted several, or the map has their own', () => {
      saveChatMessages(1, [msg(11, VAULT_CHAT, '2026-11-21T19:00:00.000Z', coord(500, 500, 150244))]);
      expect(list([vault(8, 150239, ME, '2026-11-21T18:14:00.000Z')])).toEqual([[11, 'unknown', '', 'taulen']]);
      saveChatMessages(1, [msg(12, VAULT_CHAT, '2026-11-21T19:30:00.000Z', coord(520, 500, 150244))]);
      expect(list().map((p) => p[1])).toEqual(['unknown', 'unknown']);
    });
  });

  describe('a link in the clan chat', () => {
    const CLAN = 'triumph_clan_channel_1';
    const FRIEND = 1297080313099;
    const list = (vaults: RaisedVault[] = []) => listVaultPosts(1, '2026-11-21T17:00:00.000Z', '2026-11-22T17:00:00.000Z', vaults).map((p) => [p.messageId, p.raiser, p.name, p.inVaultChat]);
    beforeEach(() => {
      getDb().prepare('DELETE FROM chat_messages WHERE clan_id = 1').run();
      getDb().prepare("INSERT INTO members (clan_id, name, normalized_name, first_seen, last_seen, is_active, game_player_id) VALUES (1, 'friend', 'friend', '2026-11-01', '2026-11-27', 1, ?)").run(FRIEND);
      setReportChats(1, [{ url: VAULT_CHAT, name: '-CWB VAULTS-', purpose: 'vaults' }]);
    });

    it('names the raiser of a vault someone else put in the vault chat (BearHunter, Dec 31 2026)', () => {
      saveChatMessages(1, [
        msg(21, VAULT_CHAT, '2026-11-21T19:00:00.000Z', coord(510, 500, 150244), FRIEND),
        msg(22, CLAN, '2026-11-21T19:10:00.000Z', coord(558, 544, 150244)),
        msg(23, VAULT_CHAT, '2026-11-21T19:12:00.000Z', coord(558, 544, 150244), FRIEND),
      ]);
      const own = [vault(8, 150244, FRIEND, '2026-11-21T19:01:00.000Z', '2026-11-21T19:01:00.000Z', 510, 500)];
      expect(list(own)).toEqual([[21, 'map', 'friend', true], [22, 'poster', 'taulen', false], [23, 'poster', 'taulen', true]]);
    });

    it('calling out another member’s vault adds nothing, and costs the caller nothing', () => {
      saveChatMessages(1, [
        msg(21, VAULT_CHAT, '2026-11-21T19:00:00.000Z', coord(510, 500, 150244), FRIEND),
        msg(22, CLAN, '2026-11-21T19:10:00.000Z', coord(510, 500, 150244)),
        msg(23, VAULT_CHAT, '2026-11-21T20:00:00.000Z', coord(558, 544, 150244)),
        msg(24, CLAN, '2026-11-21T21:00:00.000Z', coord(600, 544, 150244)),
      ]);
      expect(list()).toEqual([[21, 'poster', 'friend', true], [23, 'poster', 'taulen', true]]);
    });
  });

  it('keeps what each picked chat is read for', () => {
    setReportChats(1, [{ url: VAULT_CHAT, name: '-CWB VAULTS-', purpose: 'vaults' }, { url: 'sendbird_group_channel_8', name: 'Hits' }]);
    expect(getReportChats(1).map((c) => [c.name, c.purpose])).toEqual([['-CWB VAULTS-', 'vaults'], ['Hits', 'reports']]);
    expect(vaultChats(1).map((c) => c.name)).toEqual(['-CWB VAULTS-']);
  });
});

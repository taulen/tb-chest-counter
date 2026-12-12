/**
 * Level-ups in chat (scheduler/level-milestones.ts): the message, the Dragon's
 * evolution caps, and the posting rules — each level-up once, at most one
 * message an hour with everything waiting in it, nothing from before the
 * switch went on, a verified failure retried once, an unknown outcome never
 * resent. Every send goes through a mock transport.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const logs = vi.hoisted(() => ({ warn: [] as unknown[][] }));
vi.mock('../../src/utils/logger.js', () => {
  const l = { info: () => {}, warn: (...a: unknown[]) => { logs.warn.push(a); }, debug: () => {}, error: () => {}, child: () => l };
  return { childLogger: () => l, getLogger: () => l, createLogger: () => l };
});
// The tiers come from research + the game's trees (not in a test DB): served here.
const tiers = vi.hoisted(() => ({ map: new Map<number, unknown>() }));
vi.mock('../../src/data/member-tiers.js', () => ({ getMemberTiers: () => tiers.map }));

import { getDb } from '../../src/data/database.js';
import {
  dragonMilestones,
  formatMilestonePost,
  MIN_POST_GAP_MS,
  runLevelMilestones,
  type PostEntry,
} from '../../src/scheduler/level-milestones.js';
import { MAX_POST_CHARS, type SendOutcome, type SocketSender } from '../../src/game-protocol/chat-send.js';
import { saveLevelMilestoneSettings } from '../../src/data/repositories/level-milestone-repo.js';
import { makeTestDb } from '../helpers/test-db.js';

const CLAN = 1;
const CHAT = { url: 'sendbird_group_channel_9', name: 'CWB • Carter' };
const T0 = Date.parse('2026-11-29T12:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
const MIN = 60_000;

const entry = (id: number, playerId: number, name: string, kind: PostEntry['kind'], from: number | null, to: number, at = '2026-11-29T10:00:00Z'): PostEntry =>
  ({ id, playerId, name, kind, from, to, at });

describe('level-ups — the message', () => {
  it('one line per member, the clan’s G/M/S/E/C/D order, everything in one message', () => {
    const { text, ids, members } = formatMilestonePost([
      entry(1, 10, 'taulen', 'crypts', 25, 30, '2026-11-29T10:05:00Z'),
      entry(2, 10, 'taulen', 'guardsmen', 5, 6, '2026-11-29T10:00:00Z'),
      entry(3, 11, 'jass', 'dragon', 100, 101, '2026-11-29T10:01:00Z'),
      entry(4, 12, 'Lafym', 'monsters', null, 1, '2026-11-29T10:02:00Z'),
    ]);
    expect(text).toBe([
      'Congratulations on new levels!',
      'taulen: G5 → G6, C25 → C30',
      'jass: D100 → D101',
      'Lafym: M1',
    ].join('\n'));
    expect(ids.sort()).toEqual([1, 2, 3, 4]);
    expect(members).toBe(3);
  });

  it('writes the header in the clan’s language', () => {
    expect(formatMilestonePost([entry(1, 10, 'taulen', 'guardsmen', 8, 9)], 'de').text.split('\n')[0]).toBe('Glückwunsch zu den neuen Stufen!');
  });

  it('never splits: members past the ceiling are left out and wait', () => {
    const many = Array.from({ length: 60 }, (_, i) => entry(i + 1, 100 + i, `Player number ${i}`, 'guardsmen', 7, 8, `2026-11-29T10:${String(i).padStart(2, '0')}:00Z`));
    const { text, ids } = formatMilestonePost(many);
    expect(text.length).toBeLessThanOrEqual(MAX_POST_CHARS);
    expect(ids.length).toBeGreaterThan(10);
    expect(ids.length).toBeLessThan(60);
    // The earliest seen go first.
    expect(ids).toEqual(Array.from({ length: ids.length }, (_, i) => i + 1));
  });
});

describe('level-ups — the Dragon', () => {
  const caps = [20, 50, 100, 150, 200, 250];
  const row = (playerId: number, level: number | null, at = '2026-11-29T10:00:00Z') => ({ playerId, level, at });

  it('is a milestone when it passes the level its evolution stops at (100 → 101, 150 → 151)', () => {
    expect(dragonMilestones([row(1, 100), row(1, 101)], caps)).toEqual([{ playerId: 1, kind: 'dragon', from: 100, to: 101, at: '2026-11-29T10:00:00Z' }]);
    expect(dragonMilestones([row(1, 148), row(1, 152)], caps).map((m) => m.to)).toEqual([151]);
    expect(dragonMilestones([row(1, 95), row(1, 152)], caps).map((m) => m.to)).toEqual([101, 151]);
  });

  it('is not one for a level-up inside an evolution, a missing read or another player', () => {
    expect(dragonMilestones([row(1, 99), row(1, 100)], caps)).toEqual([]);
    expect(dragonMilestones([row(1, 101), row(1, 120)], caps)).toEqual([]);
    expect(dragonMilestones([row(1, null), row(1, 101)], caps)).toEqual([]);
    expect(dragonMilestones([row(1, 100), row(2, 101)], caps)).toEqual([]);
  });
});

describe('level-ups — posting', () => {
  let cleanup: () => void;
  let sent: Array<{ channelUrl: string; text: string }>;
  let answer: SendOutcome;
  const send: SocketSender = async ({ channelUrl, text }) => {
    sent.push({ channelUrl, text });
    return answer;
  };
  const client = { suid: 'scanner', nickname: 'D4DDYLiZ', chatToken: async () => 'token' };
  const run = (now: number) => runLevelMilestones(CLAN, { client, now, send });

  const addMember = (playerId: number, name: string) => {
    const db = getDb();
    const r = db.prepare(
      `INSERT INTO members (clan_id, name, normalized_name, first_seen, last_seen, is_active, game_player_id)
       VALUES (?, ?, ?, ?, ?, 1, ?) RETURNING id`,
    ).get(CLAN, name, name.toLowerCase(), iso(T0 - 30 * 86_400_000), iso(T0), playerId) as { id: number };
    return r.id;
  };
  type Change = { from: number; to: number; at: string };
  const noChanges = (): Record<string, Change[]> => ({ guardsmen: [], specialists: [], engineers: [], monsters: [], crypts: [] });
  const setTier = (memberId: number, kind: 'guardsmen' | 'crypts', from: number, to: number, at: number) => {
    const t = (tiers.map.get(memberId) as { changes: Record<string, unknown[]> } | undefined) ?? { changes: noChanges() };
    t.changes[kind].push({ from, to, at: iso(at) });
    tiers.map.set(memberId, t);
  };
  const dragonDay = (playerId: number, gameDate: string, level: number, at: number) => {
    getDb().prepare(
      `INSERT OR REPLACE INTO game_city_snapshots (clan_id, player_id, game_date, captured_at, tech_count, buildings, hero)
       VALUES (?, ?, ?, ?, 0, '[]', ?)`,
    ).run(CLAN, playerId, gameDate, iso(at), JSON.stringify({ level, xp: 0, stage: 3 }));
  };

  beforeEach(() => {
    ({ cleanup } = makeTestDb());
    delete process.env.CHAT_SEND_DISABLED;
    tiers.map = new Map();
    sent = [];
    answer = { status: 'sent', messageId: 777 };
    getDb().prepare(
      `INSERT INTO chat_post_channels (clan_id, channel_url, custom_type, name, member_count, seen_at) VALUES (?, ?, 'publicGroup', ?, 12, ?)`,
    ).run(CLAN, CHAT.url, CHAT.name, iso(T0));
    saveLevelMilestoneSettings(CLAN, { enabled: true, channelUrl: CHAT.url, channelName: CHAT.name, language: 'en' }, iso(T0 - 2 * 3_600_000));
  });
  afterEach(() => cleanup());

  it('posts everything new in one message, then each level-up never again', async () => {
    const taulen = addMember(10, 'taulen');
    addMember(11, 'jass');
    setTier(taulen, 'guardsmen', 5, 6, T0 - 20 * MIN);
    setTier(taulen, 'crypts', 20, 25, T0 - 20 * MIN);
    dragonDay(11, '2026-11-27', 100, T0 - 30 * 3_600_000);
    dragonDay(11, '2026-11-28', 101, T0 - 10 * MIN);

    await run(T0);
    expect(sent).toEqual([{ channelUrl: CHAT.url, text: 'Congratulations on new levels!\ntaulen: G5 → G6, C20 → C25\njass: D100 → D101' }]);

    // The next scans see the same changes: nothing more goes out.
    await run(T0 + 2 * 3_600_000);
    expect(sent).toHaveLength(1);
  });

  it('sends at most one message every MIN_POST_GAP_MS (3 hours); what came up meanwhile goes in the next', async () => {
    expect(MIN_POST_GAP_MS).toBe(3 * 3_600_000);
    const taulen = addMember(10, 'taulen');
    const jass = addMember(11, 'jass');
    setTier(taulen, 'guardsmen', 5, 6, T0 - 5 * MIN);
    await run(T0);
    setTier(jass, 'guardsmen', 7, 8, T0 + 10 * MIN);
    await run(T0 + 15 * MIN);
    expect(sent).toHaveLength(1);
    await run(T0 + MIN_POST_GAP_MS + MIN);
    expect(sent.map((s) => s.text)).toEqual([
      'Congratulations on new levels!\ntaulen: G5 → G6',
      'Congratulations on new levels!\njass: G7 → G8',
    ]);
  });

  it('never posts a level-up seen before the switch went on, or one more than a day old', async () => {
    const taulen = addMember(10, 'taulen');
    setTier(taulen, 'guardsmen', 5, 6, T0 - 3 * 3_600_000);
    await run(T0);
    expect(sent).toEqual([]);
    // Switched on long ago; the level-up is 25 hours old (the scanner was down).
    tiers.map = new Map();
    const jass = addMember(11, 'jass');
    saveLevelMilestoneSettings(CLAN, { enabled: false, channelUrl: CHAT.url, channelName: CHAT.name, language: 'en' }, iso(T0 - 9 * 86_400_000));
    saveLevelMilestoneSettings(CLAN, { enabled: true, channelUrl: CHAT.url, channelName: CHAT.name, language: 'en' }, iso(T0 - 8 * 86_400_000));
    setTier(jass, 'crypts', 30, 35, T0 - 25 * 3_600_000);
    await run(T0);
    expect(sent).toEqual([]);
  });

  it('retries a refused message once, then gives up; never resends one that may have gone out', async () => {
    const taulen = addMember(10, 'taulen');
    setTier(taulen, 'guardsmen', 5, 6, T0 - 5 * MIN);
    answer = { status: 'refused', error: 'channel is frozen' };
    await run(T0);
    await run(T0 + 10 * MIN);
    await run(T0 + 20 * MIN);
    expect(sent).toHaveLength(2);
    const row = getDb().prepare('SELECT status FROM level_milestones WHERE player_id = 10').get() as { status: string };
    expect(row.status).toBe('expired');

    const jass = addMember(11, 'jass');
    setTier(jass, 'crypts', 30, 35, T0 + 25 * MIN);
    answer = { status: 'unknown', error: 'no answer' };
    await run(T0 + 30 * MIN);
    await run(T0 + 3 * 3_600_000);
    expect(sent).toHaveLength(3);
  });

  it('a connection that fell before the message went out is a record, not an alert — the next scan sends it', async () => {
    const taulen = addMember(10, 'taulen');
    setTier(taulen, 'guardsmen', 5, 6, T0 - 5 * MIN);
    answer = { status: 'refused', error: 'chat socket closed (code 1006; 2.1 s after the login; frames LOGI)', dropped: true };
    logs.warn = [];
    await run(T0);
    expect(logs.warn).toHaveLength(1);
    expect(logs.warn[0][0]).toEqual({ noAlert: true });
    expect(String(logs.warn[0][1])).toMatch(/the next scan tries again/);

    answer = { status: 'sent', messageId: 778 };
    await run(T0 + 10 * MIN);
    expect(sent.map((s) => s.text)).toEqual(['Congratulations on new levels!\ntaulen: G5 → G6', 'Congratulations on new levels!\ntaulen: G5 → G6']);
    expect((getDb().prepare('SELECT status FROM level_milestones WHERE player_id = 10').get() as { status: string }).status).toBe('posted');
  });

  it('level-ups given up after their last try always alert, a dropped connection too', async () => {
    const taulen = addMember(10, 'taulen');
    setTier(taulen, 'guardsmen', 5, 6, T0 - 5 * MIN);
    answer = { status: 'refused', error: 'chat socket closed (code 1006; no login answer, 3.0 s after connecting; no frames)', dropped: true };
    logs.warn = [];
    await run(T0);
    await run(T0 + 10 * MIN);
    expect(logs.warn).toHaveLength(2);
    expect(logs.warn[1][0]).toEqual({ resolveKey: 'level-milestones:clan:1' });
    expect(String(logs.warn[1][1])).toMatch(/1 level-up given up after 2 tries: chat socket closed/);
    expect((getDb().prepare('SELECT status FROM level_milestones WHERE player_id = 10').get() as { status: string }).status).toBe('expired');
  });

  it('posts nothing while switched off, while sending is disabled, or into a chat the account is not in', async () => {
    const taulen = addMember(10, 'taulen');
    setTier(taulen, 'guardsmen', 5, 6, T0 - 5 * MIN);
    process.env.CHAT_SEND_DISABLED = '1';
    await run(T0);
    delete process.env.CHAT_SEND_DISABLED;
    getDb().prepare('DELETE FROM chat_post_channels').run();
    await run(T0 + MIN);
    saveLevelMilestoneSettings(CLAN, { enabled: false, channelUrl: CHAT.url, channelName: CHAT.name, language: 'en' }, iso(T0));
    await run(T0 + 2 * MIN);
    expect(sent).toEqual([]);
  });
});

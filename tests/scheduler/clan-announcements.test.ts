/**
 * Clan announcements from the scanner account's own journal
 * (scheduler/clan-announcements.ts, v147): a first sweep reads back through
 * the journal, later ones stop at what the last one saw, only the clan's own
 * announcements are kept, a long sweep resumes, and My Clan lists them — with
 * the Chats page's Translate button. Ids are made up; the entry shape is the
 * one recorded on Nov 27 2026.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { getDb } from '../../src/data/database.js';
import { getJournalRead, listAnnouncements } from '../../src/data/repositories/clan-announcement-repo.js';
import {
  CHECK_EVERY_MS, PAGES_PER_RUN, PAGE_SIZE, readJournalAnnouncements, resetAnnouncementReaderForTests,
} from '../../src/scheduler/clan-announcements.js';
import { JOURNAL_CATEGORY, JOURNAL_METHOD, type JournalReply } from '../../src/game-protocol/journal.js';
import { playerIdOf } from '../../src/game-protocol/battle-report.js';
import { encodeValues, type Wire } from '../../src/game-protocol/codec.js';
import { createGameRouter } from '../../src/web/routes/game.js';
import { requireAuth, requireClanContext, SESSION_COOKIE_NAME } from '../../src/web/middleware/auth.js';
import * as userRepo from '../../src/data/repositories/user-repo.js';
import { resetTranslateForTests } from '../../src/external/translate.js';
import { makeTestDb, seedTwoClans } from '../helpers/test-db.js';

let cleanup: () => void;
beforeEach(() => { ({ cleanup } = makeTestDb()); seedTwoClans(); resetAnnouncementReaderForTests(); });
afterEach(() => cleanup());

const NOW = 1_795_800_000_000;
const NOW_S = NOW / 1000;
const SCANNER = playerIdOf(289, 28794);
const LEADER = playerIdOf(302, 20046);
const OTHER_CLAN_LEADER = playerIdOf(156, 266923);
const token = (exp: number, player = SCANNER) =>
  `eyJ0eXAiOiJKV1QifQ%3D%3D.${encodeURIComponent(Buffer.from(JSON.stringify({ aud: 'Journal', exp, name: String(player) })).toString('base64'))}.c2ln`;
const GOOD = token(NOW_S + 86_400);
const bin = (b: Buffer) => ({ $bin: b.length, hex: b.toString('hex') });
const id = (n: number) => `dddddddd-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** One journal entry as the service sends it: [entryId, unix s, cursor, type, [bin], read, …]. */
function entry(n: number, at: number, type: string, payload: Wire[]): Wire[] {
  return [id(n), at, 1_882_700_000_000_000 + n, type, [bin(encodeValues([payload]))], true, false, false, null];
}
const announcement = (n: number, at: number, author: number, text: string) =>
  entry(n, at, 'clan_announcement', ['clan_announcement', [Math.floor(author / 2 ** 32), author % 2 ** 32], text]);
const treasury = (n: number, at: number) => entry(n, at, 'treasury_buy', ['treasury_buy', [242, 146611], [0, 0], 50110, 1, 260]);

/**
 * A fake journal over `entries` (newest first): pages by the cursor the way
 * the service does. `refuse` answers a tab with an error status.
 */
function fakeJournal(entries: () => Wire[][], calls: Array<Wire[]>, refuse: string[] = []) {
  return async () => ({
    async call(method: number, args: Wire[]): Promise<JournalReply> {
      expect(method).toBe(JOURNAL_METHOD.page);
      calls.push(args);
      const [tab, cursor, , , limit] = args;
      if (refuse.includes(String(tab))) return { seq: 1, status: 5, error: 'bad category', body: null };
      const all = entries();
      const from = cursor === null ? 0 : all.findIndex((e) => e[2] === cursor) + 1;
      return { seq: 1, status: 0, error: '', body: [all.slice(from, from + Number(limit)), 0] };
    },
    close() {},
  });
}

function seedMembers(): void {
  getDb().prepare(
    "INSERT INTO members (clan_id, name, normalized_name, first_seen, last_seen, is_active, game_player_id) VALUES (1, 'Princess of Chaos', 'princess of chaos', '2026-10-01', '2026-11-29', 1, ?)",
  ).run(LEADER);
}

describe('reading announcements from the journal', () => {
  beforeEach(seedMembers);

  it('sweeps back through the journal once, keeping only the clan’s own announcements', async () => {
    const journal = [
      announcement(9, NOW_S - 600, LEADER, 'Olympus Day2\nGet your hero ready'),
      treasury(8, NOW_S - 700),
      // Still in the account's journal from the clan it was in before.
      announcement(7, NOW_S - 86_400, OTHER_CLAN_LEADER, 'Old clan: war at reset'),
      announcement(6, NOW_S - 2 * 86_400, LEADER, 'HELLO CHAOS!\nVAULTS AFTER RESET'),
    ];
    const calls: Wire[][] = [];
    const r = await readJournalAnnouncements(1, GOOD, { now: NOW, open: fakeJournal(() => journal, calls) });
    expect(r).toEqual({ note: 'announcements: 2 new, 1 from another clan skipped', tokenBad: false });
    // The newest page first (ALL tab), then the page after the last entry, which is empty: done.
    expect(calls[0]).toEqual([JOURNAL_CATEGORY.all, null, 0, false, PAGE_SIZE, null]);
    expect(calls[1][1]).toBe(1_882_700_000_000_006);
    expect(calls).toHaveLength(2);
    expect(listAnnouncements(1).map((a) => [a.author, a.headline])).toEqual([
      ['Princess of Chaos', 'Olympus Day2'],
      ['Princess of Chaos', 'VAULTS AFTER RESET'],
    ]);
    expect(getJournalRead(1)).toMatchObject({ playerId: SCANNER, stopCursor: '1882700000000009', resumeCursor: null });
    expect(listAnnouncements(2)).toEqual([]);
  });

  it('then reads every few minutes, stopping at what the last sweep saw', async () => {
    const journal = [announcement(6, NOW_S - 600, LEADER, 'First')];
    await readJournalAnnouncements(1, GOOD, { now: NOW, open: fakeJournal(() => journal, []) });

    const calls: Wire[][] = [];
    // Within CHECK_EVERY_MS: nothing asked.
    await readJournalAnnouncements(1, GOOD, { now: NOW + 60_000, open: fakeJournal(() => journal, calls) });
    expect(calls).toHaveLength(0);

    journal.unshift(treasury(8, NOW_S + 100), announcement(7, NOW_S + 60, LEADER, 'Tinman times:\nR +0'));
    const r = await readJournalAnnouncements(1, GOOD, { now: NOW + CHECK_EVERY_MS, open: fakeJournal(() => journal, calls) });
    expect(r.note).toBe('announcements: 1 new');
    expect(calls).toHaveLength(1); // one page: it reached the entry the last sweep started at
    expect(listAnnouncements(1).map((a) => a.headline)).toEqual(['Tinman times', 'First']);
    expect(getJournalRead(1).stopCursor).toBe('1882700000000008');
  });

  it('resumes a long first sweep on the next poll, and stops at the backfill limit', async () => {
    const journal: Wire[][] = [];
    const total = PAGE_SIZE * PAGES_PER_RUN + 5;
    for (let n = total; n > 0; n--) journal.push(treasury(n + 10, NOW_S - (total - n) * 60));
    journal.push(announcement(5, NOW_S - total * 60 - 60, LEADER, 'Deep in the journal'));
    journal.push(announcement(4, NOW_S - 100 * 86_400, LEADER, 'Older than the backfill'));
    const calls: Wire[][] = [];
    await readJournalAnnouncements(1, GOOD, { now: NOW, open: fakeJournal(() => journal, calls) });
    expect(calls).toHaveLength(PAGES_PER_RUN);
    expect(getJournalRead(1).resumeCursor).not.toBeNull();
    expect(listAnnouncements(1)).toEqual([]);
    // A minute later (not CHECK_EVERY_MS): an unfinished sweep goes on.
    await readJournalAnnouncements(1, GOOD, { now: NOW + 60_000, open: fakeJournal(() => journal, calls) });
    expect(listAnnouncements(1).map((a) => a.headline)).toEqual(['Deep in the journal']);
    expect(getJournalRead(1)).toMatchObject({ resumeCursor: null, stopCursor: String(1_882_700_000_000_000 + total + 10) });
  });

  it('falls back to the client’s own tab when the service refuses ALL', async () => {
    const journal = [announcement(6, NOW_S - 600, LEADER, 'First')];
    const calls: Wire[][] = [];
    await readJournalAnnouncements(1, GOOD, { now: NOW, open: fakeJournal(() => journal, calls, [JOURNAL_CATEGORY.all]) });
    expect(calls.map((c) => c[0])).toEqual([JOURNAL_CATEGORY.all, JOURNAL_CATEGORY.allButFavorite, JOURNAL_CATEGORY.allButFavorite]);
    expect(listAnnouncements(1)).toHaveLength(1);
  });

  it('starts over on another account’s journal', async () => {
    const journal = [announcement(6, NOW_S - 600, LEADER, 'First')];
    await readJournalAnnouncements(1, GOOD, { now: NOW, open: fakeJournal(() => journal, []) });
    const calls: Wire[][] = [];
    await readJournalAnnouncements(1, token(NOW_S + 86_400, playerIdOf(289, 1)), { now: NOW + 60_000, open: fakeJournal(() => journal, calls) });
    expect(calls[0][1]).toBeNull();
    expect(getJournalRead(1).playerId).toBe(playerIdOf(289, 1));
    expect(listAnnouncements(1)).toHaveLength(1); // kept once
  });

  it('asks nothing with a token that has run out, and says so', async () => {
    const calls: Wire[][] = [];
    const r = await readJournalAnnouncements(1, token(NOW_S - 10), { now: NOW, open: fakeJournal(() => [], calls) });
    expect(r.tokenBad).toBe(true);
    expect(calls).toHaveLength(0);
    expect(await readJournalAnnouncements(1, null, { now: NOW })).toEqual({ note: '', tokenBad: false });
  });

  it('keeps its place when the connection drops', async () => {
    const r = await readJournalAnnouncements(1, GOOD, {
      now: NOW,
      open: async () => ({ call: async () => { throw new Error('journal socket closed'); }, close() {} }),
    });
    expect(r).toEqual({ note: '', tokenBad: false });
    expect(getJournalRead(1).checkedAt).toBeNull();
  });
});

describe('/api/game/clan/announcements', () => {
  let app: express.Express;
  let cookies: Record<'user1' | 'user2', string>;

  beforeEach(async () => {
    seedMembers();
    const su = userRepo.createUser('su', 'Test1234!aA', 'superadmin');
    const mk = (name: string, clanId: number) => `${SESSION_COOKIE_NAME}=${userRepo.createSession(userRepo.createUser(name, 'Test1234!aA', 'user', su.id, clanId).id)}`;
    cookies = { user1: mk('u1', 1), user2: mk('u2', 2) };
    const journal = [announcement(6, NOW_S - 600, LEADER, 'Привет клан!\nХрам в 18:00')];
    await readJournalAnnouncements(1, GOOD, { now: NOW, open: fakeJournal(() => journal, []) });
    app = express();
    app.use(express.json());
    app.use('/api/game', requireAuth, requireClanContext, createGameRouter());
  });
  afterEach(() => resetTranslateForTests());

  const post = (body: object, who: keyof typeof cookies) =>
    request(app).post('/api/game/clan/announcements/translate').set('Accept', 'application/json').set('Cookie', cookies[who]).send(body);

  it('lists the clan’s own announcements', async () => {
    const r = await request(app).get('/api/game/clan/announcements').set('Accept', 'application/json').set('Cookie', cookies.user1);
    expect(r.body.announcements).toEqual([expect.objectContaining({ entryId: id(6), author: 'Princess of Chaos', headline: 'Храм в 18:00' })]);
    const other = await request(app).get('/api/game/clan/announcements').set('Accept', 'application/json').set('Cookie', cookies.user2);
    expect(other.body.announcements).toEqual([]);
  });

  it('translates one stored announcement on request — never another clan’s, never text from the request', async () => {
    const sent: string[] = [];
    resetTranslateForTests(vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const qs = new URLSearchParams(String(init?.body ?? '')).getAll('q');
      sent.push(...qs);
      return new Response(JSON.stringify(qs.map((q) => [`[${q}]`, 'ru'])), { status: 200 });
    }) as unknown as typeof fetch);
    const r = await post({ entryId: id(6), lang: 'en' }, 'user1');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ from: 'ru', text: '[Привет клан!\nХрам в 18:00]', same: false });
    expect((await post({ entryId: id(6), lang: 'en' }, 'user2')).status).toBe(404);
    expect((await post({ entryId: id(6), lang: 'xx' }, 'user1')).status).toBe(400);
    expect((await post({ text: 'translate me', lang: 'en' }, 'user1')).status).toBe(400);
    expect(sent).toEqual(['Привет клан!\nХрам в 18:00']);
  });

  it('answers 503 while the translation service refuses', async () => {
    resetTranslateForTests((async () => new Response('', { status: 429 })) as unknown as typeof fetch);
    expect((await post({ entryId: id(6), lang: 'en' }, 'user1')).status).toBe(503);
  });
});

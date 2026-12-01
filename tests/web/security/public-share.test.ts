// Security coverage for the PUBLIC share surface — the only endpoints
// reachable with NO session. Mirrors how server.ts wires them:
//   app.use('/api/public', createPublicShareApiRouter())
//   app.use(publicShareTokenHandler)          // top-level token page
// Both are mounted AHEAD of requireAuth, so anyone with the URL hits
// them. This file locks down the guarantees the audit relied on:
//   1. every route validates the share key and resolves it through the
//      share_links ledger to exactly one clan; a bad/absent/revoked key is
//      404 (never a default clan). A clan may hold several live keys.
//   2. the acting clan is pinned by the TOKEN, never by client input — a
//      ?clanId query can't pivot to another clan's data.
//   3. only safe read-only aggregates are exposed; no secrets/PII.
//   4. the external snapshot detail route refuses cross-clan ids.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

// Hero art comes from the extracted game bundles, which tests don't have:
// a hero portrait id resolves to a stand-in /game-art URL.
vi.mock('../../../src/game-art/index.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/game-art/index.js')>();
  return {
    ...real,
    heroAvatarImage: (id: number | null | undefined) => (id ? `test-hero-${id}` : null),
    gameArtUrl: (name: string, ...rest: [string?]) =>
      (name.startsWith('test-hero-') ? `/game-art/test/${name}.png` : real.gameArtUrl(name, ...rest)),
  };
});

import {
  createPublicShareApiRouter,
  publicShareTokenHandler,
} from '../../../src/web/routes/public-share.js';
import {
  getClanById,
  setClanActive,
  setClanChestTrackerSettings,
  setClanPublicUrl,
  setClanWeekStart,
} from '../../../src/data/repositories/clan-repo.js';
import {
  createShareLink,
  revokeShareLink,
  getShareLink,
} from '../../../src/data/repositories/share-link-repo.js';
import { insertSnapshot } from '../../../src/data/repositories/external-repo.js';
import { setInvitesEnabled } from '../../../src/data/repositories/account-invite-repo.js';
import { setChatCommandsEnabled } from '../../../src/data/repositories/chat-command-repo.js';
import { setClanScanAccount } from '../../../src/data/repositories/scan-account-repo.js';
import { setPlayerAvatar } from '../../../src/data/repositories/avatar-repo.js';
import { createUser } from '../../../src/data/repositories/user-repo.js';
import { sniffImage } from '../../../src/utils/image-sniff.js';
import { pngBytes } from '../../helpers/image-bytes.js';
import { makeTestDb, seedTwoClans, seedChestData } from '../../helpers/test-db.js';
import { getDb } from '../../../src/data/database.js';
import type { ScanLoop } from '../../../src/scheduler/loop.js';

const TOKEN_A = 'aAaA11'; // clan 1 — a generated token, case-sensitive
const VANITY_A = 'family'; // clan 1's second live link, an admin-chosen key
let linkIdA = 0;
const CODE_A = 'CTCODEA';
const CODE_B = 'CTCODEB';

function seedSnapshot(clanId: number, shareCode: string, playerName: string): number {
  return insertSnapshot({
    clanId,
    fetchedAt: '2026-07-10T18:00:00.000Z',
    shareCode,
    windowStart: '2026-07-04T17:00:00.000Z',
    windowEnd: '2026-07-11T17:00:00.000Z',
    durationDays: 7,
    trigger: 'scheduled',
    etag: null,
    settingsJson: null,
    players: [{ name: playerName, guardsLevel: 0, points: 100, chests: 5, categories: {} }],
    definitions: [],
  });
}

describe('public share surface (anonymous, token-gated)', () => {
  let app: express.Express;
  let cleanup: () => void;

  beforeEach(() => {
    const t = makeTestDb();
    cleanup = t.cleanup;
    seedTwoClans();
    // Distinct members per clan so we can prove the leaderboard is scoped
    // to the token's clan (Alice/Bob exist in both, but points differ by
    // clan and clan 2's rows must never surface through clan 1's token).
    seedChestData(1);
    seedChestData(2);
    // Only clan 1 gets public share links; clan 2 stays private. It holds
    // two at once, which is the point: both must resolve to the same clan.
    linkIdA = createShareLink(1, TOKEN_A, null).id;
    createShareLink(1, VANITY_A, null, { isVanity: true });

    app = express();
    app.use(express.json());
    app.use('/api/public', createPublicShareApiRouter());
    app.use(publicShareTokenHandler);
    // Stand-in for "everything else" so a non-token path has somewhere to
    // fall through to (proves publicShareTokenHandler calls next()).
    app.use((_req, res) => res.status(418).send('fell-through'));
  });

  afterEach(() => cleanup());

  // ── token validation ────────────────────────────────────────────
  describe('token validation', () => {
    const API_ROUTES = [
      '/api/public/__TOK__/clan',
      '/api/public/__TOK__/leaderboard',
      '/api/public/__TOK__/faq',
      '/api/public/__TOK__/scan-status',
      '/api/public/__TOK__/leaderboard/1/breakdown',
      '/api/public/__TOK__/external/latest',
      '/api/public/__TOK__/external/snapshots',
    ];

    it('valid token resolves for /clan and /leaderboard', async () => {
      expect((await request(app).get('/api/public/aAaA11/clan')).status).toBe(200);
      expect((await request(app).get('/api/public/aAaA11/leaderboard')).status).toBe(200);
    });

    it('unassigned but well-formed token → 404 on every API route', async () => {
      for (const tmpl of API_ROUTES) {
        const path = tmpl.replace('__TOK__', 'ZZ9zz9'); // valid format, nobody owns it
        const r = await request(app).get(path);
        expect(r.status, `${path} → ${r.status}`).toBe(404);
      }
    });

    it('malformed token (wrong length / chars) never resolves', async () => {
      // Too long and with symbols — fails SHARE_TOKEN_REGEX, so resolveShare
      // returns null before any DB hit.
      for (const bad of ['waytoolongkey', 'ab_12$', 'ab']) {
        const r = await request(app).get(`/api/public/${bad}/clan`);
        expect([400, 404], `${bad} → ${r.status}`).toContain(r.status);
      }
    });

    it('revoking one link stops it resolving and leaves the other live', async () => {
      revokeShareLink(1, linkIdA, 'disabled', null);
      expect((await request(app).get('/api/public/aAaA11/clan')).status).toBe(404);
      expect((await request(app).get(`/api/public/${VANITY_A}/clan`)).status).toBe(200);
    });

    it('a vanity key resolves in any case; a generated token only exactly', async () => {
      expect((await request(app).get('/api/public/FAMILY/clan')).status).toBe(200);
      expect((await request(app).get('/api/public/Family/clan')).status).toBe(200);
      // Lower-casing a generated token must NOT resolve — its 62^6 entropy
      // lives in the case, and a case-fold would throw most of it away.
      expect((await request(app).get('/api/public/aaaa11/clan')).status).toBe(404);
    });

    it('a reserved path is never claimed as a share key', async () => {
      // publicShareTokenHandler sits ahead of the whole routing table, so a
      // segment the app owns has to fall through rather than 404 as a bad key.
      const r = await request(app).get('/login');
      expect(r.status).toBe(418); // hit the fall-through sentinel
    });

    it('token page: valid → 200 HTML, bad → 404 HTML, non-token path falls through', async () => {
      const ok = await request(app).get('/aAaA11');
      expect(ok.status).toBe(200);
      expect(ok.text).toContain('<!DOCTYPE html>');
      expect(ok.headers['x-robots-tag']).toContain('noindex');

      const bad = await request(app).get('/ZZ9zz9'); // valid format, unowned
      expect(bad.status).toBe(404);

      const vanity = await request(app).get(`/${VANITY_A}`);
      expect(vanity.status).toBe(200);

      const notToken = await request(app).get('/some/deeper/path');
      expect(notToken.status).toBe(418); // hit the fall-through sentinel
    });
  });

  // ── /boards: the login page's list of every clan's board ─────────
  describe('/boards', () => {
    async function boards(): Promise<{ name: string; url: string }[]> {
      const r = await request(app).get('/api/public/boards');
      expect(r.status).toBe(200);
      return r.body.boards;
    }

    it('lists one link per sharing clan, vanity first, and skips clans with none', async () => {
      // Clan 1 holds a generated token AND a vanity key: the vanity one is the
      // one advertised. Clan 2 holds no link, so it isn't listed at all.
      expect(await boards()).toEqual([{ name: getClanById(1)!.name, url: `/${VANITY_A}` }]);
    });

    it('without a vanity key, picks the link visitors use most', async () => {
      const quiet = createShareLink(2, 'bBbB22', null).id;
      const busy = createShareLink(2, 'cCcC33', null).id;
      getDb().prepare('UPDATE share_links SET hit_count = ? WHERE id = ?').run(5, quiet);
      getDb().prepare('UPDATE share_links SET hit_count = ? WHERE id = ?').run(50, busy);
      const clan2 = (await boards()).find((b) => b.name === 'Clan #2');
      expect(clan2?.url).toBe('/cCcC33');
    });

    it('builds each link on the clan\'s own domain', async () => {
      setClanPublicUrl(1, 'https://sinful.day');
      expect((await boards())[0].url).toBe(`https://sinful.day/${VANITY_A}`);
    });

    it('drops revoked links and paused clans', async () => {
      const r = createShareLink(2, 'dDdD44', null);
      revokeShareLink(2, r.id, 'disabled', null);
      setClanActive(1, false);
      expect(await boards()).toEqual([]);
    });

    it('is never counted as a visit or API hit on the listed link', async () => {
      await boards();
      const link = getShareLink(1, linkIdA)!;
      expect(link.hitCount).toBe(0);
      expect(link.apiHitCount).toBe(0);
    });
  });

  // ── analytics beacon: fire-and-forget, no leak, not an API hit ───
  describe('analytics beacon', () => {
    it('always 204s and never leaks whether the token is valid', async () => {
      const ok = await request(app)
        .post('/api/public/aAaA11/beacon')
        .send({ event: 'enter', isReturning: false });
      expect(ok.status).toBe(204);
      // Unowned but well-formed token → same 204, so probing can't tell
      // a live link from a dead one.
      const unowned = await request(app)
        .post('/api/public/ZZ9zz9/beacon')
        .send({ event: 'enter', isReturning: false });
      expect(unowned.status).toBe(204);
    });

    it('folds counters into the link it was fired from, not an API hit', async () => {
      await request(app)
        .post('/api/public/aAaA11/beacon')
        .send({ event: 'enter', isReturning: false });
      await request(app)
        .post('/api/public/aAaA11/beacon')
        .send({ event: 'leave', durationMs: 5000, changedTimeframe: true });

      const link = getShareLink(1, linkIdA)!;
      expect(link.uniqueVisits).toBe(1);
      expect(link.durationSamples).toBe(1);
      expect(link.timeframeChanges).toBe(1);
      // The beacon bypasses resolveShare(), so it must NOT bump apiHitCount.
      expect(link.apiHitCount).toBe(0);
    });
  });

  // ── scan status: times only, this clan only, not an API hit ──────
  describe('/scan-status', () => {
    const IN_MS = 45 * 60_000;
    let askedFor: number[] = [];

    function appWithLoop(): express.Express {
      askedFor = [];
      const loop = {
        getClanScanSchedule(clanId: number) {
          askedFor.push(clanId);
          return { scanning: false, due: false, nextScanInMs: IN_MS };
        },
      } as unknown as ScanLoop;
      const a = express();
      a.use('/api/public', createPublicShareApiRouter(loop));
      return a;
    }

    function addSession(clanId: number, completedAt: string, status: string): void {
      getDb().prepare(
        `INSERT INTO scan_sessions (clan_id, started_at, completed_at, status, trigger_source)
         VALUES (?, ?, ?, ?, 'scheduled')`,
      ).run(clanId, completedAt, completedAt, status);
    }

    it('reports this clan\'s last COMPLETED scan and its schedule, nothing else', async () => {
      addSession(1, '2099-01-01T10:00:00.000Z', 'completed');
      // Newer, but failed: the board wasn't made whole by it.
      addSession(1, '2099-01-01T11:00:00.000Z', 'failed');
      // Another clan's newer scan must not leak through this clan's link.
      addSession(2, '2099-01-01T12:00:00.000Z', 'completed');

      const r = await request(appWithLoop()).get('/api/public/aAaA11/scan-status');
      expect(r.status).toBe(200);
      // Exact key set — the allow-list, as for /clan.
      expect(Object.keys(r.body).sort()).toEqual(['due', 'lastScanAt', 'nextScanInMs', 'scanning']);
      expect(r.body.lastScanAt).toBe('2099-01-01T10:00:00.000Z');
      // Relative, so the page never compares a time against the visitor's clock.
      expect(r.body.nextScanInMs).toBe(IN_MS);
      expect(r.body.scanning).toBe(false);
      expect(r.body.due).toBe(false);
      expect(askedFor).toEqual([1]);
    });

    it('is polled, so it never counts as an API hit', async () => {
      await request(appWithLoop()).get('/api/public/aAaA11/scan-status');
      await request(appWithLoop()).get('/api/public/aAaA11/scan-status');
      expect(getShareLink(1, linkIdA)!.apiHitCount).toBe(0);
    });

    it('without a scan loop (dashboard-only) it reports no schedule', async () => {
      const r = await request(app).get('/api/public/aAaA11/scan-status');
      expect(r.status).toBe(200);
      expect(r.body.nextScanInMs).toBeNull();
      expect(r.body.scanning).toBe(false);
      expect(r.body.due).toBe(false);
    });
  });

  // ── clan-pinning: the token, not client input, picks the clan ────
  describe('clan is pinned by the token, not by query params', () => {
    it('leaderboard returns only the token clan; ?clanId cannot pivot', async () => {
      const pinned = await request(app).get('/api/public/aAaA11/leaderboard');
      const spoofed = await request(app).get('/api/public/aAaA11/leaderboard?clanId=2');
      expect(pinned.status).toBe(200);
      expect(spoofed.status).toBe(200);
      // Identical payload regardless of the injected clanId — proves the
      // handler ignores it and uses clan.id from the token.
      expect(spoofed.body).toEqual(pinned.body);
      // Sanity: it actually returned clan-1 rows (Alice/Bob seeded there).
      const names = (pinned.body as Array<{ memberName: string }>).map((e) => e.memberName);
      expect(names).toContain('Alice');
    });
  });

  // ── the board's comparison read (its "vs last week" delta) ───────
  describe('/leaderboard?compare=1', () => {
    it('answers like any read but is not counted: one view of the board is one hit', async () => {
      const board = await request(app).get('/api/public/aAaA11/leaderboard');
      const compare = await request(app).get('/api/public/aAaA11/leaderboard?compare=1');
      expect(compare.status).toBe(200);
      expect(compare.body).toEqual(board.body);
      expect(getShareLink(1, linkIdA)!.apiHitCount).toBe(1);
    });
  });

  // ── the board's pictures: the game's hero portrait, never a photo ──
  describe('/leaderboard row pictures', () => {
    it('carries a linked member\'s in-game hero portrait, never the photo they uploaded', async () => {
      const alice = (getDb().prepare('SELECT id FROM members WHERE clan_id = 1 AND name = ?').get('Alice') as { id: number }).id;
      const now = new Date().toISOString();
      getDb().prepare('UPDATE members SET game_player_id = 777 WHERE id = ?').run(alice);
      getDb().prepare(
        `INSERT INTO game_players (clan_id, player_id, name, hero_level, hero_avatar, first_seen, last_seen)
         VALUES (1, 777, 'Alice', 150, 4, ?, ?)`,
      ).run(now, now);
      // Her own photo: the signed-in Members board shows it, the public one must not.
      const user = createUser('alice', 'Test1234!aA', 'user', undefined, 1);
      const bytes = pngBytes(512, 512);
      const photo = setPlayerAvatar(777, user.id, bytes, sniffImage(bytes)!).url;

      const r = await request(app).get('/api/public/aAaA11/leaderboard');
      expect(r.status).toBe(200);
      const rows = r.body as Array<{ memberId: number; memberName: string; hero: Record<string, unknown> | null }>;
      const row = rows.find((e) => e.memberId === alice)!;
      expect(row.hero).toMatchObject({ avatarUrl: '/game-art/test/test-hero-4.png', heroLevel: 150 });
      expect(Object.keys(row.hero!).sort()).toEqual(['avatarUrl', 'frameUrl', 'heroLevel']);
      expect(JSON.stringify(r.body)).not.toContain(photo);
      expect(JSON.stringify(r.body)).not.toContain('/api/avatars/');
      // A member not linked to a game player has no picture: the page shows the initial.
      expect(rows.find((e) => e.memberName === 'Bob')!.hero).toBeNull();
    });
  });

  // ── per-player breakdown: this clan's active members only ────────
  describe('/leaderboard/:memberId/breakdown', () => {
    const memberId = (clanId: number, name: string): number =>
      (getDb().prepare('SELECT id FROM members WHERE clan_id = ? AND name = ?').get(clanId, name) as { id: number }).id;

    it('splits the member\'s board row by source and adds up to it', async () => {
      const alice = memberId(1, 'Alice');
      const board = await request(app).get('/api/public/aAaA11/leaderboard');
      const row = (board.body as Array<{ memberId: number; totalChests: number; totalPoints: number }>)
        .find((e) => e.memberId === alice)!;

      const r = await request(app).get(`/api/public/aAaA11/leaderboard/${alice}/breakdown`);
      expect(r.status).toBe(200);
      // Exact key set — the allow-list for what an anonymous visitor gets.
      expect(Object.keys(r.body).sort()).toEqual(['game', 'memberId', 'memberName', 'sections', 'totalChests', 'totalPoints']);
      // Not linked to a game player: no game facts at all.
      expect(r.body.game).toBeNull();
      expect(Object.keys(r.body.sections[0]).sort()).toEqual(['chests', 'key', 'points', 'rows']);
      expect(Object.keys(r.body.sections[0].rows[0]).sort()).toEqual(['chests', 'points', 'source']);
      expect(r.body.memberName).toBe('Alice');
      expect(r.body.totalChests).toBe(row.totalChests);
      expect(r.body.totalPoints).toBe(row.totalPoints);
      const sources = r.body.sections.flatMap((s: { rows: { source: string }[] }) => s.rows.map((x) => x.source));
      expect(sources.sort()).toEqual(['Level 5 Crypt', 'Raid']);
    });

    it('shows a linked member\'s game facts — and only these fields', async () => {
      const alice = memberId(1, 'Alice');
      const now = new Date().toISOString();
      getDb().prepare('UPDATE members SET game_player_id = 777 WHERE id = ?').run(alice);
      getDb().prepare(
        `INSERT INTO game_players (clan_id, player_id, name, role, joined_at, in_clan, might, hero_level, city_level, vip, gold_pass, hero_avatar, city_id, first_seen, last_seen)
         VALUES (1, 777, 'Alice', 3, 1790000000, 1, 123456789, 150, 30, 12, 1, 4, 999, ?, ?)`,
      ).run(now, now);
      const r = await request(app).get(`/api/public/aAaA11/leaderboard/${alice}/breakdown`);
      expect(r.status).toBe(200);
      // Never the game's internal ids (player, city) — only what the card shows.
      // frameUrl: the portrait's frame image (a public /game-art URL), never the frame id.
      expect(Object.keys(r.body.game).sort()).toEqual(['avatarUrl', 'burning', 'cityLevel', 'frameUrl', 'goldIngots', 'goldPass', 'heroAvatar', 'heroLevel', 'inClan', 'joinedAt', 'role', 'shielded', 'vip']);
      expect(r.body.game).toMatchObject({ role: 3, cityLevel: 30, vip: 12, goldPass: true, heroLevel: 150 });
    });

    it('refuses another clan\'s member through this clan\'s token', async () => {
      // Clan 2 is private: its Alice must not be readable by id via clan 1's link.
      const foreign = memberId(2, 'Alice');
      const r = await request(app).get(`/api/public/aAaA11/leaderboard/${foreign}/breakdown`);
      expect(r.status).toBe(404);
    });

    it('refuses a member who has left, like the board does', async () => {
      const bob = memberId(1, 'Bob');
      getDb().prepare('UPDATE members SET is_active = 0 WHERE id = ?').run(bob);
      expect((await request(app).get(`/api/public/aAaA11/leaderboard/${bob}/breakdown`)).status).toBe(404);
    });

    it('400s a member id that isn\'t a positive integer', async () => {
      for (const bad of ['abc', '0', '-3', '1.5', '99999999999']) {
        const r = await request(app).get(`/api/public/aAaA11/leaderboard/${bad}/breakdown`);
        expect(r.status, `${bad} → ${r.status}`).toBe(400);
      }
    });

    it('fires on hover, so it never counts as an API hit', async () => {
      const alice = memberId(1, 'Alice');
      await request(app).get(`/api/public/aAaA11/leaderboard/${alice}/breakdown`);
      await request(app).get(`/api/public/aAaA11/leaderboard/${alice}/breakdown`);
      expect(getShareLink(1, linkIdA)!.apiHitCount).toBe(0);
    });
  });

  // ── no secret / PII leakage ──────────────────────────────────────
  describe('responses expose no secrets', () => {
    it('/clan returns only display fields, never the token or discord secret', async () => {
      setClanChestTrackerSettings(1, { shareCode: CODE_A, pollIntervalHours: 24, backfillWeeks: 0 });
      const r = await request(app).get('/api/public/aAaA11/clan');
      expect(r.status).toBe(200);
      // Exact key set, not a subset: this assertion is the allow-list. A field
      // added to the /clan payload has to be looked at and added here before it
      // can reach an anonymous visitor.
      // leaderboardGoalHistory: { from, weeklyPoints } steps only — numbers
      // the board already shows week by week; no set-at time and no who.
      // clanLogoUrl: the clan's in-game logo, a public /game-art image (or null).
      expect(Object.keys(r.body).sort()).toEqual([
        'clanLogoUrl', 'clanName', 'ctEnabled', 'gameDayRolloverUtcHour', 'leaderboardGoalHistory',
        'leaderboardWeeklyGoalPoints', 'weekStart',
      ]);
      const raw = JSON.stringify(r.body);
      expect(raw).not.toContain('aAaA11'); // the share key is not echoed
      expect(raw).not.toContain(CODE_A); // raw ct share code downgraded to boolean
      expect(r.body.ctEnabled).toBe(true);
    });
  });

  // ── FAQ: contacts are this clan's, by username only ──────────────
  describe('/faq', () => {
    function addUser(username: string, role: string, clanId: number | null, lastLogin: string | null): void {
      getDb().prepare(
        `INSERT INTO users (username, password_hash, role, clan_id, created_at, last_login)
         VALUES (?, 'salt:hash-must-not-leak', ?, ?, ?, ?)`,
      ).run(username, role, clanId, '2026-01-01T00:00:00.000Z', lastLogin);
    }

    it('names only this clan\'s signed-in admins and the site admins', async () => {
      addUser('boss', 'superadmin', null, '2026-09-01T00:00:00.000Z');
      addUser('adminold', 'admin', 1, '2026-08-01T00:00:00.000Z');
      addUser('adminnew', 'admin', 1, '2026-09-20T00:00:00.000Z');
      addUser('ghostadmin', 'admin', 1, null); // never signed in
      addUser('otherclanadmin', 'admin', 2, '2026-09-20T00:00:00.000Z');
      addUser('plainmember', 'user', 1, '2026-09-20T00:00:00.000Z');

      const r = await request(app).get('/api/public/aAaA11/faq');
      expect(r.status).toBe(200);
      // Exact key sets — the allow-list for what an anonymous visitor gets.
      expect(Object.keys(r.body).sort()).toEqual(['access', 'board', 'contacts', 'pointsGuide']);
      expect(Object.keys(r.body.access).sort()).toEqual(['bot', 'botPausedUntil', 'codeByChat', 'commands']);
      expect(Object.keys(r.body.contacts).sort()).toEqual(['clanAdmins', 'siteAdmins']);
      expect(Object.keys(r.body.board).sort()).toEqual(['goalWeeklyPoints', 'goldPass', 'guards', 'might', 'weekStart']);
      // Most recently active first.
      expect(r.body.contacts.clanAdmins).toEqual(['adminnew', 'adminold']);
      expect(r.body.contacts.siteAdmins).toEqual(['boss']);

      const raw = JSON.stringify(r.body);
      expect(raw).not.toContain('ghostadmin');
      expect(raw).not.toContain('otherclanadmin');
      expect(raw).not.toContain('plainmember');
      expect(raw).not.toContain('hash-must-not-leak');
    });

    it('404s for a token nobody owns', async () => {
      expect((await request(app).get('/api/public/ZZ9zz9/faq')).status).toBe(404);
    });

    // "Get full access" leads with the scanner account (a code by DM), not the
    // admins — but only when the clan switched that on and the page can name
    // who to message.
    describe('access: the bot first', () => {
      const off = { codeByChat: false, commands: false, bot: null, botPausedUntil: null };
      function noteScanner(): void {
        const now = new Date().toISOString();
        getDb().prepare(
          `INSERT INTO game_players (clan_id, player_id, name, first_seen, last_seen) VALUES (1, 777, 'TrackerBot', ?, ?)`,
        ).run(now, now);
        setClanScanAccount(1, 'tb:9001', 777, 'scan');
      }
      const prevDisabled = process.env.CHAT_SEND_DISABLED;
      afterEach(() => {
        if (prevDisabled === undefined) delete process.env.CHAT_SEND_DISABLED;
        else process.env.CHAT_SEND_DISABLED = prevDisabled;
      });

      it('says nothing of a bot while the clan has neither switched on', async () => {
        noteScanner();
        const r = await request(app).get('/api/public/aAaA11/faq');
        expect(r.body.access).toEqual(off);
      });

      it('names the scanner player once codes by chat are on', async () => {
        noteScanner();
        setInvitesEnabled(1, true);
        const r = await request(app).get('/api/public/aAaA11/faq');
        expect(r.body.access).toEqual({ codeByChat: true, commands: false, bot: 'TrackerBot', botPausedUntil: null });
      });

      it('says when the game has the bot muted', async () => {
        noteScanner();
        setInvitesEnabled(1, true);
        setChatCommandsEnabled(1, true);
        const until = Date.now() + 3_600_000;
        getDb().prepare('INSERT INTO chat_send_state (clan_id, paused_until, updated_at) VALUES (1, ?, ?)').run(until, new Date().toISOString());
        const r = await request(app).get('/api/public/aAaA11/faq');
        expect(r.body.access).toEqual({ codeByChat: true, commands: true, bot: 'TrackerBot', botPausedUntil: until });
      });

      it('falls back to the admins when no scan has noted the bot, or sending is off', async () => {
        setInvitesEnabled(1, true);
        expect((await request(app).get('/api/public/aAaA11/faq')).body.access).toEqual(off);
        noteScanner();
        process.env.CHAT_SEND_DISABLED = '1';
        expect((await request(app).get('/api/public/aAaA11/faq')).body.access).toEqual(off);
      });
    });

    // The FAQ used to be told which extras to explain by the opening page, which
    // could ask before its board had loaded. Now it is the server's answer, from
    // the token clan's data. (Separate cases: the might lookup is cached.)
    it('explains no board extras the clan has no data for', async () => {
      const r = await request(app).get('/api/public/aAaA11/faq');
      expect(r.body.board).toEqual({ goalWeeklyPoints: null, guards: false, might: false, goldPass: false, weekStart: 'sunday' });
    });

    // "When does a week start?" must be the clan's answer: a clan counting
    // Tinman to Tinman was told its weeks start on Sunday.
    it('states the clan\'s own week, Tinman to Tinman included', async () => {
      setClanWeekStart(1, 'ancients');
      const r = await request(app).get('/api/public/aAaA11/faq');
      expect(r.body.board.weekStart).toBe('ancients');
    });

    it('explains Might once the clan has a might snapshot', async () => {
      const alice = getDb().prepare(
        "SELECT id FROM members WHERE clan_id = 1 AND name = 'Alice'",
      ).get() as { id: number };
      getDb().prepare(
        `INSERT INTO member_snapshots (clan_id, member_id, game_date, level, power, captured_at)
         VALUES (1, ?, '2026-09-30', 210, 123456789, ?)`,
      ).run(alice.id, new Date().toISOString());

      const r = await request(app).get('/api/public/aAaA11/faq');
      expect(r.body.board.might).toBe(true);
    });
  });

  // ── external snapshot routes: gated on ct share code + no IDOR ────
  describe('external snapshot routes', () => {
    it('404 while the clan has no ChestTracker share code', async () => {
      expect((await request(app).get('/api/public/aAaA11/external/latest')).status).toBe(404);
      expect((await request(app).get('/api/public/aAaA11/external/snapshots')).status).toBe(404);
    });

    it('serves only this clan\'s snapshots and refuses another clan\'s id', async () => {
      setClanChestTrackerSettings(1, { shareCode: CODE_A, pollIntervalHours: 24, backfillWeeks: 0 });
      setClanChestTrackerSettings(2, { shareCode: CODE_B, pollIntervalHours: 24, backfillWeeks: 0 });
      seedSnapshot(1, CODE_A, 'AlicePublic');
      const foreignId = seedSnapshot(2, CODE_B, 'SecretClan2Player');

      const list = await request(app).get('/api/public/aAaA11/external/snapshots');
      expect(list.status).toBe(200);
      expect(list.body.total).toBe(1); // only clan 1's snapshot

      // Guessing clan 2's snapshot id through clan 1's token must 404 —
      // the handler compares detail.shareCode to the token clan's code.
      const idor = await request(app).get(`/api/public/aAaA11/external/snapshots/${foreignId}`);
      expect(idor.status).toBe(404);
      expect(JSON.stringify(idor.body)).not.toContain('SecretClan2Player');
    });
  });
});

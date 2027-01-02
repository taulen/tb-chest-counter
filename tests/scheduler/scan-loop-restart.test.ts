/**
 * A restart scans every clan once, soon (Dec 11 2026): a deploy used to wait
 * out each clan's own interval, leaving the between-scans work that needs a
 * kept game session idle meanwhile. The guard that makes it safe: never sooner
 * than 10 min after the clan's last scan ATTEMPT, stamped before the login —
 * so a crash loop signs in no more often than the fastest schedule.
 *
 * Each "restart" is a new ScanLoop on the same database: the in-memory state
 * is gone, only what the DB holds survives — as in a real crash. The clock is
 * faked (Date only); the per-clan scan is a fake the test releases by hand.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '../../src/data/database.js';
import { clearClanNeedsReauth, markClanNeedsReauth } from '../../src/data/repositories/clan-repo.js';
import { getLastScanAttemptAtByClan, recordScanAttempt } from '../../src/data/repositories/session-repo.js';
import { clearClanScanAccount, setClanScanAccount } from '../../src/data/repositories/scan-account-repo.js';
import { GameClient } from '../../src/game-protocol/client.js';
import { ScanLoop } from '../../src/scheduler/loop.js';
import { keepGameSession, keptGameSession, keptSessionClans } from '../../src/scheduler/event-poller.js';
import { RESTART_SCAN_DELAY_MS } from '../../src/scheduler/scan-due.js';
import type { ScanResult } from '../../src/scheduler/scan-result.js';
import { makeTestDb } from '../helpers/test-db.js';

let cleanup: () => void;
const loops: ScanLoop[] = [];
const T0 = Date.parse('2026-12-11T12:00:00.000Z');
const MIN = 60_000;
const OK: ScanResult = { success: true, chestsFound: 0, newChests: 0, errors: 0, giftsData: [], triumphalData: [] };
const tick = async (n = 3) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

beforeEach(() => {
  ({ cleanup } = makeTestDb());
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
});
afterEach(() => {
  for (const l of loops.splice(0)) l.stop();
  vi.useRealTimers();
  cleanup();
});

/** Active clans, each with its own interval in minutes, on separate accounts. */
function clans(spec: Record<number, number>): void {
  const db = getDb();
  db.prepare('UPDATE clans SET is_active = 0').run();
  for (const [id, minutes] of Object.entries(spec)) {
    db.prepare(`INSERT OR REPLACE INTO clans (id, name, slug, game_url, scan_interval_minutes, is_active, created_at)
      VALUES (?, ?, ?, 'https://totalbattle.com', ?, 1, ?)`)
      .run(Number(id), `Clan ${id}`, `clan-${id}`, minutes, new Date().toISOString());
    setClanScanAccount(Number(id), `tb:${id}`, null, 'scan');
  }
}

/** A scan the game took: a completed scan_sessions row (written after the login worked). */
function completedScan(clanId: number, startedAt: number, seconds = 10): void {
  getDb().prepare(`INSERT INTO scan_sessions (clan_id, started_at, completed_at, status, trigger_source)
    VALUES (?, ?, ?, 'completed', 'scheduled')`)
    .run(clanId, new Date(startedAt).toISOString(), new Date(startedAt + seconds * 1000).toISOString());
}

type LoopInternals = {
  running: boolean;
  nextScanAt: number | null;
  seedSchedule: (now: number) => void;
  armNext: () => void;
  runCycle: (trigger?: string, scope?: 'due' | 'all') => Promise<void>;
};

/**
 * The process starting: start()'s schedule, without the pollers it also
 * starts. Scans wait until the test opens them; `crash` leaves them hanging.
 */
function boot(opts: { cleanRestart?: boolean } = {}) {
  const started: number[] = [];
  const stampsAtStart: Array<number | undefined> = [];
  const gates = new Map<number, () => void>();
  const l = new ScanLoop({ scanIntervalMs: 90 * MIN, gameDayRolloverUtcHour: 17 } as never, undefined, {
    hasLogin: () => true,
    parallel: () => true,
    cleanRestart: opts.cleanRestart,
    scanClan: (clanId) => {
      started.push(clanId);
      // What the DB holds the moment the scan would sign in.
      stampsAtStart.push(getLastScanAttemptAtByClan().get(clanId));
      return new Promise<ScanResult>((resolve) => gates.set(clanId, () => resolve(OK)));
    },
  });
  loops.push(l);
  const s = l as unknown as LoopInternals;
  s.running = true;
  s.seedSchedule.call(l, Date.now());
  s.nextScanAt = Date.now();
  s.armNext.call(l);
  const open = async (clanId: number) => { gates.get(clanId)!(); gates.delete(clanId); await tick(); };
  /** The timer firing now (the test moves the clock there first). */
  const fire = async (): Promise<{ done: Promise<void> }> => { const done = s.runCycle.call(l, 'scheduled'); await tick(); return { done }; };
  return { l, started, stampsAtStart, open, fire };
}

const at = (ms: number) => vi.setSystemTime(ms);
const secFromT0 = (ms: number | null) => (ms === null ? null : (ms - T0) / 1000);

describe('the scan after a restart', () => {
  it('scans every clan 90 s after the restart, however recent its last completed scan', async () => {
    clans({ 2: 60, 5: 60 });
    completedScan(2, T0 - 15 * MIN); // its interval had 45 min to go
    completedScan(5, T0 - 3 * 60 * MIN); // overdue
    const { l, started, open, fire } = boot();
    expect(secFromT0(l.getNextScanAtForClan(2))).toBe(90);
    expect(secFromT0(l.getNextScanAtForClan(5))).toBe(90);
    expect(secFromT0(l.getNextScanAt())).toBe(90);
    expect(l.getDeployState().busy).toBe(false);

    at(T0 + RESTART_SCAN_DELAY_MS);
    const { done: cycle } = await fire();
    expect(started.sort()).toEqual([2, 5]);
    await open(2);
    await open(5);
    await cycle;
    // Then each on its own interval, from the restart scan.
    expect(secFromT0(l.getNextScanAtForClan(2))).toBe(90 + 60 * 60);
  });

  it('stamps the attempt before the scan signs in', async () => {
    clans({ 2: 60 });
    const { started, stampsAtStart, fire } = boot();
    at(T0 + RESTART_SCAN_DELAY_MS);
    void fire();
    await tick();
    expect(started).toEqual([2]);
    expect(stampsAtStart).toEqual([T0 + RESTART_SCAN_DELAY_MS]);
  });

  it('holds a clan whose last attempt was under 10 min ago until 10 min after it', () => {
    clans({ 2: 60, 5: 60 });
    recordScanAttempt(5, new Date(T0 - 3 * MIN)); // crashed mid-login: no scan_sessions row
    completedScan(2, T0 - 2 * MIN); // a session row alone counts too (rows from before v155)
    const { l } = boot();
    expect(secFromT0(l.getNextScanAtForClan(5))).toBe(7 * 60);
    expect(secFromT0(l.getNextScanAtForClan(2))).toBe(8 * 60);
    expect(secFromT0(l.getNextScanAt())).toBe(7 * 60);
  });

  it('a clean restart (deploy) scans at 90 s even with a recent attempt — the floor only guards crash loops', () => {
    clans({ 2: 60, 5: 60 });
    recordScanAttempt(5, new Date(T0 - 3 * MIN)); // scanned 3 min ago, then deployed
    completedScan(2, T0 - 2 * MIN);
    const { l } = boot({ cleanRestart: true }); // the marker a clean shutdown left
    expect(secFromT0(l.getNextScanAtForClan(5))).toBe(90);
    expect(secFromT0(l.getNextScanAtForClan(2))).toBe(90);
    expect(secFromT0(l.getNextScanAt())).toBe(90);
  });

  it('a crash loop signs in to the game at most once per clan every 10 min', async () => {
    clans({ 2: 60 });
    const logins: number[] = [];
    // Every scan crashes the process mid-scan; the process restarts at once,
    // every two minutes, for half an hour.
    let restartAt = T0;
    for (let i = 0; i < 15; i++, restartAt += 2 * MIN) {
      at(restartAt);
      const { l, started, fire } = boot();
      const due = l.getNextScanAt()!;
      if (due <= restartAt + 2 * MIN) {
        at(due);
        void fire(); // the scan starts … and the process dies with it
        await tick();
        if (started.length) logins.push(Date.now());
      }
      l.stop();
    }
    // At 1.5 min, then 10 min after each one — never closer.
    expect(logins.map(secFromT0)).toEqual([90, 690, 1290]);
    for (let i = 1; i < logins.length; i++) expect(logins[i] - logins[i - 1]).toBeGreaterThanOrEqual(10 * MIN);
  });

  it('a build that crashes within 90 s of starting never signs in', () => {
    clans({ 2: 60 });
    for (let i = 0; i < 20; i++) {
      at(T0 + i * MIN); // restarted every minute, dead before the timer
      const { l } = boot();
      expect(l.getNextScanAt()! - Date.now()).toBe(RESTART_SCAN_DELAY_MS);
      l.stop();
    }
    expect(getLastScanAttemptAtByClan().get(2)).toBeUndefined();
  });

  it("a chat reply's scan before the restart scan stands in for it", async () => {
    clans({ 2: 60 });
    const { l, started, open, fire } = boot();
    at(T0 + 30_000);
    l.scanForChatReply(2); // a command waited, and no game session is kept yet
    await tick();
    expect(started).toEqual([2]);
    await open(2);
    expect(secFromT0(l.getNextScanAtForClan(2))).toBe(30 + 60 * 60);

    at(T0 + RESTART_SCAN_DELAY_MS);
    await (await fire()).done;
    expect(started).toEqual([2]); // not signed in a second time
  });

  it('a clan that needs re-authentication keeps its schedule and is not scanned', async () => {
    clans({ 2: 60, 5: 60 });
    completedScan(5, T0 - 30 * MIN);
    markClanNeedsReauth(5);
    const { l, started, open, fire } = boot();
    expect(l.getNextScanAtForClan(5)).toBeNull();

    at(T0 + RESTART_SCAN_DELAY_MS);
    const { done: cycle } = await fire();
    expect(started).toEqual([2]);
    await open(2);
    await cycle;

    clearClanNeedsReauth(5);
    l.scheduleChanged();
    // Back in the rotation on its old schedule: 60 min after its last scan.
    expect(secFromT0(l.getNextScanAtForClan(5))).toBe(30 * 60 + 10);
  });

  it('with every clan logged out, nothing is scheduled', () => {
    clans({ 2: 60 });
    markClanNeedsReauth(2);
    const { l } = boot();
    expect(l.getNextScanAt()).toBeNull();
    expect(l.getDeployState()).toEqual({ busy: false, nextScanAt: null });
  });
});

describe('after the login bridge', () => {
  /** Every clan scanned once (the restart's scan, ending at T0 + 90 s), then the given ones kept a session. */
  async function scannedOnce(spec: Record<number, number>, keeping: number[]) {
    clans(spec);
    const b = boot();
    at(T0 + RESTART_SCAN_DELAY_MS);
    const { done } = await b.fire();
    for (const id of Object.keys(spec)) await b.open(Number(id));
    await done;
    b.started.length = 0;
    for (const id of keeping) keepGameSession(id, {} as never);
    return b;
  }

  it('scans again soon the clans whose kept game session its pause dropped, never within 10 min of their last attempt', async () => {
    const { l, started, open, fire } = await scannedOnce({ 2: 60, 5: 60, 6: 60 }, [2, 5]);
    recordScanAttempt(5, new Date(T0 + 27 * MIN)); // a scan of clan 5 was tried 3 min before the bridge
    at(T0 + 30 * MIN);
    expect(l.pause()).toBe(true);
    await tick();
    expect(keptSessionClans()).toEqual([]);

    at(T0 + 33 * MIN); // the bridge closes
    l.resume();
    expect(secFromT0(l.getNextScanAtForClan(2))).toBe(33 * 60 + 90);
    expect(secFromT0(l.getNextScanAtForClan(5))).toBe(37 * 60);
    // Clan 6 had no session kept: its own interval, from its scan.
    expect(secFromT0(l.getNextScanAtForClan(6))).toBe(90 + 60 * 60);
    expect(secFromT0(l.getNextScanAt())).toBe(33 * 60 + 90);

    at(T0 + 33 * MIN + RESTART_SCAN_DELAY_MS);
    const { done } = await fire();
    expect(started).toEqual([2]);
    await open(2);
    await done;
    // Then its own interval again, from that scan.
    expect(secFromT0(l.getNextScanAtForClan(2))).toBe(33 * 60 + 90 + 60 * 60);
  });

  // Jan 2 2027: two programs can use one game session, so the bridge clan is
  // read on the bridge's own while it is open.
  it('shares the bridge\'s session with its clan\'s reads while open, only for a player on that clan\'s roster', async () => {
    const { l } = await scannedOnce({ 2: 60, 5: 60 }, [2, 5]);
    const db = getDb();
    db.prepare(`INSERT INTO game_clan_info (clan_id, game_clan_id, tag, name, updated_at) VALUES (5, 9005, 'T', 'T', 'x')`).run();
    db.prepare(`INSERT INTO game_players (clan_id, player_id, name, in_clan, first_seen, last_seen) VALUES (5, 77, 'Ann', 1, 'x', 'x')`).run();
    const page = { url: 'https://g.totalbattle.com/rubens-realm1071', realmId: 1071, playerId: 77, session: 'a', accessToken: 't' };
    expect(await l.shareBridgeSession(page)).toBe(false); // no bridge open
    l.pause(5);
    await tick();
    const gate = l.pollGate();
    expect([gate.paused(5), gate.paused(2)]).toEqual([true, false]); // clan 2 is on another account
    expect(await l.shareBridgeSession({ ...page, playerId: 78 })).toBe(false); // another clan's player
    expect([gate.paused(5), gate.paused(2)]).toEqual([true, true]); // whose account is it? nobody signs in
    expect(l.allHeldByBridge()).toBe(true);
    expect(keptGameSession(5)).toBeUndefined();
    expect(await l.shareBridgeSession(page)).toBe(true);
    const client = keptGameSession(5);
    expect(client).toMatchObject({ clanId: 9005, playerId: 77, realmId: 1071 });
    expect([gate.paused(5), gate.paused(2)]).toEqual([false, false]);
    expect(l.waitsForBridge(5)).toBe(true); // read, not scanned: the other servers' addresses aren't known
    await l.shareBridgeSession(page);
    expect(keptGameSession(5)).toBe(client); // the same session keeps its client
    await l.shareBridgeSession({ ...page, session: 'b' });
    expect(keptGameSession(5)).not.toBe(client); // signed in again in the bridge
    l.resume();
    await tick();
    // The bridge's session is the account's live one: kept, and a scan on it soon.
    expect(keptSessionClans().sort()).toEqual([2, 5]);
    expect(secFromT0(l.getNextScanAtForClan(5))).toBe(90 + 10 * 60); // 10 min after its last attempt
    expect(gate.paused(2)).toBe(false);
  });

  // Jan 2 2027, user: "re-use existing active session whenever we can".
  it('scans the bridge\'s clan on the bridge\'s own session while it is open, the rest of its account waits', async () => {
    const { l, started, open, fire } = await scannedOnce({ 5: 60, 6: 60 }, [5]);
    setClanScanAccount(6, 'tb:5', null, 'scan');
    const db = getDb();
    db.prepare(`INSERT INTO game_clan_info (clan_id, game_clan_id, tag, name, updated_at) VALUES (5, 9005, 'T', 'T', 'x')`).run();
    db.prepare(`INSERT INTO game_players (clan_id, player_id, name, in_clan, first_seen, last_seen) VALUES (5, 77, 'Ann', 1, 'x', 'x')`).run();
    const last = (GameClient as unknown as { lastSignIn: Map<number, unknown> }).lastSignIn;
    last.set(77, { realmId: 1071, suid: 'tb:5', nickname: 'Ann', ratingUrl: null, servers: undefined });
    at(T0 + 90_000 + 60 * MIN);
    l.pause(5);
    await tick();
    expect([l.waitsForBridge(5), l.waitsForBridge(6)]).toEqual([true, true]);
    await l.shareBridgeSession({ url: 'https://g.totalbattle.com/rubens-realm1071', realmId: 1071, playerId: 77, session: 'a', accessToken: 't' });
    last.delete(77);
    expect([l.waitsForBridge(5), l.waitsForBridge(6)]).toEqual([false, true]);
    const { done } = await fire();
    expect(started).toEqual([5]);
    await open(5);
    await done;
    l.resume();
    expect(l.waitsForBridge(6)).toBe(false);
  });

  // Jan 2 2027: one clan's bridge used to stop every clan's scans.
  it('keeps scanning the clans on other accounts while the bridge is open, and never signs in on the bridge\'s', async () => {
    const { l, started, open, fire } = await scannedOnce({ 2: 60, 5: 60, 6: 60, 7: 60 }, [2, 5]);
    setClanScanAccount(6, 'tb:5', null, 'scan'); // on the bridge's account
    clearClanScanAccount(7); // it may be
    at(T0 + 30 * MIN);
    expect(l.pause(5)).toBe(true);
    await tick();
    expect([2, 5, 6, 7].filter((id) => l.heldByBridge(id))).toEqual([5, 6, 7]);
    expect(l.allHeldByBridge()).toBe(false);
    for (const id of [5, 6, 7]) expect(await l.triggerManualScan(id)).toMatchObject({ success: false, bridgeOpen: true });
    l.scanForChatReply(6);
    await tick();
    expect(started).toEqual([]);

    at(T0 + 90_000 + 60 * MIN); // every clan is due
    const { done } = await fire();
    expect(started).toEqual([2]);
    // The bridge closes while clan 2 scans: nothing starts over the running cycle, which re-arms at its end.
    l.resume();
    await tick();
    expect(started).toEqual([2]);
    await open(2);
    await done;
    expect(l.getNextScanAt()).not.toBeNull();
    expect(l.getNextScanAt()!).toBeLessThanOrEqual(Date.now() + RESTART_SCAN_DELAY_MS);
    const next = await fire();
    await open(5); await open(6); await open(7); // one account after another, the unknown one alone
    await next.done;
    expect(started).toEqual([2, 5, 6, 7]);
  });

  it('opens beside a running scan on another account, and is refused by one on its own — keeping an earlier hold', async () => {
    const { l, started, open } = await scannedOnce({ 2: 60, 5: 60 }, []);
    at(T0 + 30 * MIN);
    const scan = l.triggerManualScan(2);
    await tick();
    expect(started).toEqual([2]);
    expect(l.pause(5)).toBe(true);
    expect(l.pause(2)).toBe(false);
    expect([l.heldByBridge(5), l.heldByBridge(2)]).toEqual([true, false]);
    await open(2);
    expect((await scan).success).toBe(true);
  });

  // Dec 25 2026: a bridge for clan 2 dropped clan 5's session too (another
  // account), and clan 5 signed in again 10 min after its manual scan.
  it('drops only the sessions its clan\'s login supersedes: other accounts keep theirs and their schedule', async () => {
    const { l, started, open, fire } = await scannedOnce({ 2: 60, 5: 60, 6: 60, 7: 60 }, [2, 5, 6, 7]);
    setClanScanAccount(6, 'tb:2', null, 'scan'); // on the bridge clan's account
    clearClanScanAccount(7); // account not known: it may be the bridge's
    at(T0 + 30 * MIN);
    expect(l.pause(2)).toBe(true);
    await tick();
    expect(keptSessionClans()).toEqual([5]);

    at(T0 + 33 * MIN);
    l.resume();
    await tick();
    expect(keptSessionClans()).toEqual([5]);
    for (const id of [2, 6, 7]) expect(secFromT0(l.getNextScanAtForClan(id))).toBe(33 * 60 + 90);
    // Another account: its own interval, from its scan.
    expect(secFromT0(l.getNextScanAtForClan(5))).toBe(90 + 60 * 60);

    at(T0 + 33 * MIN + RESTART_SCAN_DELAY_MS);
    const { done } = await fire();
    for (const id of [2, 6, 7]) await open(id);
    await done;
    expect(started.sort()).toEqual([2, 6, 7]);
  });

  it('drops every session while the bridge clan\'s own account is not known', async () => {
    const { l } = await scannedOnce({ 2: 60, 5: 60 }, [2, 5]);
    clearClanScanAccount(2);
    at(T0 + 30 * MIN);
    l.pause(2);
    await tick();
    expect(keptSessionClans()).toEqual([]);
  });

  it('when the saved login is another clan\'s account, that clan\'s session goes too, at the resume', async () => {
    const { l } = await scannedOnce({ 2: 60, 5: 60 }, [2, 5]);
    at(T0 + 30 * MIN);
    l.pause(2);
    await tick();
    expect(keptSessionClans()).toEqual([5]);
    setClanScanAccount(2, 'tb:5', null, 'login'); // the save learned the bridge signed in on clan 5's account
    at(T0 + 33 * MIN);
    l.resume();
    await tick();
    expect(keptSessionClans()).toEqual([]);
    expect(secFromT0(l.getNextScanAtForClan(5))).toBe(33 * 60 + 90);
    expect(secFromT0(l.getNextScanAtForClan(2))).toBe(33 * 60 + 90);
  });

  it('a clan due sooner anyway keeps its time, and a resume before the drop landed still brings the rest back', async () => {
    const { l } = await scannedOnce({ 2: 60, 5: 10 }, [2, 5]);
    at(T0 + 10 * MIN);
    l.pause();
    l.resume(); // the same moment: the drop lands after it
    await tick();
    expect(secFromT0(l.getNextScanAtForClan(2))).toBe(10 * 60 + 90);
    expect(secFromT0(l.getNextScanAtForClan(5))).toBe(90 + 10 * 60); // its 10-min interval, already due
    expect(secFromT0(l.getNextScanAt())).toBe(90 + 10 * 60);
  });
});

describe('getLastScanAttemptAtByClan', () => {
  it('is the later of the stamped attempt and the newest session start, imports left out', () => {
    clans({ 2: 60, 5: 60, 6: 60 });
    recordScanAttempt(2, new Date(T0 - 5 * MIN));
    completedScan(2, T0 - 50 * MIN);
    recordScanAttempt(5, new Date(T0 - 50 * MIN));
    completedScan(5, T0 - 5 * MIN);
    getDb().prepare(`INSERT INTO scan_sessions (clan_id, started_at, completed_at, status, trigger_source)
      VALUES (6, ?, ?, 'completed', 'import')`).run(new Date(T0).toISOString(), new Date(T0).toISOString());
    const m = getLastScanAttemptAtByClan();
    expect(m.get(2)).toBe(T0 - 5 * MIN);
    expect(m.get(5)).toBe(T0 - 5 * MIN);
    expect(m.has(6)).toBe(false);
  });
});

import { Router, type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import * as chestRepo from '../../data/repositories/chest-repo.js';
import * as triumphalChestRepo from '../../data/repositories/triumphal-chest-repo.js';
import * as eventRepo from '../../data/repositories/event-repo.js';
import { goldPassForWindow } from '../../data/repositories/gold-pass-repo.js';
import { getMemberEventsOverview } from '../../data/member-events.js';
import { getEventCatalogSummary, getEventDef, hasEventWindows, isRollingEvent } from '../../config/event-catalog.js';
import { forestWeek } from '../../data/forest-week.js';
import { FOREST_EVENT_KEY } from '../../config/forest-pass.js';
import {
  getEventOccurrences,
  getEventSchedule,
  getScheduleCorrectionsView,
  saveScheduleCorrection,
} from '../../external/event-calendar.js';
import * as eventScheduleRepo from '../../data/repositories/event-schedule-repo.js';
import * as memberRepo from '../../data/repositories/member-repo.js';
import * as sessionRepo from '../../data/repositories/session-repo.js';
import * as sourcePointsRepo from '../../data/repositories/source-points-repo.js';
import * as pointsBoard from '../../data/points-board.js';
import * as triumphalPointsRepo from '../../data/repositories/triumphal-points-repo.js';
import * as reviewQueueRepo from '../../data/repositories/review-queue-repo.js';
import { logAction } from '../../data/repositories/user-repo.js';
import { requireAdmin, requireSuperAdmin } from '../middleware/auth.js';
import { loginBridge } from '../login-bridge.js';
import { AppState } from '../../models/enums.js';
import { exportCatalog } from '../../output/catalog-export.js';
import Database from 'better-sqlite3';
import { getDb, closeDb, initDatabase } from '../../data/database.js';
import type { ScanLoop } from '../../scheduler/loop.js';
import { loadConfig } from '../../config/index.js';
import { getClanById, getClanWeekStart } from '../../data/repositories/clan-repo.js';
import { clearClanScanAccount, setClanScanAccount } from '../../data/repositories/scan-account-repo.js';
import * as resourceRepo from '../../data/repositories/resource-repo.js';
import { loadSessionClaims, rewardItemIds, sumRewards } from '../../data/chest-rewards.js';
import { describeRewardItems, rewardGameNames } from '../../data/reward-items.js';
import { getGlobalScanIntervalMs, setGlobalScanIntervalMs } from '../../data/repositories/app-settings-repo.js';
import { parseBoundedInt } from '../../utils/parse-int.js';
import { cached } from '../../utils/ttl-cache.js';
import { getGoalAwaySpan, getGoalAwaySpans } from '../../data/goal-away.js';
import { ANALYTICS_CACHE_TTL_MS } from '../../data/repositories/chest-repo.js';
import * as chestSummaryRepo from '../../data/repositories/chest-summary-repo.js';
import {
  gameDateFor, daysBetweenGameDates, gameWeekWindow, gameWindow, currentGameDate,
} from '../../utils/game-day.js';
import { getScanCoverage } from '../../data/repositories/session-repo.js';
import { createPreActionBackup, listBackups, resolveBackupPath } from '../../utils/db-backup.js';
import {
  appendBackupChunk,
  finishBackupUpload,
  sendBackupUploadError,
  startBackupUpload,
  type StagedBackup,
} from '../backup-upload.js';
import { inspectBackupClans, restoreClanFromBackup } from '../../data/clan-restore.js';
import { getEntries as getLogEntries, latestEntryAt as latestLogEntryAt } from '../../utils/log-buffer.js';
import { PATCH_READERS, readPatchStatus } from '../../game-patch/status.js';
import { checkGamePatch, gamePatchCheckRunning } from '../../game-patch/watch.js';
import { clientVersionInfo } from '../../game-patch/client-version.js';
import { currentNameSpelling } from '../../game-protocol/static-data.js';
import {
  parseLeaderboardQuery,
  queryLeaderboard,
  resolveWeeklyGoal,
  buildLeaderboardFaq,
} from './leaderboard-handler.js';
import { memberTenureStart } from '../../data/performance.js';

/** The member profile's Consistency card: at most this many game days, ending today. */
const CONSISTENCY_SPAN_DAYS = 90;

function createPreImportBackup(): string {
  const dbPath = path.resolve(process.env.DB_PATH || './data/tb-chests.db');
  const backupDir = path.resolve('data', 'backups');
  fs.mkdirSync(backupDir, { recursive: true });

  getDb().pragma('wal_checkpoint(TRUNCATE)');

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupFilename = `pre-import-${timestamp}.db`;
  const backupPath = path.join(backupDir, backupFilename);
  fs.copyFileSync(dbPath, backupPath);

  return backupFilename;
}

/**
 * The game-period slot in progress for a `?period=` param — the same window the
 * Leaderboard shows for it: 17:00-reset days, the clan's own week shape (Sunday
 * or Tinman to Tinman), calendar months. Null for 'all' or anything unknown.
 * These routes used to count back a rolling 24h / 7 days / 30 days from now,
 * which was a different board from every other Weekly view.
 */
function currentPeriodWindow(period: string, clanId: number): { from: string; to: string } | null {
  return gameWindow(period, 0, loadConfig().gameDayRolloverUtcHour, getClanWeekStart(clanId));
}

export function createApiRouter(scanLoop?: ScanLoop): Router {
  const router = Router();
  // Note: all routes here already require auth (applied in server.ts)

  // GET /api/stats
  router.get('/stats', (req, res) => {
    const stats = sessionRepo.getScanStats(req.clanId ?? 1);
    res.json(stats);
  });

  // GET /api/status
  // The next-scan countdown is the clan being viewed: every clan is on its
  // own schedule (its own interval from the Clans page, else the global
  // one), so that clan's next scan is the one that means anything here. If
  // the clan is inactive, nextScanAt is null and `clanInactive` flags it so
  // the frontend can render a clear message instead of an empty header. A
  // superadmin with no clan in view sees the soonest scan of any clan.
  router.get('/status', (req, res) => {
    let nextScanAt: number | null;
    let clanInactive = false;
    let clanNeedsReauth = false;
    const isSuperadmin = req.user?.role === 'superadmin';
    // Scan-error details are operator information — non-admins (regular
    // clan members) should not see "error · Preparing Gifts tab…" in
    // their header. Filter the error out of the /status payload for
    // anyone below admin, and downgrade the state dot to 'idle' so
    // there's no error-styled UI either.
    const isAdminish = req.user?.role === 'admin' || isSuperadmin;

    if (isSuperadmin && !req.clanId) {
      nextScanAt = scanLoop?.getNextScanAt() ?? null;
    } else if (req.clanId) {
      nextScanAt = scanLoop?.getNextScanAtForClan(req.clanId) ?? null;
      // A logged-out clan is out of the rotation until its login is refreshed
      // (ScanLoop.schedule) and its Scan This Clan button is off: say so
      // rather than "inactive". Operator information, like needsReauth on the
      // Clans list.
      const viewed = getClanById(req.clanId);
      clanNeedsReauth = isAdminish && !!viewed?.needsReauth;
      // If the global timer is set but this clan's view returned null,
      // it's because the clan isn't in the active rotation — surface
      // that distinction so the UI doesn't conflate it with "scanner
      // stopped".
      if (nextScanAt === null && !viewed?.needsReauth && (scanLoop?.getNextScanAt() ?? null) !== null) {
        clanInactive = true;
      }
    } else {
      nextScanAt = null;
    }

    // Progress fields below describe the active scan, which targets one
    // clan at a time. Regular admins must only see them when their own
    // clan is the one being scanned — otherwise the header leaks "scan
    // in progress · 47 chests" from a different clan's session.
    // Superadmins see the global view since they manage the rotation.
    const rawState = scanLoop?.getState() ?? 'unknown';
    const rawError = scanLoop?.getLastScanError() ?? null;
    // Clans on different accounts scan at the same time (scan-lanes.ts): a
    // clan admin sees their own clan's scan, a superadmin every one.
    const runningClanIds = scanLoop?.getRunningClanIds() ?? [];
    const myRunning = isSuperadmin
      ? runningClanIds
      : runningClanIds.filter((id) => req.clanId !== undefined && id === req.clanId);
    const isMyError = isAdminish && (isSuperadmin
      || (rawError !== null && req.clanId !== undefined && rawError.clanId === req.clanId));

    // When another clan is mid-scan or recently errored, downgrade
    // 'scanning'/'processing'/'error' to 'idle' for this admin so the
    // status dot/text don't imply something is happening for them.
    let state = rawState;
    if (myRunning.length === 0 && (rawState === 'scanning' || rawState === 'processing')) state = 'idle';
    if (!isMyError && rawState === 'error') state = 'idle';

    // The sidebar's scan card: which clans, which phase, how long, and how far
    // the cycle is. Same visibility rule as the progress fields, applied to
    // each clan, so the gap between two clans of a cycle (the next one shown
    // as 'starting') counts too. The cycle progress stays superadmin-only: it
    // would tell a clan admin how many other clans share the instance.
    const overview = scanLoop?.getScanOverview() ?? null;
    const visible = (overview?.clans ?? []).filter((c) => isSuperadmin || c.clanId === req.clanId);
    const clans = visible.map((c) => {
      const clan = getClanById(c.clanId);
      return {
      clanId: c.clanId,
      clanName: clan?.name ?? null,
      // For tight spots: the scan card names several clans at once by code.
      clanShort: clan?.shortCode || null,
      phase: c.phase,
      elapsedMs: c.elapsedMs,
      progressMessage: c.progressMessage,
      };
    });
    const first = clans[0];
    const activity = first && overview
      ? {
        // The oldest visible scan, for one-clan readers.
        clanId: first.clanId,
        clanName: first.clanName,
        phase: first.phase,
        elapsedMs: first.elapsedMs,
        cyclePosition: isSuperadmin && overview.cycleDone !== null ? overview.cycleDone + 1 : null,
        cycleTotal: isSuperadmin ? overview.cycleTotal : null,
        // Every visible clan scanning now, and how many of the cycle are done.
        clans,
        cycleDone: isSuperadmin ? overview.cycleDone : null,
      }
      : null;

    res.json({
      state,
      scanInProgress: myRunning.length > 0,
      liveChestCount: isSuperadmin
        ? (scanLoop?.getLiveChestCount() ?? 0)
        : myRunning.reduce((n, id) => n + (scanLoop?.getLiveChestCount(id) ?? 0), 0),
      progressMessage: myRunning.length > 0 ? (scanLoop?.getProgressMessage(myRunning[0]) ?? '') : '',
      activity,
      lastScanError: isMyError ? rawError : null,
      nextScanAt: nextScanAt ? new Date(nextScanAt).toISOString() : null,
      clanInactive,
      clanNeedsReauth,
      // Every active clan's login is logged out: "Scan All Clans" is off (superadmin-only button).
      allClansNeedReauth: isSuperadmin && scanLoop ? !scanLoop.canScanAnyClan() : false,
      timestamp: new Date().toISOString(),
    });
  });

  // GET /api/admin/settings - superadmin settings snapshot
  router.get('/admin/settings', requireSuperAdmin, (_req, res) => {
    const intervalMs = scanLoop?.getScanIntervalMs() ?? getGlobalScanIntervalMs();
    res.json({
      scanIntervalMs: intervalMs,
      scanIntervalMinutes: Math.round(intervalMs / 60_000),
      liveApplied: Boolean(scanLoop),
    });
  });

  // The legacy POST /api/admin/upload-storage-state was removed in the
  // multi-clan refactor. Per-clan auth is now captured by the in-app
  // login bridge (POST /api/admin/login-session/start) which writes
  // straight to data/clans/<id>/storage-state.json. The bridge is the
  // single sign-in path; there is no manual JSON upload anymore.

  // GET /api/admin/login-session/status - is a remote-login bridge active?
  router.get('/admin/login-session/status', requireSuperAdmin, (_req, res) => {
    const status = loginBridge.status();
    res.json({
      ...status,
      scanInProgress: scanLoop?.isScanInProgress() ?? false,
      schedulerPaused: scanLoop?.isPaused() ?? false,
    });
  });

  // POST /api/admin/login-session/start - launch headless browser + open WS bridge
  // Body: { clanId? } — superadmin can pass any clan; clan admins are
  // forced to their own clan regardless of payload (we ignore the body
  // clanId for non-superadmin callers and use req.clanId instead).
  // Required so the bridge launches against the right clan's profile
  // and writes the captured cookies into that clan's storage state
  // without clobbering another clan's auth.
  router.post('/admin/login-session/start', requireAdmin, async (req, res) => {
    // If a stale bridge is lingering (e.g. user navigated away or switched tabs
    // without saving/cancelling), tear it down so this click always opens a
    // fresh session. The teardown hook calls scanLoop.resume(); the explicit
    // resume() below is idempotent insurance in case the hook isn't wired yet.
    if (loginBridge.isActive()) {
      try { await loginBridge.cancel(); } catch {}
      scanLoop?.resume();
    }
    // Another one is still launching: pausing for this one would lift that one's hold.
    if (loginBridge.isOpen()) return res.status(409).json({ error: 'Login session already active.' });
    // Resolve target clan: superadmin can target any (body.clanId);
    // anyone else is pinned to their own clan and the body is ignored.
    let clanId: number;
    if (req.user!.role === 'superadmin') {
      const requested = Number.parseInt(String(req.body?.clanId ?? ''), 10);
      clanId = Number.isFinite(requested) ? requested : (req.clanId ?? 1);
    } else {
      clanId = req.user!.clanId ?? 1;
    }
    // Only the clans that may be on this clan's account wait (loop.ts pause);
    // it refuses while one of those is scanning.
    if (scanLoop && !scanLoop.pause(clanId)) {
      return res.status(409).json({
        error: 'A scan is currently running. Wait for it to finish, then try again.',
      });
    }
    try {
      const dims = await loginBridge.start(clanId, Number(req.body?.width) || undefined);
      logAction(req.user!.id, 'login_session_start', { clanId });
      return res.json({ ok: true, clanId, ...dims });
    } catch (err) {
      // If start failed, resume the scanner so we don't leave it paused.
      scanLoop?.resume();
      return res.status(500).json({ error: String(err instanceof Error ? err.message : err) });
    }
  });

  // POST /api/admin/login-session/save - capture storage state, persist, tear down
  router.post('/admin/login-session/save', requireAdmin, async (req, res) => {
    if (!loginBridge.isActive()) {
      return res.status(409).json({ error: 'No active login session.' });
    }
    // Cross-clan guard: a clan admin can only save the session their
    // own clan owns. Superadmins can save any active session.
    if (req.user!.role !== 'superadmin') {
      const bridgeClan = loginBridge.getActiveClanId();
      if (bridgeClan !== null && bridgeClan !== req.user!.clanId) {
        return res.status(403).json({ error: 'This login session belongs to a different clan.' });
      }
    }
    try {
      const savedClanId = loginBridge.getActiveClanId();
      const result = await loginBridge.save(req.user!.id);
      // A new login sets the clan's account (the save checked it on the site
      // page); scans and the session check then only verify it. When the check
      // could not tell, the clan scans alone until it is learned (scan-lanes.ts).
      if (savedClanId !== null) {
        if (result.account) setClanScanAccount(savedClanId, result.account, null, 'login');
        else clearClanScanAccount(savedClanId);
      }
      scanLoop?.resume();
      return res.json({
        ok: true,
        cookies: result.cookies,
        hasTbAuth: result.hasTbAuth,
        hasSessionCookie: result.hasSessionCookie,
        // The scanner only needs the PTBHSSID session cookie; saving
        // already cleared the needs-reauth flag and resumed the loop, so
        // there's nothing to "restart". Report readiness off the session
        // cookie, not the raw cookie count.
        message: result.hasSessionCookie
          ? `Login saved (${result.cookies} cookies). Scans will use it automatically — no restart needed.`
          : `Saved ${result.cookies} cookies, but no Total Battle session cookie was captured. Make sure you're fully in-game, then Refresh login again.`,
      });
    } catch (err) {
      scanLoop?.resume();
      return res.status(500).json({ error: String(err instanceof Error ? err.message : err) });
    }
  });

  // POST /api/admin/login-session/cancel - tear down without saving
  router.post('/admin/login-session/cancel', requireAdmin, async (req, res) => {
    if (!loginBridge.isActive()) {
      scanLoop?.resume();
      return res.json({ ok: true, alreadyClosed: true });
    }
    if (req.user!.role !== 'superadmin') {
      const bridgeClan = loginBridge.getActiveClanId();
      if (bridgeClan !== null && bridgeClan !== req.user!.clanId) {
        return res.status(403).json({ error: 'This login session belongs to a different clan.' });
      }
    }
    try {
      await loginBridge.cancel();
      logAction(req.user!.id, 'login_session_cancel', {});
      scanLoop?.resume();
      return res.json({ ok: true });
    } catch (err) {
      scanLoop?.resume();
      return res.status(500).json({ error: String(err instanceof Error ? err.message : err) });
    }
  });

  // POST /api/admin/restart - graceful process exit so Docker restarts the container
  router.post('/admin/restart', requireSuperAdmin, (req, res) => {
    logAction(req.user!.id, 'restart_container', {});
    res.json({ ok: true, message: 'Container restarting… page will reload automatically.' });
    // Give the response time to flush before exiting
    setTimeout(() => process.exit(0), 500);
  });

  // PUT /api/admin/settings/scan-interval { scanIntervalMinutes }
  router.put('/admin/settings/scan-interval', requireSuperAdmin, (req, res) => {
    const minutes = parseBoundedInt(req.body?.scanIntervalMinutes, 5, { min: 1, max: 1440 });
    const intervalMs = minutes * 60_000;

    setGlobalScanIntervalMs(intervalMs);

    if (scanLoop) {
      scanLoop.setScanIntervalMs(intervalMs);
    }

    logAction(req.user!.id, 'update_scan_interval', { minutes, intervalMs });
    res.json({
      ok: true,
      scanIntervalMs: intervalMs,
      scanIntervalMinutes: minutes,
      liveApplied: Boolean(scanLoop),
    });
  });

  // GET /api/chests?from=&to=&member=&type=&limit=&offset=
  router.get('/chests', (req, res) => {
    const chests = chestRepo.getChests({
      from: req.query.from as string,
      to: req.query.to as string,
      memberId: req.query.member ? parseBoundedInt(req.query.member, 0, { min: 1 }) : undefined,
      chestType: req.query.type as string,
      limit: parseBoundedInt(req.query.limit, 100, { min: 1, max: 1000 }),
      offset: req.query.offset ? parseBoundedInt(req.query.offset, 0, { min: 0, max: 1000000 }) : undefined,
      clanId: req.clanId ?? 1,
    });
    res.json(chests);
  });

  // GET /api/chests/by-name/:name/members?period=daily|weekly|monthly|all
  // Drill-down: for the given chest name, return per-member tallies plus
  // headline stats (total, unique collectors, avg, first/last seen). Used
  // by the chest detail page reachable from the Analytics "All Chest
  // Types" table.
  router.get('/chests/by-name/:name/members', (req, res) => {
    const input = decodeURIComponent(String(req.params.name || '')).trim();
    if (!input) {
      return res.status(400).json({ error: 'Chest name is required' });
    }
    // Accept either the canonical chest_name or a URL-safe slug so links
    // like /#chest/rare-dragon-chest resolve without %20-encoded spaces.
    const clanId = req.clanId ?? 1;
    const name = chestRepo.resolveChestName(input, clanId);

    const period = (req.query.period as string) || 'all';
    const win = currentPeriodWindow(period, clanId);

    const result = chestRepo.getMembersByChestName(name, clanId, win?.from, win?.to);
    res.json({ period, ...result });
  });

  // GET /api/chests/by-name/:name/history?memberId=&playerName=&period=
  // Per-member history for the chest-detail expand row. Either memberId
  // (preferred) or playerName (for unassigned rows) identifies the
  // collector; the period matches the parent page's filter so the
  // expansion stays consistent with the table above it.
  router.get('/chests/by-name/:name/history', (req, res) => {
    const input = decodeURIComponent(String(req.params.name || '')).trim();
    if (!input) {
      return res.status(400).json({ error: 'Chest name is required' });
    }
    const clanId = req.clanId ?? 1;
    const name = chestRepo.resolveChestName(input, clanId);
    const memberIdRaw = req.query.memberId;
    const memberId = memberIdRaw !== undefined && memberIdRaw !== '' && memberIdRaw !== 'null'
      ? parseBoundedInt(memberIdRaw, 0, { min: 1 })
      : null;
    const playerName = memberId === null
      ? (req.query.playerName ? String(req.query.playerName) : '')
      : null;

    const period = (req.query.period as string) || 'all';
    const win = currentPeriodWindow(period, clanId);

    const records = chestRepo.getChestHistoryForChestAndMember(
      name,
      memberId,
      playerName,
      clanId,
      win?.from,
      win?.to,
    );
    res.json({ period, records });
  });

  // GET /api/chests/by-source/:source/members?period=daily|weekly|monthly|all
  // The source drill-down reached from the Analytics Breakdown card's Source
  // view: who got chests from this source. Same shape as by-name/members.
  router.get('/chests/by-source/:source/members', (req, res) => {
    const input = decodeURIComponent(String(req.params.source || '')).trim();
    if (!input) {
      return res.status(400).json({ error: 'Source is required' });
    }
    const clanId = req.clanId ?? 1;
    const source = chestRepo.resolveSourceName(input, clanId);

    const period = (req.query.period as string) || 'all';
    const win = currentPeriodWindow(period, clanId);

    const result = chestRepo.getMembersBySource(source, clanId, win?.from, win?.to);
    res.json({ period, ...result });
  });

  // GET /api/chests/by-source/:source/history?memberId=&playerName=&period=
  // Per-member records for the source-detail expand row.
  router.get('/chests/by-source/:source/history', (req, res) => {
    const input = decodeURIComponent(String(req.params.source || '')).trim();
    if (!input) {
      return res.status(400).json({ error: 'Source is required' });
    }
    const clanId = req.clanId ?? 1;
    const source = chestRepo.resolveSourceName(input, clanId);
    const memberIdRaw = req.query.memberId;
    const memberId = memberIdRaw !== undefined && memberIdRaw !== '' && memberIdRaw !== 'null'
      ? parseBoundedInt(memberIdRaw, 0, { min: 1 })
      : null;
    const playerName = memberId === null
      ? (req.query.playerName ? String(req.query.playerName) : '')
      : null;

    const period = (req.query.period as string) || 'all';
    const win = currentPeriodWindow(period, clanId);

    const records = chestRepo.getChestHistoryForSourceAndMember(
      source,
      memberId,
      playerName,
      clanId,
      win?.from,
      win?.to,
    );
    res.json({ period, records });
  });

  // GET /api/members
  //
  // Defaults to active members only — soft-deleted (is_active = 0)
  // rows are excluded so the public Members list, member-picker
  // dropdowns, and leaderboard derivatives don't render a player who
  // was removed. The Admin → Edit Members card passes
  // ?include=inactive so it can still surface removed rows behind
  // its "Show removed members" toggle.
  router.get('/members', (req, res) => {
    const includeInactive = req.query.include === 'inactive';
    const members = memberRepo.getAllMembers(!includeInactive, req.clanId ?? 1);
    members.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    res.json(members);
  });

  // GET /api/members/:idOrName
  router.get('/members/:idOrName', (req, res) => {
    const clanId = req.clanId ?? 1;
    const param = String(req.params.idOrName);
    const member = /^\d+$/.test(param)
      ? memberRepo.getMemberById(parseInt(param), clanId)
      : memberRepo.findMemberByName(decodeURIComponent(param), clanId, currentNameSpelling());
    if (!member) return res.status(404).json({ error: 'Member not found' });
    // Cross-clan access guard: if the member resolved by id belongs to a
    // different clan than the caller, refuse. Superadmins viewing clan X
    // get clanId=X from req, so this check still applies — they can't
    // peek at another clan's data without switching the active clan.
    const memberClanId = memberRepo.getMemberClanId(member.id);
    if (memberClanId !== null && memberClanId !== clanId) {
      return res.status(404).json({ error: 'Member not found' });
    }
    // Optional window, so the profile can be read for the same timeframe the
    // rest of the site uses. Omitted means all time, which is the default the
    // page lands on. An unparseable date degrades to all time rather than
    // erroring, matching /analytics/window and the leaderboard.
    const isValidIso = (v: unknown): v is string =>
      typeof v === 'string' && !Number.isNaN(new Date(v).getTime());
    const from = isValidIso(req.query.from) ? req.query.from : undefined;
    const to = isValidIso(req.query.to) ? req.query.to : undefined;

    const stats = chestRepo.getMemberStats(member.id, clanId, from, to);

    // Rank by points within the SAME window as the stats above — a rank drawn
    // from all time next to a week's chest count is two different questions
    // sharing a card. Returned with the total so the UI can show "3 / 47".
    const leaderboard = chestRepo.getLeaderboard(clanId, from, to, { includeAllMembers: true });
    const idx = leaderboard.findIndex((e) => e.memberId === member.id);
    const rank = idx >= 0 ? idx + 1 : null;
    const totalRanked = leaderboard.length;

    // The gap to the neighbours either side. "Rank 9 of 47" changes nobody's
    // behaviour; "340 points behind #8" is a knowable number of chests, and it
    // is the question a member actually opens this page with.
    //
    // Read straight off the array already in hand — no extra query, and it
    // usually hits the same 15s cache entry the leaderboard page just filled.
    // `tiedWith` exists for the tail: on a short window most of the roster sits
    // on zero, where "1,120 ahead of #40" is noise and "tied with 23 others on
    // 0" is the honest description.
    const meRow = idx >= 0 ? leaderboard[idx] : null;
    const neighbours = meRow ? {
      points: meRow.totalPoints,
      above: idx > 0 ? {
        rank: idx,
        name: leaderboard[idx - 1].memberName,
        gap: leaderboard[idx - 1].totalPoints - meRow.totalPoints,
      } : null,
      below: idx < leaderboard.length - 1 ? {
        rank: idx + 2,
        name: leaderboard[idx + 1].memberName,
        gap: meRow.totalPoints - leaderboard[idx + 1].totalPoints,
      } : null,
      tiedWith: leaderboard.filter((e) => e.totalPoints === meRow.totalPoints).length - 1,
    } : null;

    // Weekly progress is always the GAME WEEK, whatever window the page is
    // showing — the same treatment the Analytics page gives its might chart.
    // It answers "how am I doing right now", which a yearly view would bury.
    // GAME weeks (Sunday 17:00 UTC → Sunday 17:00 UTC), not a rolling 168
    // hours. The rolling form snapped to nothing, so a member's "this week"
    // here and their row on the weekly leaderboard were different windows and,
    // for most of any given week, different numbers.
    const weekStart = getClanWeekStart(clanId);
    const thisWeekWindow = gameWeekWindow(0, loadConfig().gameDayRolloverUtcHour, weekStart);
    const lastWeekWindow = gameWeekWindow(1, loadConfig().gameDayRolloverUtcHour, weekStart);
    const thisWeek = chestRepo.getMemberAggregateInRange(
      member.id, clanId, thisWeekWindow.from, thisWeekWindow.to,
    );
    const lastWeek = chestRepo.getMemberAggregateInRange(
      member.id, clanId, lastWeekWindow.from, lastWeekWindow.to,
    );
    const progress = {
      thisWeek,
      lastWeek,
      chestsDelta: thisWeek.chests - lastWeek.chests,
      pointsDelta: thisWeek.points - lastWeek.points,
    };

    // Single-day records: if this member is in the top 3 for either the
    // chest-count or points podium, include their rank + record so the
    // profile page can show a celebratory badge. Bundled into this
    // endpoint (rather than fetched separately) so the profile page
    // stays one round trip.
    const records = chestRepo.getSingleDayRecords(loadConfig().gameDayRolloverUtcHour, clanId);
    const chestRankIdx = records.byChests.findIndex((r) => r.memberId === member.id);
    const pointRankIdx = records.byPoints.findIndex((r) => r.memberId === member.id);
    const singleDayBadges = {
      bestChestDay: chestRankIdx >= 0 ? {
        rank: chestRankIdx + 1,
        value: records.byChests[chestRankIdx].value,
        date: records.byChests[chestRankIdx].date,
      } : null,
      bestPointDay: pointRankIdx >= 0 ? {
        rank: pointRankIdx + 1,
        value: records.byPoints[pointRankIdx].value,
        date: records.byPoints[pointRankIdx].date,
      } : null,
    };

    // Triumphal totals. Bundled into the member-detail response so
    // the page can render a Triumphal-points headline next to the
    // regular Points one without a second round trip. Matches the
    // same per-chest points math as the global Triumphals page so
    // the two views can never disagree.
    const triumphalStats = triumphalChestRepo.getMemberStats(member.id, clanId);

    // Ninety game days of the member's own daily figures, for the consistency
    // card. Always this span regardless of the page's timeframe: the question
    // it answers is "am I improving against MYSELF", which needs a fixed
    // baseline rather than one that moves with the selector. It starts no
    // earlier than the member's first day in the clan: the days before they
    // joined counted as empty days, so a member here 38 days read "37 of 90",
    // and their median day was 0, which hid the last-7-days verdict.
    const rolloverHour = loadConfig().gameDayRolloverUtcHour;
    const seriesTo = currentGameDate(rolloverHour);
    const seriesFromDate = new Date(`${seriesTo}T00:00:00Z`);
    seriesFromDate.setUTCDate(seriesFromDate.getUTCDate() - (CONSISTENCY_SPAN_DAYS - 1));
    const tenureStart = memberTenureStart(clanId, member.id, rolloverHour);
    const spanFrom = seriesFromDate.toISOString().slice(0, 10);
    const seriesFrom = tenureStart && tenureStart > spanFrom && tenureStart <= seriesTo ? tenureStart : spanFrom;
    const dailySeries = chestSummaryRepo.getMemberDailySeries(
      clanId, member.id, seriesFrom, seriesTo,
    );

    const sourceMix = chestRepo.getMemberSourceMix(
      member.id, clanId,
      from ? new Date(from).getTime() : undefined,
      to ? new Date(to).getTime() : undefined,
    );

    res.json({
      ...member, stats, rank, totalRanked, neighbours, progress,
      singleDayBadges, triumphalStats,
      // seriesSinceJoin: the card starts at their first day here, not the full span.
      dailySeries, seriesFrom, seriesTo, seriesSinceJoin: seriesFrom !== spanFrom, sourceMix,
      // Time out of the clan before the current stint: the profile judges a
      // partway joiner on their own goal, as the board does (data/goal-away.ts).
      away: getGoalAwaySpan(clanId, member.id),
    });
  });

  // GET /api/members/:id/chests?limit=&offset=&from=&to=
  router.get('/members/:id/chests', (req, res) => {
    const memberId = parseBoundedInt(req.params.id, 0, { min: 1 });
    const limit = parseBoundedInt(req.query.limit, 25, { min: 1, max: 500 });
    const offset = parseBoundedInt(req.query.offset, 0, { min: 0 });
    const from = req.query.from as string | undefined;
    const to = req.query.to as string | undefined;

    // Cross-clan access guard. Member-id-scoped queries don't need a
    // clan_id WHERE clause (member already implies a clan), but we must
    // refuse to expose another clan's member to this caller.
    const memberClanId = memberRepo.getMemberClanId(memberId);
    if (memberClanId !== null && memberClanId !== (req.clanId ?? 1)) {
      return res.status(404).json({ error: 'Member not found' });
    }

    const clanId = req.clanId ?? 1;
    const chests = chestRepo.getChestsByMember(memberId, clanId, from, to, limit, offset);
    const total = chestRepo.countChestsByMember(memberId, clanId, from, to);
    res.json({ chests, total, limit, offset });
  });

  // GET /api/members/:id/events — the profile's Events card: Tin Man standings
  // and each event's recent runs with this member's points and clan rank.
  // See data/member-events.ts. Same cross-clan guard as /chests.
  router.get('/members/:id/events', async (req, res) => {
    const memberId = parseBoundedInt(req.params.id, 0, { min: 1 });
    const clanId = req.clanId ?? 1;
    if (!memberId || !memberRepo.getMemberById(memberId, clanId)) {
      return res.status(404).json({ error: 'Member not found' });
    }
    res.json(await getMemberEventsOverview(clanId, memberId, loadConfig().gameDayRolloverUtcHour));
  });

  // GET /api/members/:id/triumphal-chests?limit=&offset=&from=&to=
  //
  // Triumphal twin of /chests above — drives the "Triumphal Chests"
  // tab on the member detail page. Same cross-clan guard. Triumphals
  // never carry points so the response is just the rows.
  router.get('/members/:id/triumphal-chests', (req, res) => {
    const memberId = parseBoundedInt(req.params.id, 0, { min: 1 });
    const limit = parseBoundedInt(req.query.limit, 25, { min: 1, max: 500 });
    const offset = parseBoundedInt(req.query.offset, 0, { min: 0 });
    const from = req.query.from as string | undefined;
    const to = req.query.to as string | undefined;

    const memberClanId = memberRepo.getMemberClanId(memberId);
    if (memberClanId !== null && memberClanId !== (req.clanId ?? 1)) {
      return res.status(404).json({ error: 'Member not found' });
    }

    const clanId = req.clanId ?? 1;
    const chests = triumphalChestRepo.getChestsByMember(memberId, clanId, from, to, limit, offset);
    const total = triumphalChestRepo.countChestsByMember(memberId, clanId, from, to);
    res.json({ chests, total, limit, offset });
  });

  // GET /api/leaderboard?from=ISO&to=ISO
  //
  // The frontend computes the exact UTC bounds from its period+anchor
  // state (so shareable URLs stay absolute — an April 2026 link still
  // points to April 2026 next year) and passes them here. The backend
  // is pure window filtering: either an explicit [from, to) or no
  // filter for the all-time view.
  router.get('/leaderboard', (req, res) => {
    const params = parseLeaderboardQuery(req);
    const rows = queryLeaderboard(req.clanId ?? 1, params);

    // ?format=csv — the honest escape hatch for every one-off analysis this app
    // will never build. Same query, same window, same exclusions as the board on
    // screen, so a spreadsheet and the page can never disagree.
    //
    // Deliberately NOT on the public share route: that endpoint answers to an
    // unauthenticated token, and a whole-roster download is a different thing
    // from a leaderboard someone can read.
    if (req.query.format === 'csv') {
      const escape = (v: unknown): string => {
        if (v == null) return '';
        const str = String(v);
        return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
      };
      // Frozen header: something out there will be parsing this by column.
      const header = 'rank,member,chests,points,might,hero_level\n';
      const body = rows.map((r) => [
        r.rank, r.memberName, r.totalChests, r.totalPoints,
        r.might ?? '', r.heroLevel ?? '',
      ].map(escape).join(',')).join('\n');
      // Name the window in the filename, so three downloads in a folder are
      // still tellable apart a week later.
      const stamp = params.from ? `${params.from.slice(0, 10)}_${(params.to ?? '').slice(0, 10)}` : 'all-time';
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="leaderboard_${stamp}.csv"`);
      res.send(header + body + '\n');
      return;
    }

    res.json(rows);
  });

  // GET /api/leaderboard/goal
  //
  // Deliberately a second call rather than a field on /api/leaderboard: that
  // route answers with a bare ARRAY and the Dashboard's "Weekly Top Contributors"
  // card consumes it as one. Wrapping it in an object to make room for the goal
  // would break that caller silently, for a value that changes about once a
  // quarter — so the goal gets its own tiny endpoint and the page fetches both in
  // parallel.
  //
  // Twin of the `leaderboardWeeklyGoalPoints` field on the public-share /clan
  // response; both go through resolveWeeklyGoalPoints so an unconfigured or
  // switched-off goal reads as null on either surface.
  router.get('/leaderboard/goal', (req, res) => {
    const clan = getClanById(req.clanId ?? 1);
    // `history` carries every earlier goal, so a past week on the board is
    // coloured against the goal it was played under (lib/weekly-goal.js).
    res.json(resolveWeeklyGoal(clan));
  });

  // GET /api/leaderboard/faq — the FAQ modal's points-per-chest table and the
  // clan's contacts. Twin of the public /api/public/:token/faq; both go through
  // buildLeaderboardFaq.
  router.get('/leaderboard/faq', (req, res) => {
    res.json(buildLeaderboardFaq(req.clanId ?? 1));
  });

  // ── Triumphal Gifts ────────────────────────────────────────────────
  // Bookkeeping-only endpoints. Triumphal chests live in their own
  // table, never count toward points, and don't appear in any normal
  // leaderboard / stats / export. Three GETs power the dedicated page.

  const isValidIso = (s: string | undefined): s is string =>
    !!s && !Number.isNaN(new Date(s).getTime());

  router.get('/triumphal/leaderboard', (req, res) => {
    const fromParam = typeof req.query.from === 'string' ? req.query.from : undefined;
    const toParam = typeof req.query.to === 'string' ? req.query.to : undefined;
    const from = isValidIso(fromParam) ? fromParam : undefined;
    const to = isValidIso(toParam) ? toParam : undefined;
    res.json(triumphalChestRepo.getLeaderboardForClan(req.clanId ?? 1, from, to));
  });

  router.get('/triumphal/chests', (req, res) => {
    const fromParam = typeof req.query.from === 'string' ? req.query.from : undefined;
    const toParam = typeof req.query.to === 'string' ? req.query.to : undefined;
    const from = isValidIso(fromParam) ? fromParam : undefined;
    const to = isValidIso(toParam) ? toParam : undefined;
    const limit = parseBoundedInt(req.query.limit, 100, { min: 1, max: 1000 });
    const memberIdParam = req.query.memberId !== undefined
      ? parseBoundedInt(req.query.memberId, 0, { min: 1 })
      : 0;
    const memberId = memberIdParam > 0 ? memberIdParam : undefined;
    res.json(triumphalChestRepo.getRecent(req.clanId ?? 1, limit, from, to, memberId));
  });

  router.get('/triumphal/stats', (req, res) => {
    const fromParam = typeof req.query.from === 'string' ? req.query.from : undefined;
    const toParam = typeof req.query.to === 'string' ? req.query.to : undefined;
    const from = isValidIso(fromParam) ? fromParam : undefined;
    const to = isValidIso(toParam) ? toParam : undefined;
    res.json(triumphalChestRepo.getStats(req.clanId ?? 1, from, to));
  });

  // ── Events ─────────────────────────────────────────────────────────
  // Read-only, all-roles, per-clan. The catalog (chest → event mapping)
  // is static; per-event data is aggregated from chest_records over the
  // ISO [from, to] game window (omit both for all-time).

  // GET /api/events — the event catalog for the sub-tab bar, each enriched
  // with a "next occurrence" schedule tag from the calendar feed (null for
  // events with no schedule, e.g. Citadels and Heroics, or when the feed is down).
  // A rolling-cycle event (Triumphal) is never "next" and never flagged live —
  // it always is — so it carries endsAt: when the current cycle resets.
  router.get('/events', async (req, res) => {
    const clanId = req.clanId ?? 1;
    // A Seasonal Kingdom clan's own events (Gifts of the Forest) are its tabs only.
    const summary = getEventCatalogSummary({ seasonalKingdom: !!getClanById(clanId)?.seasonalKingdom });
    const events = await Promise.all(
      summary.map(async (e) => {
        try {
          const { next, live, cycleEndsAt } = await getEventSchedule(e.key, clanId);
          return {
            ...e,
            nextFrom: next?.from ?? null,
            nextLabel: next?.label ?? null,
            live,
            endsAt: cycleEndsAt,
          };
        } catch {
          return { ...e, nextFrom: null, nextLabel: null, live: false, endsAt: null };
        }
      }),
    );
    res.json({ events });
  });

  // GET /api/events/:key/occurrences — per-occurrence timeframe windows for
  // the event's selector, newest first. Events with a calendar mapping
  // (Ancients, Ragnarok, Olympus, Dark Omens, Runics) return mode:'occurrences';
  // a rolling-cycle event (Triumphal) returns mode:'cycle' — same windows, but
  // the page skips the per-window "live" marker since the newest cycle always
  // is. Anything else (Citadels, Heroics) returns mode:'fixed' so the page keeps
  // the classic Weekly/Monthly selector. A feed outage returns an empty list
  // (unavailable:true) which the page also treats as the fixed fallback.
  router.get('/events/:key/occurrences', async (req, res) => {
    const key = String(req.params.key || '').trim();
    const def = getEventDef(key);
    if (!def) return res.status(404).json({ error: 'Unknown event' });
    const mode = isRollingEvent(def) ? 'cycle' : 'occurrences';
    if (!hasEventWindows(def)) {
      return res.json({ mode: 'fixed', occurrences: [] });
    }
    try {
      const occurrences = await getEventOccurrences(key, req.clanId ?? 1);
      // Runs with pasted standings carry the day those are filed under
      // (routes/tinman.ts) as scoresDate. Ancients: its Tinman day (the Rise of
      // the Ancients game day, i.e. the run's last one), also kept as
      // tinmanDate. Olympus, Ragnarok and Dark Omens: the first game day — the
      // last would lie in the future for most of a live run, and a paste can't
      // be filed there.
      if (key === 'ancients' || key === 'olympus' || key === 'ragnarok' || key === 'dark-omens') {
        const rollover = loadConfig().gameDayRolloverUtcHour;
        // The next Ancients run, so its targets can be set before it starts.
        const next = key === 'ancients' ? (await getEventSchedule(key, req.clanId ?? 1)).next : null;
        res.json({
          mode,
          nextRun: next ? { label: next.label, scoresDate: gameDateFor(Date.parse(next.resetAt) - 1, rollover) } : null,
          occurrences: occurrences.map((o) => {
            if (key !== 'ancients') return { ...o, scoresDate: gameDateFor(Date.parse(o.from), rollover) };
            const tinmanDate = gameDateFor(Date.parse(o.resetAt) - 1, rollover);
            return { ...o, tinmanDate, scoresDate: tinmanDate };
          }),
        });
        return;
      }
      res.json({ mode, occurrences });
    } catch {
      res.json({ mode, occurrences: [], unavailable: true });
    }
  });

  // GET /api/events/:key/series?limit=8 — the same event, run over run.
  //
  // "How does this cycle compare to the last one" is the question a leader
  // actually has about an event, and every calendar-window delta answers it
  // with noise: a week containing Ragnarok against a week that doesn't is not a
  // comparison, it is a coincidence of the calendar. Only occurrence-to-
  // occurrence is honest.
  //
  // Server-side and capped. Done on the client this would be N round trips and
  // N cache entries; here it is one of each, and the cap stops a clan with a
  // year of history asking for fifty aggregations to draw eight bars.
  router.get('/events/:key/series', async (req, res) => {
    const key = String(req.params.key || '').trim();
    const def = getEventDef(key);
    if (!def) return res.status(404).json({ error: 'Unknown event' });
    const limit = parseBoundedInt(req.query.limit, 8, { min: 2, max: 20 });
    const clanId = req.clanId ?? 1;

    // A schedule-less event (Citadels, Heroics) has no occurrences to compare,
    // and neither does a clan whose calendar feed is down. Both answer with an
    // empty series rather than an error — the card simply doesn't draw.
    if (!hasEventWindows(def)) {
      return res.json({ mode: 'fixed', runs: [] });
    }
    const mode = isRollingEvent(def) ? 'cycle' : 'occurrences';
    // An event that gives no chests (the Seasonal Kingdom's tournaments) would
    // only chart a row of empty bars: no series, so no card.
    if (!def.rules.length) return res.json({ mode, runs: [] });

    let occurrences;
    try {
      occurrences = await getEventOccurrences(key, clanId);
    } catch {
      return res.json({ mode, runs: [], unavailable: true });
    }

    const recent = occurrences.slice(0, limit);
    const runs = recent.map((occ) => {
      const breakdown = eventRepo.getEventBreakdown(key, clanId, occ.from, occ.to);
      return {
        label: occ.label,
        from: occ.from,
        to: occ.to,
        isCurrent: !!occ.isCurrent,
        // Reconstructed from the event's cadence rather than read from the
        // calendar feed (which only reaches ~a month back) — the chart says so.
        estimated: !!occ.estimated,
        // Null rather than 0 for a run with no data at all: the event may
        // predate this clan's history, and drawing that as a zero says the
        // clan turned up and scored nothing.
        chests: breakdown ? breakdown.totalChests : null,
        points: breakdown ? breakdown.totalPoints : null,
        participants: breakdown ? breakdown.uniqueParticipants : null,
      };
    }).reverse();

    res.json({ mode, runs });
  });

  // GET /api/events/:key?from=&to= — one event's per-player breakdown.
  router.get('/events/:key', async (req, res) => {
    const fromParam = typeof req.query.from === 'string' ? req.query.from : undefined;
    const toParam = typeof req.query.to === 'string' ? req.query.to : undefined;
    const from = isValidIso(fromParam) ? fromParam : undefined;
    const to = isValidIso(toParam) ? toParam : undefined;
    const key = String(req.params.key || '').trim();
    const clanId = req.clanId ?? 1;
    const result = eventRepo.getEventBreakdown(key, clanId, from, to);
    if (!result) return res.status(404).json({ error: 'Unknown event' });
    // Gifts of the Forest: the store's weekly limit and each member's Magic
    // Seeds for the window, a full week judged only on one of the game's runs.
    if (key === FOREST_EVENT_KEY) {
      const runs = from && to ? await getEventOccurrences(key, clanId).catch(() => []) : [];
      const isRun = runs.some((o) => o.from === from && o.to === to);
      return res.json({
        ...result,
        forest: forestWeek(clanId, loadConfig().gameDayRolloverUtcHour, { from, to, isRun }),
      });
    }
    // The Triumphal tab marks who held a Gold Pass in the cycle on screen, as
    // the game reported it: anyone whose record showed it inside the window.
    // `basis` says how much of the window the game history covers.
    if (key === 'triumphal' && from && to) {
      const pass = goldPassForWindow(req.clanId ?? 1, from, to);
      return res.json({
        ...result,
        goldPass: { basis: pass.basis, memberIds: [...pass.memberIds] },
      });
    }
    res.json(result);
  });

  // GET /api/events/:key/member/:memberId?from=&to= — one member's chest
  // breakdown within an event (for the expandable participant row).
  router.get('/events/:key/member/:memberId', (req, res) => {
    const memberId = parseBoundedInt(req.params.memberId, 0, { min: 1 });
    if (!memberId) return res.status(400).json({ error: 'Invalid member id' });
    const fromParam = typeof req.query.from === 'string' ? req.query.from : undefined;
    const toParam = typeof req.query.to === 'string' ? req.query.to : undefined;
    const from = isValidIso(fromParam) ? fromParam : undefined;
    const to = isValidIso(toParam) ? toParam : undefined;
    const rows = eventRepo.getEventMemberDetail(
      String(req.params.key || '').trim(),
      req.clanId ?? 1,
      memberId,
      from,
      to,
    );
    res.json({ rows });
  });

  // Scan-error text/phase are operator information: GET /status already
  // strips lastScanError from non-admins (see the isAdminish gate there).
  // The session rows carry the same errorMessage/errorPhase, so redact
  // them for non-admins here too, keeping the two surfaces consistent.
  // (Counts, timestamps and status stay visible so members still see
  // scan history.)
  const redactSessionErrors = <T extends { errorMessage: string | null; errorPhase: string | null }>(
    session: T,
    isAdminish: boolean,
  ): T => (isAdminish ? session : { ...session, errorMessage: null, errorPhase: null });

  // GET /api/sessions — the Scan History list. Each scan carries
  // `resourceRows`: the Clan Capital ledger rows it recorded (v134).
  router.get('/sessions', (req, res) => {
    const limit = parseBoundedInt(req.query.limit, 20, { min: 1, max: 500 });
    const isAdminish = req.user?.role === 'admin' || req.user?.role === 'superadmin';
    const sessions = sessionRepo.getRecentSessions(limit, req.clanId ?? 1);
    res.json(sessions.map((s) => redactSessionErrors(s, isAdminish)));
  });

  // GET /api/sessions/:id - return one session along with the chest records
  // captured during it, the Clan Capital ledger rows it recorded (`ledger`:
  // per resource and direction), and what opening its chests paid out
  // (`rewards`: chests opened + totals — resources, speedup time, item
  // counts; null for a scan that opened nothing through the protocol). Used
  // by the Scan History detail view.
  router.get('/sessions/:id', async (req, res) => {
    const id = parseBoundedInt(req.params.id, 0, { min: 1 });
    if (!id) {
      return res.status(400).json({ error: 'Invalid session id' });
    }
    const clanId = req.clanId ?? 1;
    const session = sessionRepo.getSessionById(id, clanId);
    if (!session) {
      return res.status(404).json({ error: 'Session not found' });
    }
    const isAdminish = req.user?.role === 'admin' || req.user?.role === 'superadmin';
    const chests = chestRepo.getChestsBySession(id, clanId);
    const triumphalChests = triumphalChestRepo.getBySession(id, clanId);
    const claims = loadSessionClaims(clanId, [id], session.startedAt).get(id) ?? [];
    const names = claims.length ? await rewardGameNames() : null;
    const rewards = claims.length ? sumRewards(claims, names?.items ?? {}) : null;
    const items = rewards ? await describeRewardItems(rewardItemIds(rewards.totals), names) : {};
    const ledger = resourceRepo.getSessionLedgerSummary(id, clanId);
    res.json({ session: redactSessionErrors(session, isAdminish), chests, triumphalChests, ledger, rewards, items });
  });

  // DELETE /api/sessions/:id - remove a scan session and all chests it produced
  // (superadmin only). Used when a scan recorded chests that were never
  // actually claimed (e.g. another browser kicked the game session mid-scan,
  // so the claim step silently failed but the rows were still inserted).
  router.delete('/sessions/:id', requireSuperAdmin, (req, res) => {
    const id = parseBoundedInt(req.params.id, 0, { min: 1 });
    if (!id) {
      return res.status(400).json({ error: 'Invalid session id' });
    }
    const session = sessionRepo.getSessionById(id, req.clanId ?? 1);
    if (!session) {
      return res.status(404).json({ error: 'Session not found' });
    }
    const deletedChests = chestRepo.deleteChestsBySession(id, req.clanId ?? 1);
    const deletedTriumphals = triumphalChestRepo.deleteBySession(id, req.clanId ?? 1);
    const deletedSessions = sessionRepo.deleteSessionById(id, req.clanId ?? 1);
    logAction(req.user!.id, 'delete_scan_session', {
      sessionId: id,
      startedAt: session.startedAt,
      deletedChests,
      deletedTriumphals,
      deletedSessions,
    });
    res.json({ ok: true, deletedChests, deletedTriumphals, deletedSessions });
  });

  // POST /api/scan - trigger manual scan (superadmin only)
  // Returns immediately with { started: true } and lets the scan run in
  // the background. A scan takes several minutes, longer than most browsers
  // and reverse proxies will hold an idle HTTP connection. The frontend
  // polls /api/status to know when it's done.
  router.post('/scan', requireSuperAdmin, (req, res) => {
    if (!scanLoop) {
      return res.status(503).json({ error: 'Scanner not available' });
    }
    // Two manual-scan modes:
    //   - default: scope to the clan the superadmin currently has selected
    //     in the dropdown (req.clanId resolves via the session's active
    //     clan).
    //   - { allClans: true }: iterate every active clan, same path the
    //     scheduled cycle uses. Useful when the operator wants to refresh
    //     every clan outside the normal interval.
    const allClans = req.body?.allClans === true;
    const targetClanId = req.clanId ?? undefined;

    // Clans scan in lanes (scan-lanes.ts): a clan already scanning or queued
    // is refused; any other clan queues on its account's lane and starts as
    // soon as that lane is free. "Scan All Clans" is refused while a cycle runs.
    if (allClans ? scanLoop.isCycleRunning() : (targetClanId !== undefined && scanLoop.isClanScanQueuedOrRunning(targetClanId))) {
      return res.status(409).json({ error: 'A scan is already in progress', alreadyRunning: true });
    }
    // Its scan would sign in to the account someone is playing on in the login bridge.
    if (allClans ? scanLoop.allHeldByBridge() : (targetClanId !== undefined && scanLoop.waitsForBridge(targetClanId))) {
      return res.status(409).json({ error: 'The login bridge is open on this clan\'s account — its scans wait until it closes', bridgeOpen: true });
    }
    // A clan known to be logged out can only fail (its scans are off until
    // the login is refreshed; the buttons are disabled, this is the backstop).
    if (allClans ? !scanLoop.canScanAnyClan() : (targetClanId !== undefined && getClanById(targetClanId)?.needsReauth)) {
      return res.status(409).json({ error: 'The saved Total Battle login has expired — refresh it under Clans first', needsReauth: true });
    }

    logAction(req.user!.id, 'trigger_manual_scan', {
      username: req.user!.username,
      mode: allClans ? 'all-clans' : 'single-clan',
      clanId: allClans ? null : targetClanId ?? null,
    });

    if (allClans) {
      scanLoop.triggerManualScanAllClans().catch((err) => {
        console.error('Manual scan-all failed in background:', err);
      });
      res.json({ started: true, mode: 'all-clans' });
      return;
    }

    scanLoop.triggerManualScan(targetClanId).catch((err) => {
      console.error('Manual scan failed in background:', err);
    });
    res.json({ started: true, mode: 'single-clan', clanId: targetClanId ?? null });
  });

  // POST /api/admin/clear-last-scan-error — dismiss the header error badge
  // without waiting for the next successful scan to wipe it.
  //
  // Superadmin-only to match the System page (the sole caller, gated
  // superadmin client-side). A clan admin curl'ing this would only
  // clear a cosmetic flag — no data exposure — but the inconsistent
  // gate is the kind of thing security audits flag, so keep it tight.
  router.post('/admin/clear-last-scan-error', requireSuperAdmin, (req, res) => {
    if (!scanLoop) {
      return res.status(503).json({ error: 'Scanner not available' });
    }
    const prev = scanLoop.getLastScanError();
    scanLoop.clearLastScanError();
    if (prev) {
      logAction(req.user!.id, 'clear_last_scan_error', {
        phase: prev.phase,
        message: prev.message,
        clanId: prev.clanId,
      });
    }
    res.json({ ok: true, cleared: prev !== null });
  });

  // GET /api/admin/map-probe?clanId=5 — a one-off proof (Jan 2 2027): one 312
  // with no session (refused), then a whole-kingdom tile sweep on the clan's
  // already-open game session. Read-only on the game; full result to
  // data/exports/, census to the System log. Superadmin; needs a live session
  // (a recent scan or an open login bridge). Defaults to SK7 (clan 5, k1071).
  router.get('/admin/map-probe', requireSuperAdmin, async (req, res) => {
    const clanId = Number.parseInt(String(req.query.clanId ?? '5'), 10) || 5;
    const { keptGameSession } = await import('../../scheduler/event-poller.js');
    const live = keptGameSession(clanId);
    if (!live) {
      return res.status(409).json({ error: `No live game session for clan #${clanId}. Open its login bridge or wait for its next scan, then retry.` });
    }
    logAction(req.user!.id, 'map_probe', { clanId, kingdom: live.realmId });
    const { startMapProbe } = await import('../../scheduler/map-probe.js');
    const anonymousAttempt = await startMapProbe(clanId, live);
    res.json({
      started: true, clanId, kingdom: live.realmId, anonymousAttempt,
      note: 'The kingdom sweep runs in the background — watch the System log, and data/exports/ for the full file.',
    });
  });

  // GET /api/export/catalog - chest names, source keys, and admin corrections
  // as a single JSON file intended to be committed into the repo so new
  // deployments can seed SOURCE_POINTS / SOURCE_CHEST_POINTS from it.
  // Returned uncompressed so it diffs cleanly in source control.
  router.get('/export/catalog', requireAdmin, (req, res) => {
    const data = exportCatalog(req.clanId ?? 1);
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename=chest-catalog-${timestamp}.json`);
    res.send(JSON.stringify(data, null, 2));
  });

  // GET /api/export/backup - full sqlite backup (superadmin only)
  // The .db file compresses very well (5-10x typical) because of zero-padded
  // pages and repeated text. Stream gzip the file rather than buffering the
  // entire thing in memory.
  router.get('/export/backup', requireSuperAdmin, (_req, res) => {
    const dbPath = path.resolve(process.env.DB_PATH || './data/tb-chests.db');
    if (!fs.existsSync(dbPath)) {
      return res.status(404).json({ error: 'Database file not found' });
    }

    // Force a checkpoint for cleaner backup file in WAL mode.
    getDb().pragma('wal_checkpoint(TRUNCATE)');

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', `attachment; filename=tb-chests-backup-${timestamp}.db.gz`);

    const fileStream = fs.createReadStream(dbPath);
    const gzipStream = zlib.createGzip({ level: 6 });
    fileStream.on('error', (err) => {
      res.status(500).end(`Backup failed: ${err.message}`);
    });
    fileStream.pipe(gzipStream).pipe(res);
  });

  // Restore a full sqlite backup uploaded from the browser (superadmin only).
  // The file arrives in raw slices (see backup-upload.ts for why):
  //   POST /api/import/backup-db/start { fileName }     → { uploadId, chunkBytes }
  //   PUT  /api/import/backup-db/:uploadId/:index       raw bytes, in order
  //   POST /api/import/backup-db { uploadId }           validate + swap
  const restoreUploadDir = path.resolve('data', 'backups', 'uploads');
  const restoreUploadOwner = (req: Request) => `user:${req.user!.id}`;
  const scannerBlocksRestore = (): string | null => {
    if (!scanLoop) return null; // dashboard-only mode: always safe
    const state = scanLoop.getState();
    if (state === AppState.SCANNING || state === AppState.PROCESSING) {
      return `Cannot restore backup while scanner is active (${state}).`;
    }
    return null;
  };

  router.post('/import/backup-db/start', requireSuperAdmin, (req, res) => {
    const blocked = scannerBlocksRestore();
    if (blocked) return res.status(409).json({ error: blocked });
    try {
      return res.json(startBackupUpload(String(req.body?.fileName ?? ''), restoreUploadOwner(req), restoreUploadDir));
    } catch (err) {
      return sendBackupUploadError(res, err);
    }
  });

  router.put('/import/backup-db/:uploadId/:index', requireSuperAdmin, async (req, res) => {
    try {
      const bytes = await appendBackupChunk(
        String(req.params.uploadId),
        restoreUploadOwner(req),
        Number(req.params.index),
        req,
      );
      return res.json({ ok: true, bytes });
    } catch (err) {
      return sendBackupUploadError(res, err);
    }
  });

  router.post('/import/backup-db', requireSuperAdmin, async (req, res) => {
    const dbPath = path.resolve(process.env.DB_PATH || './data/tb-chests.db');

    let staged: StagedBackup;
    try {
      staged = await finishBackupUpload(String(req.body?.uploadId ?? ''), restoreUploadOwner(req));
    } catch (err) {
      return sendBackupUploadError(res, err);
    }

    try {
      const blocked = scannerBlocksRestore();
      if (blocked) return res.status(409).json({ error: blocked });

      const validationDb = new Database(staged.dbPath, { readonly: true, fileMustExist: true });
      try {
        validationDb.prepare('PRAGMA schema_version').get();
      } finally {
        validationDb.close();
      }

      const preRestoreBackup = createPreImportBackup();

      getDb().pragma('wal_checkpoint(TRUNCATE)');
      closeDb();
      fs.copyFileSync(staged.dbPath, dbPath);
      initDatabase(dbPath);

      logAction(req.user!.id, 'import_backup_db', {
        fileName: staged.fileName,
        bytes: staged.bytes,
        preRestoreBackup,
      });

      return res.json({
        ok: true,
        restoredFrom: staged.fileName,
        bytes: staged.bytes,
        preRestoreBackup,
      });
    } catch (err) {
      try {
        initDatabase(dbPath);
      } catch {
        // Best effort: if DB is already initialized this may throw, safe to ignore here.
      }
      return res.status(400).json({ error: `DB backup restore failed: ${String(err)}` });
    } finally {
      staged.cleanup();
    }
  });

  // GET /api/admin/backups - list server-side DB backup files (superadmin)
  // Powers the "Backups" card on the system page. Sorted newest-first
  // so the dashboard table can render directly.
  router.get('/admin/backups', requireSuperAdmin, (_req, res) => {
    res.json({ backups: listBackups() });
  });

  // POST /api/admin/backups - take an on-demand snapshot right now.
  // Same gzipped format as the daily/pre-action rotation; retained under
  // the per-kind `manual` policy (see db-backup.ts RETENTION).
  router.post('/admin/backups', requireSuperAdmin, async (req, res, next) => {
    try {
      const fullPath = await createPreActionBackup('manual');
      const fileName = path.basename(fullPath);
      const bytes = fs.statSync(fullPath).size;
      logAction(req.user!.id, 'create_manual_backup', { fileName, bytes });
      res.json({ ok: true, fileName, bytes });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/admin/backups/download?file=<basename>
  // Download a single backup off the server's disk. Same path-safety
  // checks as the restore route (resolveBackupPath refuses anything
  // outside the backups directory).
  router.get('/admin/backups/download', requireSuperAdmin, (req, res) => {
    const fileName = String(req.query.file ?? '').trim();
    if (!fileName) return res.status(400).json({ error: 'file query param is required' });
    const sourcePath = resolveBackupPath(fileName);
    if (!sourcePath) return res.status(404).json({ error: 'Backup file not found' });
    const isGz = fileName.endsWith('.gz');
    res.setHeader('Content-Type', isGz ? 'application/gzip' : 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename=${path.basename(fileName)}`);
    fs.createReadStream(sourcePath).pipe(res);
  });

  // DELETE /api/admin/backups?file=<basename>
  // Remove a single backup off the server's disk. Same
  // resolveBackupPath guard as the other backup routes.
  router.delete('/admin/backups', requireSuperAdmin, (req, res) => {
    const fileName = String(req.query.file ?? '').trim();
    if (!fileName) return res.status(400).json({ error: 'file query param is required' });
    const sourcePath = resolveBackupPath(fileName);
    if (!sourcePath) return res.status(404).json({ error: 'Backup file not found' });
    fs.unlinkSync(sourcePath);
    logAction(req.user!.id, 'delete_backup', { fileName });
    res.json({ ok: true, fileName });
  });

  // POST /api/admin/backups/restore { fileName }
  // Restore from a backup that's already on the server's disk (i.e.
  // one created by the daily rotation or a pre-action snapshot). The
  // existing /api/import/backup-db handles uploaded files; this is the
  // one-click path so the operator doesn't have to download then
  // re-upload. Reuses the same validation/swap logic by reading the
  // file off disk into a buffer and routing through that flow.
  router.post('/admin/backups/restore', requireSuperAdmin, (req, res) => {
    let tempPath = '';
    const dbPath = path.resolve(process.env.DB_PATH || './data/tb-chests.db');

    try {
      if (scanLoop) {
        const state = scanLoop.getState();
        if (state === AppState.SCANNING || state === AppState.PROCESSING) {
          return res.status(409).json({ error: `Cannot restore backup while scanner is active (${state}).` });
        }
      }

      const fileName = String((req.body as { fileName?: unknown })?.fileName ?? '').trim();
      if (!fileName) return res.status(400).json({ error: 'fileName is required' });

      const sourcePath = resolveBackupPath(fileName);
      if (!sourcePath) {
        return res.status(404).json({ error: 'Backup file not found' });
      }

      let buffer = fs.readFileSync(sourcePath);
      if (buffer.length < 16) {
        return res.status(400).json({ error: 'Backup file is too small or invalid' });
      }
      // Same gzip auto-detect as /api/import/backup-db.
      if (buffer[0] === 0x1f && buffer[1] === 0x8b) {
        try {
          buffer = zlib.gunzipSync(buffer);
        } catch (gzErr) {
          return res.status(400).json({ error: `Failed to decompress gzip backup: ${String(gzErr)}` });
        }
      }

      const sqliteHeader = buffer.subarray(0, 16).toString('utf8');
      if (!sqliteHeader.startsWith('SQLite format 3')) {
        return res.status(400).json({ error: 'File does not appear to be a valid SQLite backup' });
      }

      const tempDir = path.resolve('data', 'backups', 'uploads');
      fs.mkdirSync(tempDir, { recursive: true });
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      tempPath = path.join(tempDir, `restore-${timestamp}-${path.basename(fileName)}`);
      fs.writeFileSync(tempPath, buffer);

      const validationDb = new Database(tempPath, { readonly: true, fileMustExist: true });
      try {
        validationDb.prepare('PRAGMA schema_version').get();
      } finally {
        validationDb.close();
      }

      const preRestoreBackup = createPreImportBackup();

      getDb().pragma('wal_checkpoint(TRUNCATE)');
      closeDb();
      fs.copyFileSync(tempPath, dbPath);
      initDatabase(dbPath);

      logAction(req.user!.id, 'restore_server_backup', {
        fileName,
        bytes: buffer.length,
        preRestoreBackup,
      });

      return res.json({
        ok: true,
        restoredFrom: fileName,
        bytes: buffer.length,
        preRestoreBackup,
      });
    } catch (err) {
      try {
        initDatabase(dbPath);
      } catch {
        // Best effort; safe if already initialized.
      }
      return res.status(400).json({ error: `Restore failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      if (tempPath && fs.existsSync(tempPath)) {
        fs.unlinkSync(tempPath);
      }
    }
  });

  // GET /api/admin/backups/clans?file=<basename>
  // What clans does this backup hold, and how much data does each carry?
  // Read-only — the operator sees the row counts before committing.
  router.get('/admin/backups/clans', requireSuperAdmin, (req, res) => {
    const fileName = String(req.query.file ?? '').trim();
    if (!fileName) return res.status(400).json({ error: 'file query param is required' });
    const sourcePath = resolveBackupPath(fileName);
    if (!sourcePath) return res.status(404).json({ error: 'Backup file not found' });
    try {
      return res.json({ fileName, ...inspectBackupClans(sourcePath) });
    } catch (err) {
      return res.status(400).json({ error: `Could not read backup: ${err instanceof Error ? err.message : String(err)}` });
    }
  });

  // POST /api/admin/backups/restore-clan { fileName, clanId }
  // Pull ONE clan out of a backup and add it to the live database, leaving
  // every other clan untouched. This is the counterpart to DELETE /api/clans/:id
  // — the whole-file restore next to it cannot undo a clan deletion without
  // also rewinding every clan that has been scanning ever since.
  router.post('/admin/backups/restore-clan', requireSuperAdmin, async (req, res) => {
    if (scanLoop) {
      const state = scanLoop.getState();
      if (state === AppState.SCANNING || state === AppState.PROCESSING) {
        return res.status(409).json({ error: `Cannot restore a clan while the scanner is active (${state}).` });
      }
    }

    const body = (req.body ?? {}) as { fileName?: unknown; clanId?: unknown };
    const fileName = String(body.fileName ?? '').trim();
    const clanId = Number.parseInt(String(body.clanId ?? ''), 10);
    if (!fileName) return res.status(400).json({ error: 'fileName is required' });
    if (!Number.isFinite(clanId) || clanId <= 0) {
      return res.status(400).json({ error: 'clanId must be a positive integer' });
    }

    const sourcePath = resolveBackupPath(fileName);
    if (!sourcePath) return res.status(404).json({ error: 'Backup file not found' });

    try {
      // Same contract as the clan delete: snapshot first, and if the snapshot
      // fails nothing is written. Adding a clan is far less destructive than
      // removing one, but it is still tens of thousands of rows landing in
      // shared tables, and reversing it by hand is not a thing anyone wants.
      //
      // `protect` is load-bearing, not defensive: this snapshot is itself a
      // pre-action file, so writing it makes a 4th under a keep-3 policy and
      // the prune takes the OLDEST — which is exactly the `pre-delete-clan-*`
      // snapshot being restored from. Without this the restore deletes its own
      // source before reading it.
      const preRestoreBackup = path.basename(await createPreActionBackup(
        `pre-action-restore-clan-${clanId}`,
        { protect: path.basename(sourcePath) },
      ));

      const result = restoreClanFromBackup(sourcePath, clanId);
      logAction(req.user!.id, 'clan.restore', {
        fileName,
        sourceClanId: result.sourceClanId,
        clanId: result.clanId,
        rows: result.totalRows,
        preRestoreBackup,
      });
      return res.json({ ok: true, ...result, restoredFrom: fileName, preRestoreBackup });
    } catch (err) {
      return res.status(400).json({ error: `Clan restore failed: ${err instanceof Error ? err.message : String(err)}` });
    }
  });

  // --- Analytics ---

  // GET /api/analytics/summary - breakdowns by source/type/name.
  // Headline totals (chests / points / members / sessions) are NOT in this
  // response — clients should read those from /api/stats so all surfaces
  // share a single source of truth for the aggregates.
  router.get('/analytics/summary', (req, res) => {
    const clanId = req.clanId ?? 1;

    // Cached per clan: three full-clan aggregates that a page-open fires
    // together. Collapses the burst from multiple viewers into one pass;
    // dropped on scan completion. The all-time form of getChestBreakdowns, so
    // a record's type resolves the same way here (crypt rarity first).
    const result = cached(`analyticsSummary:${clanId}`, ANALYTICS_CACHE_TTL_MS,
      () => chestRepo.getChestBreakdowns(clanId));

    res.json(result);
  });

  // GET /api/analytics/single-day-records - clan's top 3 best single days
  // by chest count and by points, one entry per member so three different
  // players always show up on the podium. Used by the Clan Records card
  // on the Analytics page.
  router.get('/analytics/single-day-records', (req, res) => {
    const rollover = loadConfig().gameDayRolloverUtcHour;
    res.json(chestRepo.getSingleDayRecords(rollover, req.clanId ?? 1));
  });

  // GET /api/analytics/daily?days=14
  // Buckets chest activity by GAME day (UTC timestamp shifted back by the
  // configured rollover hour), not UTC calendar day. That way an evening
  // chest that came in at 18:30 UTC under a 17:00 UTC rollover counts
  // toward game-day-of-the-rollover, matching the in-game day boundary.
  router.get('/analytics/daily', (req, res) => {
    const clanId = req.clanId ?? 1;
    const days = parseBoundedInt(req.query.days, 14, { min: 1, max: 365 });
    const rollover = loadConfig().gameDayRolloverUtcHour;

    // Cached per (clan, days, rollover); dropped on scan completion.
    const result = cached(`analyticsDaily:${clanId}:${days}:${rollover}`, ANALYTICS_CACHE_TTL_MS, () => {
      const database = getDb();
      const rolloverModifier = `-${rollover} hours`;

      // Post-v30: captured_at is INTEGER ms. DATE() needs Unix seconds
      // + the 'unixepoch' modifier; the cutoff for "last N days" is
      // computed via strftime('%s', 'now', '-N days') * 1000 to stay
      // comparable to the column.
      const daily = database.prepare(`
        SELECT DATE(effective_at / 1000, 'unixepoch', ?) as day,
               COUNT(*) as chests,
               SUM(point_value) as points,
               COUNT(DISTINCT member_id) as activeMembers
        FROM chest_records
        WHERE clan_id = ?
          AND effective_at > strftime('%s', 'now', '-' || ? || ' days') * 1000
        GROUP BY DATE(effective_at / 1000, 'unixepoch', ?) ORDER BY day
      `).all(rolloverModifier, clanId, days, rolloverModifier);

      // Include the rollover hour in the response so the frontend can
      // build its 7-day skeleton using the same game-day convention and
      // correctly match rows back to buckets. Returning plain arrays
      // previously worked because both sides used UTC days; now the
      // consumer needs to know the offset.
      return { rolloverUtcHour: rollover, days: daily };
    });

    res.json(result);
  });

  // GET /api/analytics/top-contributors?limit=10
  router.get('/analytics/top-contributors', (req, res) => {
    const clanId = req.clanId ?? 1;
    const limit = parseBoundedInt(req.query.limit, 10, { min: 1, max: 200 });

    // Served from the chest_daily_summary rollup (all-time member totals),
    // cached per (clan, limit); dropped on scan completion.
    const result = cached(
      `topContributors:${clanId}:${limit}`,
      ANALYTICS_CACHE_TTL_MS,
      () => chestSummaryRepo.getTopContributors(clanId, limit),
    );

    res.json(result);
  });

  // GET /api/analytics/window?from=ISO&to=ISO&compare=1&limit=15
  //
  // The Analytics page's whole payload for one earn-time window, plus the
  // equal-length window immediately before it when compare=1.
  //
  // This exists because /analytics/summary and /analytics/top-contributors have
  // no window at all — they answer "what has this clan ever collected", on a
  // dataset with 185k records going back months. Every card on the page wanted
  // its own current-vs-previous fetch; doing it once here means they are all
  // rendering jobs against a single payload and a single cache entry.
  //
  // Omit from/to for all time. Bounds are half-open [from, to), matching
  // computeGameWindow on the client and getMemberAggregateInRange on the
  // server; an invalid ISO string degrades to all-time rather than erroring, so
  // a typo in a shared link still loads the page.
  //
  // `previous` deliberately carries ONLY totals + days. The deltas on the KPI
  // strip and the ghost series on the activity chart are the only things that
  // read it, and computing breakdowns and contributor podiums for a window
  // nothing renders would double the cost of the whole endpoint for nothing.
  // The Movers card will need per-member figures for both windows, but it needs
  // the full roster rather than a top-N, which is a different query — it gets
  // its own primitive when it is built.
  router.get('/analytics/window', (req, res) => {
    const clanId = req.clanId ?? 1;
    const rollover = loadConfig().gameDayRolloverUtcHour;
    const limit = parseBoundedInt(req.query.limit, 15, { min: 1, max: 200 });
    const compare = req.query.compare === '1' || req.query.compare === 'true';

    const isValidIso = (v: unknown): v is string =>
      typeof v === 'string' && !Number.isNaN(new Date(v).getTime());
    const fromIso = isValidIso(req.query.from) ? req.query.from : undefined;
    const toIso = isValidIso(req.query.to) ? req.query.to : undefined;
    const windowed = !!(fromIso && toIso);

    const fromMs = windowed ? new Date(fromIso!).getTime() : undefined;
    const toMs = windowed ? new Date(toIso!).getTime() : undefined;

    const key = `analyticsWindow:${clanId}:${fromIso ?? ''}:${toIso ?? ''}:${compare ? 1 : 0}:${limit}`;
    const result = cached(key, ANALYTICS_CACHE_TTL_MS, () => {
      // The rollup is keyed on game_day, so translate the instant bounds once
      // here. `to` is EXCLUSIVE, so the last included game day is the one
      // holding the final millisecond before it — deriving it from `to` itself
      // would pull in the day after the window whenever `to` lands exactly on a
      // rollover boundary, which is precisely what computeGameWindow produces.
      const fromDay = windowed ? gameDateFor(fromMs!, rollover) : undefined;
      const toDay = windowed ? gameDateFor(toMs! - 1, rollover) : undefined;

      // `ms` is the instant window the breakdowns need, and is null for the
      // summary-only form. It is a parameter rather than a closure read of
      // fromMs/toMs so the previous window can never accidentally be described
      // by the current window's bounds.
      const summaryOnly = (f?: string, t?: string) => ({
        fromDay: f ?? null,
        toDay: t ?? null,
        totals: chestSummaryRepo.getWindowTotals(clanId, f, t),
        days: chestSummaryRepo.getWindowDailySeries(clanId, f, t),
      });

      // Each member's time out of the clan before their current stint: the
      // page judges a partway joiner on their own goal (data/goal-away.ts).
      const awaySpans = getGoalAwaySpans(clanId);
      const withAway = <R extends { memberId: number }>(rows: R[]) =>
        rows.map((r) => ({ ...r, away: awaySpans.get(r.memberId) ?? null }));

      const buildWindow = (
        f: string | undefined,
        t: string | undefined,
        ms: { from: number; to: number } | null,
      ) => {
        return {
          ...summaryOnly(f, t),
          ...chestRepo.getChestBreakdowns(clanId, ms?.from, ms?.to),
          // ONE ranked list, not two top-N lists. The page renders a single
          // contributor table, and merging two independent podiums on the
          // client leaves rows whose other figure is unknown.
          contributors: withAway(chestSummaryRepo.getWindowContributors(clanId, limit, f, t)),
          concentration: chestSummaryRepo.getConcentration(clanId, f, t, getClanWeekStart(clanId)),
          activityClock: chestRepo.getActivityClock(clanId, ms?.from, ms?.to),
        };
      };

      let previous = null;
      let previousToDate: { cutAt: string; totals: ReturnType<typeof chestSummaryRepo.getInstantWindowTotals> } | null = null;
      let movers: unknown[] = [];
      let coverage = null;
      if (compare && windowed) {
        // Equal-length, immediately preceding, in game days rather than
        // milliseconds: the rollup is what answers it, and day arithmetic can't
        // drift the way subtracting a duration from a rollover-aligned instant
        // can across a config change to the rollover hour.
        const span = daysBetweenGameDates(fromDay!, toDay!);
        if (span !== null) {
          const shift = (day: string, by: number): string => {
            const d = new Date(`${day}T00:00:00Z`);
            d.setUTCDate(d.getUTCDate() + by);
            return d.toISOString().slice(0, 10);
          };
          const prevFromDay = shift(fromDay!, -(span + 1));
          const prevToDay = shift(fromDay!, -1);
          previous = summaryOnly(prevFromDay, prevToDay);
          let comparison = chestSummaryRepo.getMemberWindowComparison(
            clanId, prevFromDay, prevToDay, fromDay!, toDay!,
          );

          // A period still in progress is compared with the previous one at the
          // SAME POINT — as far into it as now is into this one — not with all of
          // it. Against the whole previous month, the 3rd of this one reads "down
          // 95%" until the last days, which is a statement about the calendar, not
          // the clan. `previous` stays whole for the activity chart, which lines the
          // two up day by day and wants the rest of the old period as the target.
          const elapsedMs = Date.now() - fromMs!;
          if (elapsedMs > 0 && elapsedMs < toMs! - fromMs!) {
            const prevStartMs = Date.parse(`${prevFromDay}T00:00:00Z`) + rollover * 3_600_000;
            const cutMs = prevStartMs + elapsedMs;
            previousToDate = {
              cutAt: new Date(cutMs).toISOString(),
              totals: chestSummaryRepo.getInstantWindowTotals(clanId, prevStartMs, cutMs),
            };
            const soFar = chestSummaryRepo.getMemberEarnedInInstantRange(clanId, prevStartMs, cutMs);
            comparison = comparison
              .map((r) => ({
                ...r,
                prevChests: soFar.get(r.memberId)?.chests ?? 0,
                prevPoints: soFar.get(r.memberId)?.points ?? 0,
              }))
              .filter((r) => r.points > 0 || r.prevPoints > 0)
              .sort((a, b) => b.points - a.points || b.prevPoints - a.prevPoints
                || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
          }
          movers = withAway(comparison);
          // Coverage is reported for the CURRENT window only. A gap in the
          // previous one understates the baseline, which flatters every delta
          // rather than inventing one, and saying so about a window nobody is
          // looking at is noise.
          coverage = getScanCoverage(clanId, fromIso!, toIso!);
        }
      }

      // Days in the window, so an active-day count can be stated as a share.
      // Null for all time, where "active days out of every day since install"
      // is not a number anyone wants.
      const windowDays = fromDay && toDay
        ? (daysBetweenGameDates(fromDay, toDay) ?? 0) + 1
        : null;

      return {
        from: fromIso ?? null,
        to: toIso ?? null,
        rolloverUtcHour: rollover,
        windowDays,
        current: buildWindow(fromDay, toDay, windowed ? { from: fromMs!, to: toMs! } : null),
        previous,
        previousToDate,
        movers,
        coverage,
      };
    });

    res.json(result);
  });

  // --- Admin: Member Management ---

  // PUT /api/members/:id - rename member
  router.put('/members/:id', requireAdmin, (req, res) => {
    const { name } = req.body;
    if (!name) return res.status(400).json({ error: 'name required' });
    const memberId = parseInt(String(req.params.id));
    const memberClanId = memberRepo.getMemberClanId(memberId);
    if (memberClanId !== null && memberClanId !== (req.clanId ?? 1)) {
      return res.status(404).json({ error: 'Member not found' });
    }
    memberRepo.renameMember(memberId, name, req.clanId ?? 1);
    logAction(req.user!.id, 'rename_member', { id: String(req.params.id), newName: name });
    res.json({ ok: true });
  });

  // DELETE /api/members/:id - remove member
  //
  // Always soft-deletes (sets is_active = 0) so the name matchers stop
  // seeing the member while the row stays recoverable from Admin →
  // "Show removed members". A subsequent scan that finds the player in
  // the clan again reactivates the row.
  router.delete('/members/:id', requireAdmin, (req, res) => {
    const memberId = parseInt(String(req.params.id));
    const memberClanId = memberRepo.getMemberClanId(memberId);
    if (memberClanId !== null && memberClanId !== (req.clanId ?? 1)) {
      return res.status(404).json({ error: 'Member not found' });
    }
    const member = memberRepo.getMemberById(memberId, req.clanId ?? 1);
    memberRepo.removeMember(memberId, req.clanId ?? 1);
    logAction(req.user!.id, 'delete_member', { name: member?.name });
    res.json({ ok: true });
  });

  // POST /api/members/:id/restore - reactivate a soft-deleted member
  router.post('/members/:id/restore', requireAdmin, (req, res) => {
    const memberId = parseInt(String(req.params.id));
    const memberClanId = memberRepo.getMemberClanId(memberId);
    if (memberClanId !== null && memberClanId !== (req.clanId ?? 1)) {
      return res.status(404).json({ error: 'Member not found' });
    }
    const member = memberRepo.getMemberById(memberId, req.clanId ?? 1);
    if (!member) return res.status(404).json({ error: 'Member not found' });
    memberRepo.restoreMember(memberId, req.clanId ?? 1);
    logAction(req.user!.id, 'restore_member', { name: member.name });
    res.json({ ok: true });
  });

  // GET /api/admin/source-points
  // The Chest Points board for the active clan: one line per chest source with
  // the value it pays (see src/data/points-board.ts). Each clan has its own
  // values (v86). Any admin may READ them; only superadmins may change them.
  router.get('/admin/source-points', requireAdmin, (req, res) => {
    res.json(pointsBoard.getPointsBoard(req.clanId ?? 1));
  });

  /**
   * The clan a points write is for. The page sends the clan its board showed;
   * the active clan lives on the session, so another tab switching it must not
   * redirect an edit made against the first clan's values onto the second's.
   */
  function pointsWriteClan(req: Request, res: Response): number | null {
    const clanId = req.clanId ?? 1;
    if (req.body?.clanId !== clanId) {
      res.status(409).json({ error: 'The active clan changed since this board was loaded. Reload the page and make the change again.' });
      return null;
    }
    return clanId;
  }

  // POST /api/admin/source-points/changes { clanId, changes: [{ sourceKey, chestName, points }], mode, note?, dryRun? }
  // chestName '' is the source's own value. `mode` is 'forward' (from today's
  // game day on — earlier chests keep their points), 'week' (from the first
  // day of the clan's week in progress, on its own week shape) or 'history'
  // (every recorded chest is rescored). With dryRun the save is only planned, every
  // way — the response says what each would change and by how much, so the
  // page can show it before anyone commits. Active clan only; superadmin-only.
  // See docs/chest-points-history.md.
  router.post('/admin/source-points/changes', requireSuperAdmin, (req, res) => {
    const changes = req.body?.changes;
    if (!Array.isArray(changes) || changes.length === 0) {
      return res.status(400).json({ error: 'changes must be a non-empty array' });
    }
    const clanId = pointsWriteClan(req, res);
    if (clanId === null) return;
    try {
      if (req.body?.dryRun) return res.json(pointsBoard.previewPointChanges(clanId, changes));
      const mode = req.body?.mode;
      if (!pointsBoard.isSaveMode(mode)) {
        return res.status(400).json({ error: "mode must be 'forward', 'week' or 'history'" });
      }
      const result = pointsBoard.applyPointChanges(clanId, changes, { mode, note: req.body?.note, user: req.user!.username });
      logAction(req.user!.id, 'set_source_points', {
        clanId,
        mode,
        effectiveFrom: result.effectiveFrom || 'all history',
        edits: result.edits.map((e) => ({ sourceKey: e.key, chestName: e.chestName, from: e.from, to: e.to })),
        updated: result.updated,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      if (err instanceof pointsBoard.PointsChangeError) return res.status(400).json({ error: err.message });
      res.status(500).json({ error: String(err instanceof Error ? err.message : err) });
    }
  });

  // POST /api/admin/source-points/recalculate { clanId, dryRun? } — active clan, superadmin-only.
  // Re-resolves point_value on the clan's chest_records. The dry run reports
  // what is out of date without touching anything.
  router.post('/admin/source-points/recalculate', requireSuperAdmin, (req, res) => {
    const clanId = pointsWriteClan(req, res);
    if (clanId === null) return;
    try {
      const impact = pointsBoard.previewRecalculate(clanId);
      if (req.body?.dryRun) return res.json({ impact });
      const updated = sourcePointsRepo.recalculatePoints(clanId);
      logAction(req.user!.id, 'recalculate_source_points', { clanId, updated, delta: impact.delta });
      res.json({ ok: true, updated, impact });
    } catch (err) {
      res.status(500).json({ error: String(err instanceof Error ? err.message : err) });
    }
  });

  // POST /api/admin/source-points/copy { clanId, fromClanId, dryRun? } — active clan, superadmin-only.
  // Replaces every chest point value of the active clan with a copy of
  // fromClanId's and recalculates its records. fromClanId is only read.
  router.post('/admin/source-points/copy', requireSuperAdmin, (req, res) => {
    const clanId = pointsWriteClan(req, res);
    if (clanId === null) return;
    const fromClanId = req.body?.fromClanId;
    try {
      if (req.body?.dryRun) return res.json(pointsBoard.previewCopyFrom(clanId, fromClanId));
      const result = pointsBoard.applyCopyFrom(clanId, fromClanId, { user: req.user!.username });
      logAction(req.user!.id, 'copy_source_points', {
        clanId, fromClanId, values: result.values, updated: result.updated, delta: result.impact.delta,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      if (err instanceof pointsBoard.PointsChangeError) return res.status(400).json({ error: err.message });
      res.status(500).json({ error: String(err instanceof Error ? err.message : err) });
    }
  });

  // GET /api/admin/source-points/history — the active clan's chest point
  // history: dated changes (each with what it changes against the day before)
  // and the log of corrections to all history and copies. Any admin may read.
  router.get('/admin/source-points/history', requireAdmin, (req, res) => {
    res.json(pointsBoard.getPointsHistory(req.clanId ?? 1));
  });

  /** A dated change's id from the URL, or null after answering 400. */
  function stepId(req: Request, res: Response): number | null {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Bad change id' });
      return null;
    }
    return id;
  }

  // POST /api/admin/source-points/history/:id { clanId, effectiveFrom, changes, note?, dryRun? }
  // Move a dated change to another game day and/or change the values it sets.
  // Previewed like a save; then the records of its sources are recalculated.
  router.post('/admin/source-points/history/:id', requireSuperAdmin, (req, res) => {
    const clanId = pointsWriteClan(req, res);
    if (clanId === null) return;
    const id = stepId(req, res);
    if (id === null) return;
    const edit = {
      effectiveFrom: String(req.body?.effectiveFrom ?? ''),
      changes: Array.isArray(req.body?.changes) ? req.body.changes : [],
      note: req.body?.note,
    };
    try {
      if (req.body?.dryRun) return res.json(pointsBoard.previewStepEdit(clanId, id, edit));
      const result = pointsBoard.applyStepEdit(clanId, id, edit, { user: req.user!.username });
      logAction(req.user!.id, 'edit_source_points_change', {
        clanId,
        changeId: id,
        effectiveFrom: result.effectiveFrom,
        removed: result.removes,
        edits: result.edits.map((e) => ({ sourceKey: e.key, chestName: e.chestName, from: e.from, to: e.to })),
        updated: result.updated,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      if (err instanceof pointsBoard.PointsChangeError) return res.status(400).json({ error: err.message });
      res.status(500).json({ error: String(err instanceof Error ? err.message : err) });
    }
  });

  // POST /api/admin/source-points/history/:id/remove { clanId, dryRun? }
  // Remove a dated change: its days go back to the values in force before it.
  router.post('/admin/source-points/history/:id/remove', requireSuperAdmin, (req, res) => {
    const clanId = pointsWriteClan(req, res);
    if (clanId === null) return;
    const id = stepId(req, res);
    if (id === null) return;
    try {
      if (req.body?.dryRun) return res.json(pointsBoard.previewStepRemove(clanId, id));
      const result = pointsBoard.applyStepRemove(clanId, id, { user: req.user!.username });
      logAction(req.user!.id, 'remove_source_points_change', {
        clanId, changeId: id, effectiveFrom: result.effectiveFrom, updated: result.updated, delta: result.impact.delta,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      if (err instanceof pointsBoard.PointsChangeError) return res.status(400).json({ error: err.message });
      res.status(500).json({ error: String(err instanceof Error ? err.message : err) });
    }
  });

  // ── Triumphal Chest Points ─────────────────────────────────────────
  // Global, superadmin-managed scoring for the Bank Gifts tab, mirroring
  // source-points: any admin may READ the list; only superadmins may
  // change values. `packagePoints` is the 3-of-a-kind value; the per-chest
  // score is packagePoints / 3 (rounded once per member at query time).

  // GET /api/admin/triumphal-points — configured chests + observed-but-
  // unconfigured ("new") chests, the latter flagged for review.
  router.get('/admin/triumphal-points', requireAdmin, (_req, res) => {
    res.json(triumphalPointsRepo.getManagementList());
  });

  // PUT /api/admin/triumphal-points { chestName, packagePoints }
  router.put('/admin/triumphal-points', requireSuperAdmin, (req, res) => {
    const chestName = String(req.body?.chestName ?? '').trim();
    const packagePoints = Number.parseInt(String(req.body?.packagePoints ?? ''), 10);
    if (!chestName) {
      return res.status(400).json({ error: 'chestName is required' });
    }
    if (!Number.isFinite(packagePoints) || packagePoints < 0) {
      return res.status(400).json({ error: 'packagePoints must be a non-negative integer' });
    }
    try {
      triumphalPointsRepo.setPoints(chestName, packagePoints);
      // A previously-"new" chest may now be configured — drop the cached
      // review-queue badge count for every clan so it clears promptly.
      reviewQueueRepo.invalidateReviewQueueCount();
      logAction(req.user!.id, 'set_triumphal_points', { chestName, packagePoints });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: String(err instanceof Error ? err.message : err) });
    }
  });

  // DELETE /api/admin/triumphal-points?chestName=...
  // Reverts the chest to "new" (scores 0, re-flagged for review).
  router.delete('/admin/triumphal-points', requireSuperAdmin, (req, res) => {
    const chestName = String(req.query.chestName ?? '').trim();
    if (!chestName) {
      return res.status(400).json({ error: 'chestName is required' });
    }
    try {
      const removed = triumphalPointsRepo.deletePoints(chestName);
      reviewQueueRepo.invalidateReviewQueueCount();
      logAction(req.user!.id, 'delete_triumphal_points', { chestName, removed });
      res.json({ ok: true, removed });
    } catch (err) {
      res.status(500).json({ error: String(err instanceof Error ? err.message : err) });
    }
  });

  // ── Event Schedule Corrections ─────────────────────────────────────
  // Global and superadmin-only, read and write — it lives on the System page.
  // The calendar feed is one game-wide schedule with no clan in it, so a
  // correction is too: a run the feed has wrong is wrong for every clan, and
  // fixing it here fixes it for all of them.

  // GET /api/admin/event-schedule — feed runs per event + stored corrections.
  router.get('/admin/event-schedule', requireSuperAdmin, async (_req, res) => {
    try {
      res.json(await getScheduleCorrectionsView());
    } catch (err) {
      res.status(500).json({ error: String(err instanceof Error ? err.message : err) });
    }
  });

  // PUT /api/admin/event-schedule { eventKey, feedStart, actualDate }
  router.put('/admin/event-schedule', requireSuperAdmin, async (req, res) => {
    const eventKey = String(req.body?.eventKey ?? '').trim();
    const feedStart = String(req.body?.feedStart ?? '').trim();
    const actualDate = String(req.body?.actualDate ?? '').trim();
    try {
      const result = await saveScheduleCorrection(eventKey, feedStart, actualDate, req.user!.id);
      if ('error' in result) return res.status(400).json(result);
      logAction(req.user!.id, 'set_event_schedule_correction', { eventKey, feedStart, actualDate });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: String(err instanceof Error ? err.message : err) });
    }
  });

  // DELETE /api/admin/event-schedule/:id — the feed's dates apply again.
  router.delete('/admin/event-schedule/:id', requireSuperAdmin, (req, res) => {
    const id = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(id)) return res.status(400).json({ error: 'Invalid id' });
    try {
      const removed = eventScheduleRepo.deleteCorrection(id);
      logAction(req.user!.id, 'delete_event_schedule_correction', { id, removed });
      res.json({ ok: true, removed });
    } catch (err) {
      res.status(500).json({ error: String(err instanceof Error ? err.message : err) });
    }
  });

  // GET /api/admin/review-queue
  router.get('/admin/review-queue', requireAdmin, (req, res) => {
    try {
      res.json(reviewQueueRepo.getReviewQueue(req.clanId ?? 1));
    } catch (err) {
      res.status(500).json({ error: String(err instanceof Error ? err.message : err) });
    }
  });


  // GET /api/admin/nav-status — drives the "needs attention" dots on the
  // top nav. Cheap: counts only, no row payloads. Polled by app.js on
  // page load + after each navigation. Superadmins also get the latest
  // warning timestamp so the System dot can light up when warnings are
  // newer than the user's stored "last seen" time (computed client-side
  // from localStorage so no per-user persistence is needed).
  router.get('/admin/nav-status', requireAdmin, (req, res) => {
    try {
      const clanId = req.clanId ?? 1;
      // What Admin → Review still asks a person for: triumphal chests with no
      // package value (memoized count). The OCR-era unread-name chests and
      // unresolved resource rows sections were retired in Nov 2026 — the scan
      // reads names and resources from the game.
      const reviewQueueCount = reviewQueueRepo.getReviewQueueCount(clanId).triumphalChests;
      const payload: {
        admin: { reviewQueueCount: number };
        system?: { latestWarningAt: number | null };
      } = {
        admin: { reviewQueueCount },
      };
      if (req.user?.role === 'superadmin') {
        payload.system = { latestWarningAt: latestLogEntryAt() };
      }
      res.json(payload);
    } catch (err) {
      res.status(500).json({ error: String(err instanceof Error ? err.message : err) });
    }
  });

  // GET /api/admin/log-buffer — recent warn/error log entries captured
  // in-process (see src/utils/log-buffer.ts). Newest first. Persisted
  // to data/warnings.jsonl so this survives container restarts.
  // GET /api/admin/scan-health?limit=60 — recent scans as a series, for the
  // capture-health strip on System. Superadmin: this is about the scanner, not
  // about the clan's numbers.
  router.get('/admin/scan-health', requireSuperAdmin, (req, res) => {
    const limit = parseBoundedInt(req.query.limit, 60, { min: 5, max: 500 });
    // Every clan's scans: this is the scanner's health, not one clan's.
    // The scheduler, not the DB, knows whether the newest open session is live
    // or a leftover — without this the scan in progress reads "never completed".
    // Several clans scan at once on different accounts (scan-lanes.ts).
    const runningClanIds = scanLoop?.getRunningClanIds() ?? [];
    // ?clanId narrows to one clan (the card's clan picker); default is all.
    const only = parseBoundedInt(req.query.clanId, 0, { min: 0 }) || null;
    res.json({ scans: sessionRepo.getScanHealthSeries(only, limit, { runningClanIds }) });
  });

  router.get('/admin/log-buffer', requireSuperAdmin, (_req, res) => {
    try {
      res.json({ entries: getLogEntries() });
    } catch (err) {
      res.status(500).json({ error: String(err instanceof Error ? err.message : err) });
    }
  });

  // GET /api/admin/game-patch — System → Game Patch: the live game patch and
  // what each reader of the game's files made of it (game-patch/status.ts).
  router.get('/admin/game-patch', requireSuperAdmin, (_req, res) => {
    const s = readPatchStatus();
    res.json({
      running: gamePatchCheckRunning(),
      fingerprint: s.fingerprint ?? null,
      patchSeenAt: s.patchSeenAt ?? null,
      lastCheckAt: s.lastCheckAt ?? null,
      lastCheckError: s.lastCheckError ?? null,
      readers: PATCH_READERS.map((reader) => ({ reader, ...(s.readers[reader] ?? {}) })),
      clientVersion: clientVersionInfo(),
    });
  });

  // POST /api/admin/game-patch/check — read the live patch now, retry waits
  // lifted. Runs in the background (art can take minutes); poll the GET.
  router.post('/admin/game-patch/check', requireSuperAdmin, (_req, res) => {
    void checkGamePatch({ force: true });
    res.json({ started: true });
  });

  return router;
}

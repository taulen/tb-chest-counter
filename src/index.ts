import { loadConfig } from './config/index.js';
import { createLogger } from './utils/logger.js';
import { initDatabase, closeDb } from './data/database.js';
import { ScanLoop } from './scheduler/loop.js';
import { markCleanShutdown, consumeCleanRestart } from './scheduler/restart-marker.js';
import { MultiClanExternalLoop } from './scheduler/external-loop.js';
import { startWebServer } from './web/server.js';
import {
  startAllClanBots,
  stopAllBots as stopAllDiscordBots,
  postScanReport,
  onClanScanCompleted,
} from './discord/bot.js';
import { printScanReport } from './output/console-report.js';
import { needsSetup } from './setup-wizard.js';
import { DEFAULT_CONFIG } from './config/defaults.js';
import { BUILD_INFO } from './utils/build-info.js';
import { startGameArtSchedule } from './game-art/store.js';
import { startGamePatchWatch } from './game-patch/watch.js';
import { loadGameNames } from './game-protocol/static-data.js';

/**
 * Two-line startup banner sized to fit whichever of the title /
 * build-info subtitle is wider. The subtitle pulls from BUILD_INFO so
 * the line updates automatically with each rebuild — date for "is this
 * recent", fingerprint for "did the rebuilt image pick up my commit".
 */
function printStartupBanner(): void {
  const title = 'TB CHEST COUNTER';
  const buildDate = BUILD_INFO.builtAt.slice(0, 10);
  const subtitle = `build ${buildDate} · ${BUILD_INFO.fingerprint}`;
  const innerWidth = Math.max(title.length, subtitle.length) + 6;
  const horiz = '═'.repeat(innerWidth);
  const center = (s: string): string => {
    const pad = innerWidth - s.length;
    const left = Math.floor(pad / 2);
    return ' '.repeat(left) + s + ' '.repeat(pad - left);
  };
  console.log('');
  console.log('  ╔' + horiz + '╗');
  console.log('  ║' + center(title) + '║');
  console.log('  ║' + center(subtitle) + '║');
  console.log('  ╚' + horiz + '╝');
  console.log('');
}

async function main(): Promise<void> {
  printStartupBanner();

  // If first-run setup is needed, serve the setup wizard and wait for it to
  // complete before continuing with normal startup. This way the main scan
  // loop launches automatically right after setup — no restart required.
  if (needsSetup()) {
    console.log('  No configuration found. Starting web setup at /setup ...\n');
    const { waitForSetupComplete } = await import('./web/routes/setup.js');
    const setupServer = startWebServer(DEFAULT_CONFIG.webPort, undefined, { setupMode: true });
    try {
      await waitForSetupComplete();
    } catch (err) {
      console.error('  Setup failed:', String(err));
      process.exit(1);
    }
    // Close the setup-mode HTTP server; normal-mode server starts below.
    await new Promise<void>((resolve) => setupServer.close(() => resolve()));
    console.log('  Setup complete! Starting normal scan mode...\n');
  }

  // Load configuration
  const config = loadConfig();
  const log = createLogger(config.logLevel);

  const dashboardOnly = process.argv.includes('--dashboard-only');

  log.info('Starting TB Chest Counter...');

  // Initialize database. As of migration v27, the previously-separate
  // chesttracker.db is folded into this same file — its tables are
  // created here and any existing sibling file gets absorbed during
  // migration, so no second open() is needed.
  initDatabase(config.dbPath);

  // The global scan interval and the invite site name moved from data/app.env
  // into the database (v149); bring an older install's values over once.
  const { importAppEnvSettings, getGlobalScanIntervalMs } = await import('./data/repositories/app-settings-repo.js');
  const movedSettings = importAppEnvSettings();
  if (movedSettings.length > 0) {
    log.info(`Moved ${movedSettings.join(', ')} from app.env into the database`);
  }

  // Mark any leftover PENDING scan sessions from previous runs as FAILED.
  // These are from scans interrupted by container restarts / crashes.
  const sessionRepo = await import('./data/repositories/session-repo.js');
  const staleCount = sessionRepo.failStalePendingSessions();
  if (staleCount > 0) {
    log.warn(`Marked ${staleCount} stale pending scan session(s) as failed`);
  }
  // Ensure at least one super admin exists. The web /setup flow normally
  // creates this during first-run setup; if we land here with zero users
  // it means the env file exists but the database was wiped or never had
  // an admin written to it (rare — typically a partial restore from
  // backup). The legacy CLI wizard that handled this case has been
  // retired in favour of the web flow, so the safe answer is to fail
  // loud with actionable instructions instead of silently dropping the
  // operator into a half-set-up state.
  const { userCount, cleanExpiredSessions } = await import('./data/repositories/user-repo.js');
  cleanExpiredSessions();
  setInterval(cleanExpiredSessions, 60 * 60 * 1000);
  if (userCount() === 0) {
    throw new Error(
      'No super admin user found in the database, but config exists. ' +
      'Either restore a database backup that contains the admin account, ' +
      'or delete data/app.env (and .env if present) so the web /setup flow ' +
      'runs again on next startup to create one.',
    );
  }

  // Start the chesttracker.com ingest loop early so it runs in all modes
  // (including --dashboard-only). It's entirely independent of the scanner
  // and the Discord bot, and no-ops if no share code is configured.
  const externalLoop = new MultiClanExternalLoop();
  externalLoop.start();

  // Game art from the game's CDN: checked 30 s after startup, then daily.
  // Non-blocking and never throws; a failed check keeps the served version.
  startGameArtSchedule();
  // A game patch is noticed within 10 min and every reader of the game's
  // files (names, trees, art, client version) runs at once; one it can't
  // read alerts on System. See docs/game-patches.md.
  startGamePatchWatch();
  // The game names, built (or read from disk) a few seconds after startup: a
  // deploy that bumped NAMES_FORMAT rebuilds them here (≈ 10 s, once) instead
  // of on the first page that asks — Tools → Crypts sat on that after two
  // deploys (Dec 3 2026). Non-blocking; a failure is the patch watch's to report.
  setTimeout(() => { void loadGameNames().catch(() => null); }, 5_000).unref?.();

  if (dashboardOnly) {
    // Dashboard-only mode: no scanning. startWebServer
    // already logs "Web dashboard running at http://localhost:..." so
    // we don't need a second "Dashboard: ..." line here.
    log.info('Dashboard-only mode');
    startWebServer(config.webPort, undefined, { externalLoop, externalUrl: config.webExternalUrl });
    return;
  }

  let scanLoop: ScanLoop | undefined;

  // Did the previous process shut down cleanly (a deploy or manual restart)?
  // If so the after-restart scan skips the 10-minute floor, so a deploy loses
  // no more than the gap between reads. Read once here; it deletes the marker.
  const cleanRestart = consumeCleanRestart();
  if (cleanRestart) log.info('Clean restart: scanning every clan ~90 s in, without the 10-minute floor.');

  try {
    // Its own copy of the config: the global interval is the saved one
    // (app_settings), and the System page changes it on the loop live.
    scanLoop = new ScanLoop({ ...config, scanIntervalMs: getGlobalScanIntervalMs() }, (result, clanId) => {
      // Called after each scan completes for one clan. Routes the report
      // to that clan's Discord bot — a no-op when the clan has Discord
      // disabled, no token, or the bot isn't yet running.
      printScanReport(result);
      postScanReport(clanId, result).catch(() => {});
      // A daily digest held back at the rollover goes out now, once this
      // scan has collected the chests earned in the day's last minutes.
      onClanScanCompleted(clanId).catch(() => {});
    }, { cleanRestart });

    // Start web dashboard
    if (config.webEnabled) {
      startWebServer(config.webPort, scanLoop, { externalLoop, externalUrl: config.webExternalUrl });
    }

    // Start one Discord bot per clan that has Discord enabled.
    // Pre-multi-clan deployments seeded clan #1 with the existing
    // env-configured token+channel, so this preserves the prior single-
    // clan behavior automatically.
    await startAllClanBots(config.gameDayRolloverUtcHour);

    // Start scanning
    await scanLoop.start();

    log.info('TB Chest Counter is running');
    // The web server itself already logged "Web dashboard running at
    // http://localhost:..." earlier in startup, so don't restate it.

  } catch (err) {
    log.error('Startup error: ' + String(err));
    process.exit(1);
  }

  // Graceful shutdown
  const shutdown = async () => {
    log.info('Shutting down...');
    // Mark this as a clean shutdown so the next startup's scan skips the
    // 10-minute floor (a deploy/restart then loses no more than a read gap).
    markCleanShutdown();
    scanLoop?.stop();
    externalLoop.stop();
    await stopAllDiscordBots();
    closeDb();
    log.info('Goodbye!');
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});

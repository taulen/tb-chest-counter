// Shared bits for the local UI check scripts: where the run lives, the
// session token, the pages, and a logged-in browser context per language.
const fs = require('fs');
const os = require('os');
const path = require('path');

const RUN_DIR = process.env.TB_UI_RUN || path.join(os.tmpdir(), 'tb-local-ui');
const PORT = Number(process.env.TB_UI_PORT || 3999);
const BASE = `http://localhost:${PORT}`;

const PAGES = {
  dashboard: '/#dashboard',
  analytics: '/#analytics',
  leaderboard: '/#leaderboard',
  performance: '/#performance',
  clan: '/#clan',
  clanroster: '/#clan/roster',
  clanannouncements: '/#clan/announcements',
  clanbuildings: '/#clan/buildings',
  clanwealth: '/#clan/wealth', // research/tools/seed-local-wealth.cjs gives it a week of chests and readings
  members: '/#members',
  chats: '/#chats',
  might: '/#might',
  events: '/#events',
  ancients: '/#events/ancients',
  olympus: '/#events/olympus',
  ragnarok: '/#events/ragnarok',
  darkomens: '/#events/dark-omens',
  doomsday: '/#events/doomsday',
  arachne: "/#events/arachnes-swarm", // an epic event: the game ranks it only once a run ends
  hellforge: '/#events/hell-forge',
  forest: '/#events/gifts-of-the-forest', // Seasonal Kingdom clans only: the session's clan must be one
  doomtree: '/#events/doomtree-invasion', // a season epic: ranked by the game, its own chest (SK only)
  forestfury: '/#events/forest-fury', // a season tournament: ranked by the game, no chests (SK only)
  ingame: '/#events/in-game',
  epics: '/#epics',
  epicshistory: '/#epics/history',
  tools: '/#tools',
  citadel: '/#tools/citadel',
  monsters: '/#tools/monsters',
  stacks: '/#tools/stacks',
  costs: '/#tools/costs',
  crypts: '/#tools/crypts',
  rewards: '/#tools/rewards',
  whatsnew: '/#tools/whats-new',
  triumphal: '/#triumphal',
  resources: '/#resources',
  chestrewards: '/#chest-rewards',
  restotals: '/#resources/totals',
  resadmin: '/#resources/admin',
  sessions: '/#sessions',
  external: '/#external',
  admin: '/#admin',
  adminreview: '/#admin/review',
  adminmembers: '/#admin/members',
  adminchests: '/#admin/chests',
  adminpoints: '/#admin/points',
  users: '/#users',
  clans: '/#clans',
  clansweek: '/#clans/week',
  clansgame: '/#clans/game',
  clansintegrations: '/#clans/integrations',
  clansshare: '/#clans/share',
  system: '/#system',
  login: '/login',
};
const VIEWPORTS = { desk: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };

function runInfo() {
  const file = path.join(RUN_DIR, 'run.json');
  if (!fs.existsSync(file)) throw new Error(`No prepared run in ${RUN_DIR} — run prep.cjs first.`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** Page key → URL. `member` and `share` come from the prepared DB. */
function pageUrl(key, info = runInfo()) {
  if (key === 'member') return `/#member/${info.memberId}`;
  if (key === 'share') return `/${info.shareToken}`;
  if (PAGES[key]) return PAGES[key];
  throw new Error(`Unknown page "${key}". Known: ${[...Object.keys(PAGES), 'member', 'share'].join(', ')}`);
}

function allPageKeys(info = runInfo()) {
  return [...Object.keys(PAGES), ...(info.memberId ? ['member'] : []), ...(info.shareToken ? ['share'] : [])];
}

function playwright() {
  // Resolved from the repo (run the scripts from the repo root).
  return require(path.resolve('node_modules/playwright'));
}

/**
 * Playwright's own browser bundle isn't installed on this machine; the system
 * Edge (Chromium) is. TB_UI_BROWSER=chrome / bundled to override.
 */
async function launch() {
  const channel = process.env.TB_UI_BROWSER || 'msedge';
  return playwright().chromium.launch(channel === 'bundled' ? {} : { channel });
}

/**
 * A context signed in as the prepared superadmin, in `lang`. The account's
 * server-side language wins over localStorage (adoptAccountLanguage reloads to
 * it), so it is set first — otherwise switching language between runs loops.
 */
async function newContext(browser, lang, vpName, { signedIn = true, theme = 'dark', realStatus = false } = {}) {
  const info = runInfo();
  const ctx = await browser.newContext({ viewport: VIEWPORTS[vpName], deviceScaleFactor: 1 });
  if (signedIn) {
    await ctx.addCookies([{ name: 'tb_session', value: info.token, url: BASE }]);
    await ctx.request.put(`${BASE}/api/auth/language`, { data: { language: lang } });
  }
  if (!realStatus) await fakeScannerStatus(ctx);
  await ctx.addInitScript(([l, th]) => {
    try { localStorage.setItem('lang', l); localStorage.setItem('theme', th); } catch (_) { /* ignore */ }
  }, [lang, theme]);
  return ctx;
}

/**
 * Dashboard-only mode has no scanner, so /api/status says state 'unknown' and
 * no next scan — and the status chrome prod shows on every page (the next-scan
 * countdown pill in the sidebar) never renders. That is exactly where the first
 * i18n pass missed a Russian overflow. Answer like a running prod scanner
 * instead: idle, next scan 1h 00m 59s out (the widest countdown it normally
 * shows).
 */
async function fakeScannerStatus(ctx) {
  await ctx.route('**/api/status', async (route) => {
    const res = await route.fetch();
    let json;
    try { json = await res.json(); } catch (_) { return route.fulfill({ response: res }); }
    if (!json.state || json.state === 'unknown') json.state = 'idle';
    if (!json.nextScanAt) json.nextScanAt = new Date(Date.now() + 3659e3).toISOString();
    json.scanInProgress = false;
    // TB_UI_SCANNING=1: mid-scan instead (the sidebar scan card), clan 2 of 3
    // of a cycle. TB_UI_SCANNING_CLAN overrides the clan name, to try a long one.
    if (process.env.TB_UI_SCANNING) {
      Object.assign(json, {
        state: 'scanning',
        scanInProgress: true,
        progressMessage: 'Opening chests (21/40)…',
        activity: {
          clanId: 1,
          clanName: process.env.TB_UI_SCANNING_CLAN || 'CWB - ChaosWithoutBorders',
          phase: 'scan',
          elapsedMs: 754e3,
          cyclePosition: 2,
          cycleTotal: 3,
        },
      });
      // TB_UI_SCANNING=2: two clans on different accounts at once (scan lanes),
      // one of three done.
      if (process.env.TB_UI_SCANNING === '2') {
        json.activity.cyclePosition = 2;
        json.activity.cycleDone = 1;
        json.activity.clans = [
          { clanId: 1, clanName: json.activity.clanName, phase: 'scan', elapsedMs: 754e3, progressMessage: 'Opening chests (21/40)…' },
          { clanId: 3, clanName: 'SIK - SINful Knights', phase: 'scan', elapsedMs: 312e3, progressMessage: 'Reading member cities…' },
        ];
      }
    }
    return route.fulfill({ response: res, json });
  });
  // Same gap on the share page's "Last scan … · Next scan in …" strip: its
  // /scan-status has no loop to ask, so the countdown half never rendered.
  await ctx.route('**/api/public/*/scan-status', async (route) => {
    const res = await route.fetch();
    let json;
    try { json = await res.json(); } catch (_) { return route.fulfill({ response: res }); }
    if (json.nextScanInMs == null && !json.scanning && !json.due) json.nextScanInMs = 3659e3;
    return route.fulfill({ response: res, json });
  });
  // And each clan's own next scan (Home's Clans tile, since every clan has
  // its own schedule — Nov 2026): no loop, so every one came back null.
  await ctx.route('**/api/clans/switcher', async (route) => {
    const res = await route.fetch();
    let json;
    try { json = await res.json(); } catch (_) { return route.fulfill({ response: res }); }
    for (const c of json.clans ?? []) {
      if (c.isActive && !c.nextScanAt) c.nextScanAt = new Date(Date.now() + 3659e3).toISOString();
    }
    return route.fulfill({ response: res, json });
  });
}

async function settle(page) {
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1200);
}

/**
 * The local server for the prepared run: the one already up on PORT, or one
 * started here from dist/ (log: <RUN_DIR>/server.log) and stopped by stop().
 * Static files are served from src/web/public, so CSS/JS edits need no build;
 * server-side changes do (npm run build).
 */
async function ensureServer({ timeoutMs = 180e3 } = {}) {
  const up = async () => {
    try { return (await fetch(`${BASE}/login`)).status < 500; } catch (_) { return false; }
  };
  if (await up()) return { started: false, stop: async () => {} };
  const info = runInfo();
  if (!fs.existsSync(path.resolve('dist/index.js'))) throw new Error('No dist/index.js — run npm run build first.');
  const { spawn } = require('child_process');
  const logFile = path.join(RUN_DIR, 'server.log');
  const log = fs.openSync(logFile, 'w');
  const child = spawn(process.execPath, ['dist/index.js', '--dashboard-only'], {
    cwd: process.cwd(),
    env: { ...process.env, APP_CONFIG_PATH: path.join(RUN_DIR, 'app.env'), DB_PATH: info.dbFile, WEB_PORT: String(PORT), DISCORD_ENABLED: 'false' },
    stdio: ['ignore', log, log],
  });
  const kill = () => { if (child.exitCode === null) child.kill(); };
  process.on('exit', kill);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`The local server exited (${child.exitCode}) — see ${logFile.replace(/\\/g, '/')}`);
    if (await up()) {
      console.log(`started the local server on ${BASE} (stops when done)`);
      return {
        started: true,
        stop: async () => {
          if (child.exitCode !== null) return;
          const gone = new Promise((r) => child.once('exit', r));
          child.kill();
          await gone;
        },
      };
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  kill();
  throw new Error(`The local server did not come up in ${timeoutMs / 1000}s — see ${logFile.replace(/\\/g, '/')}`);
}

/**
 * Which backup the run is on, and a warning when it is old: a page built since
 * then has no data to lay out, so a check of it proves nothing (the Vaults card
 * passed on an Oct 25 copy that had no vaults).
 */
function dataNote(info = runInfo()) {
  let when = null;
  try { when = fs.statSync(info.source).mtime; } catch (_) { /* moved */ }
  if (!when) return `data: ${path.basename(info.source)}`;
  const days = Math.floor((Date.now() - when.getTime()) / 864e5);
  const base = `data: ${path.basename(info.source)} (${days} day${days === 1 ? '' : 's'} old)`;
  return days > 7
    ? `${base}\n   ⚠ pages and features added since ${when.toISOString().slice(0, 10)} have no data here — prep a newer backup before trusting a clean result for them`
    : base;
}

module.exports = { RUN_DIR, PORT, BASE, PAGES, VIEWPORTS, runInfo, pageUrl, allPageKeys, launch, newContext, settle, ensureServer, dataNote };

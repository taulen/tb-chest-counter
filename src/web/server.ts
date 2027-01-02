import http from 'http';
import os from 'os';
import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import path from 'path';
import fs from 'fs';
import type { Request, Response, NextFunction } from 'express';
import { WebSocketServer } from 'ws';
import { createApiRouter } from './routes/api.js';
import { createAuthRouter } from './routes/auth.js';
import { createJoinRouter } from './routes/join.js';
import { createClansRouter } from './routes/clans.js';
import { createSetupRouter, isSetupFlowActive } from './routes/setup.js';
import { createExternalRouter } from './routes/external.js';
import { createPublicShareApiRouter, publicShareTokenHandler } from './routes/public-share.js';
import { SETUP_MODE_ASSETS } from './setup-mode-assets.js';
import { versionHtmlAssets } from './asset-versioning.js';
import { createFrontendAssetRouter } from './frontend-assets.js';
import { createGameArtRouter } from '../game-art/routes.js';
import { createClanLogoRouter } from '../game-art/clan-logo.js';
import { createAvatarRouter } from './routes/avatars.js';
import { createGameTextsRouter } from './routes/game-texts.js';
import { createResourcesDataRouter } from './routes/resources.js';
import { createMightRouter } from './routes/might.js';
import { createGameRouter } from './routes/game.js';
import { createGameUpdatesRouter } from './routes/game-updates.js';
import { createMemberTimelineRouter } from './routes/member-timeline.js';
import { createChatRouter } from './routes/chat.js';
import { createGuardsRouter } from './routes/guards.js';
import { createToolsRouter } from './routes/tools.js';
import { createTinmanRouter } from './routes/tinman.js';
import { createKingdomRouter } from './routes/kingdom.js';
import { createPerformanceRouter } from './routes/performance.js';
import { denyCaching, requireAdmin, requireAuth, requireClanContext, SESSION_COOKIE_NAME } from './middleware/auth.js';
import { clientKey } from './client-key.js';
import { firstSuperadmin, logAction } from '../data/repositories/user-repo.js';
import { childLogger } from '../utils/logger.js';
import { createCoalescedWarner } from '../utils/log-throttle.js';
import { validateSession } from '../data/repositories/user-repo.js';
import { loginBridge } from './login-bridge.js';
import { clientAddressFor } from './login-bridge/link-quality.js';
import { BUILD_INFO } from '../utils/build-info.js';
import { startDailyBackupSchedule } from '../utils/db-backup.js';
import type { ScanLoop } from '../scheduler/loop.js';
import type { ExternalLoop, MultiClanExternalLoop } from '../scheduler/external-loop.js';

const log = childLogger('web');

/**
 * One line when a visitor hits the /api ceiling, then a "repeated N×" summary
 * per 10 minutes. No address: the path that was refused is what says which
 * page ran away (Dec 27 2026: the Events page reloading itself in a loop left
 * nothing in the log but a member's report).
 */
const apiLimitWarner = createCoalescedWarner((m) => log.warn({ noAlert: true }, m), 10 * 60_000);

const PUBLIC_DIR = path.resolve('src/web/public');

// Build identifier for content-versioned static URLs. Prefer the
// fingerprint baked at docker-build time (changes whenever any bundled
// file changes). Falls back to process start time so dev and one-off
// `node dist/index.js` runs still get a unique-per-process value.
const BUILD_VERSION = (BUILD_INFO.fingerprint && BUILD_INFO.fingerprint !== 'unknown')
  ? BUILD_INFO.fingerprint
  : String(Date.now());

/**
 * Rewrites local .js and .css references in an HTML file so they go
 * through a versioned `/v/<BUILD_VERSION>/...` URL.
 *
 * The rewrite itself lives in ./asset-versioning.ts, shared with the
 * public share page — see the note there for why the version goes in the
 * path and not in a query string, and what it cost us the one time the
 * two copies of this disagreed.
 */
function readHtmlWithVersion(filename: string): string {
  const html = fs.readFileSync(path.join(PUBLIC_DIR, filename), 'utf8');
  return versionHtmlAssets(html, BUILD_VERSION);
}

function sendHtml(res: Response, filename: string): void {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.type('html').send(readHtmlWithVersion(filename));
}

/**
 * Raise the HTTP server's keep-alive timeouts above Node's 5s default.
 *
 * Symptom this fixes: intermittent EMPTY responses on /api/* calls —
 * the browser's fetch() resolves with a zero-length body (surfaced in
 * the dashboard as the "empty response" error / a null page render) —
 * that appear ONLY when the server has been idle, never under load.
 *
 * Root cause: Node's default `server.keepAliveTimeout` is 5000ms, so the
 * origin closes an idle keep-alive socket after 5s. Every proxy in front
 * of us (Cloudflare, and the reverse proxy / tunnel on the host —
 * `trust proxy` is set, so there's at least one hop) keeps its own
 * connection pool to the origin open far longer and reuses those
 * sockets. After an idle gap > 5s the proxy sends a request on a socket
 * Node has just closed, gets a connection reset, and hands the browser
 * back an empty-bodied 502. Under load the sockets are reused within 5s
 * so the race never fires — which is exactly why it only shows up when
 * things are quiet.
 *
 * Fix: make the ORIGIN never be the side that closes an idle connection
 * out from under an in-flight request. keepAliveTimeout is set well
 * above any common proxy idle timeout (ALB 60s, nginx ~75s, cloudflared
 * ~90s). headersTimeout MUST stay larger than keepAliveTimeout or Node
 * can tear the connection down while the request headers are mid-flight.
 */
function configureKeepAliveTimeouts(server: http.Server): void {
  server.keepAliveTimeout = 120_000;
  server.headersTimeout = 125_000;
}

interface WebServerOptions {
  setupMode?: boolean;
  externalLoop?: ExternalLoop | MultiClanExternalLoop;
  /** Public URL the user actually opens in their browser. Mirrors
   *  config.webExternalUrl; when set, the startup log advertises this
   *  URL instead of the misleading "http://localhost:<port>" — useful
   *  for Docker deployments where localhost inside the container is
   *  not what the operator types into a browser. */
  externalUrl?: string;
}

/**
 * Stand-alone mount for the in-app Total Battle login bridge during
 * setup. The wizard embeds the same panel/canvas that the Clans page
 * uses, so it needs the start/save/cancel endpoints reachable without
 * the `ensureSetupCompleted` gate the rest of /api/* lives behind. The
 * full /api admin router replaces this in normal mode (it adds scan-
 * loop coordination + extra logging that's pointless during setup).
 */
/**
 * Auth for the bridge routes while the wizard owns the server.
 *
 * The wizard's own step issues a session cookie, but the bridge must not
 * DEPEND on one. A cookie can fail to stick for reasons that have nothing to
 * do with the operator — it did exactly that on a plain-HTTP LAN deployment,
 * where NODE_ENV=production marked the cookie Secure and the browser dropped
 * it — and the failure lands as a 401 that lib/api.js turns into a hard
 * navigation to /login, which setup mode bounces straight back to /setup. The
 * operator sees the wizard restart itself and no error anywhere.
 *
 * So: while isSetupFlowActive(), act as the superadmin the wizard created and
 * skip the session check. That grants nothing new — the same unauthenticated
 * window already lets anyone reachable CREATE that superadmin (or restore a
 * whole database), and it closes the instant setup finishes, when the real
 * /api router with real auth replaces these routes.
 *
 * Before the account exists there is nobody to act as, so it falls through to
 * requireAdmin and answers 401 as usual.
 */
function setupBridgeAuth(req: Request, res: Response, next: NextFunction): void {
  if (isSetupFlowActive()) {
    const actor = firstSuperadmin();
    if (actor) {
      req.user = actor;
      next();
      return;
    }
  }
  requireAdmin(req, res, next);
}

function mountSetupModeLoginBridge(app: express.Application): void {
  app.post('/api/admin/login-session/start', setupBridgeAuth, async (req, res) => {
    if (loginBridge.isActive()) {
      const status = loginBridge.status();
      return res.json({ ok: true, alreadyActive: true, ...status, width: 1280, height: 800 });
    }
    // Setup always operates on clan #1 (the seeded clan). Ignore any
    // body.clanId so a misbehaving client can't redirect the bridge
    // at a clan that doesn't exist yet.
    try {
      const dims = await loginBridge.start(1);
      logAction(req.user!.id, 'login_session_start', { clanId: 1, fromSetup: true });
      return res.json({ ok: true, clanId: 1, ...dims });
    } catch (err) {
      return res.status(500).json({ error: String(err instanceof Error ? err.message : err) });
    }
  });

  app.post('/api/admin/login-session/save', setupBridgeAuth, async (req, res) => {
    if (!loginBridge.isActive()) {
      return res.status(409).json({ error: 'No active login session.' });
    }
    try {
      const result = await loginBridge.save(req.user!.id);
      return res.json({
        ok: true,
        cookies: result.cookies,
        hasTbAuth: result.hasTbAuth,
        message: result.hasTbAuth
          ? `Session captured (${result.cookies} cookies, Total Battle auth detected).`
          : `Session captured (${result.cookies} cookies), but no Total Battle auth was detected — finish login and try again.`,
      });
    } catch (err) {
      return res.status(500).json({ error: String(err instanceof Error ? err.message : err) });
    }
  });

  app.post('/api/admin/login-session/cancel', setupBridgeAuth, async (_req, res) => {
    if (!loginBridge.isActive()) {
      return res.json({ ok: true, alreadyClosed: true });
    }
    try {
      await loginBridge.cancel();
      return res.json({ ok: true });
    } catch (err) {
      return res.status(500).json({ error: String(err instanceof Error ? err.message : err) });
    }
  });
}

/**
 * Validate the session cookie on a WebSocket upgrade request for the
 * login bridge. Returns true when the caller is admin/superadmin AND
 * (when they're not superadmin) the active bridge belongs to their
 * clan. False results in a 401/403 response written to the raw socket.
 */
function attachLoginBridgeUpgradeHandler(httpServer: http.Server, setupMode: boolean): void {
  const wss = new WebSocketServer({ noServer: true });
  httpServer.on('upgrade', (req, socket, head) => {
    if (req.url !== '/api/admin/login-session/ws') {
      socket.destroy();
      return;
    }

    const cookieHeader = req.headers.cookie ?? '';
    const cookies = cookieHeader.split(';').map((c) => c.trim());
    const sessionCookie = cookies.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`));
    const token = sessionCookie ? sessionCookie.split('=')[1] : null;
    const result = token ? validateSession(token) : null;
    // Same exemption as setupBridgeAuth, and it has to be here too: the HTTP
    // routes and this socket are one feature, so a cookie that fails for the
    // POST fails for the upgrade as well and the panel would open to a frame
    // that never paints.
    const duringSetup = setupMode && isSetupFlowActive();
    if (!result && duringSetup) {
      const clientAddress = clientAddressFor(req.socket.remoteAddress, req.headers['x-forwarded-for']);
      wss.handleUpgrade(req, socket, head, (ws) => {
        void loginBridge.attachSocket(ws, clientAddress);
      });
      return;
    }
    if (!result || (result.user.role !== 'superadmin' && result.user.role !== 'admin')) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    if (result.user.role !== 'superadmin') {
      const bridgeClan = loginBridge.getActiveClanId();
      if (bridgeClan !== null && bridgeClan !== result.user.clanId) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    // Resolve who's actually watching so the bridge can pick its streaming
    // profile: LAN clients get a smoother, higher-quality screencast, and
    // clients over the internet keep the bandwidth-saving one. Behind a
    // reverse proxy the socket peer is the proxy, so X-Forwarded-For wins.
    const clientAddress = clientAddressFor(req.socket.remoteAddress, req.headers['x-forwarded-for']);

    wss.handleUpgrade(req, socket, head, (ws) => {
      void loginBridge.attachSocket(ws, clientAddress);
    });
  });
}

export function startWebServer(port: number, scanLoop?: ScanLoop, options: WebServerOptions = {}): http.Server {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  const setupMode = options.setupMode === true;

  app.use(helmet({
    /**
     * CSP, finally on. It was disabled outright, which left the cheap
     * directives off with it — a strict script policy is the hard part, and
     * nothing about that difficulty argues for allowing framing, arbitrary
     * form targets or a rewritten <base>.
     *
     * script-src keeps 'unsafe-inline' because each HTML shell carries one
     * small inline script: the theme bootstrap that reads localStorage and
     * stamps data-theme BEFORE first paint, which is what stops every page
     * flashing the wrong palette. Moving it out to a file would trade that
     * flash back for a marginally stronger policy, so the honest position is
     * to allow inline script and take the rest of the protection now.
     *
     * connect-src includes ws:/wss: for the login bridge's screencast, and
     * img-src allows data:/blob: because the bridge paints frames into a
     * canvas and several pages build images client-side.
     */
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        fontSrc: ["'self'", 'data:'],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: null,
      },
    },
    crossOriginEmbedderPolicy: false,
  }));

  // Body limit: 1MB for everything, which is generous for the largest ordinary
  // payload here (a list of overrides). Database restores need no exception:
  // they upload raw application/octet-stream slices (backup-upload.ts), which
  // the JSON parser never reads, and stream them to disk themselves.
  //
  // An exception for one path would have to be registered BEFORE this line:
  // body-parser marks a request as parsed and later parsers skip it, so the
  // first matching limit is the one that applies. There has been none since the
  // resource screenshot upload (110MB) was removed in Nov 2026.
  app.use(express.json({ limit: '1mb' }));

  /**
   * A general ceiling on API traffic, per IP.
   *
   * Deliberately loose: the dashboard polls /api/status on a timer and several
   * people share one clan, so a tight limit would break normal use long before
   * it inconvenienced anyone. This is a runaway/abuse backstop, not a quota —
   * the login route keeps its own much stricter limiter (20 per 15 min).
   *
   * trust proxy is set above, so the key is the forwarded client IP rather than
   * the proxy's.
   */
  app.use('/api', rateLimit({
    windowMs: 60_000,
    max: 600,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests. Slow down and try again shortly.' },
    validate: { xForwardedForHeader: false },
    keyGenerator: clientKey,
    handler: (req, res, _next, options) => {
      apiLimitWarner.warn('api-rate-limit', `A visitor reached the /api limit (${options.limit} a minute) — refused ${req.method} ${req.baseUrl}${req.path}; a page fetching in a loop, or abuse`);
      res.status(options.statusCode).json(options.message);
    },
  }));

  if (setupMode) {
    app.use('/api/setup', createSetupRouter());

    const ensureSetupCompleted = (req: Request, res: Response, next: NextFunction): void => {
      if (isSetupFlowActive()) {
        if (req.path.startsWith('/api/')) {
          res.status(409).json({ error: 'Setup still in progress.' });
        } else {
          res.redirect('/setup');
        }
        return;
      }
      next();
    };

    app.get('/setup', (_req, res) => {
      if (!isSetupFlowActive()) {
        denyCaching(res);
        return res.redirect('/login');
      }
      sendHtml(res, 'setup.html');
    });
    // Setup-mode static assets: the wizard's own files plus every module its
    // `import` chain pulls in, served before the operator has an account (the
    // protected /v/:buildVersion/lib/* route below would redirect them, and a
    // single redirected import kills the whole module graph — see
    // src/web/setup-mode-assets.ts). Both the bare path and the versioned
    // `/v/<hash>/<file>` form are accepted, since the HTML is rewritten.
    for (const asset of SETUP_MODE_ASSETS) {
      app.get([`/${asset}`, `/v/:buildVersion/${asset}`], (_req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.sendFile(path.join(PUBLIC_DIR, asset));
      });
    }

    // Auth API needs to be reachable during setup so the cookie issued
    // by /api/setup/complete can be validated by /api/admin/login-session/*
    // (those routes call requireAdmin, which calls /api/auth/me path
    // logic via the same middleware). The ensureSetupCompleted gate on
    // /api/auth made sense before the wizard auto-issued a session;
    // now that it does, the gate would just lock the bridge out.
    app.use('/api/auth', createAuthRouter());

    // Login bridge HTTP routes (gated on admin auth — the wizard's auto-
    // login from /api/setup/complete makes this pass). Mounting here, NOT
    // under the ensureSetupCompleted-guarded `/api` block below, is what
    // lets the wizard's embedded bridge talk to /api/admin/login-session/*.
    mountSetupModeLoginBridge(app);

    // Normal app routes become available automatically after setup completes.
    app.get('/login', ensureSetupCompleted, (_req, res) => {
      sendHtml(res, 'login.html');
    });
    app.get(['/login.js', '/v/:buildVersion/login.js'], ensureSetupCompleted, (_req, res) => {
      res.sendFile(path.join(PUBLIC_DIR, 'login.js'));
    });
    app.get(['/login.css', '/v/:buildVersion/login.css'], ensureSetupCompleted, (_req, res) => {
      res.sendFile(path.join(PUBLIC_DIR, 'login.css'));
    });

    app.use('/api', ensureSetupCompleted, requireAuth, requireClanContext, createApiRouter(scanLoop));
    app.use(ensureSetupCompleted, requireAuth, express.static(PUBLIC_DIR, { index: false }));

    app.get('/{*path}', (_req, res) => {
      // Uncacheable for the same reason every other auth rejection is: this
      // catch-all answers for asset paths too, and a CDN that stores one
      // keeps serving it after setup completes.
      denyCaching(res);
      if (isSetupFlowActive()) {
        return res.redirect('/setup');
      }
      return res.redirect('/login');
    });

    const setupHttp = http.createServer(app);
    configureKeepAliveTimeouts(setupHttp);
    attachLoginBridgeUpgradeHandler(setupHttp, true);
    return setupHttp.listen(port, () => {
      log.info(`Setup wizard running at http://localhost:${port}/setup`);
    });
  }

  // Public routes (no auth)
  app.get('/login', (_req, res) => {
    sendHtml(res, 'login.html');
  });
  // Where a player enters the code the scanner account sent them in the game
  // chat (docs/account-invites.md). Public: it creates the account.
  app.get('/join', (_req, res) => {
    sendHtml(res, 'join.html');
  });

  // Every script, stylesheet and image the pages load, to anyone. Never put
  // one behind requireAuth: Cloudflare stores the redirect against the asset
  // URL whatever our headers say — see ./frontend-assets.ts for the outage.
  app.use(createFrontendAssetRouter(PUBLIC_DIR));

  // Game art extracted from the game's own bundles: /game-art/<version>/<name>.png
  // (public and immutable, like every static file) and /api/game-art (the index).
  app.use(createGameArtRouter());
  // Clan logos composed from those layers: /game-art/<version>/clan-logo/<code>.png.
  app.use(createClanLogoRouter());
  // Account photos by content hash: /api/avatars/<sha256> (signed-in only, private cache;
  // extensionless under /api so Cloudflare never stores it). Old /avatars/… paths: 404.
  app.use(createAvatarRouter());
  // The game's own names in the site's other languages, for tGame() on every
  // page — the login and public share pages included, so public like the art.
  // Ahead of the /api no-store middleware: it sets its own Cache-Control + ETag.
  app.use(createGameTextsRouter());

  // robots.txt — disallow the public-share API namespace. The /<token>
  // page itself is short-form and unenumerable, so it relies on the
  // X-Robots-Tag header set by publicShareTokenHandler instead of a
  // path-prefix Disallow rule (we can't list a prefix that's unique to
  // tokens without leaking how to find them).
  app.get('/robots.txt', (_req, res) => {
    res.type('text/plain').send('User-agent: *\nDisallow: /api/public/\n');
  });

  // Build / version probe. Public (no auth) so external uptime monitors
  // can hit it without a session. Returns the build timestamp + a short
  // fingerprint of dist/index.js — together they answer "did the
  // running container actually pick up the latest commit?". See
  // src/utils/build-info.ts for the rationale (Portainer's git deploys
  // don't ship .git, so a real commit SHA isn't available at build
  // time).
  //
  // `scanner` is what scripts/deploy-when-idle.mjs waits on before it
  // redeploys: a restart mid-scan loses the cycle. Public like the rest of
  // this probe; it says no more than the public share page's own "scanning
  // now / next scan in" already does. `bridgeOpen` is there for the same
  // script: on Jan 1 2027 a deploy killed a login bridge someone was using.
  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json({
      ok: true,
      builtAt: BUILD_INFO.builtAt,
      fingerprint: BUILD_INFO.fingerprint,
      scanner: scanLoop?.getDeployState() ?? { busy: false, nextScanAt: null },
      bridgeOpen: loginBridge.isOpen(),
    });
  });

  // Disable caching on all API responses. The dashboard reads stats and
  // tables that change frequently; a stale cached response makes it look
  // like writes silently failed.
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    next();
  });

  // Stash the per-clan ChestTracker poller on app.locals so the per-clan
  // settings save handler in /api/clans/:id/chesttracker can call
  // restartClan(id) without taking a hard import dep on the scheduler.
  if (options.externalLoop) {
    app.set('externalLoop', options.externalLoop);
  }

  // Public share API (no auth). Mounted before /api/auth so the
  // /api-wide cache-control middleware doesn't strip our private,no-store
  // header — the public-share router applies its own headers per response.
  app.use('/api/public', createPublicShareApiRouter(scanLoop));

  // Join with a code from the game chat (no auth; reads a session when there
  // is one). Its own rate limits, on top of the /api-wide one.
  app.use('/api/join', createJoinRouter());

  // Public share top-level key handler. Acts only on single-segment paths
  // that match the share-key regex (3-10 alphanumerics — a generated token or
  // an admin-chosen vanity key) and aren't in RESERVED_SHARE_KEYS; everything
  // else falls through to the rest of the routing table. Must be registered
  // *before* requireAuth so anonymous visitors with the URL don't get
  // redirected to /login — and *after* /login and the frontend asset router,
  // which is why those names are reserved against vanity keys.
  app.use(publicShareTokenHandler);

  // Auth API (login/logout - partially public)
  app.use('/api/auth', createAuthRouter());

  // Multi-clan management. Superadmin CRUD + clan switcher (activate
  // endpoint) live here. Mounted before the catch-all /api router so
  // /api/clans doesn't collide with anything in api.ts.
  app.use('/api/clans', createClansRouter(scanLoop));

  // The login bridge pauses the scan loop while it's open (a scan's direct
  // game login would take over the session being signed in). Wire its teardown hook so the
  // scanner resumes whenever the bridge ends — crucially including the
  // internal idle-teardown / max-session paths that never hit the
  // save/cancel routes. Without this, an abandoned login session left the
  // scanner paused indefinitely (dashboard stuck on "Next scan: now").
  if (scanLoop) {
    loginBridge.setTeardownHook(() => scanLoop.resume());
    loginBridge.setSessionHook((s) => scanLoop.shareBridgeSession(s));
    loginBridge.setAliveHook(() => scanLoop.bridgeStillOpen());
  }

  // Protected API routes (require auth + a clan context — non-superadmin
  // users with no clan_id are blocked here so they can't silently default
  // to clan 1 when an orphaned account was created by a bug).
  app.use('/api', requireAuth, requireClanContext, createApiRouter(scanLoop));

  // Chesttracker.com ingest routes (standard user login is enough — the
  // underlying data is already public on chesttracker.com itself).
  if (options.externalLoop) {
    app.use('/api/external', requireAuth, requireClanContext, createExternalRouter(options.externalLoop));
  }

  // Resource tracking: read-only data is visible to any authenticated clan
  // member; mutating routes (upload / edit / delete) enforce requireAdmin
  // individually inside the router.
  app.use('/api/resources', requireAuth, requireClanContext, createResourcesDataRouter());

  // Member might (power level) history. All reads are clan-scoped clan data,
  // visible to any authenticated member. Kept as its own mount, apart from the
  // chest-data routes.
  app.use('/api/might', requireAuth, requireClanContext, createMightRouter());
  // What the game protocol collects about players (profile, research, talents).
  app.use('/api/game', requireAuth, requireClanContext, createGameRouter());
  // A member's timeline (profile → Timeline), same gate as the game routes.
  app.use('/api/game', requireAuth, requireClanContext, createMemberTimelineRouter());
  // Tools → What's new: what each game patch added (game data, the same for every clan).
  app.use('/api/game-updates', requireAuth, createGameUpdatesRouter());
  // The stored clan chat (Chats page): any member of the active clan reads it;
  // private messages are never served (the router is pinned to clan channels).
  app.use('/api/chat', requireAuth, requireClanContext, createChatRouter());
  // The epic watch: the epics of the active clan's kingdom (any member reads).
  app.use('/api/kingdom', requireAuth, requireClanContext, createKingdomRouter());

  // Guards levels and Gold Pass holders — both inferred from resource and chest
  // data, so the reads are visible to any clan member; the one write (an admin
  // entering a member's level) guards with requireAdmin inside the router.
  app.use('/api/guards', requireAuth, requireClanContext, createGuardsRouter());

  // Tools page (calculators). Read-only and open to every role — the tools run
  // in the browser, and this only supplies the caller's own clan roster.
  app.use('/api/tools', requireAuth, requireClanContext, createToolsRouter());

  // Rise of the Ancients standings pasted after each summon (Events → Ancients).
  // Reads for any member; uploads and name assignment are admin-only inside.
  app.use('/api/tinman', requireAuth, requireClanContext, createTinmanRouter());
  // The same, per day, for Trials of Olympus, Ragnarok and Dark Omens' Spoils of
  // Dread damage ranking (Events → Olympus / Ragnarok / Dark Omens).
  for (const key of ['olympus', 'ragnarok', 'dark-omens'] as const) {
    app.use(`/api/event-scores/${key}`, requireAuth, requireClanContext, createTinmanRouter(key));
  }

  // Performance page: over- and underachievers. Admins only, enforced inside
  // with requireAdmin (the active clan's role).
  app.use('/api/performance', requireAuth, requireClanContext, createPerformanceRouter());

  // SPA fallback - protected. Serves a freshly-rewritten index.html with
  // ?v=BUILD_VERSION on JS/CSS references.
  app.get('/{*path}', requireAuth, (_req, res) => {
    sendHtml(res, 'index.html');
  });

  // JSON error handler for /api routes. Express's default error handler
  // returns `text/html`, which makes the dashboard's `res.json()` calls
  // throw "JSON.parse: unexpected character" instead of surfacing the
  // real error to the user. Catch anything thrown (sync or async, since
  // express 5 forwards async rejections automatically) and respond with
  // a stable JSON shape so client error UI can render a useful message.
  app.use((err: Error, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      return next(err);
    }
    if (req.path.startsWith('/api/')) {
      // Log the detail; return a reference, not the message.
      //
      // An unhandled error's message is written for a developer and routinely
      // carries a filesystem path, a SQL fragment or a library's internals.
      // The operator has the logs — and now a token to find the exact line
      // with, which is more useful to them than a message they would have had
      // to copy out of a browser anyway.
      const ref = Math.random().toString(36).slice(2, 10);
      log.error(`Unhandled error [${ref}] on ${req.method} ${req.path}: ${err.message}`);
      log.debug(err.stack ?? '(no stack)');
      return res.status(500).json({
        error: `Something went wrong. Reference ${ref} — the details are in the server log.`,
      });
    }
    return next(err);
  });

  const httpServer = http.createServer(app);
  configureKeepAliveTimeouts(httpServer);

  // WebSocket upgrade for the admin "remote login" bridge. The same
  // handler is reused in setup mode so the wizard's embedded bridge can
  // open a stream before the operator ever sees the main app.
  attachLoginBridgeUpgradeHandler(httpServer, setupMode);

  // Kick off the daily DB backup rotation. Skipped in setup mode
  // because the DB doesn't exist yet during the wizard.
  if (!setupMode) {
    startDailyBackupSchedule();
  }

  return httpServer.listen(port, () => {
    const external = options.externalUrl?.trim();
    // Prefer the operator-configured public URL — that's the one
    // they'll paste into a browser. Without it, list every IPv4
    // address the container can actually see so the operator on a
    // fresh setup-wizard install isn't left guessing which URL to
    // open. On bare-metal / host-network Docker these are the real
    // LAN addresses; on bridge-mode Docker they're container-internal
    // IPs that won't work from outside the host — the trailing
    // WEB_EXTERNAL_URL hint nudges the operator to lock in a real
    // URL once they know what it is.
    if (external) {
      log.info(`Web dashboard running at ${external} (listening on :${port})`);
    } else {
      const urls = listReachableUrls(port);
      log.info(`Web dashboard available at ${urls.join(' or ')} (set WEB_EXTERNAL_URL to advertise a public URL)`);
    }
  });
}

/**
 * Collect every IPv4 URL the dashboard is reachable on from this
 * host's perspective: localhost plus every non-internal network
 * interface. Used at startup when WEB_EXTERNAL_URL is unset so the
 * operator gets a concrete "open this in your browser" hint instead
 * of a generic localhost line that's wrong inside a container.
 *
 * Addresses in the Docker bridge range (172.16.0.0/12) are masked to
 * `172.x.x.x` — they aren't reachable from outside the container
 * anyway so the precise host bits don't help the operator, and
 * printing them in operator logs would expose internal subnet
 * structure. LAN ranges (192.168.x.x, 10.x.x.x), Tailscale (100.64+),
 * and public IPs stay verbatim because the operator actually opens
 * those in a browser.
 */
function listReachableUrls(port: number): string[] {
  const hosts: string[] = ['localhost'];
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const addr of addrs ?? []) {
      if (addr.family === 'IPv4' && !addr.internal) {
        const display = maskDockerBridge(addr.address);
        if (!hosts.includes(display)) {
          hosts.push(display);
        }
      }
    }
  }
  return hosts.map((h) => `http://${h}:${port}`);
}

function maskDockerBridge(addr: string): string {
  const octets = addr.split('.').map((n) => Number.parseInt(n, 10));
  if (octets.length !== 4 || octets.some((n) => !Number.isFinite(n))) return addr;
  // 172.16.0.0/12 — Docker default bridge plus every user-defined
  // bridge network unless the operator pinned a custom range.
  if (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) {
    return '172.x.x.x';
  }
  return addr;
}

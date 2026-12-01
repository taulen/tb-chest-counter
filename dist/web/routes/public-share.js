"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.publicShareTokenHandler = publicShareTokenHandler;
exports.createPublicShareApiRouter = createPublicShareApiRouter;
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const express_1 = require("express");
const clan_repo_js_1 = require("../../data/repositories/clan-repo.js");
const share_link_repo_js_1 = require("../../data/repositories/share-link-repo.js");
const leaderboard_handler_js_1 = require("./leaderboard-handler.js");
const external_repo_js_1 = require("../../data/repositories/external-repo.js");
const share_token_js_1 = require("../../utils/share-token.js");
const index_js_1 = require("../../config/index.js");
const parse_int_js_1 = require("../../utils/parse-int.js");
const asset_versioning_js_1 = require("../asset-versioning.js");
const session_repo_js_1 = require("../../data/repositories/session-repo.js");
const member_source_breakdown_js_1 = require("../../data/member-source-breakdown.js");
const game_profile_repo_js_1 = require("../../data/repositories/game-profile-repo.js");
const game_clan_repo_js_1 = require("../../data/repositories/game-clan-repo.js");
const clan_logo_js_1 = require("../../game-art/clan-logo.js");
const PUBLIC_DIR = path_1.default.resolve('src/web/public');
// Cache-bust JS/CSS references on each container start so a redeploy
// doesn't get masked by Cloudflare or browser cache.
//
// This used to be a private copy of the authenticated app's rewriter that
// had drifted to the `?v=` query form, and the difference was the whole
// bug: a query string is not part of the base URL an ES module's relative
// import resolves against, so `/public-share.js?v=123` still pulled its
// `lib/*.js` imports from bare, unversioned URLs. Cloudflare pinned a
// `302 -> /login` on one of them for eighteen hours and every share link
// rendered blank long after the fix had deployed. Both callers now share
// versionHtmlAssets() — see the note there.
const BUILD_VERSION = String(Date.now());
function readHtmlWithVersion(filename) {
    const html = fs_1.default.readFileSync(path_1.default.join(PUBLIC_DIR, filename), 'utf8');
    return (0, asset_versioning_js_1.versionHtmlAssets)(html, BUILD_VERSION);
}
/**
 * Friendly 404 for the public share path. Reuses the styled brand header
 * + cards from the rest of the app so a mistyped or revoked link
 * doesn't drop the visitor on a bare "Not found" page. We don't tell
 * the visitor *why* (mistyped vs revoked) since both look the same to
 * us, and we don't want to confirm whether 6-char strings are valid.
 */
function renderShareNotFound() {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="robots" content="noindex, nofollow, noarchive, nosnippet">
  <meta name="referrer" content="no-referrer">
  <title>Link not found</title>
  <!-- base.css first: it holds the theme tokens and the font every other
       sheet reads. Without it this page rendered in browser defaults. -->
  <link rel="stylesheet" href="/v/${BUILD_VERSION}/base.css">
  <link rel="stylesheet" href="/v/${BUILD_VERSION}/style.css">
  <link rel="stylesheet" href="/v/${BUILD_VERSION}/public-share.css">
</head>
<body class="public-share-body">
  <div class="header public-share-header">
    <div class="brand">
      <svg class="brand-logo" viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <path d="M5 14 C5 8 9 5 16 5 C23 5 27 8 27 14 L27 15 L5 15 Z" fill="#f0c040" stroke="#3d2b0f" stroke-width="1.4" stroke-linejoin="round"/>
        <rect x="5" y="15" width="22" height="12" rx="0.8" fill="#f0c040" stroke="#3d2b0f" stroke-width="1.4" stroke-linejoin="round"/>
        <rect x="5" y="18" width="22" height="2" fill="#3d2b0f"/>
        <rect x="13.5" y="16.8" width="5" height="6.2" rx="0.4" fill="#3d2b0f"/>
        <circle cx="16" cy="19.5" r="0.8" fill="#f0c040"/>
        <rect x="15.65" y="19.5" width="0.7" height="1.6" fill="#f0c040"/>
      </svg>
      <h1>TB Chest Counter</h1>
    </div>
  </div>
  <div class="container">
    <div class="card">
      <div class="card-body card-body-padded" style="text-align:center;padding:48px 24px;">
        <h2 style="margin-top:0">Share link not found</h2>
        <p class="muted-copy" style="max-width:480px;margin:12px auto 0;line-height:1.6;">
          This share link doesn't exist or has been revoked by the clan admin.
          Double-check the URL, or ask whoever sent it to generate a fresh one.
        </p>
      </div>
    </div>
  </div>
</body>
</html>`;
}
/**
 * Apply the noindex / no-referrer / no-store header set to every response
 * out of this router. The token is unguessable but the URL still leaks
 * through copy-paste and browser history; we want crawlers and analytics
 * referrers not to amplify that leak.
 */
function applyShareHeaders(res) {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
}
function paramAsString(p) {
    if (Array.isArray(p))
        return p[0] ?? '';
    return p ?? '';
}
/**
 * Resolve a URL key to the clan behind it, via the share_links ledger — the
 * sole authority since v74. A clan can hold several live keys at once, so the
 * link row (not the clan) is what usage is counted against: that per-key split
 * is the whole reason multiple links exist.
 *
 * Returns null for a key that doesn't resolve OR whose clan has been soft
 * deleted (getClanById filters those), so a revoked link and a deleted clan
 * are indistinguishable from outside.
 */
function resolveShare(token, { countHit = true } = {}) {
    if (!share_token_js_1.SHARE_TOKEN_REGEX.test(token))
        return null;
    const link = (0, share_link_repo_js_1.resolveActiveShareLink)(token);
    if (!link)
        return null;
    const clan = (0, clan_repo_js_1.getClanById)(link.clanId);
    if (!clan)
        return null;
    // Count the data-API hit (best-effort; never blocks the response). Page
    // loads are counted separately in publicShareTokenHandler.
    if (countHit)
        (0, share_link_repo_js_1.recordApiHit)(link.id);
    return { clan, linkId: link.id };
}
/** Thin wrapper for the handlers that only need the clan. */
function resolveClan(token, opts) {
    return resolveShare(token, opts)?.clan ?? null;
}
/**
 * Public-side twin of the authenticated router's resolveShareCode: pick
 * which of the clan's trackers a request is reading. Only codes this clan
 * holds snapshots under are accepted, so a share token can't be used to
 * name some other clan's code — anything unrecognised falls back to the
 * clan's current one.
 */
function resolvePublicShareCode(clanId, currentCode, requested) {
    const asked = typeof requested === 'string' ? requested.trim() : '';
    if (!asked || asked === currentCode)
        return currentCode;
    const archived = (0, external_repo_js_1.listClanShareCodes)(clanId);
    return archived.some((a) => a.shareCode === asked) ? asked : currentCode;
}
/**
 * Top-level share-page handler. Mounted in server.ts ahead of the
 * requireAuth middleware. Only acts on paths matching the share-key regex
 * (a single alphanumeric segment, 3-10 chars — wide enough for both a
 * generated token and a vanity key). Anything else — /robots.txt,
 * /css/foo.css, a multi-segment path — falls through via next() to the rest
 * of the routing table, as does any segment in RESERVED_SHARE_KEYS.
 *
 * Express 5's path-to-regexp doesn't support inline regex constraints,
 * so we do the match here in middleware instead of in the route path.
 */
function publicShareTokenHandler(req, res, next) {
    // Only handle GETs of a bare /<key> — let everything else through.
    if (req.method !== 'GET') {
        next();
        return;
    }
    const segs = req.path.split('/').filter(Boolean);
    if (segs.length !== 1 || !share_token_js_1.SHARE_TOKEN_REGEX.test(segs[0])) {
        next();
        return;
    }
    if (share_token_js_1.RESERVED_SHARE_KEYS.has(segs[0].toLowerCase())) {
        // A path the app itself owns can never be a share key (validateVanityKey
        // refuses them), so hand it straight back to the routing table rather
        // than answering "share link not found" for /login or /dashboard.
        next();
        return;
    }
    const link = (0, share_link_repo_js_1.resolveActiveShareLink)(segs[0]);
    const clan = link ? (0, clan_repo_js_1.getClanById)(link.clanId) : null;
    if (!link || !clan) {
        // 404 (not 401) so probing doesn't leak which 6-char strings are valid.
        // Serve a styled page rather than bare text so a mistyped or revoked
        // link lands somewhere readable.
        applyShareHeaders(res);
        res.status(404).type('html').send(renderShareNotFound());
        return;
    }
    // Count this page load against THIS link's counters (best-effort).
    (0, share_link_repo_js_1.recordVisit)(link.id);
    applyShareHeaders(res);
    res.type('html').send(readHtmlWithVersion('public-share.html'));
}
/**
 * /api/public/:token/* — read-only data endpoints used by the public
 * share page. Mounted via app.use('/api/public', ...) in server.ts.
 */
function createPublicShareApiRouter(scanLoop) {
    const router = (0, express_1.Router)();
    router.use((_req, res, next) => {
        applyShareHeaders(res);
        next();
    });
    // GET /boards — the login page's "Public boards" list: every ACTIVE clan
    // holding a live share link, by name, with one link to its board (see
    // listPublicBoardTokens for which one). Each link is built on the clan's own
    // domain, so SIK's board opens on sinful.day even from cwb.fyi's login page.
    //
    // This publishes the listed keys to anyone who opens /login — deliberately:
    // a board an admin has shared is meant to be found. A clan that wants out
    // revokes its links; a paused (inactive) clan isn't advertised. Not counted
    // as a hit on any link: nobody has opened a board yet.
    router.get('/boards', (_req, res) => {
        const tokens = (0, share_link_repo_js_1.listPublicBoardTokens)();
        const globalUrl = (0, index_js_1.loadConfig)().webExternalUrl;
        const boards = (0, clan_repo_js_1.listClans)({ activeOnly: true })
            .filter((c) => tokens.has(c.id))
            .map((c) => ({ name: c.name, url: `${(0, clan_repo_js_1.clanPublicUrl)(c, globalUrl)}/${tokens.get(c.id)}` }))
            .sort((a, b) => a.name.localeCompare(b.name));
        res.json({ boards });
    });
    // GET /:token/clan — minimum needed by the public page to render a
    // header and decide whether to show the ChestTracker tab.
    router.get('/:token/clan', (req, res) => {
        const token = paramAsString(req.params.token);
        const clan = resolveClan(token);
        if (!clan) {
            res.status(404).json({ error: 'Not found' });
            return;
        }
        const goal = (0, leaderboard_handler_js_1.resolveWeeklyGoal)(clan);
        res.json({
            clanName: clan.name,
            // The clan's in-game logo (a public, path-versioned /game-art image —
            // the game shows it to anyone on the map); null until a scan read it.
            clanLogoUrl: (0, clan_logo_js_1.clanLogoUrl)((0, game_clan_repo_js_1.getClanInfo)(clan.id)?.logo ?? null),
            ctEnabled: !!clan.ctShareCode,
            // The frontend mirrors the same period→[from,to) math used by the
            // authenticated app, which depends on the configured day-rollover
            // hour. No PII; same value is exposed by /api/stats.
            gameDayRolloverUtcHour: (0, index_js_1.loadConfig)().gameDayRolloverUtcHour,
            // 'sunday', 'ancients' or 'ancients-sk' (Tinman to Tinman) — how this clan cuts its
            // week, so the share page's Weekly tab is the same window as the app's.
            weekStart: clan.weekStart,
            // The clan's weekly points goal, or null when they haven't set one. Rides
            // on this call rather than getting an endpoint of its own because the page
            // already blocks on /clan before its first render — a separate fetch would
            // make the goal line pop in a beat after the table. Same resolver the
            // authenticated /api/leaderboard/goal uses, so a goal that is off or
            // unconfigured reads as null on both surfaces.
            leaderboardWeeklyGoalPoints: goal.weeklyPoints,
            // Every earlier goal, so last week is coloured by last week's goal.
            leaderboardGoalHistory: goal.history,
        });
    });
    // GET /:token/scan-status — "Last scan … · Next scan in …" above the board.
    // Times only: no error text, no progress, nothing about other clans. The page
    // polls it, so it is NOT counted as an API hit — a tab left open would
    // otherwise outcount every real read on the link's usage figures.
    router.get('/:token/scan-status', (req, res) => {
        const token = paramAsString(req.params.token);
        const clan = resolveClan(token, { countHit: false });
        if (!clan) {
            res.status(404).json({ error: 'Not found' });
            return;
        }
        // The last COMPLETED scan, as on the dashboard's Last Scan card: the moment
        // the board was last whole. A failed run that kept a few chests doesn't
        // reset it, so a clan whose scans keep failing reads as stale, which it is.
        const last = (0, session_repo_js_1.getLastCompletedSession)(clan.id);
        // `due` and a RELATIVE nextScanInMs, never a time to compare against the
        // visitor's clock — see clan-scan-schedule.ts for the flicker that caused.
        const schedule = scanLoop?.getClanScanSchedule(clan.id)
            ?? { scanning: false, due: false, nextScanInMs: null };
        res.json({
            lastScanAt: last?.completedAt ?? null,
            scanning: schedule.scanning,
            due: schedule.due,
            nextScanInMs: schedule.nextScanInMs,
        });
    });
    // GET /:token/leaderboard — same query model as the authenticated
    // /api/leaderboard route, scoped to the clan that owns the token.
    // Both endpoints share queryLeaderboard() so the data, filtering and
    // re-ranking semantics stay identical.
    //
    // `compare=1` marks the board's second read — the window before, for its
    // "vs last week" delta — which is NOT counted as an API hit: one view of the
    // board is one read of the link, as it was before the delta existed.
    router.get('/:token/leaderboard', (req, res) => {
        const token = paramAsString(req.params.token);
        const clan = resolveClan(token, { countHit: req.query.compare !== '1' });
        if (!clan) {
            res.status(404).json({ error: 'Not found' });
            return;
        }
        // Each row carries the member's in-game hero portrait (game art, public in
        // the game too), so the board shows the same faces the Members board does —
        // but NEVER a photo someone uploaded: those are served to signed-in viewers
        // only (routes/avatars.ts). Null for a member not linked to a game player.
        const players = (0, game_profile_repo_js_1.getGamePlayersByMember)(clan.id);
        res.json((0, leaderboard_handler_js_1.queryLeaderboard)(clan.id, (0, leaderboard_handler_js_1.parseLeaderboardQuery)(req)).map((e) => {
            const p = players.get(e.memberId);
            return {
                ...e,
                hero: p?.avatarUrl ? { avatarUrl: p.avatarUrl, frameUrl: p.frameUrl, heroLevel: p.heroLevel } : null,
            };
        }));
    });
    // GET /:token/leaderboard/:memberId/breakdown — one board row's chests and
    // points split by the source that paid them, for the window in ?from/?to
    // (parsed exactly as /leaderboard parses it). Feeds the per-player hover card
    // and the tap-to-open sheet on a phone. Only an ACTIVE member of the token's
    // clan answers — the people the board already lists — so an id from another
    // clan, or a former member, is a 404 like a bad token.
    //
    // NOT counted as an API hit: it fires on hover, and one visitor running the
    // pointer down the board would otherwise outcount every real read the link
    // gets — the reason /scan-status isn't counted either.
    router.get('/:token/leaderboard/:memberId/breakdown', (req, res) => {
        const token = paramAsString(req.params.token);
        const clan = resolveClan(token, { countHit: false });
        if (!clan) {
            res.status(404).json({ error: 'Not found' });
            return;
        }
        const raw = paramAsString(req.params.memberId);
        const memberId = /^\d{1,10}$/.test(raw) ? Number(raw) : NaN;
        if (!Number.isSafeInteger(memberId) || memberId <= 0) {
            res.status(400).json({ error: 'Invalid member id' });
            return;
        }
        const { from, to } = (0, leaderboard_handler_js_1.parseLeaderboardQuery)(req);
        const breakdown = (0, member_source_breakdown_js_1.getMemberSourceBreakdown)(clan.id, memberId, from, to);
        if (!breakdown) {
            res.status(404).json({ error: 'Not found' });
            return;
        }
        // What the game reports about the player, for the card's header: rank,
        // city level, VIP, Gold Pass, Gold Ingots, shield / burning (all public in
        // the game too — the map shows them), hero
        // level and portrait. Null when the
        // member is not linked to a game player.
        const playerId = (0, game_profile_repo_js_1.gamePlayerIdForMember)(memberId, clan.id);
        const p = playerId === null ? null : (0, game_profile_repo_js_1.getGamePlayer)(clan.id, playerId);
        const game = p ? {
            role: p.role, joinedAt: p.joinedAt, inClan: p.inClan, cityLevel: p.cityLevel, vip: p.vip,
            goldPass: p.goldPass, goldIngots: p.goldIngots, shielded: p.shielded, burning: p.burning,
            heroLevel: p.heroLevel, heroAvatar: p.heroAvatar, avatarUrl: p.avatarUrl,
            frameUrl: p.frameUrl,
        } : null;
        res.json({ ...breakdown, game });
    });
    // GET /:token/faq — the leaderboard FAQ modal: the global points-per-chest
    // table, plus who a visitor can ask for an account. Contacts are this
    // clan's admins and the site's superadmins, by USERNAME only (see
    // listSiteContacts) — which is the point of the page, but it does put admin
    // login names in front of anyone holding the link.
    router.get('/:token/faq', (req, res) => {
        const token = paramAsString(req.params.token);
        const clan = resolveClan(token);
        if (!clan) {
            res.status(404).json({ error: 'Not found' });
            return;
        }
        res.json((0, leaderboard_handler_js_1.buildLeaderboardFaq)(clan.id));
    });
    // GET /:token/external/latest — full latest-snapshot detail for the
    // ChestTracker tab. Mirrors what the authenticated /api/external/status
    // exposes: snapshot detail (players + categories + settings + previousWeek
    // for week-over-week deltas), share code, and the last-checked
    // timestamp from the poll log so the meta strip can show "Last checked".
    // The snapshot data is already public on chesttracker.com.
    router.get('/:token/external/latest', (req, res) => {
        const token = paramAsString(req.params.token);
        const clan = resolveClan(token);
        if (!clan || !clan.ctShareCode) {
            res.status(404).json({ error: 'Not found' });
            return;
        }
        // Honour ?shareCode= so a shared link can browse the clan's archived
        // trackers too, validated against the codes this clan actually owns
        // rows under (see resolvePublicShareCode).
        const shareCode = resolvePublicShareCode(clan.id, clan.ctShareCode, req.query.shareCode);
        const latest = (0, external_repo_js_1.getLatestSnapshot)({ clanId: clan.id, shareCode });
        if (!latest) {
            res.json({
                snapshot: null,
                shareCode,
                isArchived: shareCode !== clan.ctShareCode,
                lastCheckedAt: (0, external_repo_js_1.getLatestPollAt)({ clanId: clan.id, shareCode }),
            });
            return;
        }
        const detail = (0, external_repo_js_1.getSnapshot)(latest.id);
        res.json({
            snapshot: detail,
            shareCode,
            isArchived: shareCode !== clan.ctShareCode,
            lastCheckedAt: (0, external_repo_js_1.getLatestPollAt)({ clanId: clan.id, shareCode }),
        });
    });
    // GET /:token/external/share-codes — the clan's tracker archive, so the
    // public page can offer the same code picker the authenticated tab has.
    router.get('/:token/external/share-codes', (req, res) => {
        const token = paramAsString(req.params.token);
        const clan = resolveClan(token);
        if (!clan || !clan.ctShareCode) {
            res.status(404).json({ error: 'Not found' });
            return;
        }
        const rows = (0, external_repo_js_1.listClanShareCodes)(clan.id).map((r) => ({
            ...r,
            isCurrent: r.shareCode === clan.ctShareCode,
        }));
        if (!rows.some((r) => r.isCurrent)) {
            rows.unshift({
                shareCode: clan.ctShareCode,
                snapshots: 0,
                weeks: 0,
                firstWindow: '',
                lastWindow: '',
                firstFetch: '',
                lastFetch: '',
                kingdom: null,
                isCurrent: true,
            });
        }
        res.json({ current: clan.ctShareCode, rows });
    });
    // GET /:token/external/snapshots — list snapshots for this clan's share
    // code only. Returns the same shape as the admin
    // /api/external/snapshots endpoint (rows: SnapshotRow[]).
    router.get('/:token/external/snapshots', (req, res) => {
        const token = paramAsString(req.params.token);
        const clan = resolveClan(token);
        if (!clan || !clan.ctShareCode) {
            res.status(404).json({ error: 'Not found' });
            return;
        }
        const limit = (0, parse_int_js_1.parseBoundedInt)(req.query.limit, 20, { min: 1, max: 100 });
        const offset = (0, parse_int_js_1.parseBoundedInt)(req.query.offset, 0, { min: 0, max: 1_000_000 });
        const shareCode = resolvePublicShareCode(clan.id, clan.ctShareCode, req.query.shareCode);
        const result = (0, external_repo_js_1.listSnapshots)({ limit, offset, clanId: clan.id, shareCode });
        res.json({ total: result.total, limit, offset, rows: result.rows });
    });
    // POST /:token/beacon — best-effort analytics beacon from the public
    // page (navigator.sendBeacon). Fire-and-forget: always 204, never leaks
    // whether the token is valid, and never counts as an API hit. The client
    // sends one 'enter' event (classifying new vs returning from its own
    // localStorage) and one 'leave' event on pagehide (visit duration +
    // whether the viewer switched day/week/month). Values are bounded here so
    // a hand-crafted POST can't store absurd numbers.
    router.post('/:token/beacon', (0, express_1.json)({ limit: '1kb' }), (req, res) => {
        const token = paramAsString(req.params.token);
        // Resolve the link WITHOUT going through resolveShare() — the beacon
        // must not inflate the api-hit counter.
        const link = share_token_js_1.SHARE_TOKEN_REGEX.test(token) ? (0, share_link_repo_js_1.resolveActiveShareLink)(token) : null;
        if (link && (0, clan_repo_js_1.getClanById)(link.clanId)) {
            const body = (req.body ?? {});
            const event = body.event === 'leave' ? 'leave' : body.event === 'enter' ? 'enter' : null;
            if (event) {
                const rawMs = Number(body.durationMs);
                const durationMs = Math.min(Math.max(Number.isFinite(rawMs) ? rawMs : 0, 0), 6 * 60 * 60 * 1000);
                (0, share_link_repo_js_1.recordBeacon)(link.id, {
                    event,
                    isReturning: !!body.isReturning,
                    durationMs,
                    changedTimeframe: !!body.changedTimeframe,
                });
            }
        }
        res.status(204).end();
    });
    // GET /:token/external/snapshots/:id — full snapshot detail. Refuses
    // if the snapshot's share code doesn't match the clan's, so a valid
    // public token can't enumerate other clans' snapshots by id.
    router.get('/:token/external/snapshots/:id', (req, res) => {
        const token = paramAsString(req.params.token);
        const clan = resolveClan(token);
        if (!clan || !clan.ctShareCode) {
            res.status(404).json({ error: 'Not found' });
            return;
        }
        const id = Number.parseInt(paramAsString(req.params.id), 10);
        if (!Number.isFinite(id)) {
            res.status(400).json({ error: 'Invalid id' });
            return;
        }
        // Ownership is clan_id, not the clan's live share code — otherwise
        // every snapshot from a tracker the clan has since moved off would
        // 404 here even though the archive picker offers it.
        const detail = (0, external_repo_js_1.getSnapshot)(id);
        if (!detail || detail.clanId !== clan.id) {
            res.status(404).json({ error: 'Not found' });
            return;
        }
        res.json(detail);
    });
    return router;
}
//# sourceMappingURL=public-share.js.map
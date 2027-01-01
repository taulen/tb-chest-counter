#!/usr/bin/env node
// RUNS-BY-HAND: it redeploys the very container the boot path lives in (the restart it triggers would kill it mid-run), and it fires from the dev machine right after a push.
//
// Redeploy prod: POST the Portainer stack webhook, but only once the scanner
// is idle, then wait until the new build answers.
//
//   node scripts/deploy-when-idle.mjs            wait for idle, deploy, confirm
//   node scripts/deploy-when-idle.mjs --check    print the verdict, deploy nothing
//   node scripts/deploy-when-idle.mjs --live     which commit prod runs, deploy nothing
//   node scripts/deploy-when-idle.mjs --max-wait 120   give up after 120 min (default 90)
//
// The build id prod shows (/api/health, the site footer's "build 308bfe6") is
// NOT a git commit: Portainer builds without .git, so the Dockerfile hashes the
// shipped code instead (BUILD_FINGERPRINT). This script recomputes that hash
// for main's recent commits and names the commit prod runs.
//
// A redeploy restarts the container, and a restart mid-scan loses the cycle:
// every Open click has already claimed its chest in-game. Waiting on one scan
// session is NOT enough. A cycle scans every active clan back to back, with
// about half a minute between clans where no session is pending (the might and
// resource phases, then the next clan's login). On Nov 13 2026 a deploy fired
// in that gap and killed the next clan's scan 10 s in. So this waits on the
// loop's own state, /api/health → scanner.busy, which holds for the whole
// cycle and for manual scans, and on the next scheduled cycle being far enough
// off that it can't start while Portainer rebuilds.
//
// It also waits while the login bridge is open (/api/health → bridgeOpen): the
// bridge pauses scanning, so the scanner looks idle exactly while an admin is
// using the game in it. A deploy on Jan 1 2027 cut one off 44 s in.
//
// Config (never committed: the repo is public): deploy.local.json at the repo
// root, {"webhook": "<Portainer stack webhook URL>", "site": "https://<prod>"},
// or the env vars TB_DEPLOY_WEBHOOK / TB_SITE_URL. The webhook's host sits
// behind Cloudflare Access: either "webhookVia": "<LAN address of the reverse
// proxy>" (the POST then goes straight there, never through Cloudflare; TLS is
// still checked against the webhook's hostname), or "accessClientId" +
// "accessClientSecret" (a service token its Service Auth policy admits),
// sent with the POST.
//
// A Claude Code hook (.claude/hooks/guard-deploy.mjs) refuses any shell command
// that calls the webhook directly, so this script is the only way to deploy.

import { readFileSync } from 'node:fs';
import https from 'node:https';
import { isIP } from 'node:net';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The next scheduled cycle must be at least this far off when the webhook fires. */
export const NEXT_SCAN_MARGIN_MS = 5 * 60_000;
const POLL_MS = 20_000;
const BUILD_WAIT_MS = 10 * 60_000;

/**
 * Whether prod can be redeployed now, from its /api/health body. Fails closed:
 * a body without scanner state (an older build, an error page) is a no.
 *
 * @returns {{ ok: boolean, final: boolean, reason: string }} final = waiting won't change it
 */
export function deployVerdict(health, now = Date.now()) {
  const scanner = health && typeof health === 'object' ? health.scanner : undefined;
  if (!scanner || typeof scanner !== 'object' || typeof scanner.busy !== 'boolean') {
    return {
      ok: false,
      final: true,
      reason: "prod's /api/health reports no scanner state (a build older than this script?). Check by hand that no scan cycle is running.",
    };
  }
  if (health.bridgeOpen === true) return { ok: false, final: false, reason: 'the login bridge is open' };
  if (scanner.busy) return { ok: false, final: false, reason: 'a scan cycle is running' };
  const next = typeof scanner.nextScanAt === 'number' ? scanner.nextScanAt : null;
  if (next !== null && next - now < NEXT_SCAN_MARGIN_MS) {
    const secs = Math.max(0, Math.round((next - now) / 1000));
    return { ok: false, final: false, reason: `the next scan cycle starts in ${secs}s` };
  }
  const when = next === null ? 'none scheduled' : `next cycle in ${Math.round((next - now) / 60_000)} min`;
  // A build from before Jan 1 2027 doesn't report the bridge: say so, don't claim it.
  const bridge = health.bridgeOpen === false ? 'login bridge closed' : "this build doesn't say whether the login bridge is open";
  return { ok: true, final: false, reason: `scanner idle (${when}), ${bridge}` };
}

function loadConfig() {
  let file = {};
  try {
    file = JSON.parse(readFileSync(path.join(ROOT, 'deploy.local.json'), 'utf8'));
  } catch { /* fall back to env */ }
  const webhook = process.env.TB_DEPLOY_WEBHOOK || file.webhook;
  const site = (process.env.TB_SITE_URL || file.site || '').replace(/\/+$/, '');
  if (!webhook || !site) {
    throw new Error('Missing config: put {"webhook": "...", "site": "https://..."} in deploy.local.json (gitignored), or set TB_DEPLOY_WEBHOOK and TB_SITE_URL.');
  }
  // A Cloudflare Access service token for the webhook's host, sent only with
  // the webhook POST. Both or neither.
  const accessId = process.env.TB_DEPLOY_ACCESS_CLIENT_ID || file.accessClientId;
  const accessSecret = process.env.TB_DEPLOY_ACCESS_CLIENT_SECRET || file.accessClientSecret;
  if (!accessId !== !accessSecret) {
    throw new Error('Half a service token: deploy.local.json needs both accessClientId and accessClientSecret, or neither.');
  }
  const webhookHeaders = accessId
    ? { 'CF-Access-Client-Id': accessId, 'CF-Access-Client-Secret': accessSecret }
    : {};
  // The webhook's host reached at this address instead of through public DNS.
  const webhookVia = process.env.TB_DEPLOY_WEBHOOK_VIA || file.webhookVia || '';
  if (webhookVia && !isIP(webhookVia)) {
    throw new Error(`webhookVia must be an IP address, got "${webhookVia}".`);
  }
  return { webhook, site, webhookHeaders, webhookVia };
}

/**
 * POST the webhook. Never follows a redirect (Portainer answers a webhook
 * itself). With `via`, the hostname resolves to that address for this one
 * request; SNI and the certificate check still use the URL's hostname.
 *
 * @returns {Promise<{ status: number, location: string }>}
 */
function postWebhook(webhook, headers, via) {
  if (!via) {
    return fetch(webhook, { method: 'POST', headers, redirect: 'manual', signal: AbortSignal.timeout(30_000) })
      .then((res) => ({ status: res.status, location: res.headers.get('location') ?? '' }));
  }
  const family = isIP(via);
  return new Promise((resolve, reject) => {
    const req = https.request(webhook, {
      method: 'POST',
      headers: { ...headers, 'Content-Length': 0 },
      lookup: (_host, opts, cb) => (opts && opts.all ? cb(null, [{ address: via, family }]) : cb(null, via, family)),
    }, (res) => {
      res.resume();
      resolve({ status: res.statusCode ?? 0, location: String(res.headers.location ?? '') });
    });
    req.setTimeout(30_000, () => req.destroy(new Error(`webhook via ${via}: no answer in 30 s`)));
    req.on('error', reject);
    req.end();
  });
}

async function readHealth(site) {
  try {
    const res = await fetch(`${site}/api/health`, { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/** Deploying an unpushed HEAD ships nothing new; say so before waiting. */
function assertPushed() {
  const status = execFileSync('git', ['status', '-sb'], { cwd: ROOT, encoding: 'utf8' }).split('\n')[0];
  if (/\[ahead \d+/.test(status)) throw new Error(`Local commits are not pushed (${status.trim()}). Push first.`);
}

// ── Build fingerprint → commit ────────────────────────────────────────────
//
// The Dockerfile's step, which this must reproduce byte for byte:
//   find dist src/web/public -type f \( -name '*.js' -o -name '*.json'
//     -o -name '*.html' -o -name '*.css' \) | sort | xargs sha256sum
//     | sha256sum | cut -c1-7
// on Portainer's Linux checkout: the committed files as git stores them (no
// .gitattributes, so no CRLF), sorted bytewise (the image's POSIX locale).

const FINGERPRINT_ROOTS = ['dist', 'src/web/public'];
const FINGERPRINTED = /\.(js|json|html|css)$/;
/** How far back main is searched for the commit a fingerprint belongs to. */
const LIVE_SEARCH_DEPTH = 40;

/**
 * The Dockerfile's BUILD_FINGERPRINT from [path, sha256 hex] of every file
 * under the fingerprint roots. Files of other types are ignored, as find does.
 */
export function fingerprintFromHashes(entries) {
  const lines = entries
    .filter(([p]) => FINGERPRINTED.test(p))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([p, sha]) => `${sha}  ${p}\n`)
    .join('');
  return createHash('sha256').update(lines).digest('hex').slice(0, 7);
}

function git(args, input) {
  return execFileSync('git', args, { cwd: ROOT, input, maxBuffer: 512 * 1024 * 1024 });
}

/** sha256 of each blob not yet in `cache`, read in one `git cat-file --batch`. */
function hashBlobs(ids, cache) {
  const missing = [...new Set(ids.filter((id) => !cache.has(id)))];
  if (missing.length === 0) return;
  const out = git(['cat-file', '--batch'], `${missing.join('\n')}\n`);
  let off = 0;
  for (const id of missing) {
    const nl = out.indexOf(10, off);
    const [, type, size] = out.subarray(off, nl).toString('utf8').split(' ');
    if (type !== 'blob') throw new Error(`git cat-file: ${id} is ${type}`);
    const end = nl + 1 + Number(size);
    cache.set(id, createHash('sha256').update(out.subarray(nl + 1, end)).digest('hex'));
    off = end + 1;
  }
}

/** The fingerprint a Docker build of `rev` gets. `cache` (blob id → sha256) spares re-reading unchanged files. */
export function commitFingerprint(rev, cache = new Map()) {
  const files = git(['ls-tree', '-r', '-z', rev, '--', ...FINGERPRINT_ROOTS]).toString('utf8')
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const tab = line.indexOf('\t');
      const [mode, type, id] = line.slice(0, tab).split(' ');
      return { mode, type, id, path: line.slice(tab + 1) };
    })
    // find -type f: regular files only, no symlinks or submodules.
    .filter((f) => f.type === 'blob' && (f.mode === '100644' || f.mode === '100755') && FINGERPRINTED.test(f.path));
  hashBlobs(files.map((f) => f.id), cache);
  return fingerprintFromHashes(files.map((f) => [f.path, cache.get(f.id)]));
}

const short = (rev) => git(['rev-parse', '--short', rev]).toString('utf8').trim();
const subject = (rev) => git(['log', '-1', '--format=%s', rev]).toString('utf8').trim();
const isAncestor = (a, b) => {
  try { git(['merge-base', '--is-ancestor', a, b]); return true; } catch { return false; }
};

/** origin/main as GitHub has it now (what Portainer builds); local HEAD if the fetch fails. */
function mainTip() {
  try {
    git(['fetch', '-q', 'origin', 'main']);
    return git(['rev-parse', 'origin/main']).toString('utf8').trim();
  } catch {
    return git(['rev-parse', 'HEAD']).toString('utf8').trim();
  }
}

/**
 * Which commit of main a build fingerprint is, said in one line, with whether
 * it holds this checkout's HEAD. Commits that change no shipped file (docs,
 * tests, scripts) share their parent's fingerprint; the newest is named.
 */
export function describeFingerprint(fingerprint, { tip = mainTip(), cache = new Map() } = {}) {
  if (!fingerprint) return 'no fingerprint';
  try {
    const revs = git(['rev-list', `--max-count=${LIVE_SEARCH_DEPTH}`, tip]).toString('utf8').trim().split('\n');
    let newest = null;
    let oldest = null;
    for (const rev of revs) {
      const hit = commitFingerprint(rev, cache) === fingerprint;
      if (hit) { newest ??= rev; oldest = rev; } else if (newest) break;
    }
    if (!newest) return `${fingerprint} = none of main's last ${LIVE_SEARCH_DEPTH} commits (code not on main?)`;
    const head = git(['rev-parse', 'HEAD']).toString('utf8').trim();
    const yours = commitFingerprint(head, cache) === fingerprint ? 'your HEAD\'s code'
      : isAncestor(head, oldest) ? `includes your HEAD ${short(head)}`
        : `does NOT include your HEAD ${short(head)}`;
    const since = oldest === newest ? '' : ` (same shipped code since ${short(oldest)} "${subject(oldest)}")`;
    return `${fingerprint} = commit ${short(newest)} "${subject(newest)}"${since} — ${yours}`;
  } catch (err) {
    return `${fingerprint} (no commit found: ${String(err?.message ?? err).split('\n')[0]})`;
  }
}

const stamp = () => new Date().toISOString().slice(11, 19);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.includes('--check');
  const maxWaitIdx = args.indexOf('--max-wait');
  const maxWaitMs = (maxWaitIdx >= 0 ? Number(args[maxWaitIdx + 1]) : 90) * 60_000;
  const { webhook, site, webhookHeaders, webhookVia } = loadConfig();

  if (checkOnly) {
    const v = deployVerdict(await readHealth(site));
    console.log(`${v.ok ? 'OK' : 'NOT NOW'}: ${v.reason}`);
    return v.ok ? 0 : 1;
  }

  if (args.includes('--live')) {
    const health = await readHealth(site);
    if (!health?.fingerprint) { console.log("prod's /api/health did not answer with a build fingerprint"); return 1; }
    console.log(`prod runs build ${describeFingerprint(health.fingerprint)} (built ${health.builtAt})`);
    return 0;
  }

  assertPushed();
  // One blob cache for every lookup below: each reads main's recent commits.
  const cache = new Map();
  const live = await readHealth(site);
  if (live?.fingerprint) console.log(`[${stamp()}] prod runs ${describeFingerprint(live.fingerprint, { cache })}`);
  const deadline = Date.now() + maxWaitMs;
  let lastReason = '';
  let before = null;
  for (;;) {
    const health = await readHealth(site);
    const v = deployVerdict(health);
    if (v.reason !== lastReason) {
      console.log(`[${stamp()}] ${v.ok ? 'ready' : 'waiting'}: ${v.reason}`);
      lastReason = v.reason;
    }
    if (v.final) return 2;
    if (v.ok) { before = health; break; }
    if (Date.now() > deadline) {
      console.log(`[${stamp()}] gave up after ${Math.round(maxWaitMs / 60_000)} min: ${v.reason}. Nothing deployed.`);
      return 3;
    }
    await sleep(POLL_MS);
  }

  // What Portainer is about to build: main as it is now, after the wait.
  // Reporting only: a git hiccup here must never stop the deploy.
  const tip = mainTip();
  let expected = null;
  try { expected = commitFingerprint(tip, cache); } catch { /* the build is still confirmed by its change */ }
  // A push that changes no shipped file (docs, tests, scripts) rebuilds to the
  // same fingerprint, so there is no new build to wait for.
  const sameCode = before.fingerprint === expected;
  if (sameCode) console.log(`[${stamp()}] main ${short(tip)} ships the same code as prod (${expected}): no new build to wait for`);

  // Never follow a redirect: Portainer answers a webhook itself, so a 3xx is
  // something in front of it. On Dec 29 2026 Cloudflare Access sent the POST
  // to its sign-in page, whose 200 read as "accepted" and nothing deployed.
  const res = await postWebhook(webhook, webhookHeaders, webhookVia);
  console.log(`[${stamp()}] webhook${webhookVia ? ` (via ${webhookVia})` : ''}: HTTP ${res.status}`);
  if (res.status >= 300 && res.status < 400) {
    const to = res.location;
    let host = '';
    try { host = new URL(to, webhook).host; } catch { /* no usable Location */ }
    console.log(`[${stamp()}] webhook redirected${host ? ` to ${host}` : ''}: it never reached Portainer${/cloudflareaccess\.com$/i.test(host) ? ` (Cloudflare Access sign-in: ${webhookHeaders['CF-Access-Client-Id'] ? 'the service token was not accepted — check its Service Auth policy and expiry' : 'the webhook path needs a Service Auth policy, and accessClientId/accessClientSecret in deploy.local.json'})` : ''}`);
    return 4;
  }
  if (res.status !== 204 && res.status !== 200) return 4;
  if (sameCode) {
    console.log(`[${stamp()}] no code change to confirm: prod keeps build ${expected}`);
    return 0;
  }

  const buildDeadline = Date.now() + BUILD_WAIT_MS;
  while (Date.now() < buildDeadline) {
    await sleep(10_000);
    const now = await readHealth(site);
    if (now && now.fingerprint && now.fingerprint !== before.fingerprint) {
      // Named against main as it is NOW: a push that landed during the wait
      // is what Portainer built.
      console.log(`[${stamp()}] new build live (built ${now.builtAt}): ${describeFingerprint(now.fingerprint, { cache })}`);
      return 0;
    }
  }
  console.log(`[${stamp()}] webhook accepted, but the build fingerprint has not changed after ${BUILD_WAIT_MS / 60_000} min (expected ${expected} for ${short(tip)}). Check Portainer.`);
  return 5;
}

// Exit codes: 0 deployed (or --check: go), 1 error / --check: not now,
// 2 prod reports no scanner state, 3 gave up waiting, 4 webhook refused,
// 5 deployed but the new build never answered. exitCode, not exit(): on
// Windows, exit() right after a fetch trips a libuv assertion.
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().then(
    (code) => { process.exitCode = code; },
    (err) => {
      console.error(String(err?.message ?? err));
      process.exitCode = 1;
    },
  );
}

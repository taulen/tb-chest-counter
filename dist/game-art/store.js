"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.CATALOG_NAMES_FILE = exports.FILE_RE = exports.VERSION_RE = exports.ART_SELECTION_VERSION = void 0;
exports.gameArtDir = gameArtDir;
exports.readState = readState;
exports.loadIndex = loadIndex;
exports.resetGameArtMemo = resetGameArtMemo;
exports.servedVersions = servedVersions;
exports.currentGameArt = currentGameArt;
exports.gameArtUrl = gameArtUrl;
exports.noteMissingArt = noteMissingArt;
exports.resetMissingArtForTests = resetMissingArtForTests;
exports.heroAvatarImage = heroAvatarImage;
exports.avatarFrameImage = avatarFrameImage;
exports.ensureGameArt = ensureGameArt;
exports.startGameArtSchedule = startGameArtSchedule;
exports.stopGameArtSchedule = stopGameArtSchedule;
/**
 * Game art on the data volume, per game version:
 *
 *   data/game-art/state.json                  { current, previous }
 *   data/game-art/<catalogVersion>/index.json  see GameArtIndex
 *   data/game-art/<catalogVersion>/<name>.png
 *   data/game-art/static-<staticVersion>.json  icon slice of the static data (art-static.ts)
 *
 * ensureGameArt() checks the live catalogue version and, when it changed,
 * downloads only the bundles the selection needs (selection.ts), extracts their
 * images into a temp dir and renames it into place when complete. An image
 * whose bundle hash is unchanged since the previous version is copied instead
 * of downloaded. It never throws: a failed run logs and leaves the served
 * version alone. Only the current and previous versions are kept.
 *
 * The unit-icon frames (category `ui`) are not in the catalogue: they come
 * from the WebGL client build (webgl-client.ts, one ~43 MB download per client
 * build, reused across catalogue versions while the build is unchanged). They
 * are optional — when they cannot be read the troop icons show unframed and
 * the rest of the art is unaffected.
 */
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const crypto_1 = __importDefault(require("crypto"));
const logger_js_1 = require("../utils/logger.js");
const log_throttle_js_1 = require("../utils/log-throttle.js");
const catalog_js_1 = require("./catalog.js");
const unityfs_js_1 = require("./unityfs.js");
const extract_js_1 = require("./extract.js");
const spine_js_1 = require("./spine.js");
const png_js_1 = require("./png.js");
const selection_js_1 = require("./selection.js");
const art_static_js_1 = require("./art-static.js");
const mappings_js_1 = require("./mappings.js");
const unit_frames_js_1 = require("./unit-frames.js");
const webgl_client_js_1 = require("./webgl-client.js");
const status_js_1 = require("../game-patch/status.js");
const client_version_js_1 = require("../game-patch/client-version.js");
const client_protocol_js_1 = require("../game-patch/client-protocol.js");
const log = (0, logger_js_1.childLogger)('game-art');
/** Daily check failures repeat with the same cause; one line per 6 h is plenty. */
const warner = (0, log_throttle_js_1.createCoalescedWarner)((m) => log.warn({ noAlert: true }, m), 6 * 60 * 60 * 1000);
/**
 * What we extract changes when we start using a new kind of image (2: captain
 * portraits; 3: the Ancients artifacts and boss; 4: unit-icon frames from the
 * WebGL client; 5: captains' artifacts and equipment; 6: clan logo layers,
 * medal and ranking icons, every item icon; 7: captains' full-body art
 * (`_scaled`) and their tile pieces; 8: the Hall of Fame's faction windows
 * and crests; 9: the Dragon's icons, frame and pictures; 10: item tiles — the
 * quality-coloured item backs and the item frame from the WebGL client, for
 * the chest rewards; 11: titles' round icons and pictures (T29), for the
 * profile header; 12: every tree's picture (T1 branches), every sprite name
 * names.json carries (`named`) and every UI icon in the catalogue (`icons`,
 * ~2,600 small images) — extract before a page needs it — Nov 2026; 13: what a
 * patch added to the catalogue (`patch`), for Tools → What's new; 14: the
 * troop list's tier 8/9 names follow the Dec 10 2026 patch — Corax VIII, not
 * Corax I — so their icons match again; 15: every Epic's and group raid's map
 * icon, for the epic watch — Dec 19 2026; 16: the level plate of each step of
 * a hero's or captain's level, shields 1–6 from the client — Dec 24 2026; 17:
 * mappings `chestSources` and `timeIcons` — Jan 1 2027).
 * Bump this with every change to the selection or mappings: an index built with
 * an older one is re-extracted on the next run — reusing every image it already
 * has, so only the new bundles download — instead of waiting for a game patch.
 */
exports.ART_SELECTION_VERSION = 17;
exports.VERSION_RE = /^[0-9a-f]{32}$/;
exports.FILE_RE = /^[a-z0-9_-]{1,128}\.png$/;
function gameArtDir() {
    // GAME_ART_DIR: local runs and tools only; prod keeps data/game-art on the volume.
    return process.env.GAME_ART_DIR ? path_1.default.resolve(process.env.GAME_ART_DIR) : path_1.default.resolve('data', 'game-art');
}
// ---------------------------------------------------------------------------
// Reading (routes, mappings)
// ---------------------------------------------------------------------------
const stateMemo = new Map();
const indexMemo = new Map();
function writeJsonAtomic(file, value) {
    const tmp = `${file}.${process.pid}.${crypto_1.default.randomBytes(4).toString('hex')}.tmp`;
    fs_1.default.writeFileSync(tmp, JSON.stringify(value));
    fs_1.default.renameSync(tmp, file);
}
function readState(dir = gameArtDir()) {
    if (stateMemo.has(dir))
        return stateMemo.get(dir) ?? null;
    let state = null;
    try {
        const raw = JSON.parse(fs_1.default.readFileSync(path_1.default.join(dir, 'state.json'), 'utf8'));
        if (typeof raw.current === 'string' && exports.VERSION_RE.test(raw.current)) {
            state = {
                current: raw.current,
                previous: typeof raw.previous === 'string' && exports.VERSION_RE.test(raw.previous) ? raw.previous : null,
            };
        }
    }
    catch {
        state = null;
    }
    stateMemo.set(dir, state);
    return state;
}
function loadIndex(dir, version) {
    if (!exports.VERSION_RE.test(version))
        return null;
    const key = `${dir}\0${version}`;
    if (indexMemo.has(key))
        return indexMemo.get(key) ?? null;
    let index = null;
    try {
        index = JSON.parse(fs_1.default.readFileSync(path_1.default.join(dir, version, 'index.json'), 'utf8'));
        if (index.version !== version || !index.images)
            index = null;
    }
    catch {
        index = null;
    }
    indexMemo.set(key, index);
    return index;
}
/** Forget cached state (after an update, or in tests). */
function resetGameArtMemo() {
    stateMemo.clear();
    indexMemo.clear();
}
/** The versions the route serves: current and previous. */
function servedVersions(dir = gameArtDir()) {
    const s = readState(dir);
    const out = new Set();
    if (s?.current)
        out.add(s.current);
    if (s?.previous)
        out.add(s.previous);
    return out;
}
function currentGameArt(dir = gameArtDir()) {
    const s = readState(dir);
    return s ? loadIndex(dir, s.current) : null;
}
/** URL of an image of the current version, or null (and a hole noted: noteMissingArt). */
function gameArtUrl(name, dir = gameArtDir()) {
    const index = currentGameArt(dir);
    const img = index?.images[name];
    if (index && !img && name)
        noteMissingArt(index.version, name, dir);
    return index && img ? `/game-art/${index.version}/${img.file}` : null;
}
/** Per version: every address the catalogue listed (safeArtName), written by the run. */
exports.CATALOG_NAMES_FILE = 'catalog-names.txt';
// One line per minute at most: a page asks for many pictures at once, and each
// name is only ever reported once per art version (missingSeen), so batching
// keeps the warning buffer to a line per burst; the coalescer's window
// matches, so a batch is never swallowed into a "repeated" summary.
const MISSING_FLUSH_MS = 60_000;
const missingSeen = new Set();
const missingPending = new Map();
let missingTimer = null;
const catalogNames = new Map();
const missingWarner = (0, log_throttle_js_1.createCoalescedWarner)((m) => log.warn({ noAlert: true }, m), MISSING_FLUSH_MS);
function catalogHas(dir, version, name) {
    const key = `${dir}|${version}`;
    if (!catalogNames.has(key)) {
        try {
            catalogNames.set(key, new Set(fs_1.default.readFileSync(path_1.default.join(dir, version, exports.CATALOG_NAMES_FILE), 'utf8').split('\n')));
        }
        catch {
            catalogNames.set(key, null); // an index built before the list was written
        }
    }
    const names = catalogNames.get(key);
    return names ? names.has(name) : null;
}
/**
 * A page asked for a picture the current art doesn't have: a hole. Logged
 * once per name per art version, batched into one informational line a minute (a page asks for many at once), saying whether the game's catalogue
 * lists it — "listed" means the selection should take it (selection.ts),
 * "not listed" that the game has no such picture by that name.
 */
function noteMissingArt(version, name, dir = gameArtDir()) {
    const key = `${version}|${name}`;
    if (missingSeen.has(key))
        return;
    missingSeen.add(key);
    if (!missingPending.has(version))
        missingPending.set(version, new Set());
    missingPending.get(version).add(name);
    if (missingTimer)
        return;
    missingTimer = setTimeout(() => {
        missingTimer = null;
        for (const [v, names] of missingPending) {
            const listed = [];
            const unlisted = [];
            const unknown = [];
            for (const n of names) {
                const has = catalogHas(dir, v, n);
                (has === null ? unknown : has ? listed : unlisted).push(n);
            }
            const part = (label, list) => list.length ? `${label} ${list.length} (${list.slice(0, 12).join(', ')}${list.length > 12 ? ', …' : ''})` : '';
            missingWarner.warn(`missing:${v}`, `Game art ${v}: asked for pictures it hasn't got — ` + [
                part('in the catalogue, not selected:', listed),
                part('not in the catalogue:', unlisted),
                part('catalogue unknown:', unknown),
            ].filter(Boolean).join('; '));
        }
        missingPending.clear();
    }, MISSING_FLUSH_MS);
    missingTimer.unref?.();
}
/** Forget noted holes (tests). */
function resetMissingArtForTests() {
    missingSeen.clear();
    missingPending.clear();
    catalogNames.clear();
    if (missingTimer)
        clearTimeout(missingTimer);
    missingTimer = null;
}
/** The portrait image name for a player's heroAvatar (game_players.hero_avatar), or null. */
function heroAvatarImage(heroAvatar, dir = gameArtDir()) {
    return (0, mappings_js_1.heroAvatarImageFrom)(currentGameArt(dir)?.mappings ?? null, heroAvatar);
}
/** The frame image for a player's portrait (game_players.avatar_frame; the game's default when unknown), or null. */
function avatarFrameImage(frameId, dir = gameArtDir()) {
    return (0, mappings_js_1.avatarFrameImageFrom)(currentGameArt(dir)?.mappings ?? null, frameId);
}
const DEFAULT_CONCURRENCY = 6;
const BUNDLE_TIMEOUT_MS = 60_000;
const CATALOG_TIMEOUT_MS = 120_000;
/** A run with more failed bundles than this share is thrown away. */
const MAX_FAILED_SHARE = 0.2;
let inFlight = null;
/** The catalogue version the run in flight is reading, once it knows it. */
let attempting = null;
/**
 * Bring the art up to the live game version. Never throws; concurrent calls
 * share one run.
 */
function ensureGameArt(opts = {}) {
    if (inFlight)
        return inFlight;
    attempting = null;
    inFlight = runEnsure(opts)
        .then((result) => {
        (0, status_js_1.reportReaderOk)('art', result.version ?? attempting ?? '');
        return result;
    })
        .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        const served = readState(opts.dir ?? gameArtDir())?.current ?? null;
        // A patch we could not read alerts (game-patch/status.ts); not knowing
        // the live version means the versions endpoint failed — not a patch.
        if (attempting)
            (0, status_js_1.reportReaderFailed)('art', attempting, served, err);
        else
            warner.warn(`fail:${msg}`, `Game art update failed, keeping the served version: ${msg}`);
        return { status: 'failed', version: served, error: msg };
    })
        .finally(() => {
        inFlight = null;
    });
    return inFlight;
}
async function fetchBuffer(fetchImpl, url, timeoutMs, attempts = 3) {
    let lastErr;
    for (let i = 0; i < attempts; i++) {
        try {
            const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
            if (!res.ok)
                throw new Error(`GET ${url} → HTTP ${res.status}`);
            return Buffer.from(await res.arrayBuffer());
        }
        catch (err) {
            lastErr = err;
            if (i + 1 < attempts)
                await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
        }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}
async function defaultResourceNames() {
    try {
        // Imported lazily so the art modules don't pull the database in with them.
        const repo = await import('../data/repositories/resource-repo.js');
        return repo.listResourceTypes().map((t) => t.name);
    }
    catch {
        return [];
    }
}
async function runEnsure(opts) {
    const dir = opts.dir ?? gameArtDir();
    const fetchImpl = opts.fetchImpl ?? fetch;
    const started = Date.now();
    fs_1.default.mkdirSync(dir, { recursive: true });
    const config = JSON.parse((await fetchBuffer(fetchImpl, catalog_js_1.VERSIONS_URL, 30_000)).toString('utf8'));
    const version = (0, catalog_js_1.catalogVersionFromConfig)(config);
    attempting = version;
    let client = null;
    try {
        client = (0, webgl_client_js_1.webglClientVersionFromConfig)(config);
    }
    catch {
        client = null; // no frames this run; everything else proceeds
    }
    const state = readState(dir);
    const resourceNames = new Set((opts.resourceNames ? opts.resourceNames() : await defaultResourceNames()).map((n) => n.toLowerCase()));
    const loadStatic = opts.loadStatic ?? art_static_js_1.loadArtStatic;
    const current = state?.current === version ? loadIndex(dir, version) : null;
    // Same art but an older selection: rebuild, reusing what this version has.
    // A run that couldn't download some bundles left a retry list: rebuild
    // (reusing every image) to fill those holes instead of keeping them.
    const existing = current && (current.selection ?? 1) >= exports.ART_SELECTION_VERSION && !current.retry?.length ? current : null;
    if (existing) {
        // Same art. The static data may still have moved on (a new tech, a renamed
        // chest): recompute the mappings over the images we have.
        let st = null;
        try {
            st = await loadStatic(dir);
        }
        catch {
            st = null;
        }
        // Frames this version has not got yet (the client download failed last
        // time): add them in place. Only new file names are written, so nothing
        // already served changes under its immutable URL.
        let frames = null;
        if (!existing.client && client) {
            try {
                frames = await collectUnitFrames(fetchImpl, client, dir, path_1.default.join(dir, version), null, null, existing.images);
            }
            catch (err) {
                warner.warn('ui', `Game art ${version}: unit frames unavailable, troop icons stay unframed (${errText(err)})`);
            }
        }
        const staticMoved = !!st && st.version !== existing.staticVersion;
        if (!frames && !staticMoved)
            return { status: 'unchanged', version };
        const images = { ...existing.images, ...(frames?.images ?? {}) };
        const has = (n) => n in images;
        const mappings = st
            ? (0, mappings_js_1.buildMappings)(st, await loadTroops(opts), resourceNames, has)
            : { ...existing.mappings, unitFrames: (0, unit_frames_js_1.unitFrameArt)(has), itemFrames: (0, unit_frames_js_1.itemFrameArt)(has) };
        const updated = {
            ...existing,
            images,
            staticVersion: st?.version ?? existing.staticVersion,
            client: frames?.client ?? existing.client ?? null,
            mappings,
        };
        writeJsonAtomic(path_1.default.join(dir, version, 'index.json'), updated);
        resetGameArtMemo();
        log.info(`Game art ${version}: ` +
            (frames ? `${Object.keys(frames.images).length} unit frames added from client ${frames.client}` : '') +
            (frames && staticMoved ? '; ' : '') +
            (staticMoved ? `mappings recomputed for static data ${st.version}` : ''));
        return { status: 'remapped', version, images: Object.keys(images).length };
    }
    const catalogBuf = await fetchBuffer(fetchImpl, catalog_js_1.UNITY_BASE + version, CATALOG_TIMEOUT_MS);
    const catalog = (0, catalog_js_1.parseCatalog)(catalogBuf);
    const st = await loadStatic(dir);
    const troops = await loadTroops(opts);
    const addresses = [];
    for (const e of catalog)
        addresses.push(...e.addresses);
    const names = await loadNames(opts);
    const selected = (0, selection_js_1.selectArt)(addresses, st, resourceNames, names, freshAddresses(dir, state, version, addresses));
    // address → bundle (first listing wins), then bundle → wanted addresses
    const bundleOf = new Map();
    for (const e of catalog)
        for (const a of e.addresses)
            if (!bundleOf.has(a))
                bundleOf.set(a, e);
    const work = new Map();
    for (const [addr, cat] of selected) {
        const e = bundleOf.get(addr);
        if (!e)
            continue;
        if (!work.has(e.bundle))
            work.set(e.bundle, new Map());
        work.get(e.bundle).set(addr, cat);
    }
    const prevVersion = state?.current && state.current !== version ? state.current : (current ? version : null);
    const prev = prevVersion ? loadIndex(dir, prevVersion) : null;
    const tmp = path_1.default.join(dir, `.tmp-${version}-${crypto_1.default.randomBytes(4).toString('hex')}`);
    fs_1.default.mkdirSync(tmp, { recursive: true });
    const images = {};
    // Failures of bundles with a picture the app shows: too many abort the run.
    const failures = [];
    // The catch-alls (`named`, `icons`, `patch`) are best effort: a failure there is
    // counted, retried next run when it was the download, never fatal.
    const optionalFailures = [];
    const retry = [];
    const skipped = new Set();
    const prevSkipped = new Set(prev?.skipped ?? []);
    let downloaded = 0;
    let reused = 0;
    let bytes = 0;
    const processBundle = async (bundle, wanted) => {
        // Unchanged bundle: copy the previous version's PNGs.
        if (prev && prevVersion) {
            const covered = [...wanted.keys()].filter((a) => prev.images[(0, selection_js_1.safeArtName)(a)]?.bundle === bundle || prevSkipped.has(a));
            if (covered.length === wanted.size) {
                for (const [addr, cat] of wanted) {
                    const name = (0, selection_js_1.safeArtName)(addr);
                    const old = prev.images[name];
                    if (!old) {
                        skipped.add(addr);
                        continue;
                    }
                    fs_1.default.copyFileSync(path_1.default.join(dir, prevVersion, old.file), path_1.default.join(tmp, old.file));
                    images[name] = { ...old, category: cat };
                }
                reused++;
                return;
            }
        }
        let buf;
        try {
            buf = await fetchBuffer(fetchImpl, catalog_js_1.UNITY_BASE + bundle, BUNDLE_TIMEOUT_MS);
        }
        catch (err) {
            retry.push(...wanted.keys());
            throw err;
        }
        downloaded++;
        bytes += buf.length;
        if (!(0, unityfs_js_1.isUnityFs)(buf))
            throw new Error('not a UnityFS bundle');
        const { images: found, errors } = (0, extract_js_1.extractImages)(buf, (n) => wanted.has(n.toLowerCase()));
        const picked = (0, extract_js_1.pickImages)(found);
        if (!picked.length) {
            for (const a of wanted.keys())
                skipped.add(a);
            throw new Error(errors[0] ?? 'no matching image in bundle');
        }
        // A Spine animation's picture is one region of its texture (spine.ts).
        const spine = [...wanted.keys()].filter((a) => selection_js_1.SPINE_REGIONS.has(a));
        const atlases = spine.length
            ? (0, extract_js_1.extractTexts)(buf, (n) => spine.includes(n.toLowerCase().replace(/\.atlas$/, '')) && /\.atlas$/i.test(n))
            : new Map();
        for (const img of picked) {
            const addr = img.name.toLowerCase();
            const cat = wanted.get(addr);
            const name = (0, selection_js_1.safeArtName)(addr);
            if (!cat || images[name])
                continue;
            // The `icons` catch-all keeps icons, not the odd big picture named like one.
            if (cat === 'icons' && Math.max(img.image.width, img.image.height) > selection_js_1.LIBRARY_MAX_SIDE) {
                skipped.add(addr);
                continue;
            }
            if (cat === 'patch' && Math.max(img.image.width, img.image.height) > selection_js_1.PATCH_MAX_SIDE) {
                skipped.add(addr);
                continue;
            }
            let pixels = img.image;
            const region = selection_js_1.SPINE_REGIONS.get(addr);
            if (region) {
                const text = [...atlases].find(([n]) => n.toLowerCase() === `${addr}.atlas`)?.[1];
                const cut = text ? (0, spine_js_1.cutAtlasRegion)(img.image, (0, spine_js_1.parseSpineAtlas)(text), region) : null;
                if (!cut) {
                    failures.push(`${bundle}: no "${region}" region in ${addr}.atlas`);
                    continue;
                }
                pixels = cut;
            }
            const file = `${name}.png`;
            fs_1.default.writeFileSync(path_1.default.join(tmp, file), await (0, png_js_1.encodePng)(pixels));
            images[name] = { w: pixels.width, h: pixels.height, file, category: cat, bundle };
        }
    };
    const queue = [...work.entries()];
    const workers = Array.from({ length: Math.max(1, opts.concurrency ?? DEFAULT_CONCURRENCY) }, async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
            try {
                await processBundle(next[0], next[1]);
            }
            catch (err) {
                const optional = [...next[1].values()].every((c) => selection_js_1.OPTIONAL_CATEGORIES.has(c));
                (optional ? optionalFailures : failures).push(`${next[0]}: ${err instanceof Error ? err.message : String(err)}`);
            }
        }
    });
    await Promise.all(workers);
    const total = work.size;
    const required = [...work.values()].filter((w) => [...w.values()].some((c) => !selection_js_1.OPTIONAL_CATEGORIES.has(c))).length;
    if (!Object.keys(images).length || failures.length > Math.max(10, required * MAX_FAILED_SHARE)) {
        fs_1.default.rmSync(tmp, { recursive: true, force: true });
        throw new Error(`${failures.length} of ${total} bundles failed (e.g. ${failures[0] ?? 'no images'})`);
    }
    // The unit-icon frames, from the client build: reused while the build is
    // unchanged; when it cannot be read, the previous version's frames are kept.
    const prevDir = prev && prevVersion ? path_1.default.join(dir, prevVersion) : null;
    let frames = null;
    if (client) {
        try {
            frames = await collectUnitFrames(fetchImpl, client, dir, tmp, prev, prevDir, {});
        }
        catch (err) {
            warner.warn('ui', `Game art ${version}: unit frames unavailable from client ${client} (${errText(err)})`);
        }
    }
    if (!frames && prev?.client && prevDir)
        frames = copyUnitFrames(prev, prevDir, tmp);
    Object.assign(images, frames?.images ?? {});
    const has = (n) => n in images;
    const seconds = Math.round((Date.now() - started) / 1000);
    const index = {
        version,
        selection: exports.ART_SELECTION_VERSION,
        builtAt: new Date().toISOString(),
        staticVersion: st.version,
        client: frames?.client ?? null,
        images: Object.fromEntries(Object.entries(images).sort(([a], [b]) => a.localeCompare(b))),
        mappings: (0, mappings_js_1.buildMappings)(st, troops, resourceNames, has),
        stats: { bundles: total, downloaded, reused, bytes, failed: failures.length, seconds, optionalFailed: optionalFailures.length, skipped: skipped.size },
        ...(retry.length ? { retry: [...new Set(retry)].sort() } : {}),
        ...(skipped.size ? { skipped: [...skipped].sort() } : {}),
    };
    writeJsonAtomic(path_1.default.join(tmp, 'index.json'), index);
    // Every address the catalogue lists, so a miss can say whether the game has
    // the picture at all (noteMissingArt). Not served: FILE_RE takes .png only.
    fs_1.default.writeFileSync(path_1.default.join(tmp, exports.CATALOG_NAMES_FILE), [...new Set(addresses.map(selection_js_1.safeArtName))].sort().join('\n'));
    const finalDir = path_1.default.join(dir, version);
    fs_1.default.rmSync(finalDir, { recursive: true, force: true });
    fs_1.default.renameSync(tmp, finalDir);
    const previous = state ? (state.current !== version ? state.current : state.previous) : null;
    writeJsonAtomic(path_1.default.join(dir, 'state.json'), { current: version, previous });
    resetGameArtMemo();
    pruneVersions(dir, new Set([version, previous].filter((v) => !!v)));
    const perCat = selection_js_1.ART_CATEGORIES.map((c) => `${c} ${Object.values(images).filter((i) => i.category === c).length}`).join(', ');
    const troopIcons = Object.values(index.mappings.troops);
    const framed = Object.entries(index.mappings.troops)
        .filter(([id, icon]) => icon && index.mappings.unitFrames[String(index.mappings.troopTiers[id])]).length;
    log.info(`Game art ${version}: ${Object.keys(images).length} images (${perCat}) from ${total} bundles ` +
        `(${downloaded} downloaded, ${reused} reused), ${(bytes / 1048576).toFixed(1)} MB in ${seconds}s; ` +
        `${failures.length} failed, ${optionalFailures.length} catch-all bundle(s) without a usable picture, ${skipped.size} skipped, ` +
        `${retry.length ? `${new Set(retry).size} to retry next run, ` : ''}troop icons ${troopIcons.filter(Boolean).length}/${troopIcons.length}, ` +
        `framed ${framed} (client ${frames?.client ?? 'none'}${frames?.downloaded ? ', downloaded' : ''})`);
    if (failures.length) {
        warner.warn('bundles', `Game art ${version}: ${failures.length} bundle(s) failed, e.g. ${failures.slice(0, 3).join('; ')}`);
    }
    return { status: 'updated', version, images: Object.keys(images).length };
}
/**
 * What this catalogue added since the one before it (the `patch` catch-all):
 * the addresses whose names the previous catalogue's list lacks. The one
 * before is the served version when this run moves to a new catalogue, and
 * `previous` when it rebuilds the served one (a selection bump). Without the
 * previous list nothing counts as new — never the whole catalogue.
 */
function freshAddresses(dir, state, version, addresses) {
    const before = state?.current && state.current !== version ? state.current : state?.previous ?? null;
    if (!before || before === version)
        return [];
    let known;
    try {
        known = new Set(fs_1.default.readFileSync(path_1.default.join(dir, before, exports.CATALOG_NAMES_FILE), 'utf8').split('\n'));
    }
    catch {
        return [];
    }
    if (known.size < 2)
        return [];
    return addresses.filter((a) => !known.has((0, selection_js_1.safeArtName)(a)));
}
/** names.json for the `named` catch-all; null (nothing named) when it can't be had. */
async function loadNames(opts) {
    try {
        if (opts.loadNames)
            return await opts.loadNames();
        // Imported lazily: static-data pulls the protocol codec and its caches in.
        const { loadGameNames } = await import('../game-protocol/static-data.js');
        return await loadGameNames();
    }
    catch (err) {
        warner.warn('names', `Game art: names.json unavailable, nothing selected by name this run (${errText(err)})`);
        return null;
    }
}
async function loadTroops(opts) {
    try {
        return await (opts.loadTroops ?? mappings_js_1.loadTroopList)();
    }
    catch (err) {
        warner.warn('troops', `Game art: troop list unavailable, no troop icon mapping (${String(err)})`);
        return [];
    }
}
const errText = (err) => (err instanceof Error ? err.message : String(err));
/** The client data file is one ~43 MB download (brotli; ~69 MB once decoded). */
const CLIENT_TIMEOUT_MS = 300_000;
/**
 * The unit-icon frames of client build `client` as PNGs in `outDir`: copied
 * from the previous version when it read the same build, else extracted from
 * the build's data file. Names in `skip` are never written (adding frames to a
 * live version only ever adds files). Throws when the build yields none.
 * A download also records the build's client version and protocol in `artDir`.
 */
async function collectUnitFrames(fetchImpl, client, artDir, outDir, prev, prevDir, skip) {
    const wanted = (0, unit_frames_js_1.clientUiTextures)();
    if (prev && prevDir && prev.client === client && wanted.every((w) => prev.images[(0, selection_js_1.safeArtName)(w)])) {
        const copied = copyUnitFrames(prev, prevDir, outDir);
        if (copied)
            return copied;
    }
    const names = new Set(wanted);
    const webData = await fetchBuffer(fetchImpl, (0, webgl_client_js_1.webglDataUrl)(client), CLIENT_TIMEOUT_MS, 2);
    const bundle = (0, webgl_client_js_1.readClientBundle)(webData);
    // The same file carries the build's version, which the scan's login sends,
    // and its protocol types: read them here rather than download ~43 MB again.
    try {
        (0, client_version_js_1.rememberClientVersion)(client, (0, webgl_client_js_1.clientVersionFromBundle)(bundle), artDir);
    }
    catch (err) {
        (0, status_js_1.reportReaderFailed)('client', client, (0, client_version_js_1.clientVersionInfo)(artDir).version, err);
    }
    (0, client_protocol_js_1.rememberClientProtocol)(client, (0, webgl_client_js_1.parseUnityWebData)(webData), artDir);
    const { images: found, errors } = (0, webgl_client_js_1.texturesFromClientBundle)(bundle, (n) => names.has(n));
    if (!found.length)
        throw new Error(errors[0] ?? 'no unit frame textures in the client build');
    const images = {};
    for (const img of found) {
        const name = (0, selection_js_1.safeArtName)(img.name);
        if (images[name] || skip[name])
            continue;
        const file = `${name}.png`;
        fs_1.default.writeFileSync(path_1.default.join(outDir, file), await (0, png_js_1.encodePng)(img.image));
        images[name] = { w: img.image.width, h: img.image.height, file, category: 'ui', bundle: `client:${client}` };
    }
    if (errors.length) {
        warner.warn('ui-textures', `Game art: ${errors.length} unit frame texture(s) unreadable in client ${client}, e.g. ${errors[0]}`);
    }
    return { images, client, downloaded: true };
}
/** The previous version's unit frames, copied into `outDir` (null when it has none). */
function copyUnitFrames(prev, prevDir, outDir) {
    if (!prev.client)
        return null;
    const images = {};
    for (const [name, img] of Object.entries(prev.images)) {
        if (img.category !== 'ui')
            continue;
        try {
            fs_1.default.copyFileSync(path_1.default.join(prevDir, img.file), path_1.default.join(outDir, img.file));
            images[name] = img;
        }
        catch {
            // a file gone from the previous version: that frame is missing, nothing more
        }
    }
    return Object.keys(images).length ? { images, client: prev.client, downloaded: false } : null;
}
/** Remove version dirs other than `keep`, and temp dirs left by a crashed run. */
function pruneVersions(dir, keep) {
    for (const entry of fs_1.default.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory())
            continue;
        const stale = (exports.VERSION_RE.test(entry.name) && !keep.has(entry.name)) || entry.name.startsWith('.tmp-');
        if (!stale)
            continue;
        try {
            fs_1.default.rmSync(path_1.default.join(dir, entry.name), { recursive: true, force: true });
        }
        catch (err) {
            warner.warn(`prune:${entry.name}`, `Game art: could not remove ${entry.name} (${String(err)})`);
        }
    }
}
// ---------------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------------
const DAY_MS = 24 * 60 * 60 * 1000;
let firstTimer = null;
let dailyTimer = null;
/** Check shortly after startup, then every 24 h. Non-blocking; timers don't hold the process. */
function startGameArtSchedule(initialDelayMs = 30_000, intervalMs = DAY_MS) {
    if (firstTimer || dailyTimer)
        return;
    const run = () => {
        void ensureGameArt();
    };
    firstTimer = setTimeout(run, initialDelayMs);
    firstTimer.unref?.();
    dailyTimer = setInterval(run, intervalMs);
    dailyTimer.unref?.();
}
function stopGameArtSchedule() {
    if (firstTimer)
        clearTimeout(firstTimer);
    if (dailyTimer)
        clearInterval(dailyTimer);
    firstTimer = null;
    dailyTimer = null;
}
//# sourceMappingURL=store.js.map
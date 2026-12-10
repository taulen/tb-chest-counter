"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.PROTOCOL_PIN = exports.METADATA_PATH = void 0;
exports.protocolShapeFromMetadata = protocolShapeFromMetadata;
exports.protocolChanges = protocolChanges;
exports.rememberClientProtocol = rememberClientProtocol;
exports.recheckClientProtocol = recheckClientProtocol;
exports.clearClientProtocolRetry = clearClientProtocolRetry;
exports.ensureClientProtocol = ensureClientProtocol;
exports.resetClientProtocolRetry = resetClientProtocolRetry;
/**
 * Does the live game client still speak the protocol our direct client sends?
 *
 * Dec 10 2026: client 351.0.1146 added a field to every request's head
 * (ClientRequestHeader +AccessToken) and turned the login's session id into a
 * string. Nothing compared the new client with ours, so the first sign was six
 * hours of failed scans whose error blamed the client version. The change was
 * in the client from the patch on: its generated protocol classes
 * (`Rk.Rubens.Generated.*`) list their fields in wire order, and their names
 * are in the build's global-metadata.dat — inside the same Triumph.data the
 * client-version reader downloads anyway.
 *
 * So on every client build this reads, from that file, the field lists of the
 * types our login and heads mirror and the ids of every command we send, and
 * compares them with PROTOCOL_PIN — what client.ts was written against. Any
 * difference is a failed "Login protocol" reader: an alerting warning on the
 * patch (System → Game Patch) and a `game-patch` issue from the hourly canary,
 * hours before the game's maintenance makes the new protocol live. Fixing it:
 * update client.ts to the new shape, then the pin (docs/game-patches.md).
 *
 * The comparison is names and order only, not field types — a type change
 * with the same names (like the session id's) still needs a capture to see.
 */
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const logger_js_1 = require("../utils/logger.js");
const status_js_1 = require("./status.js");
const il2cpp_metadata_js_1 = require("./il2cpp-metadata.js");
const log = (0, logger_js_1.childLogger)('game-patch');
const NS = 'Rk.Rubens.Generated';
const COMMANDS_TYPE = `${NS}.CommandCodes`;
/** In the WebGL client's Triumph.data, next to data.unity3d. */
exports.METADATA_PATH = 'Il2CppData/Metadata/global-metadata.dat';
/**
 * What client.ts speaks, as of client 351.0.1146 (Dec 10 2026). Types: the
 * login (203) request and reply, the nested lists its body sends, and the
 * request/reply/event heads. Commands: every message client.ts sends, by the
 * client's own name — client-protocol.test.ts fails when one is sent but not
 * pinned.
 */
exports.PROTOCOL_PIN = {
    types: {
        ClientRequestHeader: ['CmdId', 'RequestId', 'Session', 'ServerSig', 'AccessToken'],
        ClientResponseHeader: ['CmdId', 'RequestId'],
        EventHeader: ['ChannelId', 'EventId', 'EventTs', 'EventCode'],
        LoginRequest: [
            'Suid', 'SuidSimulate', 'Sig', 'HumanData', 'TzInfo', 'IsRemarketing', 'IsReattribution', 'ClientId', 'AccountId',
            'RoleType', 'RoleData', 'Account', 'ClientDeviceInfo', 'ClientApplicationInfo',
        ],
        LoginResponse: [
            'GameUID', 'GenerationID', 'Session', 'TsRegister', 'StaticHash', 'UserDyn', 'UserShortInfo', 'RefId', 'ChannelId',
            'LastEventId', 'FeatureFlags', 'HotFeatureFlags', 'TimeInfo', 'JournalSignature', 'SessionChannelId', 'JournalV2Token',
        ],
        HumanData: [
            'Ref', 'Ref_p', 'Current_entry_point', 'Ip', 'Continent_code', 'Country_code', 'Age', 'IsMale', 'City', 'Full_name',
            'Lang', 'Email', 'Gaid', 'Idfa', 'Referrer', 'ClientType', 'Browser', 'RefState', 'AuthOption', 'FingerPrintId',
            'FirstWebVisitTs', 'FirstWebVisitRnd', 'Deep_link_value', 'Additional_deep_link_value', 'UserAgent', 'DeviceId',
            'FbUserData', 'HasGuestAuthMethod', 'AttributionData', 'ClientFamily',
        ],
        RefState: ['Partner', 'Account', 'Campaign', 'RefQueryString'],
        FbUserData: ['FbId', 'FirstName', 'LastName', 'Fbp'],
        AttributionData: ['AttributionId', 'AttributionSource'],
        Account: ['Id', 'CreatedAt'],
        ClientStatDevice: [
            'Model', 'Os', 'Browser', 'Screen_resolution', 'Screen_dpi', 'Runtime_mode', 'Language', 'Time_zone_offset_seconds',
            'Max_texture_size', 'Total_memory_megabytes', 'Gl_es_version', 'Astc_support',
        ],
        ClientStatAppInfo: ['Name', 'Version'],
    },
    commands: {
        GET_CLAN_RATING: 23,
        GET_SINGLE_CLAN_RATING: 25,
        GET_CLANS_REALMS: 192,
        LOGIN_USER: 203,
        GET_ACCESS_TOKEN: 214,
        GET_MAP_DYNAMIC_CHUNKS: 312,
        GET_USER_SHORT_INFO: 402,
        GET_CHAT_ACCESS_TOKEN: 414,
        GET_ATOM_DYN: 601,
        GET_TRACKERS: 14003,
        GET_CLAN_DYN: 15000,
        CLAN_TAKE_CHEST_RANGE: 15013,
        TAKE_FROM_CLAN_HOME: 15019,
        GET_CLAN_JOURNAL_EVENTS: 15031,
        GET_CLAN_SHORT_INFO: 15200,
        GLOBAL_TOURNAMENTS_GET_INFO: 24001,
        GLOBAL_TOURNAMENTS_GET_DETAILED_RATING: 24003,
        GLOBAL_TOURNAMENTS_GET_MY_DIVISIONS: 24203,
        GET_ACTIVE_CLAN_MEDALS: 28001,
        GET_CLAN_DOOMSDAY_INFO: 38000,
        GLOBAL_TOURNAMENT_IN_CLAN_RATING: 38003,
        TOURNAMENT_CLAN_TALENT_GET_INFO: 74003,
        GET_CLAN_DIVISION_MEMBERS_RATING: 82000,
        CLAN_POTENTIAL_GET_MY_CLAN_DIVISION_MATCHMAKING_RESULT: 82001,
        GET_MY_CLAN_DIVISION_POTENTIAL_REWARDS: 82002,
        GET_MY_CLAN_RATING_CONTRIBUTORS_IN_CLAN_DIVISION: 82003,
        CLAN_MEMBERS_ITEM_GAIN_TRACKING_GET_TRACKER_STATISTIC: 210200,
        CLAN_POINTS_MINING_GET_CONTRIBUTIONS: 230002,
    },
};
/** The pinned types and commands as the client's metadata has them. */
function protocolShapeFromMetadata(meta, pin = exports.PROTOCOL_PIN) {
    const codes = meta.int32Constants(COMMANDS_TYPE);
    if (!codes)
        throw new Error(`the client has no ${COMMANDS_TYPE}`);
    // The reader's own anchor: if this is off, the metadata was misread, not changed.
    if (codes.get('LOGIN_USER') !== 203)
        throw new Error(`read LOGIN_USER as ${codes.get('LOGIN_USER')}, not 203 — the metadata reader is wrong for this build`);
    const types = {};
    for (const name of Object.keys(pin.types))
        types[name] = meta.typeFields(`${NS}.${name}`);
    const commands = {};
    for (const name of Object.keys(pin.commands))
        commands[name] = codes.get(name) ?? null;
    return { types, commands };
}
/**
 * Every way `shape` differs from `pin`, one line each, plain words. Empty =
 * the client speaks what we send. Pure; unit-tested.
 */
function protocolChanges(shape, pin = exports.PROTOCOL_PIN) {
    const out = [];
    for (const [name, want] of Object.entries(pin.types)) {
        const got = shape.types[name];
        if (got === undefined)
            continue; // not read (an older saved shape)
        if (got === null) {
            out.push(`${name} is gone from the client`);
            continue;
        }
        if (want === null || got.join(',') === want.join(','))
            continue;
        const added = got.filter((f) => !want.includes(f));
        const removed = want.filter((f) => !got.includes(f));
        const parts = [...added.map((f) => `+${f}`), ...removed.map((f) => `−${f}`)];
        if (!parts.length)
            parts.push('fields reordered');
        out.push(`${name} ${parts.join(' ')} (now ${got.join(', ')})`);
    }
    for (const [name, want] of Object.entries(pin.commands)) {
        const got = shape.commands[name];
        if (got === undefined || got === want)
            continue;
        out.push(got === null ? `command ${name} (${want}) is gone from the client` : `command ${name} is ${got}, was ${want}`);
    }
    return out;
}
// ---------------------------------------------------------------------------
// Reading it per client build, kept on disk
// ---------------------------------------------------------------------------
const FILE = 'client-protocol.json';
const RETRY_MS = 30 * 60_000;
const DOWNLOAD_TIMEOUT_MS = 300_000;
/** Same default as game-art/store.ts gameArtDir(), without importing the art modules. */
function artDir() {
    return process.env.GAME_ART_DIR ? path_1.default.resolve(process.env.GAME_ART_DIR) : path_1.default.resolve('data', 'game-art');
}
function loadSaved(dir) {
    try {
        const s = JSON.parse(fs_1.default.readFileSync(path_1.default.join(dir, FILE), 'utf8'));
        return typeof s.build === 'string' && s.shape && typeof s.shape === 'object' ? s : null;
    }
    catch {
        return null;
    }
}
/** Compare a saved shape with the pin and report it. */
function report(saved) {
    const changes = protocolChanges(saved.shape);
    if (!changes.length) {
        (0, status_js_1.reportReaderOk)('protocol', saved.build);
    }
    else {
        (0, status_js_1.reportReaderFailed)('protocol', saved.build, null, new Error(`the live client changed what the scan's login and requests send: ${changes.join('; ')}`), `Game patch: client build ${saved.build} changed the protocol the scan speaks — ${changes.join('; ')}. ` +
            'Scans can fail from the next game maintenance until client.ts follows it: docs/game-patches.md (Login protocol).');
    }
    return changes;
}
/**
 * Client build `build`'s Triumph.data (already downloaded, for the art or the
 * client version): read its protocol, keep it, report it. Never throws.
 */
function rememberClientProtocol(build, files, dir = artDir()) {
    try {
        const meta = files.get(exports.METADATA_PATH);
        if (!meta)
            throw new Error(`the client build has no ${exports.METADATA_PATH}`);
        const saved = { build, readAt: new Date().toISOString(), shape: protocolShapeFromMetadata((0, il2cpp_metadata_js_1.readIl2CppMetadata)(meta)) };
        fs_1.default.mkdirSync(dir, { recursive: true });
        const file = path_1.default.join(dir, FILE);
        const tmp = `${file}.${process.pid}.tmp`;
        fs_1.default.writeFileSync(tmp, JSON.stringify(saved));
        fs_1.default.renameSync(tmp, file);
        failed = null;
        const changes = report(saved);
        if (!changes.length)
            log.info(`Game client build ${build}: login protocol unchanged.`);
    }
    catch (err) {
        failed = { build, at: Date.now() };
        (0, status_js_1.reportReaderFailed)('protocol', build, null, err);
    }
}
/**
 * Re-judge the kept shape against this code's pin, without a download: at
 * boot, so a deploy that follows a protocol change clears its warning at once.
 */
function recheckClientProtocol(dir = artDir()) {
    const saved = loadSaved(dir);
    if (saved)
        report(saved);
}
let failed = null;
/** Lift the retry wait (System → Game Patch → Check now). */
function clearClientProtocolRetry() {
    failed = null;
}
/**
 * The watcher's reader: the live client build's protocol, read unless already
 * kept for that build (the art run usually read it from its own download) —
 * else one ~43 MB download. Never throws; a failure is reported.
 */
async function ensureClientProtocol(fetchImpl = fetch, dir = artDir()) {
    const { VERSIONS_URL } = await import('../game-art/catalog.js');
    const client = await import('../game-art/webgl-client.js');
    let build;
    try {
        const res = await fetchImpl(VERSIONS_URL, { signal: AbortSignal.timeout(30_000) });
        if (!res.ok)
            throw new Error(`GET ${VERSIONS_URL} → HTTP ${res.status}`);
        build = client.webglClientVersionFromConfig(await res.json());
    }
    catch {
        return null; // the versions endpoint: the watcher reports that
    }
    const saved = loadSaved(dir);
    if (saved?.build === build)
        return report(saved);
    if (failed?.build === build && Date.now() - failed.at < RETRY_MS)
        return null;
    try {
        const url = client.webglDataUrl(build);
        const res = await fetchImpl(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
        if (!res.ok)
            throw new Error(`GET ${url} → HTTP ${res.status}`);
        rememberClientProtocol(build, client.parseUnityWebData(Buffer.from(await res.arrayBuffer())), dir);
    }
    catch (err) {
        failed = { build, at: Date.now() };
        (0, status_js_1.reportReaderFailed)('protocol', build, null, err);
        return null;
    }
    const now = loadSaved(dir);
    return now?.build === build ? protocolChanges(now.shape) : null;
}
/** Test seam. */
function resetClientProtocolRetry() {
    failed = null;
}
//# sourceMappingURL=client-protocol.js.map
"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.markCleanShutdown = markCleanShutdown;
exports.consumeCleanRestart = consumeCleanRestart;
/**
 * A marker a graceful shutdown leaves, so the next startup can tell a clean
 * restart (a deploy, a manual restart) from a crash.
 *
 * On a clean restart the after-restart scan skips the 10-minute floor
 * (scan-due.ts restartScanAt), so every clan re-scans ~90 s in and a deploy
 * costs no more than that of between-scans reads — the epic watch, the Tin Man,
 * closing reads — instead of up to 10 minutes (Jan 2 2027, user: "no need to
 * lose 10 minutes of data on every deploy"). A crash or OOM kill writes no
 * marker, so the floor still throttles a crash loop's sign-ins.
 *
 * The marker is consumed (deleted) at startup, so only the single restart that
 * follows a clean shutdown is fast; should that build crash straight away, the
 * next restart finds no marker and falls back to the floor. The 90-s delay
 * guards fast crash loops either way (a build that dies in its first 90 s never
 * reaches the game).
 */
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const markerPath = () => path_1.default.resolve('data', 'clean-restart.marker');
/** A marker older than this is ignored (e.g. a machine that sat powered off). */
const FRESH_MS = 30 * 60_000;
/** On a graceful shutdown: record that the next restart is a clean one. Never throws. */
function markCleanShutdown(file = markerPath()) {
    try {
        fs_1.default.writeFileSync(file, new Date().toISOString());
    }
    catch {
        // A missed marker only means the next restart waits out the floor.
    }
}
/**
 * At startup: was the last shutdown a clean one, and recent? Deletes the marker
 * either way, so it is read at most once.
 */
function consumeCleanRestart(now = Date.now(), file = markerPath()) {
    let raw;
    try {
        raw = fs_1.default.readFileSync(file, 'utf8');
    }
    catch {
        return false; // no marker: a crash, or the first ever start
    }
    try {
        fs_1.default.unlinkSync(file);
    }
    catch { /* best effort — a stale marker is bounded by FRESH_MS */ }
    const stamp = Date.parse(raw.trim());
    return Number.isFinite(stamp) && now - stamp >= 0 && now - stamp <= FRESH_MS;
}
//# sourceMappingURL=restart-marker.js.map
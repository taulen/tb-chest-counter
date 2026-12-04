"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.noteSessionHealthy = noteSessionHealthy;
exports.noteSessionLoggedOut = noteSessionLoggedOut;
/**
 * One place that decides what a clan's saved Total Battle login is worth.
 *
 * Two independent observers report into it:
 *   - the scan's game capture (game-protocol-phase.ts), which signs in to the
 *     game with the stored session;
 *   - the session check (session-check.ts), one GET of the site page with the
 *     stored cookies, every 30 minutes.
 *
 * Both must behave identically: a definite "logged out" flips the clan to
 * "Needs re-authentication" (System warning keyed for auto-resolve, one
 * Discord ping per streak); a definite "logged in" clears it and announces the
 * recovery once. Anything ambiguous (network error, odd page) must go through
 * neither.
 */
const logger_js_1 = require("../utils/logger.js");
const clan_repo_js_1 = require("../data/repositories/clan-repo.js");
const bot_js_1 = require("../discord/bot.js");
const log = (0, logger_js_1.childLogger)('session-health');
/**
 * The saved session demonstrably works. Only the 1 → 0 transition reports, so
 * the healthy path is silent (and write-free).
 */
function noteSessionHealthy(clanId, how) {
    const { recovered } = (0, clan_repo_js_1.clearClanNeedsReauth)(clanId);
    if (!recovered)
        return;
    log.info(`Clan #${clanId} no longer needs re-authentication — ${how}. Clearing the flag.`);
    // Balances the earlier "login expired" ping.
    void (0, bot_js_1.postReauthResolvedNotice)(clanId).catch(() => { });
}
/**
 * The saved session is demonstrably unusable. The System entry and the
 * Discord notice come once per failure streak (markClanNeedsReauth reports
 * only the 0 → 1 transition): every later scan and 30-min check of the same
 * dead login used to add another "needs re-authentication" error — two rows
 * of them on Dec 4 2026, one per observer's wording. The clan's badge stays
 * up meanwhile, and the entry resolves when the flag clears.
 */
function noteSessionLoggedOut(clanId, cause) {
    const { firstTime } = (0, clan_repo_js_1.markClanNeedsReauth)(clanId);
    const reason = `Clan #${clanId} needs re-authentication — ${cause}. Open Clans → Refresh login.`;
    if (!firstTime) {
        log.info(`Clan #${clanId} still needs re-authentication — ${cause}`);
        return;
    }
    // Keyed so the System page retires it once the flag clears.
    log.error({ resolveKey: (0, clan_repo_js_1.reauthWarningKey)(clanId) }, reason);
    void (0, bot_js_1.postReauthRequiredNotice)(clanId).catch(() => { });
}
//# sourceMappingURL=session-health.js.map
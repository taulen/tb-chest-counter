"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.tartarosGoal = tartarosGoal;
/**
 * Tools → Crypts' Olympian Sigil planner, filled in from the game
 * (docs/crypts.md#the-sigil-planner-fills-itself-in): the player's last
 * personal goal in the Trial of Tartaros at their Guardsmen tier
 * (config/tartaros-goals.ts), and the Sigils they have in the running stage
 * as last read — every scan, and every ~10 minutes between scans while the
 * stage runs (scheduler/event-poller.ts). With no stage running, nothing is
 * collected yet: the whole goal is still to go.
 */
const tartaros_goals_js_1 = require("../config/tartaros-goals.js");
const olympus_js_1 = require("../game-protocol/olympus.js");
const game_event_repo_js_1 = require("./repositories/game-event-repo.js");
const guards_repo_js_1 = require("./repositories/guards-repo.js");
const member_repo_js_1 = require("./repositories/member-repo.js");
/** The player's goal and how far they are, or null when their Guardsmen tier isn't known. */
function tartarosGoal(clanId, playerId, nowSec = Math.floor(Date.now() / 1000)) {
    const memberId = (0, member_repo_js_1.memberIdForPlayer)(clanId, playerId);
    const guardsLevel = memberId === null ? null : (0, guards_repo_js_1.getGuardsLevels)(clanId).get(memberId)?.level ?? null;
    const goal = (0, tartaros_goals_js_1.tartarosLastGoal)(guardsLevel);
    if (!guardsLevel || goal === null)
        return null;
    const run = (0, game_event_repo_js_1.liveEventRunByTitle)(clanId, olympus_js_1.OLYMPUS_CODE, tartaros_goals_js_1.TARTAROS_STAGE_TITLE, nowSec);
    const points = run ? (0, game_event_repo_js_1.getPlayerEventPoints)(clanId, run, playerId)?.points ?? 0 : 0;
    const readMs = run ? (0, game_event_repo_js_1.lastEventReadMs)(clanId, run) : null;
    return {
        guardsLevel,
        goal,
        points,
        need: Math.max(0, goal - points),
        live: !!run,
        readAt: readMs === null ? null : new Date(readMs).toISOString(),
        endsAt: run?.endsAt ?? null,
    };
}
//# sourceMappingURL=tartaros-goal.js.map
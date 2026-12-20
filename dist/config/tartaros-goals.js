"use strict";
/**
 * The Trial of Tartaros's personal goals (Trials of Olympus, stage 4): the
 * LAST goal a player has, by their Guardsmen tier — what Tools → Crypts'
 * Olympian Sigil planner counts down to. The stage's tournament points are
 * the Olympian Sigils its Crypts pay (T44 tracker item_in_reward 702044), so
 * "Sigils still needed" = this goal − the player's points in the running
 * stage (docs/crypts.md#the-sigil-planner-fills-itself-in).
 *
 * The game's own numbers, read off its static files on Dec 21 2026 and
 * matching the game's Personal goals window (G8: … 338,100, 402,900):
 * - T51 holds the goal steps, 15 cup steps a tier (the "1.65K" cups, items
 *   702074 / 712074 / 722074 / 732074 / 742074 — five copies of the list,
 *   one per reward item; every copy has the same points per tier). Which copy
 *   a run uses the server says at run time, not the files: the last step is
 *   the same in all five.
 * - Each list's condition (T51 f5, a ref into the string pool) tests the
 *   three Guardsmen units of one tier: Archers/Spearmen/Riders III … V, Heavy
 *   arbalester/halberdier/Mounted knight VI, VII, Purifier/Punisher/Smiter
 *   VIII, IX — the research troop-tiers.ts reads as the guards level. G1 and
 *   G2 share one list ("no tier III unit"); G9 has two (with and without the
 *   tier-X research 2312–2315 + 5037), both ending at 739,200.
 *
 * Hand-copied, unlike names and art: nothing reads T51 at build time yet. If
 * a patch moves them, the planner counts down to a stale goal — check them
 * against the game's files when the Personal goals window shows other numbers.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.TARTAROS_LAST_GOAL_BY_GUARDS_LEVEL = exports.TARTAROS_STAGE_TITLE = void 0;
exports.tartarosLastGoal = tartarosLastGoal;
/** The stage's title, as OLYMPUS_STAGES (game-protocol/olympus.ts) knows it. */
exports.TARTAROS_STAGE_TITLE = 'Trial of Tartaros';
/** The last personal goal (tournament points = Olympian Sigils) by Guardsmen tier. */
exports.TARTAROS_LAST_GOAL_BY_GUARDS_LEVEL = {
    1: 780,
    2: 780,
    3: 5_300,
    4: 20_500,
    5: 74_500,
    6: 128_500,
    7: 245_300,
    8: 402_900,
    9: 739_200,
};
/** The last personal goal at this guards level, or null when it isn't known. */
function tartarosLastGoal(guardsLevel) {
    if (!guardsLevel)
        return null;
    return exports.TARTAROS_LAST_GOAL_BY_GUARDS_LEVEL[guardsLevel] ?? null;
}
//# sourceMappingURL=tartaros-goals.js.map
"use strict";
/**
 * Gifts of the Forest — the Seasonal Kingdom's weekly battle pass (event
 * 1016, code battle_pass_forest) and the Seasonal store it refreshes. The
 * game's own numbers, read off its static files (Dec 19 2026); see
 * docs/seasonal-kingdoms.md#gifts-of-the-forest for where each one lives.
 *
 * Hand-copied, unlike names and art: nothing else reads these tables yet. If
 * a season changes them, the Events tab judges against stale numbers, so
 * check them against the game's files when a new season starts.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.MAGIC_SEEDS_PER_CHEST_BY_GUARDS_LEVEL = exports.MAGIC_SEEDS_CHESTS_PER_WEEK = exports.FOREST_CHEST_WEEKLY_LIMIT = exports.FOREST_EVENT_KEY = void 0;
exports.magicSeedsForWeek = magicSeedsForWeek;
/** The Events tab's key (EVENT_CATALOG; #events/gifts-of-the-forest). */
exports.FOREST_EVENT_KEY = 'gifts-of-the-forest';
/**
 * Forest Chests a member can buy in a week. The Seasonal store sells them on
 * two shelves, each limited to 5 per refresh (T95 market lots 3059, 500,000
 * Forest Coins each, unlocked by 16 Forest Seals; and 3134, 400,000 each,
 * unlocked by 80), and refreshes when each Gifts of the Forest run starts.
 * SK7 never bought more than 10 in one week (Nov 17 – Dec 19 2026).
 */
exports.FOREST_CHEST_WEEKLY_LIMIT = 10;
/**
 * The Magic Seeds chests the pass's FREE column gives each week: one at
 * milestone 3 and two at milestone 7 (the client config whose paymentItemId
 * is the Forest Pass, T8 50015). Opened, they go straight to the clan's
 * treasury (ledger kind 4, resource 74284). The paid column (the Forest Pass)
 * gives none: its items with the Magic Seeds picture hold Haste Tokens, Camp
 * Supplies, Rare Tar and Sacred Potions. No member of SK7 ever sent more than
 * three chests' worth in a week.
 */
exports.MAGIC_SEEDS_CHESTS_PER_WEEK = 3;
/**
 * Magic Seeds in one of those chests (T8 74297) by the member's Guardsmen
 * tier: Archers/Spearmen/Riders II … V, Heavy arbalester/halberdier/Mounted
 * knight VI, VII, Purifier/Punisher/Smiter VIII, IX — the research
 * troop-tiers.ts reads as the guards level. G1 has no row: the chest gives
 * such a member nothing.
 */
exports.MAGIC_SEEDS_PER_CHEST_BY_GUARDS_LEVEL = {
    2: 2000,
    3: 2600,
    4: 3400,
    5: 4400,
    6: 6200,
    7: 8600,
    8: 12000,
    9: 16800,
};
/** A full week's Magic Seeds for a member at this guards level, or null when the chest gives them none. */
function magicSeedsForWeek(guardsLevel) {
    const perChest = exports.MAGIC_SEEDS_PER_CHEST_BY_GUARDS_LEVEL[guardsLevel];
    return perChest ? perChest * exports.MAGIC_SEEDS_CHESTS_PER_WEEK : null;
}
//# sourceMappingURL=forest-pass.js.map
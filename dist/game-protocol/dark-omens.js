"use strict";
/**
 * Dark Omens as the game runs it (recorded from CWB's window on Dec 9 2026):
 * an umbrella event, DARK OMENS (type 1033, code `sabotage`, two days), and two
 * rankings of its own, each a game event read every scan like any other. What
 * each counts, per the clan (Dec 9 2026):
 *
 *   - DARK OMENS' Clan members ranking: the Omen Essence each member put into
 *     the chalice;
 *   - Spoils of Dread (type 1022, run 51 in CWB's kingdom; code
 *     `spoils_of_dread`): damage to the monsters other clans summon on us;
 *   - Restoration of Balance (type 1015, run 80; code `sabotage`,
 *     `sabotage.personal_rating`): damage against the Epic Arcanomancer.
 *
 * All three are totals over the whole run; the site splits them into days.
 *
 * Like Olympus, every one of them answers its Clan members tab (38003) with
 * every member at 0. What the game shows instead:
 *
 *   - DARK OMENS → Ranking → Clan members: 230002 `[[[1033, run]]]`, `[rank,
 *     [playerId], points]` per member (82003's shape);
 *   - the clan's Spoils of Dread damage, every member: 210200 `[[[1033, run],
 *     "omens_damage"]]`, `[[playerId], damage]` best first (it summed to
 *     exactly the clan's kingdom total in the Spoils of Dread ranking);
 *   - Spoils of Dread and Restoration of Balance → Ranking: 24003 on the rating
 *     proxy, scoped by 24203 to the matchup (`[3, 469]`) — the top 100 players
 *     of all four clans, as Sealed in Flame's (olympus.ts);
 *   - the clan ranking (82001 → 82000 on the rating proxy), the reward minimum
 *     (82002: 7,050,000) and the rivals' headlines (registration server →
 *     15200 on their kingdoms' servers): the same messages as Olympus'.
 *
 * Sub-events are known by English title, as Olympus' stages are.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.DARK_OMENS_SUB_EVENTS = exports.DARK_OMENS_CODE = exports.DARK_OMENS_EVENT_TYPE = void 0;
exports.darkOmensSubEvent = darkOmensSubEvent;
exports.DARK_OMENS_EVENT_TYPE = 1033;
exports.DARK_OMENS_CODE = 'sabotage';
/** The two rankings of their own, keyed as the Events card's measures. */
exports.DARK_OMENS_SUB_EVENTS = [
    { key: 'damage', title: 'Spoils of Dread', code: 'spoils_of_dread' },
    { key: 'restoration', title: 'Restoration of Balance', code: 'sabotage' },
];
/** Its sub-event's measure key for a run, or null when the run is none of them. */
function darkOmensSubEvent(r) {
    const title = r.title.trim().toLowerCase();
    return exports.DARK_OMENS_SUB_EVENTS.find((s) => s.code === r.code && s.title.toLowerCase() === title)?.key ?? null;
}
//# sourceMappingURL=dark-omens.js.map
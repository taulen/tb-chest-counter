"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FINAL_READ_WITHIN_S = exports.FINAL_CLOSING_LEAD_S = exports.CLOSING_READ_LEAD_S = exports.SEASON_EVENT_CODES = void 0;
/**
 * A Seasonal Kingdom's own events, by the game's code (game_event_runs.code,
 * from T44's info_title): the season's 2-hour hunts and tournaments, each run
 * several times a week at rotating hours — about six runs a day between them
 * in SK 2026, the Forest season. The kingdom's calendar events (Doomsday,
 * Ragnarök …) are the catalog's, not these. The name shown is always the
 * game's title from the clan's own runs, never a copy kept here.
 *
 * None of them writes its result to the journal: their T44 config has no
 * `journal_users_result_titles`, where Doomsday, Ragnarök and the rotating
 * tournaments do (docs/game-protocol.md#tournament-results). A run's points
 * are only ever its Clan members tab (38003) as last read, and a scan catches
 * a 2-hour run partway (Nov 17 – Dec 19 2026: the last read came 35–54
 * minutes before the end on average; 9 of 188 runs within 5 minutes). So the
 * between-scans poller reads every running one once more in its last
 * CLOSING_READ_LEAD_S (event-poller.ts), and the Performance page counts a
 * run only when it was read within FINAL_READ_WITHIN_S of its end.
 *
 * A new season brings new events (What's new lists them with the patch):
 * add their codes here.
 */
exports.SEASON_EVENT_CODES = [
    'sk3_raid_epic', // Doomtree Invasion
    'sk3_hero_epic', // Forest Blade
    'sk3_solo_epic', // Bloomfang's Rage
    'forest_bjg_epic_tournament', // Vineweaver's Wrath
    'forest_raid_tournament', // Forest Fury
    'forest_pvp_city_tournament', // Forest Renegades
    'forest_bonus_mobs_tournament', // Echo of Corruption
    'forest_mine_tournament', // Verdant Rebirth
];
/** The poller reads a running season event once more when its end is this close. */
exports.CLOSING_READ_LEAD_S = 3 * 60;
/**
 * And once more in its final seconds. The first closing read lands 2–3 minutes
 * out, so points scored after it were lost (Jan 2 2027: Vineweaver's Wrath read
 * 373.3M at 03:57, 3 min before its 04:00 end, and the last minutes went
 * unseen). A second read this close to the end catches them. Wider than
 * POLL_TICK_MS (30 s), so a tick always lands inside [end − this, end).
 */
exports.FINAL_CLOSING_LEAD_S = 45;
/**
 * A run's standings are its final points when read this close to its end (or
 * after it). Longer than the closing read's lead, so a scan's read just
 * before the closing window counts too.
 */
exports.FINAL_READ_WITHIN_S = 5 * 60;
//# sourceMappingURL=season-events.js.map
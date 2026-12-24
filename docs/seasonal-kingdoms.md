# Seasonal Kingdoms (SK)

A Seasonal Kingdom is a 90-day tournament server ([help center](https://scorewarrior.theymes.com/hc/en/total-battle/articles/what-is-the-seasonal-kingdom-413)). Players from one kingdom land in the same SK. It plays like the normal game, with faster events and a few resources of its own. A clan playing one is marked on the Clans page (**Seasonal Kingdom** section, `clans.seasonal_kingdom`, v100). Chest scanning, might and level tracking don't change.

## What the flag changes

- **Event windows come from the SK calendar.** tbclanportal's calendar page has a "Normal kingdoms / Seasonal Kingdoms" toggle. Its SK feed is `https://tbclanportal.com/calendar/feed.ics?realm=season` (override: `EVENT_CALENDAR_SK_ICS_URL`). It uses the same format and 17:00 UTC days as the normal feed, but a different rotation. `getEventOccurrences` / `getEventSchedule` pick the feed from the clan ([event-calendar.ts](../src/external/event-calendar.ts)), so the Events page, the Tin Man and per-day score cards, Performance, the member event views and might all follow it without code of their own.
- **Each realm is fetched, cached and archived on its own.** `event_calendar_runs.realm` is part of the key, because both feeds list the same event keys, often starting on the same day.
- **Superadmin schedule corrections (System → Event Schedule) are normal-kingdom only.** They are keyed by event and feed start. An SK run starting the same day would otherwise be moved too.
- **Tinman-to-Tinman weeks run on the SK cadence: `week_start = 'ancients-sk'`, 5 days.** Like the normal 6-day `ancients`, it's pure arithmetic shared by server and client: `SK_TINMAN_ANCHOR` + `SK_CYCLE_DAYS` live in [game-day.ts](../src/utils/game-day.ts) and [lib/period.js](../src/web/public/lib/period.js), and `game-window-parity.test.ts` holds the two together.
  - Each kingdom holds only its own Tinman week. The week-start route refuses the other one, and the SK toggle converts `ancients` ↔ `ancients-sk` (Sunday weeks stay Sunday).
  - **The anchor is the first Tinman OF THE CADENCE, and it is per season.** SK 2026's first Tinman (Nov 13) came 4 days before its 5-day rhythm began on Nov 17. So the season's opening days sit in a week that starts a day early, and every week from Nov 17 on is exact.
  - A new season brings new dates. On each SK feed fetch, `checkSeasonalTinmanCadence` judges the **upcoming** Rise of the Ancients days on or after the anchor. Once they stop fitting, it raises a System-page warning saying to move both constants. It is quiet while no clan uses `ancients-sk`.
- **Tin Man scores** ([routes/tinman.ts](../src/web/routes/tinman.ts)): for an SK clan, the default run, the "isn't a Tinman day" warning and the "more than a cycle old" warning read the clan's SK Ancients runs, not the 6-day cadence. If that feed is down, the checks stay silent rather than guess.
- **Performance** has its own scoring config (Dec 19 2026): Tin Man against each run's median player, since an SK sets no targets; the SK's own events — no Ancients, which would count that median twice, but Armageddon, Shadow Invasion and the season's forest hunts and tournaments (Doomtree Invasion, Forest Fury, Forest Renegades …), each event counting the same; its Tin Man, like every clan's events, holds each guards level to what that level typically scores; timeframes 2 weeks / 1 month / Season. The forest events write no result anywhere, so the poller reads each run in its last minutes and only such runs count. See [performance-page.md](performance-page.md#seasonal-kingdom-clans).
- **Triumphal is unchanged.** The SK feed's Triumphal Challenge resets on the same instants the catalog's rolling 30-day anchor gives (2026-11-21 17:00 UTC in both).

## The SK 2026 schedule, as the feed listed it

The season opened on 2026-11-11 at 09:00 UTC and runs to 2027-02-08 09:00. Its first day runs from 09:00 to the 17:00 reset.

- **Ancients:** Ancients' Treasure (players call it "Vaults day"), then Rise of the Ancients (Tinman) the next day. Tinman fell on Nov 13, then every 5 days from Nov 17. The feed labels it "6-day rotation", which is wrong; go by the dates.
- **Ragnarök:** Nov 12, Nov 15, then every 5 days from Nov 19. The last run, Feb 5–8, is 3 days long.
- **Pursuit of Experience (Runics):** every 5 days from Nov 20.
- **Not listed at all:** Trials of Olympus, Dark Omens. A Seasonal Kingdom doesn't run either, so they are `normalKingdomOnly` in the catalog (Dec 24 2026): an SK clan gets no Events tab, profile card or run list for them. Until then both tabs sat on the SK clan's Events page with nothing in them.
- **SK-only events in the feed** (Forest Mysteries, Lucky Bazaar, Summon Mastery, Pinnacle of Warfare, Path of Legend) aren't in the event catalog. Their chests are still counted like any other gift. Gifts of the Forest has a tab of its own (below), timed by the game, not the feed; so do the season's 2-hour events ([below](#the-seasons-own-events-events-tabs-dec-19-2026)).

## Gifts of the Forest (Events tab, Dec 19 2026)

The SK's weekly battle pass: event 1016, code `battle_pass_forest`, Tuesday 17:00 to Tuesday 17:00 UTC in SK 2026 (the game opens each run a few seconds after the reset). Members earn Forest Scrolls in the Forest Surges (Verdant Rebirth and the like, every four hours) and climb its milestones. **The Forest Pass is its paid column**, a real-money purchase (T8 50015, `battle_pass_forest.column_paid`; the pass config's `paymentItemId`). It lasts one run, 6 or 7 days (the user, Dec 19 2026), so a member buys it again every week; the Forest Scrolls and the pass's +10% bonus are deleted when the run ends too (`itemsToDel`).

**The tab** (`gifts-of-the-forest`, `seasonalKingdomOnly` in the catalog, so it, the profile's card and the run list exist for SK clans only) shows each run:
- **Forest Chests**: every one is a chest a member bought for the clan in the Seasonal store (gift type 74617, source "Seasonal store", `item.clan_chest_source.season_shop_rating`), as Jörmungandr's Chest is in the Jörmungandr Shop. Shown as "n/10" out of what the store sells a member in a week, with a "Bought all 10" tile and "Bought no Forest Chest" for the rest of the roster.
- **Magic Seeds**: what each member sent the clan in the run, from the ledger (resource 74284, ledger kind 4, imported as resource type `magic-seeds`), ✓ when it is all the week gives at their guards level, and a "Magic Seeds not all sent" list ([forest-week.ts](../src/data/forest-week.ts)). A member who sent seeds and bought no chest has a row too (16 of SK7's in the Dec 1 week); they count as participants and stay in "Bought no Forest Chest".
- **No points and no Total** (the user, Dec 19 2026): the event scores nothing in the game, and with one chest a Total would repeat its column. The table sorts by Forest Chests. Any other tab drops the site's chest points too when the run's chests are worth none in the clan.

**Windows come from the game's own runs** (`gameEventCode` in the catalog: `game_event_runs` rows of that code, the start taken back to the reset hour). The feed lists the event as "(Day i/7)" rows, but its runs touch, so its fusion would make the whole season one run; a `cycle` anchor would move every season. Like Triumphal, a run is always on, so the tab counts down to the reset. The game's Clan members tab for the event lists every member at 0 (a pass has no ranking), so the catalog title mapping skips it (`event-mapping.ts`): it would otherwise show as the tab's "standings from the game".

**The game's numbers** ([config/forest-pass.ts](../src/config/forest-pass.ts), hand-copied; check them when a season starts):
- **10 Forest Chests a week.** The Seasonal store (T94 markets 8–10, tied to event 1016 run 5, refreshed when each run starts) sells them on two shelves, each limited to 5 per refresh (T95 lots: 3059, 500,000 Forest Coins each, unlocked by 16 Forest Seals; 3134, 400,000 each, unlocked by 80). All 10 cost 4.5M Forest Coins. SK7 never bought more than 10 in a week; 76–94 members did exactly that in every finished week, and 5 was the next most common (the second shelf still locked).
- **Magic Seeds: three chests a week, all from the FREE column.** Milestone 3 gives one Magic Seeds chest (T8 74297), milestone 7 two. Opened, they go straight to the clan treasury, which is why the ledger shows each member's week as X and then 2X (or one 3X entry). A chest holds 2,000 / 2,600 / 3,400 / 4,400 / 6,200 / 8,600 / 12,000 / 16,800 seeds by the member's Guardsmen tier G2 … G9 (its conditions test Archers/Spearmen/Riders II … Smiter IX, the research `troop-tiers.ts` reads). A member is held to the level they had going into the week: a level-up is dated by the read that first saw it, and the game sizes each chest at the level its member had when opening it (SK7's Mozuru, Dec 1 week: 6,200 at G6, then 17,200 at G7, their first G7 read dated Dec 1).
- **What the Forest Pass adds** is 12,000,000 Forest Coins at milestone 14 (the free column gives 2,000,000), which is what pays for all 10 Forest Chests, plus Haste Tokens, Camp Supplies, Rare Tar, Sacred Potions, Mercenary Selection Chests and a +10% Valor/Experience bonus. **No Magic Seeds**: the paid column's items wear the Magic Seeds picture and name (T8 74634–74641), but hold those other rewards. No member of SK7 ever sent more than three chests' worth in a week. The game's own tooltip says seeds come "from the Forest Pass", meaning the event as a whole.

**Not readable: who holds the Forest Pass.** Nothing the scan reads carries it. The pass's rewards go to the player, not the clan; the Clan members tab has no points; city replies don't list another player's inventory; and the player record's field 22, which holds the Gold Pass, isn't archived raw, so whether it also says Forest Pass is untested. The one fixture of an SK player's record (Nov 2026) has `[1]` there, the Gold Pass alone.

## The season's own events (Events tabs, Dec 19 2026)

The SK's 2-hour hunts and tournaments, each several times a week at rotating hours (about six runs a day between them), are a big part of playing an SK (the user: "they are a huge part of SK"). None is in the calendar feed. Each has its own tab (`seasonalKingdomOnly`, timed by the game: `gameEventCode`, one window per run of the clan's `game_event_runs`), ranked by the game's Clan members tab like the other events, and the profile's Event runs card follows:

| Tab | Code | Chests |
|---|---|---|
| Doomtree Invasion | `sk3_raid_epic` | Doomtree Chest (source "Doomtree Invasion") |
| Forest Blade | `sk3_hero_epic` | Forest Hermit's Chest (source "Forest Hermit") |
| Bloomfang's Rage | `sk3_solo_epic` | Bloomfang Chest (source "Bloomfang's Rage") |
| Vineweaver's Wrath | `forest_bjg_epic_tournament` | Vineweaver Chest (source "Vineweaver") |
| Forest Fury | `forest_raid_tournament` | none |
| Forest Renegades | `forest_pvp_city_tournament` | none |
| Echo of Corruption | `forest_bonus_mobs_tournament` | none |
| Verdant Rebirth | `forest_mine_tournament` | none |

The chests were found as for the epic events: each epic's T44 `monster.atomId` (4300, 4201, 4200, 4202) is named Doomtree, Forest Hermit, Bloomfang and Vineweaver, and SK7's chests from those sources (or from the event by name) are the ones above; the tournaments have no monster and SK7 has no chest from them. A tab with no chests has no run-over-run chart.

- **Runs, not weeks.** Unlike Gifts of the Forest (`battlePass`: back-to-back weeks, a countdown, no ranking), these have gaps between runs: a tab is "live" while a run is on.
- **The next run is the game's own calendar.** tbclanportal's SK calendar (the feed and the page, every event type on) lists none of them. The game's event list (24001, stored by every scan as `event_list`) does: between two runs it shows the event as not running (state 2) until the instant the next one opens, so that end is the next start, and the tab says "in 22h" like a calendar event (`nextGameRun` in [event-calendar.ts](../src/external/event-calendar.ts)). Checked on SK7's stored lists, Dec 8–17 2026: 72 of 76 matched the next run's start to the second; the other 4 were runs no scan saw. A run is labelled by its start ("Dec 19 10:00 UTC"), since one event can run twice on a game day; a profile link opens it by its start too (`?run=<ISO>`).
- **Final points.** They write no result to the journal, so a run's ranking is its Clan members tab as last read. The poller reads every running one in its last 3 minutes since Dec 19 2026 ([game-protocol.md](game-protocol.md), closing reads); before that the scans caught them 35–54 minutes before the end on average. A finished run last read more than 5 minutes before its end says so on its tab ("Last read 67 minutes before this run ended").
- **Performance** counts them too, only runs read in their last minutes ([performance-page.md](performance-page.md#season-events)).
- **A new season** brings new events: a catalog entry each, and the code in `config/season-events.ts` (the catalog test holds the two together).

## SK resources: Forest Essence and Magic Seeds (v100)

These are seeded in `resource_types`; their icons come from the game's own bundles by name (`forest_event_bonus_currency_72`, `forest_event_build_currency_72`), like every resource's. Their rows arrive from the Clan Capital ledger every scan reads, mapped by name like every other resource (Magic Seeds = ledger resource 74284, Forest Essence = 74285; [game-protocol.md](game-protocol.md)).

Their es/fr/ru/de names are the game's own, like every game name `tGame()` shows (they are T8 items: [i18n.md](i18n.md#game-names-tgame-the-games-own-text)).

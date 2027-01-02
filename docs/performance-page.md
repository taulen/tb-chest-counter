# Performance page (over- and underachievers)

Admins only: the nav entry is hidden for members, and `/api/performance` checks `requireAdmin`, which uses the active clan's role. Every active member gets a score over a timeframe (1, 3, 6 or 12 months, or all time). The page lists the overachievers and underachievers, breaks the clan down by guards level, and has a sortable table of everyone.

Code: [performance-scoring.ts](../src/config/performance-scoring.ts) holds the tunables, [performance-score.ts](../src/data/performance-score.ts) the pure maths, and [performance.ts](../src/data/performance.ts) gathers the data. The route is [routes/performance.ts](../src/web/routes/performance.ts) and the page is [pages/performance.js](../src/web/public/pages/performance.js).

## Tuning

**Change the scoring only in `performance-scoring.ts`.** This covers the weights, the minimum units per signal, the scoring curve and ratio cap, the over and under thresholds, the timeframes, the tenure rules and which events count. Then run `npm run build`: `tests/config/performance-scoring.test.ts` checks that the values make sense together, for example that every event key exists and every timeframe has a label on the page. The page reads the weights and thresholds from the API response, so nothing else needs editing.

A Seasonal Kingdom clan has its own config, `SEASONAL_KINGDOM_PERFORMANCE_CONFIG` in the same file (see [Seasonal Kingdom clans](#seasonal-kingdom-clans)). Per-clan settings are planned but not built. `resolvePerformanceConfig(clan)` is the hook: it picks the SK config for an SK clan, and a per-clan override, such as a JSON column on `clans`, would be merged over the result there.

## Seasonal Kingdom clans

Since Dec 19 2026 an SK clan (`clans.seasonal_kingdom`) is scored by its own config. The weights and thresholds are the defaults; four things differ:

- **Tin Man is measured against the run's median scoring player** (`tinmanBenchmark: 'median'`), and targets are not read. An SK sets no Tin Man minimums: SK7 pasted a flat 100,000 for every tier only as a placeholder. Against it a real run read as 22,119%, so almost everyone sat at the 200% cap: 33 of 76 scored members were overachievers and 1 an underachiever. How much a member hits the Tin Man still matters ("it shows how seriously you take SK", the clan's words), so the run is measured, not just checked off. A fixed number would go stale fast anyway: SK7's median went from 75k to 905k in its first three weeks.
  - The median isn't the problem it was for targeted clans (`tinmanMedianFallback`). On the Dec 3 backup, about a tenth of SK7 sits at 400%+ of each run's median and about a fifth under half, the same as SIK. The fallback was turned off because median runs mixed in with target runs put a third of CWB at the cap.
- **The events are the SK's own.** Ancients is left out: its event units are its Tin Man totals against the same median, so it would count the same number twice. Armageddon and Shadow Invasion are in (13 and 6 runs in SK7's first month). So are the season's own events, the forest hunts and tournaments (each an Events tab too, [seasonal-kingdoms.md](seasonal-kingdoms.md#the-seasons-own-events-events-tabs-dec-19-2026)): Doomtree Invasion, Forest Blade, Bloomfang's Rage, Vineweaver's Wrath, Forest Fury, Forest Renegades, Echo of Corruption and Verdant Rebirth (`participationGameEvents`, by the game's code, from [config/season-events.ts](../src/config/season-events.ts)). See [Season events](#season-events).
- **Tin Man is held to each guards level's typical too**, as every clan's median-measured runs are ([below](#taking-part-and-guards-levels)): live SK7, a month to Dec 18, G7 0.93× the run median, G8 1.7×, G9 8.8×.
- **Each event counts the same, however often it runs** (`eventAveraging: 'event'`): a member's runs of one event are averaged first, then the events. Run by run, the eight season events (~24 runs a month each) would be ~80% of the signal, and Doomsday's 12 runs a month would count twice Ragnarök's 6. Units, hits and the minimum still count runs.
- **Timeframes are 2 weeks, 1 month and Season** (`fortnight`, `month`, `season`). On a 90-day season, 3, 6 and 12 months and All time all showed the same window. A clan's data in an SK starts with its season, so Season (`days: null`) is everything the clan has.

The effect on the Dec 3 backup, 1 month: overachievers 8 → 4, underachievers 15 → 27, median score 96% → 76%. The members who drop were held up by Tin Man. Without it, the weak signal shows: Events, where the median member scores about a third of the median participant (sitting a run out counts as 0, and an SK has about 2.5× a normal kingdom's runs).

The page reads `scoring.tinmanBenchmark`. For `'median'` it labels the column "Tin Man vs the median player", leaves out the guards card's tier note and rewords How the score works. How the score works lists the events that ran in the timeframe with their runs, says so when each event counts the same (`scoring.eventAveraging`) and when season events are among them (`events[].game`).

### Season events

The season's 2-hour events write no result anywhere: their T44 config has no `journal_users_result_titles`, unlike Doomsday, Ragnarök and the rotating tournaments, so there is nothing to read from the journal ([game-protocol.md](game-protocol.md#tournament-results)). A run's points are its Clan members tab (38003) as last read, and a scan catches a 2-hour run partway: from Nov 17 to Dec 19 2026 the last read came 35–54 minutes before the end on average, and only 9 of SK7's 188 runs were read within 5 minutes of it. Doomtree's Dec 15 run read 0 points at its first read and 48 movers at its last.

So the between-scans poller reads every running season event twice in its last minutes (`pollClosingReads` in [event-poller.ts](../src/scheduler/event-poller.ts)): once when the last 3 minutes open (`CLOSING_READ_LEAD_S`) and once in the final ~30 s (`FINAL_CLOSING_LEAD_S`), each one request on the kept game session, so points scored after the first read are still caught (Jan 2 2027: before this, Vineweaver's Wrath lost its last 3 minutes). Performance counts a run only when it was read within 5 minutes of its end (`FINAL_READ_WITHIN_S`). A run without such a read counts for no one. The runs before Dec 19 2026 almost all lack one, so the season events count from that day on. A new season brings new events: add their codes to `SEASON_EVENT_CODES`.

## Taking part and guards levels

Every clan since Dec 19 2026. The user, on SK7's page: "participating in almost double the amount I did, but less damage average per event, would be a lot better than fewer and more damage", "a G8 or G9 will always do a lot more damage than G7", and then "a better way at doing it for all clans".

- **Taking part earns half of an event run** (`eventParticipationCredit: 0.5`); the other half is how much, on the curve. At the expectation a run counts 100%, at twice it 125%, a token hit 50%+, a run sat out 0. Before, one big run made up for several missed.
- **Each guards level is held to what that level typically scores** (`guardsBenchmark`, `guardsFactors` in [performance-score.ts](../src/data/performance-score.ts)). Every run measured against its median player — every event run, and a Seasonal Kingdom's Tin Man — is rescaled by the level's median share of the run median, over the timeframe's runs it took part in. A level with fewer than 3 members or 10 such runs borrows the nearest level's (a tie: the lower). A normal kingdom's Tin Man is measured against its tier targets and is left alone.
- **What the levels score**, a month to Dec 18 2026, events: SK7 G7 0.85× the run median, G8 2.4×, G9 13× (a G9 at their level's typical read 2,383% before); CWB G5 0.20×, G6 0.57×, G7 1.5×, G8 8.6×.
- **The effect on events.** SK7: the member in 44 of 48 runs at 98% of their level now scores 93% against 65% for the one in 26 at 162% (it was 85% to 71%); one in 43 runs at only 32% is level with the latter, and how much a member takes part ranks with their events score far more closely (Spearman 0.61 → 0.83). CWB's events had mostly tracked guards level: median by level G5 8%, G6 15%, G7 80%, G8 81%; after 33%, 35%, 60%, 39%. The median member 18% → 43%; total scores −6 to +7 points (p10–p90).
- **On the page**: the events cell reads "runs taken part in / runs" and, under it, how much in those runs (`shareWhenHit`); it sorts by the events score. How the score works lists each level's factor.

## What a score is made of

- **Units.** A unit is a closed clan week (which follows the clan's week start), a finished Tin Man run or a finished event run. A unit is in a timeframe when it **ended** inside it. It counts for a member only if they were in the clan for **all** of it, so a mid-week joiner is never held to that week and no pro-rating is needed.
- **Scoring curve.** Each unit is a share of its expectation (100% = exactly met). Up to 100% the share counts as it is. Above that, every doubling adds 50%: 200% of a target scores 150%, and 400% or more scores 200%, the most one unit can count (`overCurve` + `ratioCap`). The table and spotlight show the **real** shares (`SignalSummary.share`, uncurved and uncapped), while the score uses the curved ones (`value`). A member at 300% of the goal therefore reads "Goal 300%" and scores 179% for it.
  - Before 2026-11-11 this was linear up to a 200% cap, so 210% and 500% scored the same. On SIK's live data, 19 of 93 members were overachievers, bunched at 116–153%. With the curve 7 are left, the ones strong across the board. The 5 members who newly fall under 70% were weak on Tin Man and events and held up only by weekly points.
  - The alternative compared at the same time was `from: 2` with a 300% cap. It costs nobody points and raises the top instead, but it flagged *more* overachievers (SIK 19 → 24–27), so it was not chosen. Switching to it is a config change.
- **Signals.** Each unit is scored on the curve above:
  - `goalHits`: the share of weeks at or above the clan's weekly goal **that applied that week**. This is the "crypt goal". The goal's history comes from `clan_goal_history` (v93); see [Weekly goal history](#weekly-goal-history). A week that misses the goal but reaches `goalNearMiss.from` (66%) of it earns `goalNearMiss.credit` (half) of a hit, shown as ◐ in the table. Until Nov 20 2026 that line was the clan's "amber from %" setting; amber means "on pace" now (see below), which a finished week no longer has, so the near-miss line is this page's own, in `performance-scoring.ts`.
  - `goalPoints`: weekly points as a share of the weekly goal, scored on the curve like every unit. This is how overachieving on crypts counts. It weighs the same as `tinman` (0.3 each, `goalHits` 0.2), so beating the goal by half lifts a score as much as beating a Tin Man target by half. Before 2026-11-08 the split was `goalHits` 0.3 / `goalPoints` 0.2. Hits top out at 100%, so a CWB member at 176% of the goal every week scored 117% and could never reach Overachiever; on the Oct 25 backup nobody in CWB could. The page shows the share first ("Goal 142% (3/4 weeks)"), the way it shows Tin Man.
  - `tinman`: the run total against the target for the member's tier on the run's day (`ancientTierOn`: T9 = level 9 on G, S and M, else their guards level), dated from the tier changes their research shows. Research never read counts as G7 (`assumedGuardsLevel`). A run with no targets pasted doesn't count (`tinmanMedianFallback: false`). The median player is far below the clans' targets, about 200k against CWB's 1.11M G7 target, so measuring against it put a third of the clan at the 200% cap. A Seasonal Kingdom clan is the exception: no targets, every run against its median player ([below](#seasonal-kingdom-clans)).
  - `events`: points in each run against that run's median participant. Sitting a run out counts as 0. Since Dec 19 2026 the points are the event's own wherever the game gives them (`eventRunRanking` in [member-events.ts](../src/data/member-events.ts), shared with the profile's Events card): Olympus, Ragnarok and Dark Omens by their scores, the epic events by the game's standings for the run (their result from the journal, [game-protocol.md](game-protocol.md#tournament-results)); else chest points, as before. A normal kingdom's epic result lists only the top 1,000 of each group, so a member missing from it may have played: such a run stays on chests. Ancients by its Tin Man scores too (filed under the run's Tinman day, its window's second day). Counted: Ancients, Ragnarok, Olympus, Dark Omens, Doomsday, Arachne's Swarm, Hellforge and Sands of Eternity. Runics is left out at the clan's request. Sands of Eternity is `irregular` in the catalog, so only the runs the feed lists count and none are reconstructed. A Seasonal Kingdom counts its own list, each event the same ([above](#seasonal-kingdom-clans)).
- **Score.** The score is the weighted mean of the signals that have at least `minUnits`, with the weights re-normalised over those. A timeframe can override `minUnits` per signal. Tin Man needs 2 runs with targets in a month, 4 in 3 months, 6 in 6 months and 8 in 12 months or all time. If the clan has no goal or no Tin Man pastes, the score is built from the other signals.

## Weekly goal history

The clan's goal is raised now and then, for example from 30,000 to 35,000. Before v93 the clan held a single number, so a raise re-judged every finished week against the new figure. Now every save (Clans → Leaderboard goal) writes a step to `clan_goal_history`: "from the week starting `effective_from`, the goal is N".

- **A change covers the whole week it is saved in** and every week after it. Finished weeks keep their goal. That week is the one the boards were already colouring with the new goal.
- **A second save in the same week replaces the first.** A step that repeats the previous one is dropped, so toggling the colours off and on leaves nothing behind.
- **Weeks before the first step use the first step's value.**
- **Day, month and year windows** are priced at the day-weighted mean of the steps they span. A month with two weeks at 30,000 and two at 35,000 counts as 32,500 a week.
- **The `enabled` flag is not historical.** With the colours off, there is no goal anywhere, past weeks included, exactly as before.
- **Amber is "on pace" (Nov 20 2026), with no setting.** Green at the goal; amber at or past the pace mark — the goal times the share of the window gone (`pacePointsFor` / `paceFractionForWindow` in `lib/leaderboard-render.js`, passed to the goal helpers as `{ pace }`); red behind it. A finished window has no pace left, so it is green or red. The Members board, the share board, Analytics, the profile and Copy data all judge this way. The v94 "amber from %" (`clans.leaderboard_goal_amber_pct`, `clan_goal_history.amber_pct`) is retired: the columns stay on disk, unread, and a goal save clears them. The Tin Man target colouring keeps a plain 66% ratio (it has no clock).

The lookup rules are in [utils/weekly-goal.ts](../src/utils/weekly-goal.ts). The browser copy is [lib/weekly-goal.js](../src/web/public/lib/weekly-goal.js), and `tests/config/weekly-goal-parity.test.ts` holds the two together. Writes are in [data/goal-history.ts](../src/data/goal-history.ts).

The following pages read the history:
- The Members board (the signed-in ranking since the Leaderboard page folded into it, Nov 20 2026), the share page, Analytics and the profile, through `/api/leaderboard/goal` and the share page's `/clan`, which carry `history`.
- Performance.
- Discord `/me`.

The v93 migration rebuilt the past from the audit log's `clan.leaderboard_goal.update` entries. It reads the clan from the entry's details, not from `audit_log.clan_id`, because that column is the clan the admin was viewing.

## Joined partway

Since Nov 30 2026, at the clan's request, a member who joined partway through a window is judged on **their own goal**: the window's goal priced for the time they were in the clan. A weekly goal of 35,000 for someone who joined at the start of day 4 is 20,000. Their pace mark runs from the join at the same rate, so an hour after joining they are on pace with an hour's worth of points. A member who was there for the whole window gets exactly the clan's goal and pace mark.

- **The rule** is `memberGoalFor` in [utils/weekly-goal.ts](../src/utils/weekly-goal.ts), mirrored in [lib/weekly-goal.js](../src/web/public/lib/weekly-goal.js) and held together by the same parity test. It cuts by exact time, not whole days, and works for any window: day, week, month or year, current or past.
- **Time away** comes from the Joins & leaves ([data/goal-away.ts](../src/data/goal-away.ts) reads [data/roster-changes.ts](../src/data/roster-changes.ts)), so the two never disagree about when someone joined:
  - A first join means away for all time before the game's join time.
  - A return after a recorded leave means away from that leave to the rejoin. Their part of the window before the leave still counts.
  - A return with no leave on record (the site saw them before, but never saw them go) counts as never away. The site can't say for how long they were gone, so it judges them as before.
  - A member with no game join time is never away.
  - The member sync drops the cache, so a join shows from the scan that reads it.
- **Every leaderboard row and the profile carry `away`** (`{ from, to }` in epoch ms, `from` null for a first join; null when never away). It rides on `queryLeaderboard`, on `/members/:id`, and on Analytics' contributor and mover rows.
- **Where it shows:**
  - The Members board and the share board: own goal and pace marks on the bar, and a one-word "New" tag beside the name ("Back" for a return) whose hover gives the join time and their goal. Less on screen on purpose: the bar already shows their goal, and the row opens the profile. A member who joined after a past window ended has no goal in it and is listed under "Not in the clan yet".
  - Home: "Your week" (hover the goal), the bands, and the clan target, which is the members' own goals added up.
  - The profile's pace bar and This week pin (their goal figure says "Counted from joining" on hover).
  - Analytics: the contributor colours and the on-pace count.
  - Copy data, the chat commands `me` / `points` / `progress` / `missing`, and Discord `/me`.
- **The Performance page does not use it.** It already leaves out every unit a member wasn't in the clan for in full (see [Units](#what-a-score-is-made-of)), so a partial week never needed pricing there.

## Tenure

Tenure starts at the earliest of `members.first_seen`, the member's first chest day and their first might reading. `first_seen` alone was wrong after an OCR-era merge: the surviving row was usually the new nick's, while the merge repointed the old nick's chests and readings. (Merging was removed Nov 25 2026; a rename now keeps the member row, linked to the game's player id.)

A member is shown only with enough days in the clan within the timeframe: `requiredPresentDays`. The rest are listed under "Too new to judge".

## Caching

Reports are cached for 5 minutes per clan, timeframe and day under `performance:<clanId>:`. They are dropped by `notifyChestDataChanged` and by every Tin Man write; a research change (a scan's city reads) shows within the 5 minutes. An uncached build of a whole clan takes about 0.3–0.5 s, mostly in event-run rankings, which share `memberEvents:` cache with the member profile.

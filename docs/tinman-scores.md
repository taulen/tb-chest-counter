# Event scores (Events → Ancients, Olympus, Ragnarok, Dark Omens)

An event's own scores, from the game: Rise of the Ancients per summon, and Trials of Olympus, Ragnarok and Dark Omens' three rankings per day. **Nothing is pasted any more** (Nov 25 2026). The standings are read every scan; between scans Ancients is read every ~2 minutes, every ~30 seconds while a summon scores (Jan 2 2027; a summon is over once the Tin Man is gone from the event's header), and the Trial of Tartaros (for the Crypts tool's Sigil planner) every ~10 minutes, and each run's table is built from them. One source serves every reader: [event-scores.ts](../src/data/event-scores.ts) feeds the Events cards (through [routes/tinman.ts](../src/web/routes/tinman.ts)), Tools → Rewards, the member profile's Events card ([member-events.ts](../src/data/member-events.ts)) and the Performance page's Tin Man signal ([performance.ts](../src/data/performance.ts)). Before this the profile and Performance read only the pasted rows, so they missed every game-read run from Nov 17.

| Event | Built by | Columns |
|---|---|---|
| Ancients | [ancients-game.ts](../src/data/ancients-game.ts) | Summons, split from the game's own "Summons left" ([game-protocol.md](game-protocol.md#rise-of-the-ancients-per-summon-v123)); back-to-back summons the reads can't split are one column ("S2–3"). |
| Ancients, live | [ancients-game.ts](../src/data/ancients-game.ts) | The Tin Man standing now (level, health, stacks, time left, chests, points left) and **Who scored when**: per summon, each read's point gains with his health (a hit is known to within the ~30 s between reads). The card reads itself again every 30 s while he stands. |
| Olympus | [olympus-game.ts](../src/data/olympus-game.ts) | The five days with their stages (below). |
| Ragnarok, Dark Omens | [day-event-game.ts](../src/data/day-event-game.ts) | The run's game days. The ranking is cumulative: a day's points are the step at its 17:00 UTC end; the last day keeps every read until the run closes. A one-day run (Seasonal Kingdom Ragnarök, Nov 2026) is one column. |

- **Runs pasted before the game read them stay readable**, read-only ([tinman-repo.ts](../src/data/repositories/tinman-repo.ts)): Ancients runs before v123, Olympus before Nov 24 2026, Ragnarok and Dark Omens before Nov 25. A run with both is the game's, except an Ancients run read before reads were kept (v123, totals only), which keeps its pasted per-summon table. A pasted run shows its upload chips (who, when, how many names unmatched) and a missed summon as "not uploaded" / "incl. S2".
- **Runs are keyed** by their Tinman day for Ancients (the run's last day; `/api/events/ancients/occurrences` carries it as `tinmanDate`), and by their first game day for the per-day events (`scoresDate`). With no `?date=`, the newest run with scores is shown (Ancients: the newest Tinman day).
- **API:** `/api/tinman` (Ancients) and `/api/event-scores/<event>`, GET only, plus Ancients' targets and vaults. The response carries `game` (columns, live, read time…) for a run from the game, else `summons` (the pasted uploads).
- **Players are the game's**, each with their member when one is linked to the player id. A pasted run's unmatched names stay as their own rows.
- **Storage:** `tinman_uploads` / `tinman_scores` (v80, `event_key` v90) hold the pasted history; nothing writes them now. Clan delete and restore still handle both tables.

## Targets (Ancients)

`tinman_targets` (v81, one per clan and run): an admin pastes the Ancient planner's *Points per member* card, or types one line per tier (`G7 1.3M`). This is a plan, not a score, so it is still pasted ([tinman-parse.ts](../src/data/tinman-parse.ts)). Its "points each" per tier and its "For N kills" line are kept. Targets can be saved up to one cycle ahead: a run is filed under its Tinman day, its LAST day, so a live run's date is still in the future until then. The next run on the clan's calendar is accepted even when it is further out.

The scores card (and its Targets button) exists only once a run has scores, i.e. from its second day. Before that the Ancients tab shows its own targets card (`mountPlannedTargets`, Jan 1 2027): for the run on until it has scores, then for the next one (`nextRun` from `/api/events/ancients/occurrences`). Admins set targets there; members see it once they are saved. The Ancient planner hands its targets over itself: *Copy targets* gives the text this box reads (`targetsText`), and *Save to Ancients* (admins) saves them to the active clan's run — the one on, else the next — after a confirm that names the clan and the run.

- Each player is held to the target of their tier on the run's day (`ancientTierOn`, [guards-and-gold-pass.md](guards-and-gold-pass.md)): T9 when they had level 9 on G, S and M, else their guards level, both from research. A T9 player is held to G9 when the targets have no T9 line. Research never read counts as G7 (rare).
- The target is always the whole run's, never split per summon: the clan judges the total, so mid-run everyone simply reads as not there yet. The kill count is kept for display only.
- The goal colours (`goalStatusClassFor` with its default ratio judge: green at target, amber from 66%, red below) and their glyph + words come from `lib/leaderboard-render.js`. The clan's points goal judges by pace instead (`{ pace }`); a Tin Man target has no clock.
- Players under target are listed in *Below Tin Man target* at the bottom of the page.

## The card

[tinman-scores.js](../src/web/public/pages/tinman-scores.js). Every event's sentences are shared per kind: Ancients has its own, `dayEvent()` builds Olympus, Ragnarok and Dark Omens', so only the name and the API differ. Dark Omens' card holds its three rankings (below); the Essence column under *Participants* is the Omen Essence the scans saw donated (resource tracking). All of it feeds Tools → Rewards ([rewards-tool.md](rewards-tool.md)). Adding another scored event means a builder, its key in `SCORE_EVENTS` (tinman-repo.ts), `SCORES_EVENT_KEYS` (events.js), the occurrences route in api.ts and the mount loop in server.ts.

Since Dec 19 2026 the card is the event tab's one table (user: chests were only ever the proof of taking part): events.js hands it the run's chests (`opts.chests`) and the roster (`opts.members`), and it shows one **Chests** column (every chest of the run, Vault and Golden Guardian included; the split per chest in the tooltip), the members with chests but no score after the ranked rows, and **Did not participate** under it (`opts.idleEl`). The page's Participants and Total Points tiles come from it (`opts.onSummary`), never the site's chest points. A run without scores (All time, or older than the reads) shows the chest table instead; there is no separate Participants view any more (Ancients keeps Vaults and Hits).

## Olympus from the game

Since Nov 24 2026 the Olympus card fills itself for every run ([olympus-game.ts](../src/data/olympus-game.ts), protocol in [game-protocol.md](game-protocol.md#trials-of-olympus-v136)), marked **From the game**. The card shows:

- **The five days with their stages** (D1 Trial of the Chimera … D5 Trial of Briareus), the running day marked, days still ahead dimmed.
- **Overall points per day** (the members' Olympus points), the default view. This is the ranking admins used to paste before: the umbrella event's Clan members tab, read every scan and kept with history. A day's points are the step between the reads either side of its 17:00 UTC end, so points scored after a day's last scan land on the next day. Day 5 has no next day: it keeps every read until the event closes an hour after its end, so its total is the final one — provided a scan lands in that closing hour (17:00–18:00 UTC); the event isn't read once it has closed. Total and rank are the game's.
- **Stage points**, the toggle. Each day's stage has its own ranking, which starts from zero, so the total is their sum. A run read before Nov 24 2026 has stage points only and shows no toggle.
- **Day 3.5 Sealed in Flame** (since Nov 26 2026), between D3 and D4: the PvP side event on Lava Fountain day, ranked across all three clans of the matchup ([game-protocol.md](game-protocol.md#sealed-in-flame-the-ranking-tab-24003-nov-25-2026)). Its own chip and column, in both views: each member's points with the official place under them, "–" outside its top 100. **Never in the Total or Played** (the user's rule; its points are billions next to Olympus' thousands). A side event is filed as "day n.5", n the day of the run it started on (`sideRuns`).
- **The clan ranking**: the matchup's clans, best first, with the clan's own row in gold, each rival's tag, name, kingdom ("Kingdom #157") and members, and how far the clan is from the reward minimum.

Tools → Rewards splits by the same Olympus points, as they stood after the picked day ([rewards-tool.md](rewards-tool.md)). Runs are keyed by their first game day, as pasted ones are: stage n read on game day d belongs to the run that started on d − (n − 1).

## Dark Omens from the game

Since Dec 9 2026 (recorded that day, [game-protocol.md](game-protocol.md#dark-omens-dec-9-2026)): Dark Omens counts three rankings, each a game event of its own, every one over the whole two-day run. The card shows each per day (D1, D2) and in total, one at a time ([day-event-game.ts](../src/data/day-event-game.ts)):

- **Essence**, the default: DARK OMENS' Clan members ranking — the Omen Essence each member put into the chalice. What the clan usually splits rewards by (Tools → Rewards: *Members ranking*, the default there too). The player's own fields (`perSummon`, `total`, `cumulative`) carry it.
- **Damage**: Spoils of Dread — damage to the monsters other clans summon on us. Every member's damage (210200), with the official place across the matchup where they are in its top 100.
- **Restoration of Balance**: damage against the Epic Arcanomancer squad, ranked across all four clans of the matchup — a member outside its top 100 has no place and shows 0 (as Sealed in Flame).
- **The clan ranking**, as Olympus': the matchup's clans with kingdoms and members, the clan's own row in gold, and the reward minimum.

Each ranking is split into days the same way: the step at the 17:00 UTC reset between the scans either side; the last day keeps every read until the event closes. `measures` (in the card's order) and each player's `measures[key]` carry all three; a player missing from one has nothing there. The In-game rankings list shows DARK OMENS, Restoration of Balance and Spoils of Dread as three events.

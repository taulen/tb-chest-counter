# Crypts: Tar per exploration (Tools → Crypts)

What a full Crypt exploration costs, the efficiency behind it, and how far the
next step down is: Tools → Crypts ([crypts-tool.js](../src/web/public/pages/crypts-tool.js)),
the sums in [lib/crypt-tar.js](../src/web/public/lib/crypt-tar.js), the game data and
per-member estimate in [crypts.ts](../src/game-protocol/crypts.ts) and
[crypt-estimate.ts](../src/data/crypt-estimate.ts). Worked out Dec 3 2026.

## The game's numbers

- **A Crypt** is a T7 map object (level f15, health `f6[0] {69: hp}`; item 69 is
  "Crypt health") with a **T22 row**, `CryptStatic` in the client's metadata:
  `[atomId, critAmount, critProbability, healthItem 69, strike, step, tarItem,
  tarPerStrike, shieldStart, rewardFinish, rewardStep, clientConfig
  {maxOilCount, order}, condition, tournamentRewardFinish,
  tournamentRewardStep, cryptType]`.
- **Tar items:** Tar 13 explores Common Crypts, Rare Tar 34 Rare ones, Epic Tar
  32 Epic ones, Lava Oil 702021 the Trials of Olympus' Tartaros Crypts
  (170101–170106).
- **Regular Crypts:** each family's regular Crypt per level is the set of
  numbers most of that level's Crypts share. Event and treasure-hunt Crypts
  differ, and 9001–9003 (no `maxOilCount`) aren't Tar Crypts.

| Crypt | Health | Strike = Tar per strike | Step | Max load |
|---|---|---|---|---|
| Common 25 | 489,300 | 4,500 | 4,500 | 60,000 |
| Rare 30 | 850,000 | 6,000 | 6,000 | 80,000 |
| Epic 30 | 675,000 | 4,000 | 8,000 | 62,000 |
| Epic 35 | 1,450,000 | 6,200 | 12,400 | 95,000 |
| Tartaros 35 | 870,000 | 7,300 | 7,300 | 95,000 |

**Which levels a player can explore:** each Crypt's T22 condition (f12, a
string-pool ref) gates it on one research, the same for every kind:

| Level | 5 | 10 | 15 | 20 | 25 | 30 | 35 |
|---|---|---|---|---|---|---|---|
| Needs | — (`Enabled()`) | Crypts II 1003 | Crypts III 1006 | Crypts IV 1012 | Crypts V 1017 | Crypts VI 1032 | Crypts VII 1043 |

names.json `crypts.unlocks` (format 29) keeps each regular level's
`HasTech(id, level, …)` terms; a condition with `||` locks nothing. These are
the Archeology "Crypts II … VII" unlocks troop-tiers.ts reads as a member's
crypt level (C25 = Crypts V).

**Efficiency and cost lines:**
- Efficiency is effect kind 11 and the exploration cost kind 10 (T20 lines
  `[kind, target, …, value ×10000]`).
- A line's target is a vector of Crypt ids. An empty target, or one listing
  every family, reaches every Crypt; otherwise it reaches the families it
  lists. A line aimed at a handful of event Crypts is left out.
- Gems and enchantments are **T28** (`GemStatic`: f4 effect, f5 props).
  Pioneer Enchantment gives +40 %; Amber +80 % or +55 % by grade.

## The rule

Checked Dec 3 2026: first on two explorations by one account, then on 121
Crypt reports shared in chat (`research/tools/crypt-reports.mts`, see
[Shared crypt reports](#shared-crypt-reports)).

> strikes = ⌈health ÷ (strike × 1.1 × (1 + efficiency))⌉
> Tar = ⌊strikes × tarPerStrike × (1 + cost)⌋

- **Whole strikes, every kind of Crypt.** Epic Crypts too, though their
  window's slider step is two strikes: 11 of 32 shared Epic reports used an odd
  number of strikes (1, 7, 11, 13, 15, 17). Epic 20 at 340.4 % and −23 % used
  19,635 Epic Tar, which is 15 strikes.
- **The Tar is rounded down:** 30,541 for 30,541.5.

**The 1.1** is the explore window's **"Bonus +10%"** button:
- It sends the Crypt's maximum, `maxOilCount` less the cost reduction, at
  once; the window labels it that way (Common 10: "Bonus +10% 1.68K" = 3,000 ×
  0.56). The left button sends one step.
- The Tar the march doesn't need comes back.

**How many marches.** A march explores whole strikes only, so one Bonus
march takes at most ⌊maxOilCount ÷ tarPerStrike⌋ strikes: Rare 30's 80,000 is
13⅓ strikes → 13, Common 25 13, Epic 30 15, Epic 35 15, Tartaros 35 13. A
Crypt that needs more is a second march.
- Found Dec 25 2026: a Rare 30 at 885 % needs 14 strikes. The first march used
  48,126 (13 strikes) and stopped at 99 %; a second used 3,702 (1). The page had
  rounded the load UP to 14 strikes and showed one march. Three shared first
  marches that carried the exact maximum agree (13 of 13⅓).
- A march that can't finish the Crypt spends all its whole strikes, and the
  rest of the load comes back.
- Splitting never changes the total Tar: the first march's strikes are whole,
  so the second takes the strikes still needed.
- About four in five shared max-size marches carry more: the maximum rounded
  UP to the window's steps (Common 25 63,000 = 14 strikes, Rare 30 84,000,
  Epic 30 64,000 = 16), with the 10 % too. Which control sends that is not
  known. The page counts by the Bonus button's own amount.

**Everything adds up.** Efficiency = every kind-11 line that reaches the Crypt
(general + Common/Rare/Epic + the research tree's "Exploration efficiency",
which lists every Crypt id). Cost works the same way: −24 % general and −20 %
Common is −44 %.
- Multiplying general × type was ruled out: the Level 10 Crypt below would
  have taken 2 steps, not 3.
- "Chance to explore a Crypt twice" doesn't change the Tar.

**What counts:**
- The city's lines.
- **The clan's research** (+30 % … +50 % per clan, Dec 2026). A report's own
  effect list leaves it out, but the strikes need it: 53 of 71 full single-march
  explorations fit the list plus the clan's current research. The misfits are
  clan 5's first Seasonal Kingdom week and one October run, when the clan
  research was lower; they fit the list alone.
- The **exploring captain's own**:
  - **Carter** (captain 8, the only captain whose level and stars carry Crypt
    lines): +1 % per level up to 300 %, and +5 … +70 % by star.
  - The gear he wears, its gems and enchantments.
  - His artifact (Torch of Olympus: level, star level and rolls).

The two first explorations:
- **Common 15, Nov 27 2026** (`research/battle-reports/2026-11-27/f294.json`).
  The march carried 3,920 (7,000 × 0.56) and used 1,120: 5 strikes at
  1,379 %. The march's own effect list, summed with T20, gives exactly
  1,379 %: research 210, title 10, gear 180, inserts 310, Carter level + stars
  313, Torch 356.
- **Common 10, Dec 3 2026.** 3 strikes, 336 Tar, at about 1,390 %. The window
  showed 112 (one step) and "Bonus +10% 1.68K" (3,000 × 0.56).

The community table for Common 25 (799 % → 27,720 … 3,195 % → 7,560) is this
rule with −44 % cost, row for row. The Rare and Epic tables that came with it
reused Common's step counts and are wrong.

## Tartaros Crypts (Trials of Olympus, stage 4)

**Only the lines for every Crypt reach them.** No Common/Rare/Epic efficiency
or cost line lists a Tartaros id, so:
- the cost reduction there is the general −24 % at most;
- Carter loses his Common/Epic extras;
- this is why they cost more than the same level's Common or Epic Crypt.

**The Trial of Tartaros ranks by Olympian Sigils received.** Its T44 row's
tracker is `{"tracker_type":"item_in_reward","item_id":702044}`.
- Each Tartaros step's reward (T22 rewardStep) carries Sigils: 10 / 20 / 52 /
  76 / 102 / 119 for levels 10–35 (`crypts.sigils`).
- Rewards go **by the health explored**, a step's worth at a time, the last
  part-step counted whole. Every full Tartaros report paid ⌈health ÷ step⌉ ×
  Sigils: Tartaros 25 3,040 (40 × 76), 30 5,814 (57 × 102), 35 14,280
  (120 × 119).
- So a full Crypt pays the same whatever the Oil, and efficiency only lowers
  the Oil.
- The page ranks the levels by Sigils per 1,000 Lava Oil and marks the best one
  for the reader's numbers.

**The Olympian Sigil planner** (the Tartaros tab) takes the Sigils the reader
still needs — from the game when it can (below), else typed and remembered
per browser. It shows:
- **The cheapest mix of whole Crypts** across the levels (`cheapestMix`, an
  exact minimum-cost cover; ties go to fewer Crypts; a target over 200,000
  takes the thriftiest Crypt for its bulk first). Mixing often beats repeating
  one level: at 1,290 %, 14,500 Sigils are 1 × Level 35 + 2 × Level 10 (46,390
  Oil), not 5 × Level 25 (55,290).
- A card per level for that level alone: Crypts, Oil, and a bar of Oil per
  Sigil. The gold card ("★ Best level") is the table's ★ — the most Sigils per
  Lava Oil — and the hero's "N less Lava Oil than only Level X" compares
  against it. Until Dec 21 2026 it was the one-level plan with the least Oil in
  total, which whole-Crypt rounding can hand to Level 10: at 1,349 %, 402,900
  Sigils were 2,519 × Level 10 (1.26M) "best" over 29 × Level 35 (1.29M,
  11,220 Sigils over the target that the reader keeps). True, but nobody plays
  it that way (user). No "fewest Crypts" tag either: that is Level 35 for any
  real target.

### The Sigil planner fills itself in

Since Dec 21 2026 "Sigils you still need" starts from the game for a reader
linked to a game player ([tartaros-goal.ts](../src/data/tartaros-goal.ts)):
**their last Trial of Tartaros personal goal − the Sigils they have in the
running stage**. The stage's tournament points are the Sigils its Crypts pay
(the T44 tracker above), so its Clan members tab (38003) is that count.

- **The goal is the last of the stage's Personal goals at the reader's
  Guardsmen tier** (research, [guards-and-gold-pass.md](guards-and-gold-pass.md)),
  in [config/tartaros-goals.ts](../src/config/tartaros-goals.ts): G1–G2 780,
  G3 5,300, G4 20,500, G5 74,500, G6 128,500, G7 245,300, G8 402,900, G9
  739,200. From the game's files (T51): 15 cup steps a tier (G8: 7,100 …
  338,100, 402,900, as the game's window shows them), each list's condition
  (T51 f5, a string-pool ref) testing the three Guardsmen units of one tier
  (`HasTech` on Archers/Spearmen/Riders III … Purifier/Punisher/Smiter IX).
  The lists sit under five reward items (702074, 712074 … 742074) with the
  same points; which one a run uses is not in the files, and the last step is
  the same in all of them. Hand-copied: nothing reads T51 at build time.
- **No stage running:** nothing collected yet, so the whole goal is to go —
  a plan for the next Trial of Tartaros.
- **While it runs** (one game day of each Trials of Olympus, its window as the
  game's own event list gives it): read every scan, and every ~10 minutes
  between scans on the kept session (`pollTartaros`,
  [event-poller.ts](../src/scheduler/event-poller.ts); one request). Outside
  that day the poller asks the game nothing. The page asks
  `GET /api/tools/crypts/tartaros` every 3 minutes while the stage runs and
  the tab is visible.
- Under the box: "Last personal goal at G8: 402,900 · 185,640 so far · read
  3 min ago", and ✓ From the scan. Typing a number overrides it for the visit
  (not remembered); "Reset to the scan" goes back. A reader with no tier read
  (or no link) types it as before, remembered per browser.

## Per member (the estimate)

**What each scan stores:** the city's part, `game_city_snapshots.crypts` (v150;
`cryptCity`, the `crypts` CITY_PARSER replays the archive):
- field 14's effects, without the captains' own sources (16 gear, 32 the
  gems and enchantments in it, 128 levels and stars, 1/8192/16384 artifacts).
  Source 32 was missed at first: with Carter in the line-up his inserts counted
  twice (an SK account, Dec 3 2026: +168 %, Epic 25 shown at 11 strikes, 13 in
  the game). CITY_PARSERS crypts 2 recomputed every stored row;
- VIP and the clan's research. The clan's only adds to lines the city has, as
  on the Statistics page.

**What Tools → Crypts adds:**
- the captain with the most Crypt bonuses, from `game_player_captains` and
  `game_player_captain_equipment` (every captain's, benched or not);
- the player's best Crypt artifact as last stored. An artifact is stored only
  while worn in the line-up; a benched captain's is kept from the last time it
  was.

The reader can type over all eight numbers, laid out like the game's lines;
"Reset to the scan" brings the estimate back.

**Pictures** are the game's own, named in names.json `crypts.art` (format 25):
each family's Crypt on the map (T7 f5), its Tar (T8 f6), the Olympian Sigil,
plus Carter's portrait and his artifact's icon. Nothing shows while the art
isn't extracted.

**Loading:** /api/tools/crypts never waits for a names rebuild it doesn't need:
- It reads the names the server holds (`cachedGameNames`), with no round trip
  to the game's versions endpoint.
- A copy from an older NAMES_FORMAT that already has `crypts` is served as it
  is, while the new one builds in the background.
- index.ts also starts that build 5 s after startup, so a deploy that bumps the
  format (≈ 10 s build) is ready before the first visit.
- Only a server with no Crypts at all waits.

**The page:** the captain card leads with four kind cards (Common / Rare / Epic
/ Tartaros), each the reader's total efficiency and cost for that kind; a card
picks the kind for the table. The eight boxes laid out like the game's lines
fold under "Adjust the numbers", open when there's no scan to start from.

**Only levels the reader can explore are recommended** (Dec 21 2026; until
then the planner told a player without Crypts VI/VII to run Level 35
Tartaros). The API's `player.locks` lists, per kind, the levels their research
(game_player_techs, as last read) doesn't open yet ([Which levels](#the-games-numbers)).
Those rows stay in the table, dimmed and "Locked"; the ★, the "Closest next
step" tile and the Sigil planner's mix and cards leave them out, and the
planner names them under its cards. A reader with no research read, or a
names.json from before format 29, sees every level open.

## Shared crypt reports

Since Dec 3 2026 a Crypt report linked in any chat the clan keeps is queued
like a battle report (battle-report-repo.ts `KEPT_ENTRY_TYPES`). v151 queued
the ~600 already in stored chat. The report reader opens them (oldest share
last, so fresh battle reports still come first) and stores them raw, kind
'crypt'. No battle page reads them (those read kind 'battle'), and the report
counts stay battles only.

**What each one carries:** the Crypt (its T7 id: kind and level), the load
carried and the Tar used, and the march's whole effect list. That's the
exploring captain's exact efficiency, an artifact on a benched captain
included. 
**Reading them:** `research/tools/crypt-reports.mts` takes a `tb-read sql` dump
of the stored rows. It decodes each report (the march's target block, the Tar
paid `[{tar: n}, {}, 1]`, the health explored `[{69: n}, {}, 1]`, the effect
list) and checks the rule. The first 121 (Dec 3 2026) settled four things:
- Epic rounds per strike.
- The Tar rounds down.
- A max-size load is the maximum itself (the Bonus button) or the maximum
  rounded up to the window's steps. A march uses whole strikes of it
  ([How many marches](#the-rule), corrected Dec 25 2026).
- The Sigils round up per health-step.

They also showed that the clan's research counts. The Sigil count is in the
rewards map (`702044`). Timed boosts (march field 16) carried no Crypt line in
any of them.

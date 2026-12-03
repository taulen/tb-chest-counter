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

**Efficiency and cost lines:**
- Efficiency is effect kind 11 and the exploration cost kind 10 (T20 lines
  `[kind, target, …, value ×10000]`).
- A line's target is a vector of Crypt ids. An empty target, or one listing
  every family, reaches every Crypt; otherwise it reaches the families it
  lists. A line aimed at a handful of event Crypts is left out.
- Gems and enchantments are **T28** (`GemStatic`: f4 effect, f5 props).
  Pioneer Enchantment gives +40 %; Amber +80 % or +55 % by grade.

## The rule

Checked Dec 3 2026 on two real explorations by the same account.

> steps = ⌈health ÷ (step × strike/tarPerStrike × 1.1 × (1 + efficiency))⌉
> Tar = steps × step × (1 + cost)

**The 1.1** is the explore window's **"Bonus +10%"** button:
- It sends the Crypt's maximum load at once (`maxOilCount` × cost); the left
  button sends one step.
- The Tar the march doesn't need comes back.
- A march that can't finish the Crypt spends its whole load.

**Everything adds up.** Efficiency = every kind-11 line that reaches the Crypt
(general + Common/Rare/Epic + the research tree's "Exploration efficiency",
which lists every Crypt id). Cost works the same way: −24 % general and −20 %
Common is −44 %.
- Multiplying general × type was ruled out: the Level 10 Crypt below would
  have taken 2 steps, not 3.
- "Chance to explore a Crypt twice" doesn't change the Tar.

**What counts:** the city's lines plus the **exploring captain's own**:
- **Carter** (captain 8, the only captain whose level and stars carry Crypt
  lines): +1 % per level up to 300 %, and +5 … +70 % by star.
- The gear he wears, its gems and enchantments.
- His artifact (Torch of Olympus: level, star level and rolls).

The two explorations:
- **Common 15, Nov 27 2026** (`research/battle-reports/2026-11-27/f294.json`).
  The march carried 3,920 (7,000 × 0.56) and used 1,120: 5 steps at 1,379 %.
  The march's own effect list, summed with T20, gives exactly 1,379 %: research
  210, title 10, gear 180, inserts 310, Carter level + stars 313, Torch 356.
- **Common 10, Dec 3 2026.** 3 steps, 336 Tar, at about 1,390 %. The window
  showed 112 (one step) and "Bonus +10% 1.68K" (3,000 × 0.56).

The community table for Common 25 (799 % → 27,720 … 3,195 % → 7,560) is this
rule with −44 % cost, row for row. The Rare and Epic tables that came with it
reused Common's step counts and are wrong.

**Not yet checked:**
- Epic Crypts' rounding unit: whole steps of two strikes (built that way)
  vs whole strikes.
- A Tartaros exploration.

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
- Rewards go **by the health explored**, a step's worth at a time. The Nov 27
  Common 15 report's loot was 74 items for 73 health-steps. The Dec 3 Level 10's
  experience only fits per-health too: per strike it would need an ×80 bonus.
- So a full Crypt pays health ÷ step × Sigils whatever the Oil, and efficiency
  only lowers the Oil.
- The page ranks the levels by Sigils per 1,000 Lava Oil and marks the best one
  for the reader's numbers. Still to check on a real Tartaros exploration.

**The Olympian Sigil planner** (the Tartaros tab) takes the Sigils the reader
still needs, remembered per browser. It shows:
- **The cheapest mix of whole Crypts** across the levels (`cheapestMix`, an
  exact minimum-cost cover; ties go to fewer Crypts; a target over 200,000
  takes the thriftiest Crypt for its bulk first). Mixing often beats repeating
  one level: at 1,290 %, 14,500 Sigils are 1 × Level 35 + 2 × Level 10 (46,390
  Oil), not 5 × Level 25 (55,290).
- A card per level for that level alone: Crypts, Oil, and a bar of Oil per
  Sigil, tagged "Best single level" (no "fewest Crypts" tag: that is Level 35 for
  any real target, so it said nothing).

## Per member (the estimate)

**What each scan stores:** the city's part, `game_city_snapshots.crypts` (v150;
`cryptCity`, the `crypts` CITY_PARSER replays the archive):
- field 14's effects, without the captains' own sources (16 gear, 128 levels
  and stars, 1/8192/16384 artifacts);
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
included. It is what Epic rounding (step vs strike) and the Tartaros Sigils
get checked against: the research file f294.json is the one decoded so far.

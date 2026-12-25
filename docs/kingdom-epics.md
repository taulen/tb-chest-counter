# The epic watch (Epics page)

Every epic in a clan's kingdom, from the moment the game announces it until it is killed or its time runs out: where it stands, how much of its health is left, its stacks, the chests still to drop and where the next one drops, and whether it is being hit right now. **History** keeps every epic that went, one game day at a time. New epics can be posted to Discord.

tbclanportal calls the same thing "epic watchtower"; the user asked for our own take on it (Dec 19 2026). Everything below was decoded from a recording of the game client that day (SK7, kingdom 1071: two epics opened from their kingdom-chat posts), and the game's own files.

## Where an epic comes from: the kingdom chat

Each kingdom has one chat channel, `triumph_realm_channel_<realm>` (custom_type `realmGroup`; 1,965 members in kingdom 1071), and every player of the kingdom is in it — so every scanner account is. **The game posts each epic there the second it appears**: a `service` message whose one sub is

```json
{"type": "coord", "entryType": "spawn", "realmId": 1071, "x": 629, "y": 633, "staticId": 8890000, "name": ""}
```

`staticId` is the epic's T7 map-object type. Argrimor (8890000) at 1071:629:633 was posted 10:41:59, the Fire Hydra (4102) at 1071:495:519 at 11:00:56 — each the second its map object was created (601 head [3]). A player sharing an epic's location sends `entryType: "poi"` as a `user` message; only the game's `spawn` posts count ([kingdom-epics.ts](../src/game-protocol/kingdom-epics.ts) `epicSpawnOf`).

The kingdom chat is read on the chat session the scans already keep (Sendbird only — no game traffic), forward from where the last read stopped (`kingdom_chat_reads`); a kingdom's first read goes back 27 h (an epic lives 26 h). Only the spawn posts are kept; the kingdom's chatter is not stored.

## Reading an epic: messages 312 and 601

- **Its map object.** The tile under the post's coordinates (312, nine tiles a request) holds the epic as a map object of the post's type at exactly those coordinates — its id and its expiry ([10], unix s). Once per epic.
- **Its army.** Message **601** — the one that reads a city — reads an epic by its object id; the client sends it when the epic is opened on the map. Up to 20 ids a request (`client.cities`, `splitCityReply`). The record:

  ```
  [0]  [objectId]
  [1]  [[owner], [clan], type, createdAt, expiresAt, ?, ?, ?, realm, realm, [0], 1, 2, [realm, x, y]@13, …]
  [25] ?   (26 for Argrimor, 2 for the Hydra — not decoded; kept raw)
  [30] the army as it stands: [[unitId, count, 0], …]
  ```

  Created → expires was 26 h 20 s for both epics recorded. Head [6] and [7] (29 / 28 on Argrimor, 5 / 4 on the eight-minute-old Hydra) look like hits and hitters but are not decoded; the last record is kept gzipped (`kingdom_epics.raw`) for when they are.

The 312 record of a monster has 12 fields and **no** health — the army only comes with 601.

## Health, stacks, chests, points

From the game's files (battle-data.json, rebuilt per patch — [battle-data.ts](../src/game-protocol/battle-data.ts)):

- **Health** = Σ units × each unit's health (T9 f12) of the army as it stands, over the same of its full army (T7 f6). Argrimor at 11:09: 1.948T of 2.892T = **67.4 %**; the Hydra eight minutes in: **98.7 %**.
- **Stacks** = the army's stacks with units left, of the full army's (Argrimor 4, Arachne 8, Doomtree 16).
- **Next stack** = the share of its units the weakest stack still standing has left (`weakestStack`): the next one to go. Stacks run down unevenly — Argrimor at 67.4 % had the Colossus at 60.9 % and one stack at 82.1 % — so this, not the health, says how near the next stack is.
- **The reward** is T7 **f7[0]** `{itemId: amount}`:
  - **chests** = the item whose T8 row is a chest (kind 10): Argrimor 7 × `cristmas25_chest`, Arachne 35, Fire Hydra 35, Doomtree 375;
  - **points** (what tbclanportal calls HP; **points for every epic, never health** — the user, Dec 19 2026: they count down to the next chest) — `epicReward` in [battle-data.ts](../src/game-protocol/battle-data.ts), in order:
    1. the reward's item an event **scores by** — a `scoreItemId` in the event configs of the string pool: Argrimor 50M `cristmas25_coins`, Arachne 300M, Fire Hydra 750M `armageddon_points`, Doomtree 825M `altar_points_sk3`, Doomsday's Epic Undead squad 50M `epic_monster_points`. That leaves out what every epic gives (hero XP, item 8; dragon feed, 602001; the info marker, 2061). Fenrir and Jörmungandr also give an event-wide rating trophy (`ragnarok_rating_trophy`, given by both): the item **fewer epic kinds give** is the epic's own;
    2. else an event-scored item from its **event rewards** — T7 **f19**, `{key: [{itemId: amount}, …]}`, what the epic gives while that event runs — that at most 3 kinds give: **Hellforge** has none in its reward row, but f19 keys 2070/2071 give `hellforge_points` 150M. The game's "You may find" window confirms it (the user's screenshot, K260): Hellforge points 89,616,805 = 150M × 59.7 %, the same share as its XP (f7[8] 3.25T → 1.94T) and two f19 coins (2.1T → 1.25T), and 5 = ⌈7 × 0.597⌉ chests. Shared ratings (`egypt_pve_quest_rating`, 39 kinds) never count;
    3. else the reward's largest item of its own (kind 1, given by at most a quarter of the kinds): the **Arcanomancer**'s Omen Sigils 800M.
    Only one rare Summer Doom variant (4408, 210 chests) has none, and shows health.
- **Chests left** = ⌈health × chests⌉: a chest drops each time the health crosses another 1/chests (tbclanportal's "next at 35.7M" for Argrimor at 77 % is 5/7 × 50M). The next drops at (left − 1)/chests. **Points left** = points × health.

Checked against tbclanportal's own page of the same epics (Dec 19 2026): Argrimor 77.0 % at 11:02 → 6/7, next at 35.7M, then 67.4 % at 11:09 (our read), 59.1 % at 11:21 (theirs).

## When an epic goes

An epic is gone when the 601 read misses it **and** its tile no longer holds it; a read that misses it while the tile still holds it keeps it standing — one bad reply never ends an epic. A read that still has it **with no units left** (army `[]`) is killed there and then: the game answers for a dead epic's object for a read or two after the kill, which kept it on the page at 0 % (Dec 19 2026). How it went (`goneReason` in [kingdom-epics.ts](../src/scheduler/kingdom-epics.ts)):

- **Ran out** (`expired`): past its expiry (no request is made for it), or gone within 60 s of it.
- **Killed**: before its expiry, with **a quarter of its health or less** (`KILLED_MAX_HEALTH`) at its last read — 30 s earlier while reads run, no time to take more.
- **Gone early** (`early`): before its expiry with more left — **its event ended**. Doomtree and other Seasonal Kingdom event epics stay **2 hours** (the user, Dec 19 2026): all ten Doomtrees spawned at 10:00 left at 12:00:17 UTC, most at 98–100 %, a day before their 26-hour expiry. v159's first rule called them killed; v161 re-applied this one to what was stored. tbclanportal shows the same split ("9 killed · 115 gone before their time").
- After a **long gap between reads** (> 5 min: a restart keeps no game session until the clan's next scan), one still being hit at its last read (health moved within 2 min of it) counts as killed — nobody saw the end.
- **Never seen on the map** (`unseen`): announced, but not on its tile when first looked for (after a 2-minute grace for a post that just came). The watch's first read went 27 h back in the chat, so ~340 epics of Dec 18–19 are `unseen`: when they went is unknown, so the page gives them no gone time or lifetime and keeps them out of "Gone since the reset".

`gone_at` is when we found it gone; `checked_at` is the last read that saw it (with its health then): it went between the two, ≤ 30 s apart while reads run.

**When an epic ends.** The game gives every epic its 26-hour expiry, even an event's. Once a kind has gone early `EARLY_LIFE_MIN_SAMPLES` (3) times in 14 days, its usual lifetime (the median, creation → gone) is its end: "ends in about 1h 12m" on the page and "ends about …" in the Discord post (`typicalEarlyLifetimes`, `epicEnds`). Nothing is hand-listed: the map's own record teaches it.

## How often

- **Every 30 s** (`EPIC_TICK_MS`; tbclanportal reads every ~25–30 s — the user, Dec 19 2026), per kingdom: the kingdom chat, then every standing epic (one 601 per 20, plus a 312 for new ones or missing ones), then Discord. The game reads run on the game session the clan's last scan kept, queued on its lane like the Tin Man reads between scans ([event-poller.ts](../src/scheduler/event-poller.ts) `withKeptGameSession`) — never a login of their own. A kingdom is read once per tick whichever of its clans has a session.
- **Every scan** reads them too (`refreshAtScan` in [game-protocol-phase.ts](../src/scheduler/game-protocol-phase.ts) collectExtras) and records the clan's kingdom (`clans.game_realm`).
- After a restart no game session is kept until the clan's next scan (90 s in): until then the chat is still read, the health waits. The same after the login bridge for the clans on its clan's account, whose sessions its pause drops (other accounts' stay, Dec 25 2026): its resume scans those clans again 90 s on (never within 10 min of their last attempt) — until Dec 20 2026 it waited for each clan's next scheduled scan, and the page said "Last read 12 min ago · again at the next scan" for up to an hour.
- **The session is dropped only by an ask the game always answers**: the watch's own 312 (a failing 601 alone just sends those epics to their tiles), a chat token, a scan on the same account. An event's standings (38003, the Tin Man / Tartaros / closing reads between scans) can go unanswered on purpose, so those readers just wait their interval and keep the session (Dec 22 2026). Until then each unanswered Tin Man read dropped it: SK7's went unanswered on the first read after every scan that evening, while 601 answered 30 s earlier, and kingdom 1071's epics stood at "read 9 min ago" until the next scan, up to 75 min.

[kingdom-epics.ts](../src/scheduler/kingdom-epics.ts).

## Storage (v159)

- `kingdom_epics` — per **kingdom**, not clan (two clans of one kingdom see the same epics): the post (type, tile, time, chat message id — unique per kingdom), the map object, created / expires, and as last read the army, health, stacks, `checked_at` and `changed_at` (the last read whose health had moved: "Being hit" / "Last hit"), `gone_at` + reason, and the last 601 record gzipped.
- `kingdom_chat_reads` — how far each kingdom's chat was read.
- `kingdom_epic_posts` — each clan's Discord post of an epic (deleted with the clan).
- `clans.game_realm`, `clans.discord_epics_*`, `clans.last_epic_post_*`.

## The page

**Epics** in the menu ([epics.js](../src/web/public/pages/epics.js)): `#epics` **On the map** (`GET /api/kingdom/epics`, asked again 5 s after the server's next read of the kingdom is due — its `lastReadAt` + 30 s —, so a killed epic leaves the page within seconds of the read that saw it go; at once when the tab shows again, since a browser counts a tab under another window, the game, as hidden and asks nothing then; the user, Dec 19 2026: a killed epic stayed until a reload) and `#epics/history` **History** (`GET /api/kingdom/epics/history?offset=N`, a game day — 17:00 UTC — at a time, 60 days back). Any member of the clan reads it ([kingdom.ts](../src/web/routes/kingdom.ts)).

- On the map: tiles (lost stacks, being hit, chests left, gone since the reset, last read), kind chips with counts — they choose the "Gone since the reset" list below too, and a chosen kind with none left keeps its chip at 0 (the user, Dec 19 2026); a repaint keeps that fold open or closed as it was (`reapplyDetailsState`) —, sort — **fewest stacks first** by default (the share of its stacks still standing, then health: what most players hit an epic for, the user, Dec 19 2026), least health (tbclanportal's order), newest, ending soonest, last hit —, a stack count with stacks lost marked ▼ with the count in words and, once hit, "weakest: …% left" (the fewest-stacks sort puts the one whose next stack is nearest gone first among equals), and per epic its picture, name, a location button that copies `K:1071 X:629 Y:633` (the game's map search form), the health bar with a mark at every chest step (up to 40 chests) and the next one bright, stacks, chests left with "next at … · … to go", when it appeared and ends, and Being hit / Last hit / No hit seen.
- History: killed / gone early / ran out / never seen / chests dropped (a killed epic dropped all, one that went early or ran out what it had lost by its last read), and per epic how it went and when, when it was last seen and at what health and stacks, when it appeared, how long it lived.
- Two epics share the name "Epic Inferno squad" (the Fire Hydra's 4002/4102/4402, the Hell's Blacksmith's 4007/…): the API sends the army's strongest unit as `boss` when another epic has the same name and a different one, shown in brackets, as tbclanportal does.
- Pictures: each Epic's and group raid's map icon (T7 f5 `{"icon": {"1": …}}`), extracted with the troops (`mappings.epics`, art selection 15); the points and chest icons by item id (item-icons.ts).

## Discord

Clans → Integrations → Discord → **Post new epics**, with an **Epics channel** of its own (blank = the clan's channel); **Test epic post** posts the newest standing epic, marked as a test, recording nothing. [epic-posts.ts](../src/discord/epic-posts.ts): each epic of the clan's kingdom once, as an embed — name, `K:… X:… Y:…`, appeared / ends (Discord timestamps), points, chests, stacks — only those announced since the switch went on (`clans.discord_epics_since`), at most 2 h old, still standing. Posted on the tick right after the map read, so a post carries its end and health and an epic killed within seconds is never posted. Recorded once Discord took it; a failure backs off 5 → 80 min (the announcements' `retryDelayMs`), holds the later ones, is given up after 6 tries, and a settings save starts the tries over. Nobody is pinged.

Every post's title — a new epic's, the test post's and the stack alert's — links to the site's **Epics page** (`epicsPageUrl`: the clan's public address, else `WEB_EXTERNAL_URL`, + `/#epics`; the user, Dec 19 2026). The page opens on the reader's active clan: there is no URL that picks one. No http(s) address, no link — `setURL` throws on anything else, and a post never fails over its link.

### Stack alerts

What most players want is to **hit an epic once it has lost stacks** (the user, Dec 19 2026). Clans → Integrations → Discord → **Post epics that lost stacks**, with **Stacks fewer than it started with** (1–15, default 1) and a **Stack alerts channel** of its own (v163; blank = the clan's channel; it was the epics channel until then, so v163 copied that over): each epic of the kingdom once, the first time a read sees it with that many stacks fewer than its full army has ([epic-posts.ts](../src/discord/epic-posts.ts) `postStackAlerts`). Epics that get there in the same tick go out in **one message** ("🎯 3 epics down 1 stack or more in K1071", a line each: name, `K:… X:… Y:…`, stacks with how far the next stack is down — "3 of 4 stacks · weakest stack: 41% left": the share of its units the stack nearest to falling still has, not the epic's health ("next at" read as the next chest's mark, Dec 19 2026) —, points and chests left; at most 20, the rest on the next tick).

**Early** (v163 `discord_epic_alert_early_pct`, 0–90, default 10 for every clan): the first live alert came seconds before the epic died (3 of 4 stacks, 19 % of its points left — the user, Dec 19 2026), so an epic one stack short of the target is posted as soon as its next stack is down to that share of its units ("4 of 4 stacks · weakest stack: 8% left"; the title then says "or about to be"). Never more than one stack ahead: with a target of 2, a 4-of-4 epic waits. Each epic is still posted once — early or at the target, not both. 0 = only once the stacks are gone. Reads are 30 s apart, so an epic hit hard can pass from above the share to a lost stack between two reads; it is then posted at the target as before. Argrimor shows why the early share matters: its four stacks are worn down together, so it stays 4 of 4 to the end — one in K260 went 21.0 % → 4.3 % in one 30 s window with every stack still standing (the 16M one down to a few units) and was dead at the next read; it had been posted early at 10 %. Switching it on alerts the ones already there, in one message. Recorded once Discord took it (`kingdom_epic_alerts`, v161); a failed message backs off as one and a settings save starts it over. tbclanportal also DMs each player who links Discord; that is not built here.

### The settings card

The Discord card (Clans → Integrations) is grouped (Dec 19 2026, the user: "extremely chaotic"): **Connection** (enabled, token, server, channel, reload), **What the bot posts** — one row each, same shape: its switch and name, what it does, an inline option, its own channel on the right (`discordPostRowHtml` in clans.js, `.dsc-*` in style.css). The digest DM recipients went the same day (v162: not used any more).

## Not known yet

- Head [6], [7] and record [25] of an epic's 601 record (kept raw).
- What 601 answers for an object that is gone (handled: the tile decides).
- Which kinds are event epics (gone early) is learned, not read from the game: T7 has no end time (f29 is a pair of tags, "monsters" / "raid_monsters"), and the 601 record carries only the 26-hour expiry. Doomtree (class 7) is announced in the kingdom chat like the others (10:00:02–10:00:11 on Dec 19 2026).
- An epic's lifetime for kinds other than the two recorded (26 h 20 s); the game's expiry is read per epic, never assumed.

## Tests

[kingdom-epics.test.ts](../tests/game-protocol/kingdom-epics.test.ts) (the recording's spawn posts and two 601 records, health/chests/points, the reward rule), [scheduler/kingdom-epics.test.ts](../tests/scheduler/kingdom-epics.test.ts) (chat cursor, finding, reading, killed / ran out / never seen, a missed read with the tile still holding it), [epic-posts.test.ts](../tests/discord/epic-posts.test.ts). Fixtures: `tests/fixtures/kingdom-epics/`.

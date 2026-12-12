# Level-ups in chat

When a member reaches a new level, the clan's scanner account congratulates
them in **one in-game group chat the admins pick**. Everything new since the
last message goes in one message, one line per member:

```
Congratulations on new levels!
taulen: G5 → G6, C25 → C30
jass: D100 → D101
```

Opt-in per clan, off by default: Clans → In-game → *Level-ups in chat* (chat,
language, the switch). Asked for by the user on Nov 29 2026.

Code: [scheduler/level-milestones.ts](../src/scheduler/level-milestones.ts)
(detection, the message, the send),
[level-milestone-repo.ts](../src/data/repositories/level-milestone-repo.ts)
(v146), [routes/clans/level-milestones.ts](../src/web/routes/clans/level-milestones.ts),
[pages/clan-level-milestones.js](../src/web/public/pages/clan-level-milestones.js).
Called from the scan loop right after the chat digest, after the city pass.

## What counts as a level-up

Only the big steps the clan writes as `G8/M8/S7/E8/C35/D284`:

- **G / M / S / E**: a new Guardsmen, Monsters, Specialists or Engineers tier
  (G5 → G6), from the member's research ([member-tiers.ts](../src/data/member-tiers.ts),
  [guards-and-gold-pass.md](guards-and-gold-pass.md)). A family's first tier
  shows alone ("M1").
- **C**: a new crypt level. Crypt levels only exist in steps of 5 (Crypts VII = C35),
  so every change is C20 → C25 and the like.
- **D**: the Dragon passing the level its evolution stops at: the caps are
  20 / 50 / 100 / 150 / 200 / 250 (the game's T73 stages, `dragonCaps()`; the last
  stage's 300 is the top), so 100 → 101 and 150 → 151 are milestones and
  101 → 102 is not. Read from the daily city snapshot (city field 26), comparing
  each game day's last read with the one before. One milestone per cap passed,
  stored as `from = cap, to = cap + 1`.

A level a member already had at their **first** research read is never a
level-up (it was reached before we looked), and a member who joins doesn't get
one for what they bring.

## When it is seen

Cities are read **once a game day** (the first scan after the 17:00 UTC reset)
and, **every scan**, for whoever's might or hero level moved since their last
read (`collectExtras` in [game-protocol-phase.ts](../src/scheduler/game-protocol-phase.ts)).
Finished research raises might, so a new tier normally shows at the next scan
after it; a Dragon evolution may only show at the next daily read.

## The rules (clans mute spammers)

- **Each member's milestone is posted once, ever**: `level_milestones` is
  unique per (clan, player, kind, level).
- **At most one message every 3 hours** (`MIN_POST_GAP_MS`; an hour until
  Nov 29 2026, made rarer after the scanner's 24-hour mute). What comes up
  meanwhile waits and goes in the next one.
- **One message, never split**: the digest's ceiling (898 characters /
  1,114 bytes). Members that don't fit wait for the next message.
- **Only level-ups seen after the switch went on** (`enabled_at`), and **none
  older than 24 h** (`MAX_AGE_MS`): after an outage they are dropped
  (`expired`), never posted late.
- **Reserved before sending**: the message row is written as `sending` with
  its milestones attached in one transaction. A send with no answer
  (`unknown`) is never resent. A verified refusal puts its milestones back to
  waiting for one more try, then gives them up. A connection that falls
  before the message went out is reconnected once on the spot
  ([chat-digest.md](chat-digest.md#how-it-is-sent)); one that falls on the
  reconnect too is an informational log line (the next scan tries again), not
  Needs attention. A refusal from the chat, and level-ups given up after
  their last try, alert (resolved by the next message that goes out).
- **Only the picked named group chat**, through `assertPostableChannel`, as the
  digest: never the clan chat, the kingdom chat or a private chat. Saving never
  posts. Nothing while the game has the account muted, nothing at all with
  `CHAT_SEND_DISABLED=1`.
- A member who left before the message isn't in it.

## The settings section

Lists the last 7 days' level-ups with what came of each (posted / waiting /
too old / seen while off), a preview of them as one message, the recent
messages, and the fine print. Until the section is saved, the chat and
language default to the digest's.

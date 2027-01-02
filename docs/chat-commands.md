# Chat commands

Members message the clan's **scanner account** one word in the game and get
their numbers back: the site's Members board, goal and pace, read where they
play. The idea comes from tbclanportal's chat bot (Nov 2026); only the
commands we have data for are here: no CP runs, penalties, notes,
announcements or surveys, and no troop-tier codes (we read tiers from
research).

Code: [scheduler/chat-commands.ts](../src/scheduler/chat-commands.ts) (words,
guards, limits, replies, answering),
[scheduler/chat-command-texts.ts](../src/scheduler/chat-command-texts.ts) (the
replies' words in en/es/fr/ru/de),
[scheduler/chat-command-variants.ts](../src/scheduler/chat-command-variants.ts)
(the other wordings of each line),
[scheduler/chat-variety.ts](../src/scheduler/chat-variety.ts) (how alike two
messages read, what the account sent lately),
[chat-command-repo.ts](../src/data/repositories/chat-command-repo.ts),
[game-protocol/chat-send.ts](../src/game-protocol/chat-send.ts)
(`sendCommandReply`, `sendGroupCommandReply`, the length checks),
[routes/clans/chat-commands.ts](../src/web/routes/clans/chat-commands.ts),
[pages/clan-chat-commands.js](../src/web/public/pages/clan-chat-commands.js).
Tables (v135): `chat_command_settings`, `chat_command_requests`,
`chat_channels.max_length`; v157 `chat_command_settings.disabled_commands`;
v158 `chat_command_settings.join_chats`.

## The commands

| Word | Answer |
|---|---|
| `me` (`stats`) | This week: rank, points, chests, today, the goal line, last week, Might / Guards / Gold Pass |
| `points` (`crypt`, `goal`) | This week's points, rank, today, the goal line — `me`'s first lines, the short one for the group chat |
| `chests` | This week's chests and rank **by chests**, today, then **by source** — the board's own per-source breakdown (`getMemberSourceBreakdown`, the share page's hover card) in the FAQ's sections (Crypts & Citadels, Heroic Monsters, Epic Squads, …), most chests first, each with its points |
| `top` (`leaderboard`, `ranking`) | The top 10 this week, points (chests), and where the asker stands below it |
| `progress` | The last 4 closed weeks (points, rank, goal ✓/✗ judged by **that week's** goal, the player's own for a week they joined partway) and this week so far; weeks before the player joined (or while away, between a recorded leave and the return) say so |
| `score` (`scores`) | The asker's points, place among the clan's players who scored, and the gap to the place above, in the **scored event running now** (Tin Man, Olympus, Ragnarök, Dark Omens — [event-scores.ts](../src/data/event-scores.ts), the game's own standings, with when they were read); none running: the one that ended within 7 days (`SCORE_RECENT_DAYS`); none of those: when the next one starts |
| `events` (`calendar`) | Events running now (time left) and coming up (time until), from the event calendar feed. Only "ends in 4h", never a clock time or a time to reset (user, Dec 17 2026: anything more is unnecessary) |
| `wealth` (`riqueza`, `richesse`, `богатство`, `Wohlstand`) | The clan's wealth and where it stands (● held at 300M, ▲ climbing to 3B with how long, ▼ sliding back), the chests' pace a day against what pushing past the milestone takes, then the gap: more wealth and chests a day, the chest points needed per member a week (beside the last 7 days' average and the weekly goal) — My Clan → Wealth's figures ([clan-wealth-view.ts](../src/data/clan-wealth-view.ts), docs/game-protocol.md "Clan wealth"). The page's **Copy** box holds the same message in the viewer's language (`wealthChatText`: the first wording), for pasting into any game chat. Same for anyone, so `SHARED_COMMANDS` |
| `chats` (`groupchats`) | The chats the clan wants its members in: **the admins' own list**, one chat a line as they wrote it, under a heading — [below](#chats-the-clans-own-list). Only while the list has one |
| `site` (`website`, `web`, `link`) | Where the tracker is: "TB Chest Counter, the clan tracker by taulen, is a website: open cwb . fyi in your browser." — the invite messages' own spelling (`siteNameFor`: the host spaced out, never `https://`, never a link — the game blocks those), and while code requests are answered, to reply `code` (in the group chat: it comes privately) |
| `help` (`commands`) | The list; how to sign in when account invites are on ("code: your sign-in code for cwb . fyi" — the site spaced out, never a link; a welcome sends new members here); the leaders' commands for leaders |
| `missing` | **Leader / Superior only** (`rankRole`): who is behind pace this week, furthest behind first — the Members board's red |
| `inactive` (`idle`) | **Leader / Superior only**: who on the roster has collected **no chest in 3+ days** (`INACTIVE_DAYS`), quiet the longest first ("Gamma 30d+" — never one in the 30-day lookback). Catches who `missing` can't: someone who reached the goal on Sunday and has done nothing since. Members on the roster under 3 days and our scanner accounts are left out; clan-reward chests (everyone gets them) don't count |

**When the figures were counted.** `me`, `points`, `chests`, `top`, `missing`
and `inactive` end with "Chests counted 12m ago · next count in 18m": the
numbers only move when a scan collects the gifts, so a member who just
collected 20 chests sees why they aren't there yet. The time is the clan's
newest completed scan (or, for replies sent inside a scan, that scan:
"just now"); the next is the scan loop's `getNextScanAtForClan`
(`setCommandNextScanLookup`), left out unless more than a minute ahead.

- **The whole message is one word**, any case, a leading `!` / `/` and
  trailing punctuation allowed. "what are my points" is not a command, and
  anything that isn't a command gets **no reply at all**.
- A few words in the site's other languages work too (`puntos`, `очки`,
  `Punkte`, `classement`, …; `ALIASES`) and answer in that language. Short
  words a player might just say (`yo`) are left out. Never an invite keyword
  (`code`, `invite`, `tracker`, …): those are [account-invites.md](account-invites.md)'s.
- **Language:** the command word's language, else (private chat only) the
  player's site account's, else the clan's chat digest language, else English.
- The figures are the site's: `queryLeaderboard` over the clan's game week
  ([clan-week.md](clan-week.md)), the goal from `resolveWeeklyGoal` +
  `weeklyGoalForDays` (history — [performance-page.md](performance-page.md#weekly-goal-history)),
  the pace mark as the board's (goal × share of the week gone). Glyph AND words
  for every state: `reached ✓`, `on pace ◐`, `behind pace ↓`.
- **A member who joined partway** is held to their own goal and pace mark,
  counted from the join (`ownGoal` → `memberGoalFor`;
  [performance-page.md](performance-page.md#joined-partway)), and the line ends
  "(since you joined)". `missing` lists them only when they're behind
  their own pace mark.

## Where it answers

1. **Private chat** (Clans → Chat commands → *Answer chat commands*, off by
   default): the reply goes into the 1:1 chat the player wrote in —
   `assertInviteChannel`, the same check as an invite code: a `whisper`
   holding exactly the scanner account and that player.
2. **The digest's group chat** (*Also answer in CWB • Carter*, its own switch,
   off by default, only while 1 is on): commands written in the group chat the
   daily digest goes to ([chat-digest.md](chat-digest.md) — its picked
   `channel_url`) are answered **there, for everyone in it**.
   `assertCommandGroupChannel`: `assertPostableChannel` (never the clan chat,
   the kingdom chat, a private chat or an unnamed chat) AND exactly that url —
   never any other group chat. While it is on, the chat sync lists the named
   group chats too, keeps only that one, and reads it **forward only** from the
   switch-on (at most 3 h back); its history is never backfilled. The site's
   chat pages serve only the clan chat, so its lines are never shown.
   **A code is never posted there**: `code` (or any invite keyword) written in
   the group chat is answered with the code in the asker's **private** chat
   with the scanner — the stored 1:1 chat, else one opened as a welcome code
   opens it — with every invite rule ([account-invites.md](account-invites.md)).
   `help` in the group says so ("sent to you privately").

## Who gets an answer

- Commands switched on, the message sent after the switch-on (the group's own
  switch-on for the group) and **within 3 h** (`MAX_COMMAND_AGE_MS`; older
  ones are dropped `too-old`).
- The sender is **on the clan's roster**; the sender's chat account is the one
  that player writes from (`chatAccountMismatch`, as for invites — a mismatch
  raises a warning).
- `missing` from anyone below Superior gets "Only clan leaders can use
  “missing”."
- Nothing while the game has the scanner account **muted** (the pause in
  `chat_send_state` — a "You are muted." refusal pauses codes, the digest and
  commands alike; the command waits, its try not counted).
  NOTE: a clan muting the scanner in its group chat looks the same to us, so
  it pauses everything too.
- `CHAT_SEND_DISABLED=1` answers nothing.

## Limits (the account was muted on Nov 18 2026 for 20 messages in 3 min)

- The **same command again within 10 min** (`REPEAT_WINDOW_MS`) gets nothing,
  `repeat`: the answer is in the chat. Per player and chat; in the group chat,
  `top`, `events`, `wealth`, `chats`, `site`, `help`, `missing`, `inactive` (`SHARED_COMMANDS`) repeat for **anyone**
  — the answer is right above.
- A player: **10 replies an hour** (`PLAYER_MAX_PER_HOUR`), then `player-limit`.
- A run (each minute): **3 replies** (`COMMAND_REPLIES_PER_RUN`), 4–10 s apart
  (`COMMAND_SEND_GAP_MS` + a random `COMMAND_SEND_JITTER_MS`), each after a
  typing pause for its length (chat-send.ts `typingPauseMs`, 2–12 s),
  one per player; the rest wait for the next minute.
- The clan: **30 replies an hour** (`CLAN_MAX_PER_HOUR`); the group chat:
  **one a run, 12 an hour** (`GROUP_MAX_PER_HOUR`). Over a budget, commands
  wait (until 3 h old).
- Command replies don't push welcome codes back (they keep their own
  `last_send_at` gap).

## Every reply worded differently

Since Dec 17 2026. The scanner account answers many members with the same
kinds of message, and repeated text is a spam signal: the game muted the
account twice in Nov 2026 ([account-invites.md](account-invites.md#when-the-game-mutes-the-scanner-account)),
and tbclanportal's v2.7 (Dec 16 2026) found the same — "repeated text is
what gets a chat muted". Before this, every `help` was the same text word
for word: CWB's went out identically four times in 21 hours on Dec 14–15,
the welcomes sending new members there.

- **Each line has a few wordings**: the first in chat-command-texts.ts, the
  others in chat-command-variants.ts, in all five languages; `help`'s list
  separator and `top`'s line shape vary too. Every wording says what the
  first says — the same figures and names, the same glyph (✓ ◐ ↓), the
  tracker's name and "taulen" on the site and help lines, no link —
  [chat-command-variants.test.ts](../tests/scheduler/chat-command-variants.test.ts)
  holds them to it. The game's and the site's own words (Might, Guards, Gold
  Pass, the source sections, the units) never vary.
- **The version least like what the account sent lately goes out**: a reply
  is drawn in 8 versions (`REPLY_VERSIONS`; the figures read once) and
  compared with every message the scanner account sent in the last **2 hours**
  (`VARIETY_WINDOW_MS`) — in any chat of any clan on the same account, as the
  chat sync read them back, plus what this process sent that the sync hasn't
  read yet (chat-send.ts `sentTextsSince`, every guarded send: codes, welcomes,
  the digest, level-ups, replies).
- **Alike** is the shape: lower case, every number one mark, compared as
  pairs of words and punctuation marks (Dice coefficient, 0–1). A version at
  **0.9** or more (`TOO_ALIKE`) reads as a copy. When even the least alike
  does, the reply **waits** (still `pending`) until the window moves on —
  at most until the command is 3 h old. In practice that is only a short
  reply (`missing` from a member, "switched off") asked many times in 2 hours.
- The figures still come first: only the wording varies, never what a reply
  says.

## Switching a command off

Clans → Chat commands → Commands: every command has its own switch
(`disabled_commands`, v157), except `help` — the welcomes point members
there — and `chats`, which is on while its list has a chat. A command that is off is left out of `help`'s list (the leaders'
line too), and a member who asks for it gets one short reply: "Your clan has
switched “top” off. Write “help” for the commands it uses." (worded
differently each time, like every reply; the repeat window and the budgets
apply). Nothing else changes: switching commands off and on keeps the list.

Each command there also shows its replies in the last 7 days and a
**Preview**: one version of its reply as a member gets it — the viewer's own
player in the clan when they have one on the roster, else the clan's Leader;
the leaders' commands as a leader, the rest as a member; the real reply even
when the command is off — in the viewer's site language. **Another version**
draws a new wording (`GET /api/clans/:id/chat-commands/preview?command=&lang=&seed=`;
nothing is sent).

## `chats`: the clan's own list

Clans → Chat commands → Commands → `chats` holds a list instead of a switch
(`join_chats`, v158): the chats the clan wants its members in, one a line,
with a note if the admins like ("Hits — ask an officer for an invite"). The
reply is that list as written, one chat a line, under a heading in the
asker's language ("Chats to join:").

- **With no chat listed, `chats` is no command for the clan**, as the user
  asked: `help` leaves it out, and asking it gets no reply (recorded
  `ignored`, `no-chats`, so Recent commands shows members asked). A list
  emptied while one waited: that one isn't answered either.
- The words are the admins', so only the heading and the bullet (• - ▸ ·)
  are worded differently from reply to reply. That is enough: two members
  asking within 2 hours get the same list, read below `TOO_ALIKE`
  (tested with a three-chat list).
- Kept as `cleanJoinChats` makes it ([chat-command-repo.ts](../src/data/repositories/chat-command-repo.ts)):
  trimmed, a bullet the admin typed dropped, blanks and repeats left out; at
  most 10 chats (`MAX_JOIN_CHATS`) of 80 characters (`MAX_JOIN_CHAT_CHARS`).
  **No links** (`looksLikeLink`: a scheme, `www.`, or a host written
  together with a common ending — `discord.gg/…`, `t.me/…`): the game blocks
  them, so a list with one is refused, never cut. "cwb . fyi", spaced out as
  our own messages write the site, is no link. The page says the same rules
  in the viewer's language before it saves.
- A full list fits the message ceiling; a chat with a smaller
  `max_length_message` gets "… and N more", like every list.

## Message length

Every reply is **one message, never split**, no longer than the digest's
ceiling (**898 characters / 1,114 UTF-8 bytes**, `MAX_COMMAND_REPLY_CHARS`)
or the chat's own `max_length_message` when that is smaller (stored per
channel as `chat_channels.max_length` from the channel listing; every chat
reported 1000 in Nov 2026). The builders fit to it: lists drop lines from the
bottom and end with "… and N more"; anything still too long is cut. The send
checks it again and refuses (nothing sent) a text past it. Account-invite
messages (400) are checked against the channel's limit the same way.

## When

The chat is read every minute (chat-capture.ts). A reply goes out **within a
minute** while the clan's last scan left its game session kept (a chat token
needs it — message 414). The chat session (reading) survives a restart
(`chat-session.json`), the game session does not: so after a restart a
waiting command asks the scan loop for a scan of that clan, exactly like a
code request (`maybeScanForChatReplies` → `scanForChatReply`: the clan's turn
on its lane, at most once per clan every 10 minutes, only while no session is
kept). The scan answers it and keeps a session for the next ones. Since Dec 11
2026 a restart also scans every clan 90 s in (loop.ts `seedSchedule`; a crash
restart waits out the 10-min floor from the clan's last attempt, a clean
deploy/restart scans at 90 s regardless — `restart-marker.ts`), so that gap is
short — and a reply's scan that comes first stands in for the restart's. Until Nov 20
2026 commands didn't do this, and the first `help` after a deploy sat at
"Waiting to send" until CWB's scheduled scan.

## Outcomes

Every command message is recorded once (`chat_command_requests`, unique per
clan + channel + message), answered or not. A reply is reserved (`sending`,
`sent_at` stamped) before it goes out: `sent`; `refused` (nothing went out) →
tried again, three times at most, then `failed`; `unknown` (no answer) →
**never resent**. Clans → Chat commands lists the latest 25 with why each
wasn't answered.

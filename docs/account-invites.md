# Accounts from the game (invite codes in the game chat)

Site accounts are made by the players themselves, with a one-time code the
clan's **scanner account** sends them in the game chat (v127, Nov 2026). The
code proves they own the game player, so the account is **linked to that
player**, and its role in the clan **follows the in-game rank** from then on.
The superadmin and the old password accounts keep working as before.

Code: [account-invite-repo.ts](../src/data/repositories/account-invite-repo.ts)
(codes, links, joining, role sync), [chat-invites.ts](../src/scheduler/chat-invites.ts)
(requests, replies, welcome codes), [chat-send.ts](../src/game-protocol/chat-send.ts)
(`assertInviteChannel`, `sendInviteMessage`), [routes/join.ts](../src/web/routes/join.ts)
(`/api/join`), [routes/clans/account-invites.ts](../src/web/routes/clans/account-invites.ts)
(settings), [join.html](../src/web/public/join.html) / [join.js](../src/web/public/join.js),
[clan-account-invites.js](../src/web/public/pages/clan-account-invites.js).

## Getting a code

Three ways, all under **Clans → Account invites via chat**. The first two
are per-clan settings, both **off by default**, switched by that clan's
admins or the superadmin; the third is always there for them:

1. **Asking** — the player DMs the scanner account one word: `code`,
   `invite`, `tracker`, `код`, `código` or `codigo` (the whole message, any
   case; a leading `!` or `/` and trailing punctuation are fine). While chat
   commands also answer in the clan's digest group chat
   ([chat-commands.md](chat-commands.md)), the word written **there** works
   too — and the code still goes to the player's **private** chat with the
   scanner (the stored 1:1 chat, else one opened like a welcome's; it
   must hold exactly the two of them), never the group: whoever holds the
   code becomes the player. The chat is
   read every minute; the answer goes out within a minute when the clan's last
   scan left a game session for a chat token, else with the clan's next scan.
   Code: 72 hours.
2. **Welcomes** (mode off / dry run / on) — the scanner account opens a
   private chat and says hello: what TB Chest Counter is and to message it
   **`help`** — whose reply ([chat-commands.md](chat-commands.md)) says how to
   sign in ("code: your sign-in code for cwb . fyi"). **A welcome carries no
   code and no site name** (since Nov 29 2026): the code and the site only go
   to a player who asked. Where chat commands are off it points to `code`
   instead; with neither on, nothing goes (a welcome would point nowhere). The
   **first time** it is switched on, every current member without an account
   is due one (the backlog); after that, every player who joins. **Slow and
   never on a clock**: one a run, at most **3 in any 24 hours**
   (`WELCOME_MAX_PER_DAY`), at least **an hour plus a jitter of up to 40
   minutes** after the scanner's last invite DM (a reply counts too; the
   jitter is fixed by that send's time, so every run until the next send sees
   the same gap) — **twice the hour** for a month after a mute
   (`welcomeGapMs`). Runs come after each scan and, between scans, every
   minute from the chat poller while the scan's game session is kept (a run
   that found no one to send to waits an hour before reading the clan chat's
   members again). Switching it off stops it where it is (switching it on
   again carries on, it doesn't start over). Progress shows in the settings:
   "Welcomes sent: 34 of 98".
   History: 10 codes a scan, 2–4 s apart, until Nov 18 2026, when two manual
   scans sent 20 in three minutes (muted an hour); then one code every 10
   minutes, until Nov 28 2026, when the 8th welcome code of the evening
   (19:48:19, 19:58:30, 20:08:41, 20:18:51 … 22:24:58 UTC) was followed one
   second later by a **24-hour mute** — see
   [When the game mutes the scanner account](#when-the-game-mutes-the-scanner-account).
   **Once per player per clan, ever** (`chat_invite_welcomes`): a rejoin never
   resends. **Never our own scanner account** — any clan's scanner player
   (`clan_scan_accounts.player_id`, noted by every scan), and before a scan
   has noted it, any candidate whose chat account is the scanner's own: it
   sends the codes. (Nov 19 2026: CWB's scanner player D4DDYLiZ was queued;
   the chat "opened" with itself failed the 1:1 check. v133 dropped that row;
   the list and the counts leave scanner players out.) The section's first
   line names the scanner account's player. **Dry run** only lists and logs
   who would get a welcome and sends nothing — those players are still due
   once it is on.

3. **Made by hand** (v132, Nov 2026) — for when the scanner account can't
   send one (muted, or the player doesn't read the chat). Under the same
   section, **Make a code yourself**: a clan admin (or the superadmin) picks a
   roster player and gets the code on screen, with **Copy code** and **Copy
   message** (the chat reply's wording — English, no link — so it can go in
   the game chat or anywhere else). Nothing is sent; the admin passes it on.
   The same code otherwise: 72 hours, single use, bound to the clan and the
   player (`account_invite_codes.kind = 'manual'`, no chat account,
   `issued_by` = who made it). Making another for the same player withdraws
   the earlier unused one; at most 50 unused per clan; **Withdraw** stops one
   at once. The list shows who made each, for whom, and what became of it —
   never the code (only its hash is kept; the page shows it until it is left).
   It doesn't count as a chat code: no 10-minute cooldown for the player's own
   request, and a pending welcome isn't marked "asked themselves".
   **The guard:** whoever holds the code becomes that player, so a code made
   by hand never takes over an existing account unless the superadmin made
   it. A clan admin can't make one for a player who already has an account
   (409), and at redeem time — signed out, the player has an account by
   then, maker not (or no longer) superadmin — it is refused as
   `manual-recover`. Otherwise a clan admin could reset the password of an
   account that also holds other clans. The superadmin's code resets it like a
   chat code; a superadmin's own players get none.

The messages carry **no link**: the game blocks them. The site is written as
its host with a space around each dot — "Go to cwb . fyi and pick "Have a
code? Join here"" — from the public address (the clan's own domain, else
`WEB_EXTERNAL_URL`), or the instance-wide override set by the superadmin
(*Site name in messages*, stored as `invite_site_name` in `app_settings` — in
`data/app.env` until v149). The
sign-in page has the **Have a code? Join here** button (keep its English in
step with `JOIN_ENTRY_LABEL`), which leads to `/join`.

The messages are English, at most 400 characters (`MAX_INVITE_REPLY_CHARS`;
the chat takes 1000). **The wording varies** from message to message (user,
Nov 18 2026): the scanner account sends many alike, and a spam filter reads
repeats.

- **The code reply** (asked for): each part has a few versions picked at
  random — the opener, the code line, "Go to / Open / On / Visit", the
  signed-in door, the validity — but every version says the same things: the
  code, **TB Chest Counter, the clan tracker by taulen** (user, Nov 18 2026),
  the site, both door labels word for word, 72 hours, single use. E.g.
  `Your TB Chest Counter code (the clan tracker by taulen): ABCD-EFGH. Go to cwb . fyi and pick "Have a code? Join here" (signed in: "Add a clan with a code" in your account menu) within 72 hours. It works once.`
- **The welcome** (unasked) is built to be **different every time** (user,
  Nov 29 2026, "a lot more random"): a greeting **with the player's name**
  (11 of them, some with the clan's name too; the 5 name-less ones only when
  the name can't be used), sometimes a wave, sometimes a lower-case start; one
  of 8 lines on TB Chest Counter (always the name and "taulen"); sometimes one
  of 6 on what it does; one of 7 asks for `"help"` (5 for `"code"`);
  sometimes a closer; and **always last, one of 7 notes that it is
  automated**: questions go to **the Leader, by name** ("our Leader
  LizDidntDoIt" / "LizDidntDoIt (our Leader)"), or a Superior — the bot only
  answers commands, and a question would otherwise never get a reply (user:
  "might backfire, but good to be open about it"). The Leader is the roster's
  one rank-1 player by the board's name (`welcomeLeaderName`); not named when
  there are several, when it is one of our scanner accounts, or when the
  welcome goes to the Leader. A space or a line break between the parts,
  sometimes no final full stop; 236–387 characters (median ~300). Too long
  (long names): the optional parts go first, then the clan's name, then the
  player's. A name that looks like a link is never used. E.g.
  `Hi Fibur, nice to have you here. We use TB Chest Counter, the clan tracker by taulen. Write "help" here and I'll show you the commands and how to sign in. Enjoy! This message is automated: for questions, ask LizDidntDoIt (our Leader) or one of the Superiors. I only answer commands.`

## Who gets an answer (the safety rules)

Sending into a private chat is otherwise never allowed ([chat-digest.md](chat-digest.md));
these two and the answer to a member's own chat command
([chat-commands.md](chat-commands.md), same 1:1 check) are the only
exceptions, each narrowly scoped:

- **Only to the one player, in a 1:1 chat.** `assertInviteChannel`: a
  `whisper` channel (never a clan or kingdom URL) whose members are exactly
  the scanner account and that player. A welcome's freshly opened chat is
  checked the same way before anything goes in.
- **Only roster members.** A non-member gets no answer at all (logged once a
  day, without an alert).
- **Only after it was switched on**, and a request no older than 6 h.
- **The chat account must be the player's.** The player id comes from chat
  metadata (`memberInfo`), which a modified client could fake. So the asker's
  chat account (`tb:<n>`) must be the one pinned when the player linked, or —
  before that — no stored message may show the player writing from a
  different chat account. A mismatch is refused and raises a warning. A
  welcome finds the chat account from the player's own stored lines, else the
  clan chat member whose `memberInfo` names the player AND whose name is the
  roster name — exactly one, or nothing is sent.
- **One code per player per 10 minutes**, one open request per player.
- **Every keyword DM is recorded once** (`chat_invite_requests`), answered or
  not, so nothing is answered twice.
- **Outcomes like the digest:** `sent`; `refused` (nothing went out) → a
  reply's code is withdrawn and it is tried again, up to three times;
  `unknown` (no answer) → never resent. A refusal **"You are muted."** is
  OUR scanner account muted, never the player: see below. A reserved send is
  marked `sending` (a reply with its code's hash) in one transaction first,
  so a crash never sends twice.
- **`CHAT_SEND_DISABLED=1`** stops every send (and requests are recorded as
  ignored).
- **No code is ever logged or stored in plain text** — only its sha256.

## When the game mutes the scanner account

Too many messages and the game mutes the **scanner account** — ours, not the
players: every send to anyone comes back `EROR` "You are muted." until it
runs out (Nov 18 2026: about an hour, after 20 welcome codes in three
minutes; **Nov 28 2026: 24 hours**, starting one second after the 8th
welcome code of the evening, ten minutes apart — the game escalates; the
game shows the countdown in its own chat). Then
([chat-send-state-repo.ts](../src/data/repositories/chat-send-state-repo.ts),
`chat_send_state` v131, per clan):

- **Seen before sending, as the game client sees it** (Nov 29 2026): the
  game shows a muted player the mute and disables the chat's text box, so a
  person can never even try to send — a refused "You are muted." send is
  something only a bot produces. So right before EVERY message (replies,
  welcomes, commands, level-ups, the digest) the sender asks the chat service
  whether the account is muted in that chat (`mutedBeforeSend` →
  `myMuteInfo`). Muted → nothing is tried and the pause runs to the mute's own
  end + 2 min (`noteMuteSeen`); it can't be read → nothing is sent this time,
  the next run asks again; no chat session to ask with → the send goes, as
  before. A refusal can then only come from a mute that starts between the
  question and the send — handled as below.
- **Every clan on the account stops**: the game mutes an account, not a clan,
  so `chatPausedUntil` holds a pause noted for any clan scanned through the
  same account (`clan_scan_accounts.account`).
- **Everything stops at once** — code replies, welcomes, command replies,
  level-ups and the daily digest ([chat-digest.md](chat-digest.md)) — and nothing is tried again
  before the pause is over: trying while muted only adds to it. No scan is
  triggered for a waiting request meanwhile.
- **How long:** the app asks the chat service for the account's own mute in
  that chat (`myMuteInfo`: `GET /group_channels/<url>/mute/<user>` →
  `is_muted`, `end_at`, `remaining_duration`). If it gives the end, the pause
  runs to exactly then **plus 2 minutes**. If it says not muted (the game may
  mute outside the chat service's channel mutes) or can't be read, a set
  pause: **75 min**, then **3 h**, **12 h**, **24 h** for mutes in a row; a
  message that gets through starts that over. CONFIRMED LIVE Nov 28 2026:
  the chat service gave the 24-hour mute's end (CWB's pause ran to exactly
  end_at + 2 min).
- **The player stays due:** the welcome goes back to `waiting` (reason
  `muted`) and a reply's request to `pending` (its code withdrawn), the try
  **not counted** — before this, three muted tries marked 10 players
  `skipped` for good (v131 put them back to waiting and started CWB's pause
  75 min after the last refusal).
- **Slower afterwards:** for a month after a mute, welcomes go at least two
  hours apart instead of one (`welcomeGapMs`) — the game may be stricter with
  an account it has flagged.
- **Like a person, not a script** (every send, chat-send.ts, Nov 29 2026):
  the message goes after a typing pause for its length (`typingPauseMs`,
  2–12 s) — it used to leave milliseconds after the chat login, a
  300-character welcome 0.3 s after its chat was opened — and the socket
  stays connected 5–14 s after the echo instead of hanging up at once.
  What the frame says was already the client's own: `custom_type: user`,
  empty `data`, the same sender metadata as players'. NOT done yet: one chat
  connection for a whole run (each message still logs in anew, with a fresh
  token) — undocumented whether a token can be reused.
- The Clans → Account invites section says so while it lasts: "The game
  muted the scanner account's chat at … Nothing is sent until …".

## Joining (`/join`)

Codes are 8 characters from an alphabet without 0/O/1/I/L, single use, bound
to the clan and the player; the player must still be on the roster when it is
used. `/api/join/check` says what the code does, `/api/join/redeem` does it,
in one transaction:

| Visitor | Code's player | Result |
|---|---|---|
| signed out | has no account | **new**: choose a username (prefilled from the in-game name) and password. A username is taken in ANY case (`isUsernameTaken`, also enforced by `createUser`): when an account already holds the in-game name — an old hand-made one, most likely theirs — it is not prefilled, and the page names that account and says to sign in and use the code again, which **links** it. Before Nov 19 2026 the check was case-sensitive and clan 2's `balbine` (old) gained a twin `Balbine` this way |
| signed out | has an account | **recover**: choose a new password; every old session ends |
| signed out | linked to the superadmin | **superadmin-recover**: refused — a code never resets a superadmin's password (a shared game account must not open the site's top role); the check names no account |
| signed out | has an account, code made by hand by a clan admin | **manual-recover**: refused — sign in, or get a code from the scanner account; names no account |
| signed in | — | **add-clan**: the code's clan is added to the account |
| signed in, old account, own clan | — | **link**: the old account is linked; its role now follows the rank |
| signed in | linked to another account | refused — the superadmin can unlink |
| signed in | another player of yours is linked here | **add-player**: an alt (v130) |
| superadmin | not linked to another account | **link-player**: the player is linked to the superadmin and **nothing else** happens — no grant, no home, no role change |

Signed out, the way in is the sign-in page's "Have a code? Join here" (the
words the in-game message names). Signed in, it happens inside the app
([add-clan.js](../src/web/public/lib/add-clan.js)): **Add a clan with a code**
in the account menu, **+ Add a clan** at the bottom of the clan switcher (and
under a one-clan label in the phone's More sheet), and Home's line for an
unlinked account all open one dialog. It checks the code and says exactly
what it will do before anything happens ("Adds CWB · ChaosWithoutBorders to
your account as Kael Ironwood (Officer). Your role there: member." / "Links
your account to …"), or why it can't be used. Confirm redeems it with
`stay: true` — signed in, that keeps the session on its current clan (without
it, as on /join, the session lands on the code's clan) — then redraws the
switcher and offers **Switch to … now** or **Stay here**. The superadmin gets
the account-menu entry (it links its own players, "Links X to your account in
CWB. Your superadmin access does not change."); the switcher's **+ Add a clan**
stays hidden for it — it sees every clan already.

Every attempt counts against the caller's address (20 per 15 min) and failed
ones again on their own (10 per 15 min). A wrong, used or expired code all
answer the same.

## Roles follow the rank, every scan

`syncLinkedAccounts` runs at the end of every scan's member sync
([member-sync.ts](../src/game-protocol/member-sync.ts)), **both directions**:

- **Leader or Superior → admin** in that clan; **Officer, Veteran, Soldier →
  user**. A promotion grants admin, a demotion takes it; in a leadership
  transfer the new Leader gains it and the old one keeps it at Superior, loses
  it lower.
- The **home clan** (`users.role`) and each **extra clan**
  (`user_clan_access.role`) follow their own player's rank separately.
- `validateSession` re-reads the role on every request, so a demotion takes
  effect on the account's **next request** — no stale session rights.
- **Gone from the roster** → no access to that clan (the extra grant goes;
  for the home clan the home moves to another linked clan still theirs, or the
  account is paused and its login refused until they are back). Back on the
  roster → the access returns. A roster under 5 players (a partial read)
  changes nothing.
- Every change is audited with `source: 'game'` (`account.role_from_game`
  with from/to role and from/to rank, `account.left_in_game`,
  `account.rejoined_in_game`, `account.home_moved`). The member timeline
  already shows rank changes ("Promoted to Superior") as plain lines.
- **A superadmin may link its own players (code, account menu), and is never
  touched.** The scan keeps its link rows current (rank, name, on the roster)
  but never changes its role, grants, home or blocked state; a code never
  resets its password. Promoting an account to superadmin keeps its links.
  Its main player per clan drives its picture and "Playing as", and the
  Members board marks its players "You", like anyone's.

On the Users page a linked account shows its player under the name ("In game:
Name · Rank"), its role can't be changed by hand there (409: unlink first),
and the superadmin can **Unlink** (the account keeps its access as a plain
grant). A paused account (above: every player of theirs left its home clan,
no other clan took over) is listed **Inactive** — last in the table, the
status and "since <day>" (the newest `account.left_in_game` for it) in place
of the role select, counted under the Accounts tile. Nothing is stored for
it: `inactiveAccounts()` reads the same rule as `isAccountBlocked`, so the
status ends by itself when a player is back, and an admin never has to delete
the account to take its access away. Creating accounts by hand is **superadmin-only**; old password
accounts show "Not linked (old account)" and are never removed automatically.

## Untested live (Nov 2026)

- **Opening a private chat** for a welcome (`openPrivateChat`: Sendbird
  `POST /v3/group_channels`, `is_distinct`, `custom_type: whisper`, the two
  chat accounts) and **the clan chat's member list** with metadata were not
  captured from the game client. They have worked live since Nov 18 2026
  (dozens of welcomes); the code-less welcome (Nov 29 2026) is new.
- **The reply path** uses the same socket send as the digest, into a chat the
  player opened; the first live reply is also the first real test of it.

## Tables (v127)

`account_invite_settings` (per clan: enabled + enabled_at; welcome_mode,
welcome_enabled_at, welcome_backlog_at), `user_game_links` (account ↔ player,
several per clan since v130 — alts; chat_user_id, rank, on_roster),
`user_clan_main` (v130: the player an account plays as in a clan), `chat_invite_requests`,
`chat_invite_welcomes`, `account_invite_codes` (sha256 only, kind
reply/welcome/manual; v132 `issued_by` for codes made by hand),
`chat_send_state` (v131: the last invite DM, a mute's pause and its count). Deleting a clan or a user clears them
([fk-delete-guards.test.ts](../tests/data/fk-delete-guards.test.ts)).

---
name: local-ui-check
description: Run the TB Chest Counter dashboard locally against a sanitized copy of the newest prod backup, signed in as the superadmin, and screenshot pages per language and viewport (desktop 1440 / phone 390) with Playwright — plus an automated check for horizontal overflow, clipped and spilling text relative to English. Use when the user asks to run the app locally, take screenshots, or check that a UI change (new strings, translations, CSS, tables) doesn't break the layout.
---

# Local UI check

Real data, real pages, nothing leaves the machine. Built for the i18n rollout (Oct 2026); it's how the five-language layout pass was done.

**Ask before starting a server** unless the user asked for it in this task (standing rule: no local servers without asking). Everything runs from the **repo root**, in Git Bash.

## 1. Prepare and start

```bash
npm run build                                          # the server runs dist/
node .claude/skills/local-ui-check/prep.cjs            # newest backup in data/exports/dbbackup/, or pass a path
```

`prep.cjs` copies the backup (+ `-wal`/`-shm`) into the run dir — `%TEMP%\tb-local-ui` by default, `TB_UI_RUN` to override — deletes `ct_config` (the ChestTracker loop runs even in dashboard-only mode), blanks the clans' Discord tokens, adds a 30-day superadmin session, and prints the exact start command.

`padding-check`, `layout-check` and `snap` start that server themselves when nothing answers on the port (log: `<run dir>/server.log`) and stop it when done, so after `prep.cjs` they are one command each. Static files are served from `src/web/public`, so CSS/JS edits need no rebuild; server-side changes do. Start it by hand only to keep one up across many runs — with `run_in_background: true`:

```bash
APP_CONFIG_PATH=".../tb-local-ui/app.env" DB_PATH=".../tb-local-ui/run.db" WEB_PORT=3999 DISCORD_ENABLED=false node dist/index.js --dashboard-only
```

Ready when the log says `Web dashboard available at http://localhost:3999`. Dashboard-only = no browser, no scanner, no Discord bot. Migrations run on the **copy**. `prep.cjs` overwrites the copy, so stop the server before re-preparing.

## 2. Check

```bash
node .claude/skills/local-ui-check/layout-check.cjs                       # all pages × en,es,fr,ru,de × desk,phone
node .claude/skills/local-ui-check/layout-check.cjs en,de,ru users,members  # a subset
node .claude/skills/local-ui-check/snap.cjs users ru phone --el .audit-table
node .claude/skills/local-ui-check/snap.cjs dashboard de desk --click '#userMenuBtn'
node .claude/skills/local-ui-check/snap.cjs dashboard ru phone --click '#shellMoreBtn'   # the More sheet
node .claude/skills/local-ui-check/snap.cjs dashboard de desk --click '#shellClanBtn'   # the clan switcher
node .claude/skills/local-ui-check/snap.cjs login ru phone --signed-out
```

Page keys: `dashboard analytics leaderboard members member might events tools triumphal resources resadmin sessions external admin users clans system share login` (`member` and `share` come from the DB), plus one per sub-tab — `ancients olympus …` (Events), `citadel monsters stacks costs rewards` (Tools; Citadel's count search — the progress bar held still by a stand-in worker, then the real search with the worker's and the learned starts' URLs checked for `/v/<build>/`: `citadel-progress.cjs [langs] [citadelId]`; "Suggest troops for my levels" with the account's levels set: `citadel-suggest.cjs [langs] [citadelId] [g,s,m,e]`; "Your levels" for a linked account — the game's levels, changed, the other player: `levels-card.cjs [langs] [citadel|stacks]` (link the superadmin in its active clan and give a player research rows first: the backups before Nov 17 2026 have none); for Monsters with an army: `monster-shots.cjs [langs] [target] [level]` loads a draft, `MODE=manual` sends each troop's cap; `monster-levels.cjs [langs] [target] [level] [g,s,m,e]` presses "Suggest troops for my levels" on an empty army and saves the result as a named army (the saved-army select then shows it; `MARCH=lead,dom,auth` types what the march holds — the backups have no captains to fill it from); `monster-suggest.cjs <type> "<target>" <level>` presses "Suggest an army from my battles" after `node research/monster-sim/seed-local-reports.cjs <userId> <clanId> <players>` copied that account's battles of the week from prod, read-only), `adminreview adminmembers adminchests adminpoints` (Admin; bare `admin` lands on Review while it has anything, else Members), `clansweek clansgame clansintegrations clansshare` (Clans; bare `clans` is its Clan tab). The full list is `PAGES` in [common.cjs](common.cjs). Then **Read the PNGs** — the numbers find candidates, only the image tells you whether it's broken.

`layout-check` prints, per page/viewport/language: JS errors, a wrong `<html lang>`, horizontal page overflow, elements spilling past the viewport (sideways-scrolling strips excepted), text clipped in a box, text overflowing its own box, and text cut by a clipping parent — the last three only where English doesn't do the same. Shots and `results.json` go to `<run dir>/check/`; snaps to `<run dir>/snaps/`.

**The scanner chrome is faked.** Dashboard-only mode has no scanner, so its `/api/status` has no next scan and state `unknown` — and the sidebar's next-scan countdown, which prod shows on every page, never rendered. That's how the first translation pass shipped «Следующее сканирование через 1 ч 0…» cut off by the sidebar. Every context now answers `/api/status` like a running prod scanner (idle, next scan in ~1h 00m 59s). Pass `realStatus: true` to `newContext` for the raw response. `TB_UI_SCANNING=1` (env, any script) answers mid-scan instead — the sidebar scan card, clan 2 of 3 of a cycle — and `TB_UI_SCANNING_CLAN="…"` tries another clan name.

**Padding** — run this for any change that adds or moves content inside a card. After `prep.cjs` it is one command: it starts the local server itself when none is up (and stops it after), so it needs no step 1 server:

```bash
node .claude/skills/local-ui-check/padding-check.cjs                  # every page × desk,phone (English)
node .claude/skills/local-ui-check/padding-check.cjs resadmin,admin desk
```

It reports two things, with every `<details>` opened and every view behind a click visited (an event's Scores / Participants / Vaults / Hits, each member-profile sheet):
- **flush** — text (by its glyph box), controls, images and bordered boxes closer than 8px (sides) or 6px (top/bottom) to the inner edge of the card, card body or panel they are in, **or past it**; a panel is also checked against itself, so a sentence typed straight into an unpadded `.card-body` counts;
- **spill** — text wider than its own box (a total too wide for a phone's two-up card), unless an ellipsis, a line clamp or a scroller is meant to hold it.

Each finding prints with a cropped shot, the element outlined — Read them. The usual cause is content placed straight into an unpadded `.card-body` — unpadded on purpose so tables run full-bleed — instead of `.card-body-padded` or a block carrying its own inset (two shipped back to back in Nov 2026, the first sweep found five more; the Vaults group titles in Dec 2026).

Not reported, each by a rule pinned in the fixture: full-bleed bands flush with both sides (table header rows, dividers, a highlighted board row); a borderless button, judged by what it holds (a ✕ centred in a full-height close strip, a sort header's label); a picture filling its frame; text hidden by an ellipsis or line clamp; pre-wrap's hanging spaces; text overflowing into empty room, ≥ 8px from any drawn edge (a clock's hour labels); content scrolled out of a log or a sideways table (a scrolling panel is measured against what it scrolls); a table's text and header labels down to 4px from the card (tables run tighter — never flush); the 3–4px-inset segmented controls (`.ui-seg`, `.ui-subtabs`, `.resources-tabs`, `.invite-segmented`) and the Might picker.

A finding in a panel that scrolls sideways says so (`↳ … scrolls sideways: 534px of content in 353px`) — often that is the bug: a table too wide for a phone scrolling a whole settings card (Clans → In-game, Dec 2026). Give a log its own `.table-wrap` / `table-responsive`, never let it widen the card.

**It can't quietly hide a bug.** Every run first measures [padding-fixture.html](padding-fixture.html) — real bugs it must report, false positives it must not — and stops if a rule misbehaves (`--self-test` runs only that). When you change or add a rule: put both sides of it in the fixture, add it to [padding-mutants.cjs](padding-mutants.cjs) and run that — it switches each rule off in turn and fails if the fixture still passes without it.

**Old data proves nothing.** The run prints which backup it is on and warns when it is over a week old: a page built since has no data to lay out (the Vaults card passed on an Oct 25 copy that had no vaults, and the Resources totals were too small to spill).

Reading the layout-check results:
- **Intentional ellipsis is reported too**: compact-row sub-lines (`.mrow-sub`), clan-chip roles — judge from the shot.
- **Sort-header buttons** overflowing by a few px (`Gardisten`, `Могущество`) eat cell padding and look fine; anything visibly cut (the Ancient planner's narrow first column) gets a shorter translation.
- **Collapsed content** (closed `<details>`, a compact row's expand panel) is skipped by the check but opened by `snap.cjs` — snap it to see the expanded layout.
- **Locked column widths** (`table-layout: fixed` + colgroup) are a design rule: fix an overflowing translation by shortening it in `lib/i18n/<lang>.js` or by widening that column, not by unlocking the table.

## 3. Stop

A server a check script started stops with it. One you started by hand: stop the background task (TaskStop) and confirm `curl -s -o /dev/null -w "%{http_code}" http://localhost:3999/login` fails. The run dir is disposable.

## Gotchas (all hit once)

- **A worktree under `.claude/worktrees/` serves no Chart.js.** Express's `send` refuses any file path with a dot-segment, and the server resolves `node_modules/` from its cwd, so run it from a folder whose path has none — a plain folder holding junctions to the worktree's `dist` and `src` and to `node_modules`. The same check fails `frontend-assets.test.ts` ("serves Chart.js") when the suite runs inside such a worktree; it passes in the main checkout.

- **No Playwright browser bundle** on this machine — the scripts drive the system **Edge** (`channel: 'msedge'`). `TB_UI_BROWSER=chrome` or `bundled` to change.
- **Git Bash mangles arguments starting with `/`** (`/#users` → `C:/Program Files/Git/#users`). That's why the scripts take page *keys*, not URLs, and pick their own output paths.
- **The account's language beats localStorage** (`adoptAccountLanguage` reloads to it), so `newContext` PUTs `/api/auth/language` before each language — switching languages via localStorage alone reload-loops.
- **The account's theme beats localStorage too**: `newContext({ theme })` only seeds the browser, and the app adopts the account's saved theme, so OLED and light shots came out in whatever theme the run copy's account last had. PUT `/api/auth/theme` with `{ theme }` on the context before each theme.
- The prod backups live in `data/exports/dbbackup/`; never use `data/tb-chests.db` and never write into `data/`.

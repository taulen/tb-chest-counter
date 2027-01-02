import { getDb } from '../database.js';
import { childLogger } from '../../utils/logger.js';
import { resolveEntries as resolveLogEntries } from '../../utils/log-buffer.js';
import { isWeekStart, type WeekStart } from '../../utils/game-day.js';
import { parseAncientSettings, type AncientPlannerSettings } from '../../config/ancient-planner-defaults.js';
import { readGoalHistory, writeGoalStep, type GoalHistoryRow } from '../goal-history.js';

const log = childLogger('clan-repo');

/**
 * One row per clan tracked by this instance. Discord and ChestTracker
 * settings live here (per-clan) instead of global env vars — multi-tenant
 * means each clan has its own Discord channel/bot and its own
 * ChestTracker share code.
 */
export interface Clan {
  id: number;
  /**
   * The clan's label everywhere it is shown: "CWB - ChaosWithoutBorders" when
   * it has a short code, else just its name (clanLabel). Edit forms use
   * `baseName` + `shortCode`; tight spots (the scan card with several clans)
   * use `shortCode`.
   */
  name: string;
  /** The name alone, without the short code (clans.name, v124). */
  baseName: string;
  /** "CWB" — the clan's short code; '' when none is set (v124). */
  shortCode: string;
  slug: string;
  gameUrl: string;
  scanIntervalMinutes: number | null;
  isActive: boolean;
  createdAt: string;
  createdBy: number | null;
  /** Origin this clan's members use (e.g. "https://sinful.day"), no trailing
   *  slash. Empty = the global WEB_EXTERNAL_URL. Resolve with
   *  `clanPublicUrl`, never read raw. */
  publicUrl: string;

  // Discord per-clan
  discordEnabled: boolean;
  discordToken: string;
  discordChannelId: string;
  discordGuildId: string;
  discordScanReportsEnabled: boolean;
  discordOnlyNewChests: boolean;
  discordDailyDigestEnabled: boolean;
  discordCommandsEnabled: boolean;
  /**
   * Post a weekly digest after the rollover that ends the clan's week (see
   * weekStart). DMs go to the same recipients as the daily digest.
   */
  discordWeeklyDigestEnabled: boolean;
  /**
   * Re-post the clan's in-game announcements (read from the scanner account's
   * journal) to Discord as they arrive (v154, discord/announcement-posts.ts).
   */
  discordAnnouncementsEnabled: boolean;
  /** Where they go; '' = the clan's Discord channel (`discordChannelId`). */
  discordAnnouncementsChannelId: string;
  /**
   * Unix seconds the switch (with Discord itself on) last went on; only
   * announcements made since then are posted. Null while it never was.
   */
  discordAnnouncementsSince: number | null;
  /** The last re-post attempt (ISO, '' before the first) and its error ('' = it went out). */
  lastAnnouncementPostAt: string;
  lastAnnouncementPostError: string;
  /** Post each new epic of the clan's kingdom to Discord (v159, discord/epic-posts.ts). */
  discordEpicsEnabled: boolean;
  /** Where they go; '' = the clan's Discord channel. */
  discordEpicsChannelId: string;
  /** Unix seconds the switch (with Discord itself on) last went on; only epics since then are posted. */
  discordEpicsSince: number | null;
  /** The last epic post attempt (ISO, '' before the first) and its error ('' = it went out). */
  lastEpicPostAt: string;
  lastEpicPostError: string;
  /** The kingdom the clan's game account is in (every scan sets it; v159), null before the first. */
  gameRealm: number | null;
  /** Post each epic once it has `discordEpicAlertDrop` stacks fewer than it started with (v161). */
  discordEpicAlertsEnabled: boolean;
  /** Stacks fewer than the epic started with (1 = the first stack lost). */
  discordEpicAlertDrop: number;
  /** Where stack alerts go (v163); '' = the clan's Discord channel. */
  discordEpicAlertsChannelId: string;
  /** Post an epic early, once the next stack to go is down to this % of its units (v163); 0 = only at the target. */
  discordEpicAlertEarlyPct: number;

  // ChestTracker per-clan
  ctShareCode: string;
  ctPollIntervalHours: number | null;
  ctBackfillWeeks: number | null;

  // Status of the most recent scheduled daily-digest run. lastDigestAt
  // is empty until the first run completes. The two error fields are
  // empty on success and contain a short message on failure so the
  // clan card can surface "Last digest: failed — <reason>".
  lastDigestAt: string;
  lastDigestChannelError: string;
  // The completed game day (YYYY-MM-DD) the last digest reported. Empty
  // until the first digest sent by a build that tracks it. Used by the
  // boot-time catch-up to tell whether the most recent elapsed rollover
  // was already digested.
  lastDigestGameDay: string;
  // Same record for the weekly digest. lastWeeklyDigestWeek is the reported
  // week's first game day (YYYY-MM-DD); lastWeeklyDigestError is '' when the
  // channel post went out.
  lastWeeklyDigestAt: string;
  lastWeeklyDigestWeek: string;
  lastWeeklyDigestError: string;

  // Flagged true when a scan's game capture or the 30-minute session
  // check finds the saved TB session logged out (cookies expired or
  // evicted); see scheduler/session-health.ts. Cleared when either sees it
  // signed in again, or the operator saves a fresh session via the login
  // bridge.
  // reauthFailedAt is the ISO timestamp of the most recent failure;
  // empty when needsReauth is false.
  needsReauth: boolean;
  reauthFailedAt: string;

  // The clans table still carries resources_enabled, inactivity_sweep_enabled
  // and inactivity_days (Nov 2026: retired settings, columns kept and unread).
  // Resources are read every scan for every clan, and departures follow the
  // game's roster each scan (game-protocol/member-sync.ts).

  /**
   * Leaderboard points goal. `leaderboardGoalEnabled` turns the per-row
   * green/amber/red colouring on; `leaderboardWeeklyGoalPoints` is the WEEKLY
   * target every other timeframe is derived from (see scaleGoalForPeriod in
   * lib/leaderboard-render.js) — a single number so the daily / weekly / monthly
   * views can never state goals that contradict each other.
   *
   * Null (or 0) means "enabled but never configured", which reads as no goal at
   * all: resolveLeaderboardGoal() treats the pair as off unless BOTH the flag is
   * set and the number is positive.
   */
  /**
   * ISO timestamp when the clan was soft-deleted, or '' while it is live.
   *
   * Every lookup in this file filters on `deleted_at = ''`, so a deleted clan
   * is invisible to the other ~50 call sites without any of them knowing this
   * column exists. Read it through `listDeletedClans` /
   * `getClanByIdIncludingDeleted`, which are the only two ways back in.
   */
  deletedAt: string;

  leaderboardGoalEnabled: boolean;
  leaderboardWeeklyGoalPoints: number | null;
  // leaderboard_goal_amber_pct (v94) is retired, kept on disk and unread: amber
  // is "on pace" against the clock since Nov 20 2026, with no setting.

  /**
   * How this clan cuts its week: 'sunday' (Sunday → Sunday at the rollover),
   * 'ancients' (Tinman to Tinman, 6 days), for a Seasonal Kingdom clan only
   * 'ancients-sk' (Tinman to Tinman on the SK cadence, 5 days), or its own
   * 'custom:<first day>:<days>'. See WeekStart in utils/game-day.ts and
   * docs/clan-week.md. Every "Weekly" window the clan sees follows it —
   * leaderboard, dashboard, member profile, Discord bot — except the
   * ChestTracker import, whose weeks are upstream's and always Sunday-based.
   */
  weekStart: WeekStart;

  /**
   * The clan plays a Seasonal Kingdom (v100): its events run on the SK
   * calendar, not the normal kingdom's — see docs/seasonal-kingdoms.md. Its
   * Tinman weeks are 'ancients-sk', never the normal 6-day 'ancients'.
   */
  seasonalKingdom: boolean;
}

/**
 * URL-safe slug. Lowercase, runs of non-alphanumerics collapse to `-`,
 * trimmed. Per project convention we never %20 in user-facing URLs —
 * slug is what the URL resolves on.
 */
export function slugifyClanName(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** A clan's label: "CWB - ChaosWithoutBorders" with a short code, else the name alone. */
export function clanLabel(name: string, shortCode: string | null | undefined): string {
  const code = (shortCode ?? '').trim();
  return code ? `${code} - ${name}` : name;
}

/** A short code: 1–8 letters or digits, as typed; '' clears it. Null when invalid. */
export function normalizeShortCode(raw: unknown): string | null {
  const code = typeof raw === 'string' ? raw.trim() : '';
  if (!code) return '';
  return /^[\p{L}\p{N}]{1,8}$/u.test(code) ? code : null;
}

function rowToClan(row: Record<string, unknown>): Clan {
  const baseName = row.name as string;
  const shortCode = (row.short_code as string | null | undefined) ?? '';
  return {
    id: row.id as number,
    name: clanLabel(baseName, shortCode),
    baseName,
    shortCode,
    slug: row.slug as string,
    gameUrl: row.game_url as string,
    scanIntervalMinutes: row.scan_interval_minutes == null
      ? null
      : Math.max(MIN_CLAN_SCAN_INTERVAL_MINUTES, row.scan_interval_minutes as number),
    isActive: !!(row.is_active as number),
    createdAt: row.created_at as string,
    createdBy: (row.created_by as number | null) ?? null,
    publicUrl: (row.public_url as string) || '',
    discordEnabled: !!(row.discord_enabled as number),
    discordToken: (row.discord_token as string) || '',
    discordChannelId: (row.discord_channel_id as string) || '',
    discordGuildId: (row.discord_guild_id as string) || '',
    discordScanReportsEnabled: !!(row.discord_scan_reports_enabled as number),
    discordOnlyNewChests: !!(row.discord_only_new_chests as number),
    discordDailyDigestEnabled: !!(row.discord_daily_digest_enabled as number),
    discordCommandsEnabled: !!(row.discord_commands_enabled as number),
    discordWeeklyDigestEnabled: !!(row.discord_weekly_digest_enabled as number),
    discordAnnouncementsEnabled: !!(row.discord_announcements_enabled as number | undefined),
    discordAnnouncementsChannelId: (row.discord_announcements_channel_id as string | undefined) || '',
    discordAnnouncementsSince: (row.discord_announcements_since as number | null | undefined) ?? null,
    lastAnnouncementPostAt: (row.last_announcement_post_at as string | undefined) || '',
    lastAnnouncementPostError: (row.last_announcement_post_error as string | undefined) || '',
    discordEpicsEnabled: !!(row.discord_epics_enabled as number | undefined),
    discordEpicsChannelId: (row.discord_epics_channel_id as string | undefined) || '',
    discordEpicsSince: (row.discord_epics_since as number | null | undefined) ?? null,
    lastEpicPostAt: (row.last_epic_post_at as string | undefined) || '',
    lastEpicPostError: (row.last_epic_post_error as string | undefined) || '',
    gameRealm: (row.game_realm as number | null | undefined) ?? null,
    discordEpicAlertsEnabled: !!(row.discord_epic_alerts_enabled as number | undefined),
    discordEpicAlertDrop: (row.discord_epic_alert_drop as number | undefined) || 1,
    discordEpicAlertsChannelId: (row.discord_epic_alerts_channel_id as string | undefined) || '',
    discordEpicAlertEarlyPct: (row.discord_epic_alert_early_pct as number | undefined) ?? 10,
    ctShareCode: (row.ct_share_code as string) || '',
    ctPollIntervalHours: (row.ct_poll_interval_hours as number | null) ?? null,
    ctBackfillWeeks: (row.ct_backfill_weeks as number | null) ?? null,
    lastDigestAt: (row.last_digest_at as string) || '',
    lastDigestChannelError: (row.last_digest_channel_error as string) || '',
    lastDigestGameDay: (row.last_digest_game_day as string) || '',
    lastWeeklyDigestAt: (row.last_weekly_digest_at as string) || '',
    lastWeeklyDigestWeek: (row.last_weekly_digest_week as string) || '',
    lastWeeklyDigestError: (row.last_weekly_digest_error as string) || '',
    needsReauth: !!(row.needs_reauth as number),
    reauthFailedAt: (row.reauth_failed_at as string) || '',
    leaderboardGoalEnabled: !!(row.leaderboard_goal_enabled as number),
    leaderboardWeeklyGoalPoints: (row.leaderboard_weekly_goal_points as number | null) ?? null,

    weekStart: isWeekStart(row.week_start) ? row.week_start : 'sunday',
    seasonalKingdom: !!(row.seasonal_kingdom as number | undefined),
    deletedAt: (row.deleted_at as string) || '',
  };
}

/**
 * Appended to every clan lookup below.
 *
 * A soft-deleted clan has to disappear from the whole application — the clan
 * picker, the scan loop, the Discord digest, the ChestTracker poller, its own
 * public share link — while its rows stay in place. Doing that at each of the
 * ~50 call sites would be a list nobody could keep complete; doing it in the
 * five functions they all go through is one line each.
 */
const LIVE = "deleted_at = ''";

/** Live clans only. A soft-deleted one is listed by `listDeletedClans`. */
export function listClans(options: { activeOnly?: boolean } = {}): Clan[] {
  const db = getDb();
  const query = options.activeOnly
    ? `SELECT * FROM clans WHERE is_active = 1 AND ${LIVE} ORDER BY id`
    : `SELECT * FROM clans WHERE ${LIVE} ORDER BY id`;
  const rows = db.prepare(query).all() as Record<string, unknown>[];
  return rows.map(rowToClan);
}

/**
 * Soft-deleted clans, newest deletion first — the System page's restore list.
 * Deliberately a separate function rather than a flag on `listClans`: a caller
 * that forgets a flag gets the safe answer, and a caller that wants the
 * deleted ones has to say so.
 */
export function listDeletedClans(): Clan[] {
  const db = getDb();
  const rows = db.prepare(
    "SELECT * FROM clans WHERE deleted_at != '' ORDER BY deleted_at DESC",
  ).all() as Record<string, unknown>[];
  return rows.map(rowToClan);
}

export function getClanById(id: number): Clan | null {
  const db = getDb();
  const row = db.prepare(`SELECT * FROM clans WHERE id = ? AND ${LIVE}`).get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToClan(row) : null;
}

/**
 * The one lookup that can see a soft-deleted clan. Only the restore path and
 * the deleted-clans listing should use it — everything else wants `getClanById`,
 * which refuses a deleted clan and is why nothing else had to change.
 */
export function getClanByIdIncludingDeleted(id: number): Clan | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM clans WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToClan(row) : null;
}

export function getClanBySlug(slug: string): Clan | null {
  const db = getDb();
  const row = db.prepare(`SELECT * FROM clans WHERE slug = ? AND ${LIVE}`).get(slug) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToClan(row) : null;
}

/** Live clans only — this is what the "cannot delete the last clan" guard reads. */
export function clanCount(): number {
  const db = getDb();
  const row = db.prepare(`SELECT COUNT(*) as c FROM clans WHERE ${LIVE}`).get() as { c: number };
  return row.c;
}

export interface CreateClanInput {
  name: string;
  /** The short code ("CWB"); optional. */
  shortCode?: string;
  createdBy?: number | null;
  scanIntervalMinutes?: number | null;
}

export function createClan(input: CreateClanInput): Clan {
  const db = getDb();
  const now = new Date().toISOString();
  const shortCode = (input.shortCode ?? '').trim();
  // The slug follows the label, so "CWB" + "ChaosWithoutBorders" keeps the
  // URL a clan created as "CWB - ChaosWithoutBorders" always had.
  const slug = slugifyClanName(clanLabel(input.name.trim(), shortCode));
  if (!slug) {
    throw new Error('Clan name produces an empty slug');
  }

  // game_url is a vestigial NOT NULL column from migration v16; it's
  // populated with the global TB constant for backward-compat but
  // isn't surfaced anywhere in the UI or repos.
  const result = db.prepare(`
    INSERT INTO clans (
      name, short_code, slug, game_url, scan_interval_minutes, is_active, created_at, created_by
    ) VALUES (?, ?, ?, ?, ?, 1, ?, ?)
  `).run(
    input.name.trim(),
    shortCode,
    slug,
    'https://totalbattle.com',
    input.scanIntervalMinutes ?? null,
    now,
    input.createdBy ?? null,
  );
  log.info(`Created clan #${result.lastInsertRowid} "${input.name}" (slug=${slug})`);
  const created = getClanById(result.lastInsertRowid as number);
  if (!created) throw new Error('Failed to read back created clan');
  return created;
}

/**
 * Set a clan's name and short code. The slug follows the label ("CWB -
 * ChaosWithoutBorders" → cwb-chaoswithoutborders), so splitting a name into
 * code + name keeps the clan's URL.
 */
export function renameClan(id: number, newName: string, shortCode?: string): void {
  const db = getDb();
  const current = db.prepare('SELECT short_code FROM clans WHERE id = ?').get(id) as { short_code: string } | undefined;
  const code = (shortCode ?? current?.short_code ?? '').trim();
  const slug = slugifyClanName(clanLabel(newName.trim(), code));
  if (!slug) throw new Error('Clan name produces an empty slug');
  db.prepare('UPDATE clans SET name = ?, short_code = ?, slug = ? WHERE id = ?').run(newName.trim(), code, slug, id);
}

export function setClanActive(id: number, active: boolean): void {
  const db = getDb();
  db.prepare('UPDATE clans SET is_active = ? WHERE id = ?').run(active ? 1 : 0, id);
}

/**
 * The shortest scan interval a clan may have of its own. Each scan signs in to
 * the game on the clan's scanner account, and a redeploy waits for a 5-minute
 * gap before the next scan (scripts/deploy-when-idle.mjs): a clan scanned every
 * 5 minutes never leaves one. Older rows below it read as the floor.
 */
export const MIN_CLAN_SCAN_INTERVAL_MINUTES = 10;

export function setClanScanIntervalMinutes(id: number, minutes: number | null): void {
  const db = getDb();
  db.prepare('UPDATE clans SET scan_interval_minutes = ? WHERE id = ?').run(minutes, id);
}

/** `url` must already be normalised (normalizePublicUrl); '' clears it. */
export function setClanPublicUrl(id: number, url: string): void {
  getDb().prepare('UPDATE clans SET public_url = ? WHERE id = ?').run(url, id);
}

/** The base URL links for this clan should use: its own domain, else the
 *  global WEB_EXTERNAL_URL. '' when neither is set (= emit no links). */
export function clanPublicUrl(clan: Pick<Clan, 'publicUrl'> | null | undefined, globalUrl: string): string {
  return (clan?.publicUrl || globalUrl || '').replace(/\/+$/, '');
}

/**
 * Set this clan's leaderboard goal. `weeklyPoints` is null when the admin
 * cleared the field — the flag is stored independently so re-enabling doesn't
 * require retyping the target, and resolveLeaderboardGoal() is what decides
 * that the combination means "no goal".
 */
export function setClanLeaderboardGoal(
  id: number,
  settings: { enabled: boolean; weeklyPoints: number | null },
  /**
   * First game day of the week in progress: the new number applies to this
   * whole week and every one after it, while finished weeks keep the goal they
   * were played under (clan_goal_history, utils/weekly-goal.ts).
   */
  effectiveFrom: string,
): void {
  const db = getDb();
  db.transaction(() => {
    db.prepare(
      'UPDATE clans SET leaderboard_goal_enabled = ?, leaderboard_weekly_goal_points = ?, leaderboard_goal_amber_pct = NULL WHERE id = ?',
    ).run(settings.enabled ? 1 : 0, settings.weeklyPoints, id);
    writeGoalStep(db, id, effectiveFrom, settings.weeklyPoints, new Date().toISOString());
  })();
}

/** The clan's weekly goal over time, oldest step first. */
export function listGoalHistory(id: number): GoalHistoryRow[] {
  return readGoalHistory(getDb(), id);
}

/** Set how this clan cuts its week (Sunday, Tinman to Tinman, or its own). */
export function setClanWeekStart(id: number, weekStart: WeekStart): void {
  getDb().prepare('UPDATE clans SET week_start = ? WHERE id = ?').run(weekStart, id);
}

/**
 * A clan's week shape by id, 'sunday' for an unknown clan. For callers that
 * hold only a clan id and need a week window (gameWindow's last argument).
 */
export function getClanWeekStart(id: number): WeekStart {
  return getClanById(id)?.weekStart ?? 'sunday';
}

/**
 * Mark a clan as playing a Seasonal Kingdom, or not. A clan on Tinman weeks
 * keeps them across the switch, on the cadence of the kingdom it now plays:
 * the normal 6-day 'ancients' becomes the SK 'ancients-sk' and back, since SK
 * runs Ancients on its own rotation (every 5 days in SK 2026). Returns the week
 * shape the clan ends up with, so the caller can tell the page.
 */
export function setClanSeasonalKingdom(id: number, enabled: boolean): WeekStart {
  const db = getDb();
  return db.transaction(() => {
    db.prepare('UPDATE clans SET seasonal_kingdom = ? WHERE id = ?').run(enabled ? 1 : 0, id);
    const [from, to] = enabled ? ['ancients', 'ancients-sk'] : ['ancients-sk', 'ancients'];
    db.prepare('UPDATE clans SET week_start = ? WHERE id = ? AND week_start = ?').run(to, id, from);
    return getClanWeekStart(id);
  })();
}

/**
 * Whether a clan may hold `weekStart`: each kingdom has its own Tinman week
 * ('ancients' normal, 'ancients-sk' Seasonal Kingdom) and can't hold the
 * other's, whose cadence it doesn't play on.
 */
export function weekStartAllowed(clan: Pick<Clan, 'seasonalKingdom'>, weekStart: WeekStart): boolean {
  if (weekStart === 'ancients') return !clan.seasonalKingdom;
  if (weekStart === 'ancients-sk') return clan.seasonalKingdom;
  return true;
}

/** Which event calendar a clan follows: the Seasonal Kingdom one, or the normal one. */
export type CalendarRealm = 'default' | 'season';

export function clanCalendarRealm(id: number): CalendarRealm {
  return getClanById(id)?.seasonalKingdom ? 'season' : 'default';
}

/** An admin's saved Ancient planner starting values (v79). */
export interface SavedAncientDefaults {
  settings: AncientPlannerSettings;
  savedAt: string;
  savedBy: string;
}

/**
 * The clan's saved Ancient planner defaults, or null when none were saved — or
 * when what is stored no longer passes validation (a bound tightened since),
 * in which case the built-ins apply rather than a half-valid plan.
 */
export function getClanAncientDefaults(id: number): SavedAncientDefaults | null {
  const row = getDb().prepare('SELECT ancient_planner_defaults AS raw FROM clans WHERE id = ?')
    .get(id) as { raw: string | null } | undefined;
  if (!row?.raw) return null;
  try {
    const stored = JSON.parse(row.raw) as { settings?: unknown; savedAt?: unknown; savedBy?: unknown };
    const parsed = parseAncientSettings(stored.settings);
    if (!parsed.ok) return null;
    return {
      settings: parsed.settings,
      savedAt: typeof stored.savedAt === 'string' ? stored.savedAt : '',
      savedBy: typeof stored.savedBy === 'string' ? stored.savedBy : '',
    };
  } catch {
    return null;
  }
}

export function setClanAncientDefaults(id: number, value: SavedAncientDefaults): void {
  getDb().prepare('UPDATE clans SET ancient_planner_defaults = ? WHERE id = ?').run(JSON.stringify(value), id);
}

export interface DiscordSettings {
  enabled: boolean;
  token: string;
  channelId: string;
  guildId: string;
  scanReportsEnabled: boolean;
  onlyNewChests: boolean;
  dailyDigestEnabled: boolean;
  commandsEnabled: boolean;
  weeklyDigestEnabled: boolean;
  announcementsEnabled: boolean;
  /** '' = the clan's Discord channel. */
  announcementsChannelId: string;
  /** Post new epics (discord/epic-posts.ts); absent = left as saved. */
  epicsEnabled?: boolean;
  /** '' = the clan's Discord channel; absent = left as saved. */
  epicsChannelId?: string;
  /** Stack alerts (discord/epic-posts.ts postStackAlerts); absent = left as saved. */
  epicAlertsEnabled?: boolean;
  /** 1–15 stacks fewer than the epic started with; absent = left as saved. */
  epicAlertDrop?: number;
  /** '' = the clan's Discord channel; absent = left as saved. */
  epicAlertsChannelId?: string;
  /** 0–90: post early once the next stack is down to this % of its units; absent = left as saved. */
  epicAlertEarlyPct?: number;
}

/**
 * Save the clan's Discord settings. When announcement re-posting goes on —
 * the switch itself, or Discord as a whole with the switch already on — its
 * start moves to `nowMs`: announcements made before it are never posted, so
 * switching on doesn't flood the channel with the clan's history.
 */
export function setClanDiscordSettings(id: number, s: DiscordSettings, nowMs = Date.now()): void {
  const db = getDb();
  const announcing = s.enabled && s.announcementsEnabled ? 1 : 0;
  // SET expressions read the row as it was, so the CASE sees the old switches.
  // The epic switch starts the same way — only epics after it are posted —
  // and runs first, while discord_enabled still holds the old value.
  if (s.epicsEnabled !== undefined || s.epicsChannelId !== undefined) {
    const posting = s.enabled && s.epicsEnabled ? 1 : 0;
    db.prepare(`
      UPDATE clans SET
        discord_epics_since = CASE
          WHEN ? = 1 AND (discord_enabled = 0 OR discord_epics_enabled = 0 OR discord_epics_since IS NULL) THEN ?
          ELSE discord_epics_since END,
        discord_epics_enabled = COALESCE(?, discord_epics_enabled),
        discord_epics_channel_id = COALESCE(?, discord_epics_channel_id)
      WHERE id = ?
    `).run(
      posting, Math.floor(nowMs / 1000),
      s.epicsEnabled === undefined ? null : s.epicsEnabled ? 1 : 0,
      s.epicsChannelId ?? null,
      id,
    );
  }
  if (s.epicAlertsEnabled !== undefined || s.epicAlertDrop !== undefined || s.epicAlertsChannelId !== undefined
    || s.epicAlertEarlyPct !== undefined) {
    db.prepare(`
      UPDATE clans SET
        discord_epic_alerts_enabled = COALESCE(?, discord_epic_alerts_enabled),
        discord_epic_alert_drop = COALESCE(?, discord_epic_alert_drop),
        discord_epic_alerts_channel_id = COALESCE(?, discord_epic_alerts_channel_id),
        discord_epic_alert_early_pct = COALESCE(?, discord_epic_alert_early_pct)
      WHERE id = ?
    `).run(
      s.epicAlertsEnabled === undefined ? null : s.epicAlertsEnabled ? 1 : 0,
      s.epicAlertDrop === undefined ? null : Math.min(15, Math.max(1, Math.round(s.epicAlertDrop))),
      s.epicAlertsChannelId ?? null,
      s.epicAlertEarlyPct === undefined ? null : Math.min(90, Math.max(0, Math.round(s.epicAlertEarlyPct))),
      id,
    );
  }
  db.prepare(`
    UPDATE clans SET
      discord_announcements_since = CASE
        WHEN ? = 1 AND (discord_enabled = 0 OR discord_announcements_enabled = 0 OR discord_announcements_since IS NULL) THEN ?
        ELSE discord_announcements_since END,
      discord_enabled = ?,
      discord_token = ?,
      discord_channel_id = ?,
      discord_guild_id = ?,
      discord_scan_reports_enabled = ?,
      discord_only_new_chests = ?,
      discord_daily_digest_enabled = ?,
      discord_commands_enabled = ?,
      discord_weekly_digest_enabled = ?,
      discord_announcements_enabled = ?,
      discord_announcements_channel_id = ?
    WHERE id = ?
  `).run(
    announcing,
    Math.floor(nowMs / 1000),
    s.enabled ? 1 : 0,
    s.token,
    s.channelId,
    s.guildId,
    s.scanReportsEnabled ? 1 : 0,
    s.onlyNewChests ? 1 : 0,
    s.dailyDigestEnabled ? 1 : 0,
    s.commandsEnabled ? 1 : 0,
    s.weeklyDigestEnabled ? 1 : 0,
    s.announcementsEnabled ? 1 : 0,
    s.announcementsChannelId,
    id,
  );
}

/** The last announcement re-post attempt, for the clan card: error '' = it went out. */
export function setClanAnnouncementPostStatus(id: number, status: { at: string; error: string }): void {
  getDb().prepare('UPDATE clans SET last_announcement_post_at = ?, last_announcement_post_error = ? WHERE id = ?')
    .run(status.at, status.error, id);
}

export interface ChestTrackerSettings {
  shareCode: string;
  pollIntervalHours: number | null;
  backfillWeeks: number | null;
}

/**
 * Persist the outcome of a scheduled daily-digest run. An empty error means
 * the channel post went out; non-empty = a short, human-readable reason
 * surfaced on the clan card.
 */
export function setClanLastDigestStatus(
  id: number,
  status: { at: string; gameDay: string; channelError: string },
): void {
  const db = getDb();
  db.prepare(`
    UPDATE clans SET
      last_digest_at = ?,
      last_digest_game_day = ?,
      last_digest_channel_error = ?
    WHERE id = ?
  `).run(status.at, status.gameDay, status.channelError, id);
}

/**
 * Persist the outcome of a weekly-digest run — the weekly twin of
 * setClanLastDigestStatus. `week` is the reported week's first game day;
 * `error` is '' on delivery, else the channel failure.
 */
export function setClanLastWeeklyDigestStatus(
  id: number,
  status: { at: string; week: string; error: string },
): void {
  getDb().prepare(`
    UPDATE clans SET
      last_weekly_digest_at = ?,
      last_weekly_digest_week = ?,
      last_weekly_digest_error = ?
    WHERE id = ?
  `).run(status.at, status.week, status.error, id);
}

/**
 * Atomically flip the needs-reauth flag on. Returns true the first
 * time the flag transitions 0 → 1 for this clan; returns false if it
 * was already set. Callers use the return value to gate one-shot
 * notifications (Discord ping) so a clan that keeps failing every
 * scan cycle doesn't spam the channel — only the first failure of a
 * streak triggers the notice.
 */
export function markClanNeedsReauth(id: number): { firstTime: boolean } {
  const db = getDb();
  const result = db.prepare(
    `UPDATE clans
     SET needs_reauth = 1, reauth_failed_at = ?
     WHERE id = ? AND needs_reauth = 0`,
  ).run(new Date().toISOString(), id);
  return { firstTime: result.changes > 0 };
}

/**
 * Atomically flip the needs-reauth flag off. Mirror of
 * markClanNeedsReauth: returns true only on the 1 → 0 transition, so
 * callers can announce a recovery exactly once instead of every cycle.
 *
 * Two callers, and the second is the one that makes the flag trustworthy:
 * the login bridge after it writes a fresh storage-state.json, and
 * session-health.ts whenever a scan or session check sees the saved session
 * signed in. Without the latter the flag was effectively write-once — a single
 * bad cycle left the clan reading "Needs re-authentication" forever, while
 * every scan after it signed in perfectly well. The badge even claimed to mean "the most recent
 * scan was able to load the game", which nothing enforced.
 *
 * The `needs_reauth = 1` guard also keeps the happy path write-free: a
 * healthy clan's scan does not touch the row at all.
 *
 * It also retires the clan's re-auth warnings on the System page, and does
 * so on EVERY call rather than only on the 1 → 0 transition. Those entries
 * used to stay under "Needs attention" until newer warnings evicted them —
 * days after the login was fixed — because nothing ever told the log buffer
 * the condition had cleared. Running it on every healthy cycle also sweeps up
 * entries whose flag was cleared before this existed. It only writes when it
 * finds something, so the happy path stays write-free here too.
 */
export function clearClanNeedsReauth(id: number): { recovered: boolean } {
  const db = getDb();
  const result = db.prepare(
    `UPDATE clans SET needs_reauth = 0, reauth_failed_at = ''
     WHERE id = ? AND needs_reauth = 1`,
  ).run(id);
  resolveLogEntries(reauthWarningKey(id), reauthLegacyMatcher(id));
  return { recovered: result.changes > 0 };
}

/** The `resolveKey` every re-auth warning for a clan is logged under. */
export function reauthWarningKey(id: number): string {
  return `reauth:clan:${id}`;
}

/**
 * Matches a clan's re-auth errors logged before they carried a resolveKey, on
 * the message the auth check has always written: "Clan #<id> needs
 * re-authentication — …". The " needs" right after the id is what keeps
 * clan #1 from claiming clan #12's.
 */
export function reauthLegacyMatcher(id: number): (e: { msg: string }) => boolean {
  const prefix = `Clan #${id} needs re-authentication `;
  return (e) => e.msg.startsWith(prefix);
}

export function setClanChestTrackerSettings(id: number, s: ChestTrackerSettings): void {
  const db = getDb();
  db.prepare(`
    UPDATE clans SET
      ct_share_code = ?,
      ct_poll_interval_hours = ?,
      ct_backfill_weeks = ?
    WHERE id = ?
  `).run(s.shareCode, s.pollIntervalHours, s.backfillWeeks, id);
}

/**
 * Hide a clan and everything it owns, without destroying a single row.
 *
 * This is what `DELETE /api/clans/:id` does now. The hard cascade below still
 * exists but nothing in the UI reaches it, because the cascade is how a clan's
 * entire history was lost in September: it ran, the pre-action snapshot was the
 * only copy left, and it survived by luck rather than design.
 *
 * Two things it deliberately does NOT do:
 *
 *   - It does not require the clan's users to be detached first. That guard is
 *     exactly what made the loss permanent — satisfying it meant deleting nine
 *     accounts before the clan could go, so the "reversible" operation was
 *     preceded by nine irreversible ones. Users stay attached and come back
 *     with the clan; until then `requireClanContext` tells them their clan is
 *     unavailable rather than silently dropping them into clan #1.
 *   - It does not free the clan's name, slug or share token. They stay owned by
 *     the hidden clan so a restore cannot collide with something created in the
 *     meantime — and so the clan comes back on the same public link.
 *
 * Sessions parked on the clan lose their pointer, so a superadmin who was
 * viewing it falls back to a live clan on the next request instead of looking
 * at a clan that no longer answers.
 */
export function softDeleteClan(id: number): { ok: true } | { ok: false; reason: string } {
  const db = getDb();
  if (clanCount() <= 1) return { ok: false, reason: 'Cannot delete the last remaining clan' };

  const existing = db.prepare(
    "SELECT id FROM clans WHERE id = ? AND deleted_at = ''",
  ).get(id) as { id: number } | undefined;
  if (!existing) return { ok: false, reason: 'Clan not found' };

  const now = new Date().toISOString();
  let rehomed = 0;
  const tx = db.transaction(() => {
    db.prepare('UPDATE clans SET deleted_at = ?, is_active = 0 WHERE id = ?').run(now, id);
    db.prepare('UPDATE user_sessions SET active_clan_id = NULL WHERE active_clan_id = ?').run(id);
    rehomed = rehomeAccountsOffDeletedClans(now);
  });
  tx();

  log.info(`Soft-deleted clan #${id} — rows retained, restorable from the System page`
    + (rehomed ? `; ${rehomed} account(s) moved home to another of their clans` : ''));
  return { ok: true };
}

/**
 * Accounts whose HOME clan is soft-deleted but who still hold a live extra
 * clan move home to it (the earliest grant), and keep the deleted clan as an
 * extra grant with their old role — inert while it's deleted, back if it's
 * restored. Accounts with no live clan stay as they are: there is nowhere to
 * move them. Returns how many moved.
 *
 * Why: deleting SIK (Nov 17 2026) left six accounts homed on it with a live
 * CWB grant. Sessions start in the home clan, so they opened a clan that no
 * longer answers and had no way to reach CWB — it looked as if the invite
 * work had taken their access away. Migration v129 repaired those six; every
 * soft delete calls this from then on.
 */
export function rehomeAccountsOffDeletedClans(now = new Date().toISOString()): number {
  const db = getDb();
  const stranded = db.prepare(
    `SELECT u.id, u.clan_id AS home, u.role FROM users u
       JOIN clans c ON c.id = u.clan_id
      WHERE u.role != 'superadmin' AND c.deleted_at != ''`,
  ).all() as Array<{ id: number; home: number; role: string }>;
  let moved = 0;
  for (const u of stranded) {
    const next = db.prepare(
      `SELECT a.clan_id, a.role FROM user_clan_access a
         JOIN clans c ON c.id = a.clan_id AND c.deleted_at = ''
        WHERE a.user_id = ?
        ORDER BY a.created_at, a.clan_id LIMIT 1`,
    ).get(u.id) as { clan_id: number; role: string } | undefined;
    if (!next) continue;
    db.prepare('UPDATE users SET clan_id = ?, role = ? WHERE id = ?').run(next.clan_id, next.role, u.id);
    db.prepare('DELETE FROM user_clan_access WHERE user_id = ? AND clan_id = ?').run(u.id, next.clan_id);
    db.prepare('INSERT OR IGNORE INTO user_clan_access (user_id, clan_id, role, created_at) VALUES (?, ?, ?, ?)')
      .run(u.id, u.home, u.role === 'admin' ? 'admin' : 'user', now);
    moved++;
  }
  return moved;
}

/**
 * Bring a soft-deleted clan back. Nothing was moved, so this is the flag flip
 * the delete is the mirror of — `is_active` included, since the delete cleared
 * it and a clan restored as inactive would still be invisible to the scan loop.
 */
export function restoreDeletedClan(id: number): { ok: true } | { ok: false; reason: string } {
  const db = getDb();
  const row = db.prepare(
    "SELECT id FROM clans WHERE id = ? AND deleted_at != ''",
  ).get(id) as { id: number } | undefined;
  if (!row) return { ok: false, reason: 'No deleted clan with that id' };

  db.prepare("UPDATE clans SET deleted_at = '', is_active = 1 WHERE id = ?").run(id);
  log.info(`Restored soft-deleted clan #${id}`);
  return { ok: true };
}

/**
 * Permanently destroy a clan and every row it owns. **No route calls this.**
 *
 * Kept as the primitive a deliberate manual purge would use, and because
 * tests/data/fk-delete-guards.test.ts drives it to prove the clan-scoped table
 * list is still complete — a new table with an FK to clans(id) fails that test
 * whether or not anyone ever purges. `softDeleteClan` is what the UI does.
 *
 * Refuses if this is the last clan or if any users are still scoped to it.
 */
export function deleteClan(id: number): { ok: true } | { ok: false; reason: string } {
  const db = getDb();
  if (clanCount() <= 1) return { ok: false, reason: 'Cannot delete the last remaining clan' };

  const userCount = db.prepare(
    'SELECT COUNT(*) as c FROM users WHERE clan_id = ?',
  ).get(id) as { c: number };
  if (userCount.c > 0) {
    return { ok: false, reason: `${userCount.c} user(s) are still attached to this clan` };
  }

  // Cascade scan_sessions, chest_records, members, etc. via FK CASCADE
  // would be cleanest, but the existing schema's FKs don't have cascade.
  // We delete child rows first to keep referential integrity and so the
  // delete is observable in audit logs as one transaction.
  //
  // ORDER MATTERS — FKs are immediate, so every child must be gone before
  // its parent. The grouping below is deepest-first:
  //   members' children -> members -> scan_sessions -> clan-scoped tables
  // Getting this wrong doesn't corrupt anything (the transaction rolls
  // back) but it does make the delete fail outright, which is what
  // happened for any clan holding triumphal records or resource uploads.
  const tx = db.transaction(() => {
    // 1. Rows referencing members(id) and/or scan_sessions(id).
    db.prepare('DELETE FROM triumphal_chest_records WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM chest_records WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM resource_transactions WHERE clan_id = ?').run(id);
    db.prepare(
      'DELETE FROM member_snapshots WHERE member_id IN (SELECT id FROM members WHERE clan_id = ?)',
    ).run(id);
    // Cascades off members too, but also holds its own clans(id) FK.
    db.prepare('DELETE FROM member_guards_reports WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM member_level_reports WHERE clan_id = ?').run(id);
    // Tinman standings: scores before their uploads (the scores' FK), both
    // before members and clans.
    db.prepare('DELETE FROM tinman_scores WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM tinman_uploads WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM tinman_targets WHERE clan_id = ?').run(id);
    // chest_daily_summary is a derived rollup with no FK, but leaving its
    // rows behind would resurrect the dead clan's numbers if the id is reused.
    db.prepare('DELETE FROM chest_daily_summary WHERE clan_id = ?').run(id);
    // Same: no FK (see migration v92), keyed by member ids a reused clan id would
    // hand to unrelated players.
    db.prepare('DELETE FROM clan_goal_history WHERE clan_id = ?').run(id);

    // The ChestTracker ingest tables carry a clan_id with NO foreign key to
    // clans(id) — they predate multi-clan and the column was bolted on with a
    // DEFAULT rather than a reference. So nothing here fails if they are
    // skipped, the fk-delete-guards test (which works from the live FK list)
    // cannot see them, and they were in fact being left behind: a deleted
    // clan's poll history and snapshots survived, ready to be re-attributed to
    // whoever next took the id. Same argument as chest_daily_summary above.
    //
    // Order matters within the group even though clans doesn't enforce it:
    // player_snapshot/player_category reference ct_player_ref WITHOUT cascade.
    db.prepare(
      'DELETE FROM player_category WHERE snapshot_id IN (SELECT id FROM snapshot WHERE clan_id = ?)',
    ).run(id);
    db.prepare(
      'DELETE FROM player_snapshot WHERE snapshot_id IN (SELECT id FROM snapshot WHERE clan_id = ?)',
    ).run(id);
    db.prepare(
      'DELETE FROM snapshot_chest_definition WHERE snapshot_id IN (SELECT id FROM snapshot WHERE clan_id = ?)',
    ).run(id);
    db.prepare('DELETE FROM snapshot WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM ct_player_ref WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM poll_log WHERE clan_id = ?').run(id);

    // discord_member_links CASCADEs off members, but it also holds its own
    // clans(id) FK — so clear it explicitly rather than relying on the member
    // delete below to take it out sideways.
    db.prepare('DELETE FROM discord_member_links WHERE clan_id = ?').run(id);

    // 2. members and scan_sessions themselves, now unreferenced.
    db.prepare('DELETE FROM members WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM scan_sessions WHERE clan_id = ?').run(id);

    // 3. Remaining clan-scoped tables.
    // Per-clan chest points (v86) and their history (v99); the values first,
    // they point at the history's dated steps. triumphal_chest_points stays global.
    db.prepare('DELETE FROM source_point_overrides WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM source_point_changes WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM review_acknowledgments WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM resource_upload_batches WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM resource_icon_templates WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM resource_capture_cursor WHERE clan_id = ?').run(id);
    // Game protocol capture (v102): keyed on game ids, no member FKs.
    db.prepare('DELETE FROM game_player_history WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_players WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_gifts WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_ledger WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_capture_runs WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_scan_comparisons WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_claims WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_player_tech_history WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_player_techs WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_city_snapshots WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_map_objects WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_raw_snapshots WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_player_captain_history WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_player_captains WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_player_daily WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_city_status_history WHERE clan_id = ?').run(id);
    // The clan's own game data (v111).
    db.prepare('DELETE FROM game_clan_info WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_clan_stats WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_clan_tech_history WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_clan_techs WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_clan_treasury WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_clan_medals WHERE clan_id = ?').run(id);
    // The clan's buildings (v148).
    db.prepare('DELETE FROM game_clan_object_events WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_clan_object_stock WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_clan_objects WHERE clan_id = ?').run(id);
    // Artifacts, captain equipment and archive re-parse markers (v112).
    db.prepare('DELETE FROM game_player_artifact_history WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_player_artifacts WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_player_equipment_history WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_player_captain_equipment WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_parse_markers WHERE clan_id = ?').run(id);
    // Players' titles (v125).
    db.prepare('DELETE FROM game_player_titles WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_player_title_counts WHERE clan_id = ?').run(id);
    // In-game chat digest (v115).
    db.prepare('DELETE FROM chat_digest_posts WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM chat_post_channels WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM chat_digest_settings WHERE clan_id = ?').run(id);
    // The clan's logo and rankings (v117).
    db.prepare('DELETE FROM game_clan_rankings WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_clan_ranking_lists WHERE clan_id = ?').run(id);
    // Event standings from the game (v120).
    db.prepare('DELETE FROM game_event_matchup_clans WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_event_matchups WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_event_reads WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_boss_reads WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_event_standing_history WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_event_standings WHERE clan_id = ?').run(id);
    // Tournament results from the journal (v160).
    db.prepare('DELETE FROM game_event_results WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_event_result_reads WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM game_event_runs WHERE clan_id = ?').run(id);
    // The scanner account (v118).
    db.prepare('DELETE FROM clan_scan_accounts WHERE clan_id = ?').run(id);
    // Accounts from the game (v127): codes before the requests they answer.
    db.prepare('DELETE FROM account_invite_codes WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM chat_invite_requests WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM chat_invite_welcomes WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM account_invite_settings WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM chat_send_state WHERE clan_id = ?').run(id);
    // Chat commands (v135).
    db.prepare('DELETE FROM chat_command_requests WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM chat_command_settings WHERE clan_id = ?').run(id);
    // Dragon Coins back to members (v140).
    db.prepare('DELETE FROM dragon_coin_returns WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM dragon_coin_return_settings WHERE clan_id = ?').run(id);
    // Level-ups in chat (v146).
    db.prepare('DELETE FROM level_milestones WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM level_milestone_posts WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM level_milestone_settings WHERE clan_id = ?').run(id);
    // Battle reports shared in the clan's chats (v143). The reports themselves
    // (battle_reports) belong to no clan: another clan may have seen the same one.
    db.prepare('DELETE FROM battle_report_shares WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM clan_report_chats WHERE clan_id = ?').run(id);
    // Clan announcements from the scanner account's journal (v147).
    db.prepare('DELETE FROM clan_announcements WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM clan_journal_reads WHERE clan_id = ?').run(id);
    // Its Discord posts of the kingdom's epics (v159); the epics belong to the kingdom.
    db.prepare('DELETE FROM kingdom_epic_posts WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM kingdom_epic_alerts WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM user_game_links WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM user_clan_main WHERE clan_id = ?').run(id);
    // In-game chat (v104).
    db.prepare('DELETE FROM chat_messages WHERE clan_id = ?').run(id);
    db.prepare('DELETE FROM chat_channels WHERE clan_id = ?').run(id);
    // share_link_daily rows hang off share_links; drop them first, then the
    // ledger rows themselves, so the clans delete doesn't hit the
    // share_links.clan_id FK.
    db.prepare(
      'DELETE FROM share_link_daily WHERE link_id IN (SELECT id FROM share_links WHERE clan_id = ?)',
    ).run(id);
    db.prepare('DELETE FROM share_links WHERE clan_id = ?').run(id);
    // Guests of the clan lose the grant; their home clans are untouched.
    db.prepare('DELETE FROM user_clan_access WHERE clan_id = ?').run(id);

    // 4. Two nullable back-references. The audit trail is history and
    // survives the clan (v47 made clan_id nullable precisely so it could);
    // a live session just loses its active-clan pointer and falls back.
    db.prepare('UPDATE audit_log SET clan_id = NULL WHERE clan_id = ?').run(id);
    db.prepare('UPDATE user_sessions SET active_clan_id = NULL WHERE active_clan_id = ?').run(id);

    db.prepare('DELETE FROM clans WHERE id = ?').run(id);
  });
  tx();
  log.info(`Deleted clan #${id}`);
  return { ok: true };
}

import { Client, GatewayIntentBits, REST, Routes, EmbedBuilder, MessageFlags, type TextChannel } from 'discord.js';
import { commands, handleCommand, autocompleteMembers } from './commands.js';
import {
  formatScanReportMessage,
  formatDailyDigestMessage,
  formatDailyDigestShareText,
  formatWeeklyDigestMessage,
  formatWeeklyDigestShareText,
} from './embeds.js';
import { parseDigestRecipients } from './digest-recipients.js';
import { announcementEmbed, repostAnnouncements } from './announcement-posts.js';
import { describeEpic, epicEmbed, postNewEpics, postStackAlerts } from './epic-posts.js';
import { listAnnouncements } from '../data/repositories/clan-announcement-repo.js';
import { getClanGameRealm, kingdomEpicsForPage } from '../data/repositories/kingdom-epic-repo.js';
import * as chestRepo from '../data/repositories/chest-repo.js';
import * as sessionRepo from '../data/repositories/session-repo.js';
import {
  listClans,
  getClanById,
  getClanWeekStart,
  clanPublicUrl,
  setClanLastDigestStatus,
  setClanLastWeeklyDigestStatus,
  type Clan,
} from '../data/repositories/clan-repo.js';
import { closedWeekAt, gameWindow, gameDateFor, isTinmanWeek } from '../utils/game-day.js';
import { childLogger } from '../utils/logger.js';
import type { ScanResult } from '../scheduler/loop.js';

const log = childLogger('discord');

/**
 * One Discord Client per *token*, not per clan. Two clans that share the
 * same bot application (same token) reuse a single gateway connection,
 * because Discord's gateway will disconnect/reconnect a token in a loop
 * if two Identify payloads arrive simultaneously. Per-clan state
 * (channelId, guildId, toggles, digest timer) lives in ClanCtx and is
 * keyed by clanId; the SharedClient is reference-counted so the last
 * clan to stop tears down the underlying connection.
 */
interface ClanCtx {
  clanId: number;
  clanName: string;
  token: string;
  channelId: string;
  guildId: string;
  scanReportsEnabled: boolean;
  onlyPostWithNewChests: boolean;
  commandsEnabled: boolean;
  digestEnabled: boolean;
  /** Weekly digest after the rollover that ends the clan's week. */
  weeklyDigestEnabled: boolean;
  /** Re-post the clan's in-game announcements (announcement-posts.ts). */
  announcementsEnabled: boolean;
  /** '' = channelId. */
  announcementsChannelId: string;
  /** Unix s the switch went on; only announcements since then are posted. */
  announcementsSince: number | null;
  /** Post each new epic of the clan's kingdom (epic-posts.ts). */
  epicsEnabled: boolean;
  /** '' = channelId. */
  epicsChannelId: string;
  /** Unix s the switch went on; only epics since then are posted. */
  epicsSince: number | null;
  /** Post each epic once at the stack target (epic-posts.ts postStackAlerts), in the epics channel. */
  epicAlertsEnabled: boolean;
  /** Stacks fewer than the epic started with. */
  epicAlertDrop: number;
  digestShareUserIds: string[];
  digestUtcHour: number;
  digestTimer: ReturnType<typeof setTimeout> | null;
  /**
   * A rollover whose digests are waiting for the first scan that starts after
   * it (see armDigest). Kept apart from digestTimer so a settings reload,
   * which reschedules the timer, doesn't drop a digest already owed.
   */
  pendingDigest: { rollover: Date; kinds: DigestKinds; fallbackTimer: ReturnType<typeof setTimeout> } | null;
}

/**
 * Which digests one rollover owes. Every rollover can owe the daily one; only
 * the rollover that ends the clan's week can owe the weekly one.
 */
interface DigestKinds {
  daily: boolean;
  weekly: boolean;
}

interface SharedClient {
  client: Client;
  token: string;
  ready: boolean;
  // Set of clanIds currently using this Client. Using a Set instead of a
  // refcount integer keeps the ownership idempotent: attaching the same
  // clan twice or detaching a clan that was never attached can't drift
  // the count out of sync with reality.
  clanIds: Set<number>;
}

const clients: Map<string, SharedClient> = new Map();
const clans: Map<number, ClanCtx> = new Map();

function maskToken(token: string): string {
  if (!token) return '<empty>';
  if (token.length <= 8) return '****';
  return `${token.slice(0, 4)}…${token.slice(-4)}`;
}

function findClanByChannel(channelId: string | null | undefined): ClanCtx | undefined {
  if (!channelId) return undefined;
  for (const ctx of clans.values()) {
    if (ctx.channelId === channelId) return ctx;
  }
  return undefined;
}

async function ensureClient(token: string): Promise<SharedClient> {
  const existing = clients.get(token);
  if (existing) return existing;

  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  const shared: SharedClient = { client, token, ready: false, clanIds: new Set() };
  clients.set(token, shared);

  client.on('clientReady', async () => {
    shared.ready = true;
    const usingThisToken = Array.from(clans.values()).filter((c) => c.token === token);
    log.info(
      `Discord client ${maskToken(token)} logged in as ${client.user?.tag} (clans: ${usingThisToken.map((c) => `#${c.clanId}`).join(', ') || 'none yet'})`,
    );
    const guildIds = new Set(usingThisToken.map((c) => c.guildId).filter((g) => g));
    for (const gid of guildIds) {
      try {
        await registerCommandsForGuild(token, gid);
      } catch (err) {
        log.error(`Failed to register commands for guild ${gid}: ${String(err)}`);
      }
    }
    // Now that the gateway is up, replay any digest missed while the
    // process was down (e.g. the container wasn't running at rollover).
    for (const c of usingThisToken) {
      try {
        await catchUpMissedDigest(c.clanId);
      } catch (err) {
        log.error(`Clan #${c.clanId}: digest catch-up failed: ${String(err)}`);
      }
      // Announcements that came while the gateway was down.
      await postClanAnnouncements(c.clanId);
      await postKingdomEpics(c.clanId);
    }
  });

  client.on('interactionCreate', async (interaction) => {
    // Autocomplete arrives as its own interaction type, before the command is
    // ever submitted. It answers with choices and nothing else — no reply, no
    // deferral — and Discord shows the user nothing at all if we throw, so it
    // is guarded and silently falls back to an empty list.
    if (interaction.isAutocomplete()) {
      const ctx = findClanByChannel(interaction.channelId);
      if (!ctx || ctx.token !== token || !ctx.commandsEnabled) {
        await interaction.respond([]).catch(() => {});
        return;
      }
      try {
        const focused = interaction.options.getFocused(true);
        const choices = focused.name === 'player'
          ? autocompleteMembers(ctx.clanId, String(focused.value ?? ''))
          : [];
        await interaction.respond(choices);
      } catch (err) {
        log.warn({ noAlert: true }, `Clan #${ctx.clanId}: autocomplete failed: ${String(err)}`);
        await interaction.respond([]).catch(() => {});
      }
      return;
    }

    if (!interaction.isChatInputCommand()) return;
    const ctx = findClanByChannel(interaction.channelId);
    if (!ctx || ctx.token !== token) {
      // Slash commands are gated to each clan's single configured channel,
      // matched by ID. Log the mismatch so an operator can compare the
      // channel the command actually came from against what's configured —
      // the usual causes are a stray space in the pasted Channel ID (now
      // trimmed on save and on context build) or the command being run in a
      // thread, which has its own ID distinct from its parent channel.
      log.info(
        `Slash command in channel ${interaction.channelId} matched no configured clan channel ` +
          `(configured: ${Array.from(clans.values()).map((c) => `#${c.clanId}=${c.channelId || '<unset>'}`).join(', ') || 'none'})`,
      );
      await interaction
        .reply({
          content:
            "This channel isn't the configured channel for any clan. Slash commands only work in the exact channel set in the clan's Discord settings — note that a thread counts as a different channel from its parent.",
          flags: MessageFlags.Ephemeral,
        })
        .catch(() => {});
      return;
    }
    if (!ctx.commandsEnabled) {
      await interaction
        .reply({ content: 'Slash commands are disabled for this clan.', flags: MessageFlags.Ephemeral })
        .catch(() => {});
      return;
    }
    try {
      await handleCommand(interaction, ctx.channelId, ctx.clanId);
    } catch (err) {
      log.error(`Clan #${ctx.clanId}: command error: ${String(err)}`);
      if (interaction.replied || interaction.deferred) {
        await interaction.editReply('An error occurred.').catch(() => {});
      } else {
        await interaction.reply('An error occurred.').catch(() => {});
      }
    }
  });

  await client.login(token);
  return shared;
}

/**
 * Register slash commands for a (token, guildId) pair. Commands are
 * registered if *any* clan attached to that token+guild has
 * commandsEnabled, otherwise cleared. Safe to call repeatedly; idempotent
 * from Discord's side.
 */
async function registerCommandsForGuild(token: string, guildId: string): Promise<void> {
  const shared = clients.get(token);
  if (!shared || !shared.ready || !shared.client.user) return;

  const applicationId = shared.client.user.id;
  const rest = new REST().setToken(token);

  const anyEnabled = Array.from(clans.values()).some(
    (c) => c.token === token && c.guildId === guildId && c.commandsEnabled,
  );
  const body = anyEnabled ? commands.map((c) => c.toJSON()) : [];

  if (guildId) {
    await rest.put(Routes.applicationGuildCommands(applicationId, guildId), { body });
    try {
      await rest.put(Routes.applicationCommands(applicationId), { body: [] });
    } catch (cleanupErr) {
      log.warn(`Could not clear global command scope for ${maskToken(token)}: ${String(cleanupErr)}`);
    }
    log.debug(
      `Token ${maskToken(token)}: slash commands ${anyEnabled ? 'registered' : 'cleared'} for guild ${guildId}`,
    );
  } else {
    await rest.put(Routes.applicationCommands(applicationId), { body });
    log.debug(
      `Token ${maskToken(token)}: slash commands ${anyEnabled ? 'registered globally' : 'cleared globally'}`,
    );
  }
}

async function startBotForClan(clan: Clan, gameDayRolloverUtcHour: number): Promise<void> {
  if (!clan.discordEnabled || !clan.discordToken) {
    log.info(`Clan #${clan.id} (${clan.name}): Discord disabled or no token, skipping`);
    return;
  }
  if (clans.has(clan.id)) {
    log.warn(`Clan #${clan.id} bot is already running; stop it before starting again`);
    return;
  }

  const ctx: ClanCtx = {
    clanId: clan.id,
    clanName: clan.name,
    token: clan.discordToken,
    channelId: clan.discordChannelId.trim(),
    guildId: clan.discordGuildId.trim(),
    scanReportsEnabled: clan.discordScanReportsEnabled,
    onlyPostWithNewChests: clan.discordOnlyNewChests,
    commandsEnabled: clan.discordCommandsEnabled,
    digestEnabled: clan.discordDailyDigestEnabled,
    weeklyDigestEnabled: clan.discordWeeklyDigestEnabled,
    announcementsEnabled: clan.discordAnnouncementsEnabled,
    announcementsChannelId: clan.discordAnnouncementsChannelId.trim(),
    announcementsSince: clan.discordAnnouncementsSince,
    epicsEnabled: clan.discordEpicsEnabled,
    epicsChannelId: clan.discordEpicsChannelId.trim(),
    epicsSince: clan.discordEpicsSince,
    epicAlertsEnabled: clan.discordEpicAlertsEnabled,
    epicAlertDrop: clan.discordEpicAlertDrop,
    digestShareUserIds: parseDigestRecipients(clan.discordDailyDigestShareUserId),
    digestUtcHour: gameDayRolloverUtcHour,
    digestTimer: null,
    pendingDigest: null,
  };
  clans.set(clan.id, ctx);

  const shared = await ensureClient(ctx.token);
  shared.clanIds.add(clan.id);

  // If the Client was already ready before this clan attached, register
  // its guild's commands now — the clientReady handler won't fire again.
  // The same applies to the missed-digest catch-up, which needs a live
  // gateway to send: clientReady already ran, so replay it here instead.
  if (shared.ready) {
    if (ctx.guildId) {
      try {
        await registerCommandsForGuild(ctx.token, ctx.guildId);
      } catch (err) {
        log.error(`Clan #${clan.id}: failed to register slash commands: ${String(err)}`);
      }
    }
    try {
      await catchUpMissedDigest(clan.id);
    } catch (err) {
      log.error(`Clan #${clan.id}: digest catch-up failed: ${String(err)}`);
    }
    await postClanAnnouncements(clan.id);
    await postKingdomEpics(clan.id);
  }

  scheduleNextDigest(clan.id);
}

/**
 * Start one Discord bot per clan that has Discord enabled. Called once at
 * startup. Skips clans where discordEnabled is false or the token is empty.
 *
 * Clans that share the same token share one underlying Client; the
 * gameDayRolloverUtcHour comes from the global config — daily digests
 * fire at the same UTC hour for every clan because the rollover is a
 * game-wide attribute, not a per-clan choice.
 */
export async function startAllClanBots(gameDayRolloverUtcHour: number): Promise<void> {
  for (const clan of listClans()) {
    try {
      await startBotForClan(clan, gameDayRolloverUtcHour);
    } catch (err) {
      log.error(`Failed to start Discord bot for clan #${clan.id}: ${String(err)}`);
    }
  }
}

/**
 * Stop and remove a single clan's Discord bot. Used by the admin
 * "save Discord settings" hot-reload path before re-launching with the
 * fresh token/channel. Idempotent. Tears down the shared Client only
 * when the last clan using its token has stopped.
 */
export async function stopClanBot(clanId: number): Promise<void> {
  const ctx = clans.get(clanId);
  if (!ctx) return;
  if (ctx.digestTimer) clearTimeout(ctx.digestTimer);
  if (ctx.pendingDigest) clearTimeout(ctx.pendingDigest.fallbackTimer);
  clans.delete(clanId);

  const shared = clients.get(ctx.token);
  if (!shared) return;
  shared.clanIds.delete(clanId);

  if (shared.clanIds.size === 0) {
    try {
      await shared.client.destroy();
    } catch (err) {
      log.warn(`Token ${maskToken(ctx.token)}: error destroying client: ${String(err)}`);
    }
    clients.delete(ctx.token);
    log.info(`Clan #${clanId} Discord bot stopped (last ref on token ${maskToken(ctx.token)})`);
  } else {
    // Other clans still using this token — re-register commands for the
    // guild we just left, in case the command set changed.
    if (shared.ready && ctx.guildId) {
      try {
        await registerCommandsForGuild(ctx.token, ctx.guildId);
      } catch (err) {
        log.warn(`Clan #${clanId}: failed to refresh commands after detach: ${String(err)}`);
      }
    }
    log.info(
      `Clan #${clanId} Discord bot stopped (token ${maskToken(ctx.token)} still used by clans: ${Array.from(shared.clanIds).map((id) => `#${id}`).join(', ')})`,
    );
  }
}

/**
 * Start (or restart) a single clan's Discord bot. Called by the admin
 * UI after saving per-clan settings so the new token/channel/toggles
 * take effect without a container restart.
 */
export async function startClanBot(clanId: number, gameDayRolloverUtcHour: number): Promise<void> {
  await stopClanBot(clanId);
  const clan = getClanById(clanId);
  if (!clan) {
    log.warn(`startClanBot: clan #${clanId} not found`);
    return;
  }
  await startBotForClan(clan, gameDayRolloverUtcHour);
}

/**
 * Apply freshly-saved per-clan Discord settings to the already-running bot.
 *
 * The common case — an operator flips a toggle or edits the channel without
 * changing the token — updates the live ClanCtx in place and re-registers
 * commands / reschedules the digest, leaving the gateway connection alone.
 * The previous approach (always stop → destroy client → re-login the same
 * token) churned Discord's gateway with a back-to-back disconnect/identify,
 * which left the rebuilt context unreliable so toggle changes didn't take
 * effect until a full container restart. Because clans.set() updates the
 * very object postScanReport() and the interaction handler read, an
 * in-place update is also immediate and race-free.
 *
 * A token change, a disable, or a clan with no running bot still takes the
 * full stop/start path (a new token genuinely needs a fresh login).
 */
export async function reloadClanBot(clanId: number, gameDayRolloverUtcHour: number): Promise<void> {
  const clan = getClanById(clanId);

  // Disabled or no token → make sure it's stopped and gone.
  if (!clan || !clan.discordEnabled || !clan.discordToken) {
    await stopClanBot(clanId);
    return;
  }

  const existing = clans.get(clanId);

  // Running already, same token → hot-update in place, no gateway churn.
  if (existing && existing.token === clan.discordToken) {
    existing.clanName = clan.name;
    existing.channelId = clan.discordChannelId.trim();
    existing.guildId = clan.discordGuildId.trim();
    existing.scanReportsEnabled = clan.discordScanReportsEnabled;
    existing.onlyPostWithNewChests = clan.discordOnlyNewChests;
    existing.commandsEnabled = clan.discordCommandsEnabled;
    existing.digestEnabled = clan.discordDailyDigestEnabled;
    existing.weeklyDigestEnabled = clan.discordWeeklyDigestEnabled;
    existing.announcementsEnabled = clan.discordAnnouncementsEnabled;
    existing.announcementsChannelId = clan.discordAnnouncementsChannelId.trim();
    existing.announcementsSince = clan.discordAnnouncementsSince;
    existing.epicsEnabled = clan.discordEpicsEnabled;
    existing.epicsChannelId = clan.discordEpicsChannelId.trim();
    existing.epicsSince = clan.discordEpicsSince;
    existing.epicAlertsEnabled = clan.discordEpicAlertsEnabled;
    existing.epicAlertDrop = clan.discordEpicAlertDrop;
    existing.digestShareUserIds = parseDigestRecipients(clan.discordDailyDigestShareUserId);
    existing.digestUtcHour = gameDayRolloverUtcHour;

    // Commands may have been toggled or the guild changed; the digest
    // schedule may have been enabled/disabled or the recipient changed.
    const shared = clients.get(existing.token);
    if (shared && shared.ready && existing.guildId) {
      try {
        await registerCommandsForGuild(existing.token, existing.guildId);
      } catch (err) {
        log.error(`Clan #${clanId}: failed to re-register commands on settings update: ${String(err)}`);
      }
    }
    scheduleNextDigest(clanId);
    log.info(`Clan #${clanId}: Discord settings applied in place (token unchanged, no reconnect)`);
    // A fixed channel or permission: what waited goes out now.
    await postClanAnnouncements(clanId);
    await postKingdomEpics(clanId);
    return;
  }

  // New clan, or the token changed → full restart with a fresh login.
  await startClanBot(clanId, gameDayRolloverUtcHour);
}

/**
 * Stop every clan's Discord bot. Called on graceful shutdown.
 */
export async function stopAllBots(): Promise<void> {
  const ids = Array.from(clans.keys());
  await Promise.all(ids.map((id) => stopClanBot(id)));
}

/**
 * Post a scan report to the clan whose scan just completed. The scan
 * loop calls this with the active clan's id; if no bot is running for
 * that clan (Discord disabled, token unset, or shutdown in progress),
 * this is a no-op.
 */
export async function postScanReport(clanId: number, result: ScanResult): Promise<void> {
  const ctx = clans.get(clanId);
  if (!ctx || !ctx.channelId) return;
  if (!ctx.scanReportsEnabled) return;
  if (ctx.onlyPostWithNewChests && result.newChests === 0) return;

  const shared = clients.get(ctx.token);
  if (!shared || !shared.ready) return;

  try {
    const channel = (await shared.client.channels.fetch(ctx.channelId)) as TextChannel;
    if (channel) {
      const message = formatScanReportMessage(result, clanId);
      await channel.send({ content: message });
    }
  } catch (err) {
    log.error(`Clan #${clanId}: failed to post scan report: ${String(err)}`);
  }
}

/** Where a clan's announcements go: their own channel, else the clan's. */
function announcementsChannelOf(ctx: ClanCtx): string {
  return ctx.announcementsChannelId || ctx.channelId;
}

/** A channel the bot can post in, or an error saying why not. */
async function fetchPostableChannel(shared: SharedClient, channelId: string) {
  const channel = await shared.client.channels.fetch(channelId);
  if (!channel || !channel.isSendable()) {
    throw new Error(`Channel ${channelId} not found or not a text channel — check it and that the bot has access.`);
  }
  return channel;
}

/**
 * Post the clan's new in-game announcements to Discord (announcement-
 * posts.ts) when the clan has the switch on and the bot is connected. Called
 * by the between-scans chat poll after each journal read, and when the bot
 * connects or its settings are saved. Never throws.
 */
export async function postClanAnnouncements(clanId: number): Promise<void> {
  const ctx = clans.get(clanId);
  if (!ctx || !ctx.announcementsEnabled || ctx.announcementsSince === null) return;
  const channelId = announcementsChannelOf(ctx);
  if (!channelId) return;
  const shared = clients.get(ctx.token);
  if (!shared || !shared.ready) return;
  await repostAnnouncements(clanId, ctx.announcementsSince, {
    send: async (a) => {
      const channel = await fetchPostableChannel(shared, channelId);
      await channel.send({ embeds: [announcementEmbed(a, ctx.clanName)], allowedMentions: { parse: [] } });
    },
  });
}

/**
 * Post the clan's newest announcement as a test, to the channel announcements
 * go to — from the saved settings. Marks nothing: the real post still follows
 * the switch.
 */
export async function sendClanAnnouncementTest(clanId: number): Promise<{ ok: boolean; error?: string; message?: string }> {
  const ctx = clans.get(clanId);
  if (!ctx) {
    return { ok: false, error: 'Discord bot is not running for this clan. Enable it and save first.' };
  }
  const channelId = announcementsChannelOf(ctx);
  if (!channelId) {
    return { ok: false, error: 'No channel configured for announcements. Pick one and save first.' };
  }
  const shared = clients.get(ctx.token);
  if (!shared || !shared.ready) {
    return { ok: false, error: 'Discord client is not connected yet. Try again in a few seconds.' };
  }
  const latest = listAnnouncements(clanId, 1)[0];
  if (!latest) {
    return { ok: false, error: 'No announcement has been read from the game for this clan yet.' };
  }
  try {
    const channel = await fetchPostableChannel(shared, channelId);
    await channel.send({
      embeds: [announcementEmbed({ atMs: Date.parse(latest.at), author: latest.author, text: latest.text }, ctx.clanName, { test: true })],
      allowedMentions: { parse: [] },
    });
    const where = 'name' in channel && channel.name ? `#${channel.name}` : `channel ${channelId}`;
    return { ok: true, message: `Posted the latest announcement (${latest.at.slice(0, 10)}) to ${where}.` };
  } catch (err) {
    return { ok: false, error: shortenError(err) };
  }
}

/** Where a clan's new epics go: their own channel, else the clan's. */
function epicsChannelOf(ctx: ClanCtx): string {
  return ctx.epicsChannelId || ctx.channelId;
}

/**
 * The clan's epic posts (epic-posts.ts) when the bot is connected: new epics
 * (its switch on) and stack alerts (theirs), both in the epics channel.
 * Called by the epic watch's tick, and when the bot connects or its settings
 * are saved. Never throws.
 */
export async function postKingdomEpics(clanId: number): Promise<void> {
  const ctx = clans.get(clanId);
  if (!ctx) return;
  const posting = ctx.epicsEnabled && ctx.epicsSince !== null;
  if (!posting && !ctx.epicAlertsEnabled) return;
  const channelId = epicsChannelOf(ctx);
  if (!channelId) return;
  const realm = getClanGameRealm(clanId);
  if (!realm) return;
  const shared = clients.get(ctx.token);
  if (!shared || !shared.ready) return;
  if (posting) {
    await postNewEpics(clanId, realm, ctx.epicsSince as number, {
      send: async (e) => {
        const channel = await fetchPostableChannel(shared, channelId);
        await channel.send({ embeds: [epicEmbed(e, ctx.clanName)], allowedMentions: { parse: [] } });
      },
    });
  }
  if (ctx.epicAlertsEnabled) {
    await postStackAlerts(clanId, realm, ctx.epicAlertDrop, ctx.clanName, {
      send: async (embed) => {
        const channel = await fetchPostableChannel(shared, channelId);
        await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
      },
    });
  }
}

/**
 * Post the kingdom's newest standing epic as a test, to the channel epics go
 * to — from the saved settings. Records nothing.
 */
export async function sendClanEpicTest(clanId: number): Promise<{ ok: boolean; error?: string; message?: string }> {
  const ctx = clans.get(clanId);
  if (!ctx) return { ok: false, error: 'Discord bot is not running for this clan. Enable it and save first.' };
  const channelId = epicsChannelOf(ctx);
  if (!channelId) return { ok: false, error: 'No channel configured for epics. Pick one and save first.' };
  const shared = clients.get(ctx.token);
  if (!shared || !shared.ready) return { ok: false, error: 'Discord client is not connected yet. Try again in a few seconds.' };
  const realm = getClanGameRealm(clanId);
  if (!realm) return { ok: false, error: "The clan's kingdom isn't known yet — it is set by the next scan." };
  const standing = kingdomEpicsForPage(realm, Date.now()).filter((e) => e.goneAt === null);
  const newest = standing[standing.length - 1];
  if (!newest) return { ok: false, error: 'No epic is standing in the kingdom right now.' };
  try {
    const channel = await fetchPostableChannel(shared, channelId);
    const e = describeEpic(newest);
    await channel.send({ embeds: [epicEmbed(e, ctx.clanName, { test: true })], allowedMentions: { parse: [] } });
    const where = 'name' in channel && channel.name ? `#${channel.name}` : `channel ${channelId}`;
    return { ok: true, message: `Posted ${e.name} (K:${newest.realm} X:${newest.x} Y:${newest.y}) to ${where}.` };
  } catch (err) {
    return { ok: false, error: shortenError(err) };
  }
}

interface DigestDmOutcome {
  userId: string;
  /** The user's tag once resolved, else the raw ID — for logs and the UI. */
  label: string;
  error?: string;
}

/**
 * DM digest messages (one or more, sent in order) to every configured
 * recipient.
 *
 * Sequential and individually caught on purpose: recipients share one
 * REST rate limit, and one person with DMs closed must not cost everyone
 * else their digest.
 */
async function dmDigestToRecipients(
  shared: SharedClient,
  ctx: ClanCtx,
  texts: string[],
): Promise<DigestDmOutcome[]> {
  const outcomes: DigestDmOutcome[] = [];
  for (const userId of ctx.digestShareUserIds) {
    try {
      const user = await shared.client.users.fetch(userId);
      for (const text of texts) await user.send(text);
      outcomes.push({ userId, label: user.tag || userId });
    } catch (err) {
      outcomes.push({ userId, label: userId, error: shortenError(err) });
    }
  }
  return outcomes;
}

/**
 * Send the latest daily digest on demand to the clan's configured
 * digest-share recipients — the same completed game day the scheduled
 * digest posts. Used by the admin UI to verify each recipient has DMs
 * from server members allowed without waiting for the cron, and as a
 * manual re-send.
 */
export async function sendClanDigestDmTest(
  clanId: number,
): Promise<{ ok: boolean; error?: string; message?: string }> {
  const ctx = clans.get(clanId);
  if (!ctx) {
    return { ok: false, error: 'Discord bot is not running for this clan. Enable it and save first.' };
  }
  if (ctx.digestShareUserIds.length === 0) {
    return { ok: false, error: 'No DM recipients configured. Set at least one Discord user ID and save first.' };
  }
  const shared = clients.get(ctx.token);
  if (!shared || !shared.ready) {
    return { ok: false, error: 'Discord client is not connected yet. Try again in a few seconds.' };
  }

  const now = new Date();
  const { fromIso, toIso, gameDayKey } = resolveCompletedGameDay(now, ctx.digestUtcHour);
  const data = chestRepo.getDailyDigestData(fromIso, toIso, clanId);
  const texts = [`[Test DM]\n${formatDailyDigestShareText(data, { gameDayDate: gameDayKey })}`];

  // With the weekly digest on, the test also sends the last completed week, so
  // its layout can be checked without waiting for the week to end. A second
  // message, not appended: each one alone can run close to the 2000-char cap.
  if (ctx.weeklyDigestEnabled) {
    const week = gameWindow('weekly', 1, ctx.digestUtcHour, getClanWeekStart(clanId), now.getTime());
    if (week) {
      const weekly = formatWeeklyDigestShareText(chestRepo.getDailyDigestData(week.from, week.to, clanId), {
        firstDay: gameDateFor(Date.parse(week.from), ctx.digestUtcHour),
        lastDay: gameDateFor(Date.parse(week.to) - 1, ctx.digestUtcHour),
      });
      texts.push(`[Test DM]\n${weekly}`);
    }
  }

  const outcomes = await dmDigestToRecipients(shared, ctx, texts);
  const sent = outcomes.filter((o) => !o.error);
  const failed = outcomes.filter((o) => o.error);

  if (failed.length === 0) {
    return { ok: true, message: `DM sent to ${sent.map((o) => o.label).join(', ')}.` };
  }
  // Partial success is still success worth reporting: the admin needs to
  // know exactly which recipients to chase, not just that "the DM failed".
  const detail = failed.map((o) => `${o.label} (${o.error})`).join('; ');
  if (sent.length > 0) {
    return {
      ok: true,
      message: `DM sent to ${sent.map((o) => o.label).join(', ')}. Failed for ${detail}.`,
    };
  }
  return {
    ok: false,
    error: `Couldn't DM ${failed.length === 1 ? 'that user' : 'those users'} — they may not share a server with the bot, or have DMs from server members disabled. ${detail}`,
  };
}

/**
 * True when this clan's underlying Client is logged in and ready. Used
 * by the admin UI to render connection status per clan.
 */
export function isClanBotConnected(clanId: number): boolean {
  const ctx = clans.get(clanId);
  if (!ctx) return false;
  const shared = clients.get(ctx.token);
  return !!shared && shared.client.user !== null;
}

/**
 * Notify the clan's Discord channel that their saved Total Battle
 * session has expired and needs the admin to sign in again. Best-
 * effort: silently no-ops when the bot isn't configured / connected,
 * because the Clans page badge already covers users who reach the
 * admin UI directly. Caller is responsible for only invoking this on
 * the first failure of a streak (see markClanNeedsReauth) so the
 * channel doesn't get pinged once per scan interval.
 */
export async function postReauthRequiredNotice(clanId: number): Promise<void> {
  const ctx = clans.get(clanId);
  if (!ctx || !ctx.channelId) return;

  const shared = clients.get(ctx.token);
  if (!shared || !shared.ready) return;

  try {
    const channel = (await shared.client.channels.fetch(ctx.channelId)) as TextChannel | null;
    if (!channel) return;
    const embed = new EmbedBuilder()
      .setTitle('⚠ Total Battle login expired')
      .setDescription(
        `The saved login session for **${ctx.clanName}** has expired and scans will fail until an admin re-authenticates.\n\n` +
          'Open the **Clans** page in TB Chest Counter and click **Refresh login** to sign back in. Scans will resume on the next cycle.',
      )
      .setColor(0xf0883e)
      .setTimestamp();
    await channel.send({ embeds: [embed] });
  } catch (err) {
    log.warn(`Clan #${clanId}: failed to post re-auth notice: ${String(err)}`);
  }
}

/**
 * Retract the notice above: the saved session has been verified working
 * again, either because an admin re-authenticated or because whatever
 * failed earlier turned out to be transient (a canvas that timed out under
 * memory pressure is indistinguishable from expired cookies at the moment
 * it happens).
 *
 * Posted only on the needs-reauth 1 → 0 transition, so it appears once per
 * streak like the warning it answers. Without it an admin is left chasing an
 * alert for a problem that has already resolved itself.
 *
 * Same best-effort contract: silently no-ops when the bot isn't connected.
 */
export async function postReauthResolvedNotice(clanId: number): Promise<void> {
  const ctx = clans.get(clanId);
  if (!ctx || !ctx.channelId) return;

  const shared = clients.get(ctx.token);
  if (!shared || !shared.ready) return;

  try {
    const channel = (await shared.client.channels.fetch(ctx.channelId)) as TextChannel | null;
    if (!channel) return;
    const embed = new EmbedBuilder()
      .setTitle('✅ Total Battle login is working again')
      .setDescription(
        `The saved login session for **${ctx.clanName}** loaded the game successfully, so no ` +
          're-authentication is needed after all. Scans are running normally — you can ignore the ' +
          'earlier login-expired notice.',
      )
      .setColor(0x3fb950)
      .setTimestamp();
    await channel.send({ embeds: [embed] });
  } catch (err) {
    log.warn(`Clan #${clanId}: failed to post re-auth resolved notice: ${String(err)}`);
  }
}

/**
 * Send a one-off "integration is working" message to the configured
 * channel for one clan. Used by the admin UI's per-clan Test button.
 */
export async function sendClanTestMessage(clanId: number): Promise<{ ok: boolean; error?: string }> {
  const ctx = clans.get(clanId);
  if (!ctx) {
    return { ok: false, error: 'Discord bot is not running for this clan. Enable it and save first.' };
  }
  if (!ctx.channelId) {
    return { ok: false, error: 'No channel ID configured for this clan.' };
  }
  const shared = clients.get(ctx.token);
  if (!shared || !shared.ready) {
    return { ok: false, error: 'Discord client is not connected yet. Try again in a few seconds.' };
  }
  try {
    const channel = (await shared.client.channels.fetch(ctx.channelId)) as TextChannel | null;
    if (!channel) {
      return { ok: false, error: 'Channel not found. Check the channel ID and that the bot has access.' };
    }
    const embed = new EmbedBuilder()
      .setTitle('Discord integration test')
      .setDescription('TB Chest Counter is connected to this channel and will post scan reports here.')
      .setColor(0x3fb950)
      .setTimestamp();
    await channel.send({ embeds: [embed] });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err instanceof Error ? err.message : err) };
  }
}

// ---- Daily digest scheduling (per-clan) ----

function scheduleNextDigest(clanId: number): void {
  const ctx = clans.get(clanId);
  if (!ctx) return;
  if (ctx.digestTimer) {
    clearTimeout(ctx.digestTimer);
    ctx.digestTimer = null;
  }
  // The timer runs every rollover while either digest is on; whether this
  // particular rollover owes the weekly one is decided when it fires.
  if (!ctx.digestEnabled && !ctx.weeklyDigestEnabled) return;
  if (!Number.isFinite(ctx.digestUtcHour) || ctx.digestUtcHour < 0 || ctx.digestUtcHour > 23) {
    log.info(`Clan #${clanId}: digest UTC hour ${ctx.digestUtcHour} out of range — digest disabled`);
    return;
  }

  const now = new Date();
  const target = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    ctx.digestUtcHour, 0, 0, 0,
  ));
  if (target.getTime() <= now.getTime()) {
    target.setUTCDate(target.getUTCDate() + 1);
  }
  const delayMs = target.getTime() - now.getTime();
  log.debug(`Clan #${clanId}: daily digest scheduled for ${target.toISOString()} (in ~${Math.round(delayMs / 60_000)} min)`);

  ctx.digestTimer = setTimeout(async () => {
    ctx.digestTimer = null;
    try {
      // The scheduled instant, not the clock: a timer firing a hair early
      // would otherwise resolve to the previous day's rollover.
      const kinds = digestKindsFor(ctx, target);
      if (kinds.daily || kinds.weekly) await armDigest(clanId, target, kinds);
    } catch (err) {
      log.error(`Clan #${clanId}: daily digest failed: ${String(err)}`);
    }
    scheduleNextDigest(clanId);
  }, delayMs);
}

/**
 * The digests a scheduled rollover owes this clan: the daily one whenever it
 * is on, the weekly one only when the rollover ends the clan's week. The week
 * shape is read fresh rather than cached on the context, so a change on the
 * Week card takes effect from the next rollover without a bot reload.
 */
function digestKindsFor(ctx: ClanCtx, rollover: Date): DigestKinds {
  return {
    daily: ctx.digestEnabled,
    weekly: ctx.weeklyDigestEnabled
      && closedWeekAt(rollover.getTime(), ctx.digestUtcHour, getClanWeekStart(ctx.clanId)) !== null,
  };
}

/**
 * How long a digest waits for its post-rollover scan before it goes out
 * anyway. Two scan intervals, floored at an hour: a scan already running at
 * the rollover doesn't count, so the qualifying one can legitimately finish
 * well over one interval later. Only reached when scanning is paused or
 * keeps failing — a digest a few hours late beats one never sent. The
 * clan's own interval when it has one: each clan scans on its own schedule.
 */
async function digestFallbackMs(clanId: number): Promise<number> {
  const { getGlobalScanIntervalMs } = await import('../data/repositories/app-settings-repo.js');
  const { clanIntervalMs } = await import('../scheduler/scan-due.js');
  const intervalMs = clanIntervalMs(getClanById(clanId)?.scanIntervalMinutes ?? null, getGlobalScanIntervalMs());
  return Math.max(60 * 60 * 1000, intervalMs * 2);
}

/**
 * Queue the digest for the game day that closed at `rollover`, to be sent
 * once the first scan that STARTS after the rollover has completed.
 *
 * Why not send at the rollover itself: chests earned in the last minutes of
 * the game day are still sitting on the Gifts tab until the next scan claims
 * them, and their earn time (effective_at) puts them in the day that just
 * closed. A digest fired at the rollover is therefore short exactly those
 * points, and disagrees with the in-game one-day leaderboard. A scan already
 * in flight at the rollover doesn't qualify — it may have passed the Gifts
 * tab before the day closed.
 *
 * If that scan already happened (a boot catch-up hours after the rollover),
 * this sends immediately.
 *
 * The weekly digest rides the same wait: the closing week's last chests are
 * the same ones the daily digest is waiting on.
 */
async function armDigest(clanId: number, rollover: Date, kinds: DigestKinds): Promise<void> {
  const ctx = clans.get(clanId);
  if (!ctx) return;
  if (ctx.pendingDigest) {
    clearTimeout(ctx.pendingDigest.fallbackTimer);
    ctx.pendingDigest = null;
  }

  if (sessionRepo.hasCompletedScanStartedSince(clanId, rollover.toISOString())) {
    await sendDigestsForRollover(clanId, rollover, kinds);
    return;
  }

  const fallbackMs = await digestFallbackMs(clanId);
  const fallbackTimer = setTimeout(() => {
    const current = clans.get(clanId);
    if (!current?.pendingDigest || current.pendingDigest.rollover.getTime() !== rollover.getTime()) return;
    current.pendingDigest = null;
    log.warn(
      `Clan #${clanId}: no scan completed within ${Math.round(fallbackMs / 60_000)} min of rollover ${rollover.toISOString()} — sending the ${describeKinds(kinds)} without it`,
    );
    void sendDigestsForRollover(clanId, rollover, kinds);
  }, fallbackMs);
  ctx.pendingDigest = { rollover, kinds, fallbackTimer };
  log.info(
    `Clan #${clanId}: rollover ${rollover.toISOString()} reached — ${describeKinds(kinds)} will send after the next completed scan`,
  );
}

function describeKinds(kinds: DigestKinds): string {
  if (kinds.daily && kinds.weekly) return 'daily and weekly digests';
  return kinds.weekly ? 'weekly digest' : 'daily digest';
}

/**
 * Send what one rollover owes, daily first. Each is caught on its own so a
 * failed daily digest never costs the clan its weekly one. A digest switched
 * off while its rollover was pending is dropped here rather than sent.
 */
async function sendDigestsForRollover(clanId: number, rollover: Date, kinds: DigestKinds): Promise<void> {
  const ctx = clans.get(clanId);
  if (!ctx) return;
  if (kinds.daily && ctx.digestEnabled) {
    try {
      await sendDailyDigestForClan(clanId, rollover);
    } catch (err) {
      log.error(`Clan #${clanId}: daily digest failed: ${String(err)}`);
    }
  }
  if (kinds.weekly && ctx.weeklyDigestEnabled) {
    try {
      await sendWeeklyDigestForClan(clanId, rollover);
    } catch (err) {
      log.error(`Clan #${clanId}: weekly digest failed: ${String(err)}`);
    }
  }
}

/**
 * Called by the scan loop after every successful scan. Releases a digest
 * waiting on this clan's first post-rollover scan (see armDigest).
 */
export async function onClanScanCompleted(clanId: number): Promise<void> {
  const ctx = clans.get(clanId);
  const pending = ctx?.pendingDigest;
  if (!ctx || !pending) return;
  if (!sessionRepo.hasCompletedScanStartedSince(clanId, pending.rollover.toISOString())) return;
  clearTimeout(pending.fallbackTimer);
  ctx.pendingDigest = null;
  await sendDigestsForRollover(clanId, pending.rollover, pending.kinds);
}

/**
 * The most recent rollover instant at or before `now`. Mirror of the
 * "next rollover" math in scheduleNextDigest, stepped one day back
 * instead of forward: the game day this instant closes is the one a
 * scheduled digest fired at this rollover would have reported.
 */
function lastRolloverInstant(now: Date, rolloverHour: number): Date {
  const target = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    rolloverHour, 0, 0, 0,
  ));
  if (target.getTime() > now.getTime()) {
    target.setUTCDate(target.getUTCDate() - 1);
  }
  return target;
}

/**
 * Fire a one-off catch-up digest if the most recent rollover elapsed
 * while the process was down and was never digested. Called once per
 * clan after its Discord gateway is ready (a digest can't send before
 * then). Idempotent across boots and safe to call more than once per
 * boot: it re-reads persisted state and bails the moment a send has
 * been recorded for the target game day.
 *
 * Deliberately catches up ONLY the single most recent missed game day.
 * After a multi-day outage the older days are stale and reporting one
 * digest per missed day would flood the channel; the latest completed
 * game day is the one that still matters.
 */
async function catchUpMissedDigest(clanId: number): Promise<void> {
  const ctx = clans.get(clanId);
  // Digest turned off / not configured → nothing to catch up. Debug-only:
  // these are steady config states, not a decision worth an INFO line on
  // every boot of a clan that simply doesn't run digests.
  if (!ctx || (!ctx.digestEnabled && !ctx.weeklyDigestEnabled)) {
    log.debug(`Clan #${clanId}: digest catch-up skipped — digest not enabled`);
    return;
  }
  if (!ctx.channelId) {
    log.debug(`Clan #${clanId}: digest catch-up skipped — no channel configured`);
    return;
  }
  if (!Number.isFinite(ctx.digestUtcHour) || ctx.digestUtcHour < 0 || ctx.digestUtcHour > 23) {
    log.info(`Clan #${clanId}: digest catch-up skipped — rollover hour ${ctx.digestUtcHour} out of range`);
    return;
  }

  const now = new Date();
  const rollover = lastRolloverInstant(now, ctx.digestUtcHour);

  // Re-read persisted state (ClanCtx doesn't carry the last-digest
  // record) so concurrent/repeat calls converge on the DB truth.
  const clan = getClanById(clanId);
  if (!clan) {
    log.warn(`Clan #${clanId}: digest catch-up skipped — clan row not found`);
    return;
  }

  const kinds: DigestKinds = {
    daily: ctx.digestEnabled && dailyDigestOwed(clan, rollover, ctx.digestUtcHour),
    weekly: ctx.weeklyDigestEnabled && weeklyDigestOwed(clan, rollover, ctx.digestUtcHour),
  };
  // Sends now if a post-rollover scan already completed, otherwise waits
  // for one like the scheduled digest does.
  if (kinds.daily || kinds.weekly) await armDigest(clanId, rollover, kinds);
}

/**
 * Whether the daily digest for the game day `rollover` closed was missed.
 *
 * Logs the decision at INFO: this runs once per clan per boot (not per
 * cycle), so a single line is a useful paper trail of exactly why a
 * catch-up did or didn't send — which is what an operator needs when a
 * digest looks missing after a deploy.
 */
function dailyDigestOwed(clan: Clan, rollover: Date, rolloverHour: number): boolean {
  const clanId = clan.id;
  const { gameDayKey } = resolveCompletedGameDay(rollover, rolloverHour);

  // Already reported this game day → nothing to catch up (the common
  // no-op on a routine redeploy where today's digest already went out,
  // or a second call within the same boot after we just sent it).
  if (clan.lastDigestGameDay === gameDayKey) {
    log.info(
      `Clan #${clanId}: digest catch-up not needed — game day ${gameDayKey} already sent (at ${clan.lastDigestAt || 'unknown'})`,
    );
    return false;
  }
  // Never sent a digest at all → this clan has no missed run to replay;
  // the normal scheduler will handle its first one.
  if (!clan.lastDigestAt) {
    log.info(
      `Clan #${clanId}: digest catch-up not needed — no prior digest recorded; leaving the first run to the scheduler (would be game day ${gameDayKey})`,
    );
    return false;
  }
  // The last real send already lands at/after the missed rollover, so
  // that rollover was covered (or a manual/scheduled run beat us to it).
  // This is what stops a routine redeploy — where today's digest already
  // went out — from re-sending it before last_digest_game_day exists.
  if (new Date(clan.lastDigestAt).getTime() >= rollover.getTime()) {
    log.info(
      `Clan #${clanId}: digest catch-up not needed — last digest (${clan.lastDigestAt}) already covers rollover ${rollover.toISOString()}`,
    );
    return false;
  }

  log.info(
    `Clan #${clanId}: daily digest for game day ${gameDayKey} (rollover ${rollover.toISOString()}) ` +
      `was missed while offline (last sent ${clan.lastDigestAt}) — catching up`,
  );
  return true;
}

/**
 * Whether the weekly digest for the week `rollover` closed was missed. Same
 * rules as dailyDigestOwed, and the same single-rollover reach: only a week
 * that ended at the MOST RECENT rollover is caught up, so an outage spanning a
 * week boundary by more than a day drops that week's digest rather than
 * posting "last week" days into the next one.
 */
function weeklyDigestOwed(clan: Clan, rollover: Date, rolloverHour: number): boolean {
  const clanId = clan.id;
  const week = closedWeekAt(rollover.getTime(), rolloverHour, clan.weekStart);
  // An ordinary mid-week rollover: steady state, not worth an INFO line.
  if (!week) return false;

  if (clan.lastWeeklyDigestWeek === week.firstDay) {
    log.info(
      `Clan #${clanId}: weekly digest catch-up not needed — week ${week.firstDay} already sent (at ${clan.lastWeeklyDigestAt || 'unknown'})`,
    );
    return false;
  }
  if (!clan.lastWeeklyDigestAt) {
    log.info(
      `Clan #${clanId}: weekly digest catch-up not needed — no prior weekly digest recorded; leaving the first run to the scheduler (would be week ${week.firstDay})`,
    );
    return false;
  }
  if (new Date(clan.lastWeeklyDigestAt).getTime() >= rollover.getTime()) {
    log.info(
      `Clan #${clanId}: weekly digest catch-up not needed — last weekly digest (${clan.lastWeeklyDigestAt}) already covers rollover ${rollover.toISOString()}`,
    );
    return false;
  }

  log.info(
    `Clan #${clanId}: weekly digest for week ${week.firstDay}–${week.lastDay} (rollover ${rollover.toISOString()}) ` +
      `was missed while offline (last sent ${clan.lastWeeklyDigestAt}) — catching up`,
  );
  return true;
}

function shortenError(err: unknown, max = 200): string {
  const msg = String(err instanceof Error ? err.message : err);
  return msg.length > max ? `${msg.slice(0, max - 1)}…` : msg;
}

/**
 * Resolve the game day a digest should report, given the wall-clock
 * time it actually fired.
 *
 * The digest is scheduled for the rollover hour, but the real fire
 * time drifts — event-loop lag, a late `setTimeout`, NTP nudging the
 * host clock, a suspended/resumed VM. The old logic derived the date
 * straight from a rolling `[now-24h, now)` window, so any drift moved
 * the reported date with it: a fire that landed at 16:55 instead of
 * 17:05 re-reported the *previous* game day, so two daily digests in
 * a row showed the same date with different rosters.
 *
 * Snapping `now` to the NEAREST rollover removes that fragility —
 * anything within ±12h of a rollover resolves to that rollover — and
 * yields a window aligned exactly to one game day, so two fires for
 * the same game day produce byte-identical output instead of a
 * confusing "same date, different leaderboard".
 *
 * Returns the completed game day's [from, to) window and its
 * YYYY-MM-DD key, which matches the site's daily leaderboard label.
 */
function resolveCompletedGameDay(now: Date, rolloverHour: number): {
  fromIso: string;
  toIso: string;
  gameDayKey: string;
} {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const rolloverMs = rolloverHour * 60 * 60 * 1000;
  // Shift so the rollover maps to UTC midnight, round to the nearest
  // day boundary, shift back: the rollover instant closest to `now`.
  const shiftedMs = now.getTime() - rolloverMs;
  const nearestMidnightMs = Math.round(shiftedMs / DAY_MS) * DAY_MS;
  const nearestRolloverMs = nearestMidnightMs + rolloverMs;
  return {
    fromIso: new Date(nearestRolloverMs - DAY_MS).toISOString(),
    toIso: new Date(nearestRolloverMs).toISOString(),
    // Key = shifted-UTC date of the window start, i.e. the day before
    // the snapped rollover's own date.
    gameDayKey: new Date(nearestMidnightMs - DAY_MS).toISOString().slice(0, 10),
  };
}

/**
 * Post (and DM) the daily digest for one clan.
 *
 * `windowRef` selects which game day is reported. Every scheduled path
 * (armDigest, via the rollover timer or the boot catch-up) passes the exact
 * rollover instant, so the window is that day's closed [rollover-24h,
 * rollover) even though the send itself now happens a scan later. Without
 * it the window is resolved from the current clock, snapped to the nearest
 * rollover.
 */
async function sendDailyDigestForClan(clanId: number, windowRef?: Date): Promise<void> {
  const ctx = clans.get(clanId);
  if (!ctx) return;

  // Pre-flight: bail early without recording status. These conditions
  // mean the digest physically can't run (no channel configured, or
  // the gateway isn't connected) — they're not run-time failures of
  // an attempt, so we don't want to overwrite the previous good
  // status with "failed: no channel" every time.
  if (!ctx.channelId) {
    log.info(`Clan #${clanId}: digest fired but no channel ID — skipping`);
    return;
  }
  const shared = clients.get(ctx.token);
  if (!shared || !shared.ready) {
    log.debug(`Clan #${clanId}: digest fired but client not ready — skipping`);
    return;
  }

  const now = new Date();
  const { fromIso, toIso, gameDayKey } = resolveCompletedGameDay(windowRef ?? now, ctx.digestUtcHour);
  const data = chestRepo.getDailyDigestData(fromIso, toIso, clanId);
  log.info(`Clan #${clanId}: digest for game day ${gameDayKey} (window ${fromIso} → ${toIso})`);

  // Channel post and DM are tracked independently. Each step gets
  // its own try/catch so a failure in one doesn't block the other —
  // partial success is real (channel post worked, DM recipient
  // blocked DMs → still useful for everyone in the channel). The
  // outcomes are persisted at the end so the clan card can surface
  // "Last digest: ✓" or "Last digest: ⚠ — <reason>".
  let channelError = '';
  let dmError = '';

  try {
    const channel = (await shared.client.channels.fetch(ctx.channelId)) as TextChannel | null;
    if (!channel) {
      throw new Error(`Channel ${ctx.channelId} not found — check the ID and that the bot has access.`);
    }
    const { loadConfig } = await import('../config/index.js');
    const config = loadConfig();
    const message = formatDailyDigestMessage(data, {
      webExternalUrl: clanPublicUrl(getClanById(clanId), config.webExternalUrl) || undefined,
      gameDayDate: gameDayKey,
    });
    await channel.send({ content: message });
    log.info(
      `Clan #${clanId} digest posted: ${data.totalChests} chests, ${data.totalPoints} pts, ${data.activePlayers} active players, ${data.scanCount} scans`,
    );
  } catch (err) {
    channelError = shortenError(err);
    log.error(`Clan #${clanId}: failed to post daily digest: ${channelError}`);
  }

  if (ctx.digestShareUserIds.length > 0) {
    const text = formatDailyDigestShareText(data, { gameDayDate: gameDayKey });
    const outcomes = await dmDigestToRecipients(shared, ctx, [text]);
    const sent = outcomes.filter((o) => !o.error);
    const failed = outcomes.filter((o) => o.error);
    if (sent.length > 0) {
      log.info(
        `Clan #${clanId} digest shared via DM to ${sent.length}/${outcomes.length} recipient(s): ${sent.map((o) => o.label).join(', ')}`,
      );
    }
    if (failed.length > 0) {
      // One line per failing recipient would burn the 20-entry ring
      // buffer on a bad paste, so the whole batch coalesces into one.
      dmError = shortenError(failed.map((o) => `${o.label}: ${o.error}`).join('; '), 400);
      log.warn(
        `Clan #${clanId}: failed to DM digest to ${failed.length}/${outcomes.length} recipient(s) — ${dmError}`,
      );
    }
  }

  try {
    setClanLastDigestStatus(clanId, {
      at: now.toISOString(),
      gameDay: gameDayKey,
      channelError,
      dmError,
    });
  } catch (err) {
    // Status persistence is best-effort; a DB hiccup here shouldn't
    // mask the digest having actually been delivered.
    log.warn(`Clan #${clanId}: failed to persist digest status: ${String(err)}`);
  }
}

/**
 * Post (and DM) the weekly digest for the week that ended at `rollover`.
 *
 * The week follows the clan's Week setting — Sunday to Sunday, or Tinman to
 * Tinman (6 days) — read at send time. If the setting changed while this was
 * pending so that `rollover` no longer ends a week, nothing is sent: a 6-day
 * window posted under a Sunday clan's name would be a board nobody can find
 * on the site.
 */
async function sendWeeklyDigestForClan(clanId: number, rollover: Date): Promise<void> {
  const ctx = clans.get(clanId);
  if (!ctx) return;
  // Same pre-flight as the daily digest: not run-time failures, so no
  // status is recorded over the previous one.
  if (!ctx.channelId) {
    log.info(`Clan #${clanId}: weekly digest fired but no channel ID — skipping`);
    return;
  }
  const shared = clients.get(ctx.token);
  if (!shared || !shared.ready) {
    log.debug(`Clan #${clanId}: weekly digest fired but client not ready — skipping`);
    return;
  }

  const weekStart = getClanWeekStart(clanId);
  const week = closedWeekAt(rollover.getTime(), ctx.digestUtcHour, weekStart);
  if (!week) {
    log.info(`Clan #${clanId}: rollover ${rollover.toISOString()} no longer ends a ${weekStart} week — weekly digest skipped`);
    return;
  }

  const now = new Date();
  const data = chestRepo.getDailyDigestData(week.from, week.to, clanId);
  log.info(`Clan #${clanId}: weekly digest for ${week.firstDay}–${week.lastDay} (window ${week.from} → ${week.to})`);

  const errors: string[] = [];
  try {
    const channel = (await shared.client.channels.fetch(ctx.channelId)) as TextChannel | null;
    if (!channel) {
      throw new Error(`Channel ${ctx.channelId} not found — check the ID and that the bot has access.`);
    }
    const { loadConfig } = await import('../config/index.js');
    const message = formatWeeklyDigestMessage(data, {
      webExternalUrl: clanPublicUrl(getClanById(clanId), loadConfig().webExternalUrl) || undefined,
      firstDay: week.firstDay,
      lastDay: week.lastDay,
      tinman: isTinmanWeek(weekStart),
    });
    await channel.send({ content: message });
    log.info(
      `Clan #${clanId} weekly digest posted: ${data.totalChests} chests, ${data.totalPoints} pts, ${data.activePlayers} active players`,
    );
  } catch (err) {
    const msg = shortenError(err);
    errors.push(`Channel post failed — ${msg}`);
    log.error(`Clan #${clanId}: failed to post weekly digest: ${msg}`);
  }

  if (ctx.digestShareUserIds.length > 0) {
    const text = formatWeeklyDigestShareText(data, { firstDay: week.firstDay, lastDay: week.lastDay });
    const outcomes = await dmDigestToRecipients(shared, ctx, [text]);
    const failed = outcomes.filter((o) => o.error);
    if (failed.length > 0) {
      const detail = shortenError(failed.map((o) => `${o.label}: ${o.error}`).join('; '), 400);
      errors.push(`DM failed — ${detail}`);
      log.warn(
        `Clan #${clanId}: failed to DM weekly digest to ${failed.length}/${outcomes.length} recipient(s) — ${detail}`,
      );
    }
  }

  try {
    setClanLastWeeklyDigestStatus(clanId, { at: now.toISOString(), week: week.firstDay, error: errors.join(' · ') });
  } catch (err) {
    log.warn(`Clan #${clanId}: failed to persist weekly digest status: ${String(err)}`);
  }
}


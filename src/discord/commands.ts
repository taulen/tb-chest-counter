import { SlashCommandBuilder, MessageFlags, type ChatInputCommandInteraction } from 'discord.js';
import * as chestRepo from '../data/repositories/chest-repo.js';
import * as sessionRepo from '../data/repositories/session-repo.js';
import { formatLeaderboardMessage, createStatsEmbed } from './embeds.js';
import { gameWindow, weekLengthDays, type WeekStart } from '../utils/game-day.js';
import { loadConfig } from '../config/index.js';
import * as memberRepo from '../data/repositories/member-repo.js';
import { getClanById, getClanWeekStart } from '../data/repositories/clan-repo.js';
import { getLinkedMemberId, linkDiscordUser } from '../data/repositories/discord-link-repo.js';
import { resolveWeeklyGoalForWindow } from '../web/routes/leaderboard-handler.js';
import { memberGoalFor, type AwaySpan } from '../utils/weekly-goal.js';
import { getGoalAwaySpan } from '../data/goal-away.js';
import { currentNameSpelling } from '../game-protocol/static-data.js';
import { gameSpelling } from '../game-protocol/name-spelling.js';

export const commands = [
  new SlashCommandBuilder()
    .setName('leaderboard')
    .setDescription('Show leaderboard')
    .addStringOption((opt) =>
      opt.setName('period').setDescription('Time period').addChoices(
        { name: 'Daily', value: 'daily' },
        { name: 'Weekly', value: 'weekly' },
        { name: 'Monthly', value: 'monthly' },
        { name: 'All Time', value: 'all' },
      ),
    ),

  new SlashCommandBuilder()
    .setName('me')
    .setDescription('Your own progress, privately')
    .addStringOption((opt) =>
      opt.setName('player')
        .setDescription('Your in-game name (only needed the first time)')
        .setAutocomplete(true),
    )
    .addStringOption((opt) =>
      opt.setName('period').setDescription('Time period').addChoices(
        { name: 'Daily', value: 'daily' },
        { name: 'Weekly', value: 'weekly' },
        { name: 'Monthly', value: 'monthly' },
        { name: 'All Time', value: 'all' },
      ),
    ),

  new SlashCommandBuilder()
    .setName('status')
    .setDescription('Show scanner status'),
];

export async function handleCommand(
  interaction: ChatInputCommandInteraction,
  allowedChannelId: string,
  clanId: number,
): Promise<void> {
  // Hard-gate all commands to the configured scan-report channel so the
  // clan's general chat doesn't fill up with stats queries. If the operator
  // hasn't configured a channel at all (allowedChannelId empty), fall
  // through and allow anywhere — otherwise they'd have a dead bot with no
  // way to test it. The denial is ephemeral (flag 1 << 6) so only the
  // invoking user sees it — no embarrassing "wrong channel" call-outs in
  // public.
  if (allowedChannelId && interaction.channelId !== allowedChannelId) {
    await interaction.reply({
      content: `This command can only be used in <#${allowedChannelId}>.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  switch (interaction.commandName) {
    case 'leaderboard': {
      const period = interaction.options.getString('period') || 'weekly';
      // GAME periods, the same ones the site draws. This used to subtract a
      // fixed number of milliseconds from now — a rolling 168 hours for
      // "weekly" — so the bot answered with a different board from the one
      // anybody comparing it against the website was looking at, and the
      // difference moved every hour.
      const window = gameWindow(
        period, 0, loadConfig().gameDayRolloverUtcHour, getClanWeekStart(clanId),
      );
      const leaderboard = chestRepo.getLeaderboard(
        clanId, window?.from, window?.to, { limit: 25 },
      );
      const message = formatLeaderboardMessage(leaderboard, period);
      await interaction.reply({ content: message });
      break;
    }

    case 'me': {
      // Ephemeral throughout. The whole point is that somebody can check
      // whether they are behind without doing it in front of the clan.
      const period = interaction.options.getString('period') || 'weekly';
      const named = interaction.options.getString('player');

      let memberId = named
        ? memberRepo.findMemberByName(named, clanId, currentNameSpelling())?.id ?? null
        : getLinkedMemberId(clanId, interaction.user.id);

      if (named && memberId === null) {
        await interaction.reply({
          content: `I can't find a player called **${named}** in this clan. Start typing and pick from the list — the name has to match what the scanner reads in-game.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      if (memberId === null) {
        await interaction.reply({
          content: 'I don\'t know who you are yet. Run `/me player:<your in-game name>` once and I\'ll remember it.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      // Only remember it once it has actually resolved, so a typo never
      // overwrites a good link.
      if (named) linkDiscordUser(clanId, interaction.user.id, memberId);

      const rollover = loadConfig().gameDayRolloverUtcHour;
      const weekStart = getClanWeekStart(clanId);
      const win = gameWindow(period, 0, rollover, weekStart);
      const board = chestRepo.getLeaderboard(clanId, win?.from, win?.to, {
        includeAllMembers: true,
      });
      const idx = board.findIndex((e) => e.memberId === memberId);
      const me = idx >= 0 ? board[idx] : null;
      const name = me?.memberName ?? memberRepo.getMemberById(memberId, clanId)?.name ?? 'You';

      const clan = getClanById(clanId);
      // The goal for THIS window: a month that straddles a raise is priced at
      // the blend of its weeks' goals, as the site prices it.
      const weeklyGoal = resolveWeeklyGoalForWindow(clan, period, 0, rollover);
      await interaction.reply({
        content: formatMeMessage({
          name,
          period,
          rank: idx >= 0 ? idx + 1 : null,
          total: board.length,
          points: me?.totalPoints ?? 0,
          chests: me?.totalChests ?? 0,
          above: idx > 0 ? board[idx - 1] : null,
          below: idx >= 0 && idx < board.length - 1 ? board[idx + 1] : null,
          weeklyGoal,
          weekStart,
          win,
          // A member who joined partway is held to their own share of the goal.
          away: getGoalAwaySpan(clanId, memberId),
        }),
        flags: MessageFlags.Ephemeral,
      });
      break;
    }

    case 'status': {
      const stats = sessionRepo.getScanStats(clanId);
      const embed = createStatsEmbed(stats);
      await interaction.reply({ embeds: [embed] });
      break;
    }
  }
}

/**
 * Days the scaled goal is priced at, mirroring goalDaysForPeriod in
 * lib/leaderboard-render.js. A week is 7 days, or 6 Tinman to Tinman.
 */
function goalDaysForPeriod(period: string, weekStart: WeekStart): number {
  if (period === 'weekly') return weekLengthDays(weekStart);
  return ({ daily: 1, monthly: 30, yearly: 365 } as Record<string, number>)[period] ?? 0;
}

/**
 * Autocomplete for /me's `player` option.
 *
 * Off the active roster, prefix-then-substring matched, and hard-capped at 25 —
 * Discord rejects the whole response above that, so a clan with a long roster
 * would get an autocomplete that silently does nothing rather than a short list.
 *
 * A name the game re-spells outside Russian (name-spelling.ts) matches either
 * way and is offered as both — "Фолладор (Follador)" — since a Discord reader
 * may know them by either; the value stays the stored name.
 */
export function autocompleteMembers(clanId: number, typed: string): Array<{ name: string; value: string }> {
  const needle = typed.trim().toLowerCase();
  const spelling = currentNameSpelling();
  const roster = memberRepo.getAllMembers(true, clanId).map((m) => {
    const latin = gameSpelling(m.name, spelling);
    return { m, latin: latin !== m.name ? latin : null };
  });
  const starts = (x: (typeof roster)[number]): boolean => x.m.name.toLowerCase().startsWith(needle) || !!x.latin?.toLowerCase().startsWith(needle);
  const matches = needle
    ? roster.filter((x) => x.m.name.toLowerCase().includes(needle) || !!x.latin?.toLowerCase().includes(needle))
      // Names that START with what was typed are what the user meant; the rest
      // are a fallback for someone searching a fragment.
      .sort((a, b) => (starts(a) ? 0 : 1) - (starts(b) ? 0 : 1) || a.m.name.localeCompare(b.m.name))
    : [...roster].sort((a, b) => a.m.name.localeCompare(b.m.name));
  return matches.slice(0, 25).map(({ m, latin }) => ({ name: (latin ? `${m.name} (${latin})` : m.name).slice(0, 100), value: m.name }));
}

/**
 * The /me reply. A plain code block, not an embed: embeds render at roughly a
 * quarter width with a 40-column cap on code, which is not enough for an
 * aligned figure and a name on the same line.
 */
function formatMeMessage(o: {
  name: string;
  period: string;
  rank: number | null;
  total: number;
  points: number;
  chests: number;
  above: { memberName: string; totalPoints: number } | null;
  below: { memberName: string; totalPoints: number } | null;
  weeklyGoal: number | null;
  weekStart: WeekStart;
  /** The window on screen; null for all time. */
  win?: { from: string; to: string } | null;
  /** The member's time out of the clan before this stint (data/goal-away.ts). */
  away?: AwaySpan | null;
}): string {
  const periodLabel = o.period === 'all' ? 'all time' : `this ${
    { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }[o.period] ?? o.period}`;

  const lines: string[] = [
    `${o.name} — ${periodLabel}`,
    '',
    `Points   ${o.points.toLocaleString()}`,
    `Chests   ${o.chests.toLocaleString()}`,
  ];

  if (o.rank !== null) lines.push(`Rank     #${o.rank} of ${o.total}`);

  // The gap, not the rank. "#9 of 47" changes nobody's evening; "340 behind
  // Karnak" is a knowable number of chests.
  if (o.above) {
    lines.push(`         ${(o.above.totalPoints - o.points).toLocaleString()} behind ${o.above.memberName}`);
  }
  if (o.below && o.points > o.below.totalPoints) {
    lines.push(`         ${(o.points - o.below.totalPoints).toLocaleString()} ahead of ${o.below.memberName}`);
  }

  // All Time gets no goal: there is no period length to scale the target by,
  // so any number painted against it would be arbitrary.
  const days = goalDaysForPeriod(o.period, o.weekStart);
  if (o.weeklyGoal && days) {
    const windowTarget = Math.round((o.weeklyGoal / weekLengthDays(o.weekStart)) * days);
    // Their own goal: only the time they were in the clan (the site's rule).
    const own = o.win
      ? memberGoalFor(windowTarget, Date.parse(o.win.from), Date.parse(o.win.to), o.away ?? null, null)
      : { goal: windowTarget, partial: false };
    const target = own.goal;
    if (target) {
      const short = target - o.points;
      const note = own.partial ? ' (since you joined)' : '';
      lines.push('');
      lines.push(short > 0
        ? `Goal     ${target.toLocaleString()} — ${short.toLocaleString()} to go${note}`
        : `Goal     ${target.toLocaleString()} — met${note}`);
    }
  }

  return ['```', ...lines, '```'].join('\n');
}

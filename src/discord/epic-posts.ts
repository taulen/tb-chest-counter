/**
 * New epics posted to Discord (the epic watch, docs/kingdom-epics.md). Opt-in
 * per clan: Clans → Integrations → Discord → "Post new epics", with a channel
 * of its own (blank = the clan's Discord channel).
 *
 *  - Each epic of the clan's kingdom once, as an embed: what it is, where
 *    (the game's own K:/X:/Y: form, so it can be typed into the map search),
 *    when it appeared and ends, its points, chests and stacks.
 *  - Only epics announced since the switch went on, and none older than
 *    FRESH_MS (a bot that was down doesn't post a day of dead epics), none
 *    already gone.
 *  - Run by the epic watch's tick (every 30 s, right after the map read, so
 *    the post carries its end and health) and when the bot connects or its
 *    settings are saved. Oldest first, at most BATCH a run.
 *  - The title links to the site's Epics page (the clan's public address, else
 *    WEB_EXTERNAL_URL; no link when neither is set), the stack alert's too.
 *  - Recorded only once Discord took it; a failed post is tried again after
 *    5, 10, 20… min (the announcements' back-off), the clan's later epics
 *    waiting behind it so the channel stays in order. Saving the Discord
 *    settings starts the tries over.
 *
 * Never throws.
 */
import { EmbedBuilder } from 'discord.js';
import {
  listEpicAlertCandidates, listEpicsToPost, markEpicAlertsFailed, markEpicPosted, markEpicPostFailed, markEpicsAlerted,
  setClanEpicPostStatus, typicalEarlyLifetimes, type EpicAlertCandidate, type KingdomEpicRow,
} from '../data/repositories/kingdom-epic-repo.js';
import type { BattleData } from '../game-protocol/battle-data.js';
import { loadBattleData } from '../data/battle-data.js';
import { epicEnds, epicState, epicTarget } from '../game-protocol/kingdom-epics.js';
import { resolveEntries } from '../utils/log-buffer.js';
import { childLogger } from '../utils/logger.js';
import { MAX_ATTEMPTS, retryDelayMs } from './announcement-posts.js';

const log = childLogger('discord');

/** Epics a run posts at most (the rest follow on the next tick). */
export const BATCH = 5;
/** An epic announced longer ago than this is no longer posted. */
export const FRESH_MS = 2 * 3600_000;
/** The site's accent gold (--accent-gold). */
const EPIC_COLOR = 0xf0c040;
/** Discord's limit on an embed's description. */
const DESCRIPTION_MAX = 4096;

export function epicPostWarningKey(clanId: number): string {
  return `discord-epics:clan:${clanId}`;
}

/**
 * The Epics page on the site at `base` (clanPublicUrl), for the posts' title
 * link; undefined unless `base` is an http(s) address — setURL throws on
 * anything else, and a post must not fail over its link.
 */
export function epicsPageUrl(base: string): string | undefined {
  const b = base.trim().replace(/\/+$/, '');
  try {
    const u = new URL(b);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
  } catch {
    return undefined;
  }
  return `${b}/#epics`;
}

/** 50 000 000 → "50M", 1 600 000 000 → "1.6B", 825 000 000 → "825M". */
export function compactNumber(n: number): string {
  const units: Array<[number, string]> = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
  for (const [v, s] of units) {
    if (Math.abs(n) >= v) {
      const x = n / v;
      return `${x >= 100 ? Math.round(x) : Number(x.toFixed(1))}${s}`;
    }
  }
  return String(Math.round(n));
}

export interface EpicForDiscord {
  epic: KingdomEpicRow;
  /** When it leaves the map (unix s) and whether that is its kind's usual early end, not the game's expiry. */
  endsAt?: number | null;
  endsEstimated?: boolean;
  /** The epic's name as the game's files give it (English). */
  name: string;
  points?: number;
  pointsLeft?: number;
  chests?: number;
  chestsLeft?: number;
  stacksTotal?: number;
}

/** What the post says about an epic, from the store and the game's files. */
export function describeEpic(epic: KingdomEpicRow): EpicForDiscord {
  const data = loadBattleData();
  const target = data ? epicTarget(data, epic.staticId) : null;
  const ends = epicEnds(epic, typicalEarlyLifetimes(epic.realm, Date.now()).get(epic.staticId));
  const out: EpicForDiscord = {
    epic, name: target?.name ?? `Epic ${epic.staticId}`,
    endsAt: ends.endsAt !== null ? Math.floor(ends.endsAt / 1000) : null, endsEstimated: ends.endsEstimated,
  };
  if (!target) return out;
  out.points = target.reward?.points;
  out.chests = target.reward?.chests;
  out.stacksTotal = target.army.length;
  if (data && epic.army) {
    const s = epicState(epic.army, target, data.units);
    if (s) {
      out.pointsLeft = s.pointsLeft;
      out.chestsLeft = s.chestsLeft;
    }
  }
  return out;
}

/** The embed for one new epic. `test` marks the settings page's test post; `url` (the Epics page) links the title. */
export function epicEmbed(e: EpicForDiscord, clanName: string, opts: { test?: boolean; url?: string } = {}): EmbedBuilder {
  const { epic } = e;
  const appeared = Math.floor((epic.createdAt ? epic.createdAt * 1000 : epic.postedAt) / 1000);
  const endsAt = e.endsAt !== undefined ? e.endsAt : epic.expiresAt;
  const ends = endsAt ? ` · ends ${e.endsEstimated ? 'about ' : ''}<t:${endsAt}:R>` : '';
  const lines = [`**K:${epic.realm} X:${epic.x} Y:${epic.y}**`, `Appeared <t:${appeared}:R>${ends}`];
  const embed = new EmbedBuilder()
    .setTitle(`⚔️ ${e.name}`)
    .setDescription(lines.join('\n'))
    .setColor(EPIC_COLOR)
    .setFooter({ text: opts.test ? `${clanName} · epic watch · test post` : `${clanName} · epic watch` })
    .setTimestamp(new Date(epic.postedAt));
  if (opts.url) embed.setURL(opts.url);
  const fields: Array<{ name: string; value: string; inline: boolean }> = [];
  if (e.points) {
    fields.push({
      name: 'Points',
      value: e.pointsLeft !== undefined && e.pointsLeft < e.points ? `${compactNumber(e.pointsLeft)} / ${compactNumber(e.points)}` : compactNumber(e.points),
      inline: true,
    });
  }
  if (e.chests) {
    fields.push({
      name: 'Chests',
      value: e.chestsLeft !== undefined && e.chestsLeft < e.chests ? `${e.chestsLeft} / ${e.chests}` : String(e.chests),
      inline: true,
    });
  }
  if (e.stacksTotal) {
    const alive = epic.stacksAlive ?? e.stacksTotal;
    fields.push({ name: 'Stacks', value: `${alive} / ${e.stacksTotal}`, inline: true });
  }
  if (fields.length) embed.addFields(fields);
  return embed;
}

export interface EpicPostDeps {
  /** Post one epic; throws when Discord didn't take it. */
  send: (e: EpicForDiscord) => Promise<void>;
  now?: () => number;
}

const running = new Set<number>();

export function resetEpicPostsForTests(): void {
  running.clear();
}

const shorten = (err: unknown, max = 200): string => {
  const msg = String(err instanceof Error ? err.message : err);
  return msg.length > max ? `${msg.slice(0, max - 1)}…` : msg;
};

/**
 * Post the kingdom's epics the clan hasn't posted, announced since `sinceS`
 * (unix s), oldest first. Stops at the first one waiting out a failure or
 * failing now. Never throws.
 */
export async function postNewEpics(clanId: number, realm: number, sinceS: number, deps: EpicPostDeps): Promise<{ posted: number; error: string | null }> {
  if (running.has(clanId)) return { posted: 0, error: null };
  running.add(clanId);
  const now = deps.now ?? Date.now;
  let posted = 0;
  try {
    const t = now();
    for (const p of listEpicsToPost(clanId, realm, sinceS * 1000, t - FRESH_MS, Math.floor(t / 1000), MAX_ATTEMPTS, BATCH)) {
      if (p.attempts > 0 && p.triedAt !== null && now() - p.triedAt < retryDelayMs(p.attempts)) break;
      try {
        await deps.send(describeEpic(p.epic));
      } catch (err) {
        const error = shorten(err);
        const attempts = markEpicPostFailed(clanId, p.epic.id, now());
        const gaveUp = attempts >= MAX_ATTEMPTS;
        const status = gaveUp ? `${error} (gave up after ${attempts} tries)` : error;
        setClanEpicPostStatus(clanId, { at: new Date(now()).toISOString(), error: status });
        log.warn(
          { resolveKey: epicPostWarningKey(clanId) },
          `Clan #${clanId}: epic ${p.epic.staticId} at ${p.epic.realm}:${p.epic.x}:${p.epic.y} not posted to Discord (try ${attempts} of ${MAX_ATTEMPTS}${gaveUp ? ', giving up' : ''}): ${error}`,
        );
        return { posted, error: status };
      }
      markEpicPosted(clanId, p.epic.id, new Date(now()).toISOString());
      setClanEpicPostStatus(clanId, { at: new Date(now()).toISOString(), error: '' });
      posted++;
    }
    if (posted) {
      resolveEntries(epicPostWarningKey(clanId));
      log.info(`Clan #${clanId}: ${posted} new epic${posted === 1 ? '' : 's'} posted to Discord`);
    }
    return { posted, error: null };
  } catch (err) {
    log.warn({ noAlert: true }, `Clan #${clanId}: epics not posted to Discord this time: ${String(err)}`);
    return { posted, error: null };
  } finally {
    running.delete(clanId);
  }
}

// ── Stack alerts ─────────────────────────────────────────────────────────────
//
// What most players want is to hit an epic once it has lost stacks (the user,
// Dec 19 2026). With the clan's switch on, each epic is posted once, the first
// time a read sees it with the clan's target — `drop` stacks fewer than it
// started with (1 = the first stack lost) — in the alerts channel. That came
// seconds before the epic died (the first live alert: 3 of 4 stacks, 19 %
// left), so it can come early: with `earlyPct` set, an epic one stack short of
// the target is posted once the next stack to go is down to that share of its
// units (epicState's weakestStack). Each epic is still posted once. Epics that
// reach it together go out in one message (at most ALERT_LINES; the rest
// follow on the next tick). A failed message backs off like the others; a
// settings save starts it over.

/** Epics one alert lists at most. */
export const ALERT_LINES = 20;

/** The clan's stack target. */
export interface StackTarget {
  /** Stacks fewer than the epic started with (1 = the first stack lost). */
  drop: number;
  /** Also post an epic one stack short of `drop` once its next stack is down to this % of its units; 0 = off. */
  earlyPct: number;
}

export interface StackAlertLine {
  epic: KingdomEpicRow;
  name: string;
  alive: number;
  total: number;
  /** The next stack to go: the share (0–1) of its units it has left. */
  nextStack?: number;
  /** Posted early: one stack short of the target, the next one nearly gone. */
  early: boolean;
  pointsLeft?: number;
  points?: number;
  chestsLeft?: number;
  chests?: number;
}

/**
 * The epics among `candidates` at the clan's stack target: alive ≤ total −
 * drop (and still alive), or — early — alive = total − drop + 1 with the next
 * stack down to `earlyPct` % of its units.
 */
export function epicsAtStackTarget(
  candidates: EpicAlertCandidate[], data: BattleData, want: StackTarget,
): Array<EpicAlertCandidate & { line: StackAlertLine }> {
  const out: Array<EpicAlertCandidate & { line: StackAlertLine }> = [];
  for (const c of candidates) {
    const target = epicTarget(data, c.epic.staticId);
    const alive = c.epic.stacksAlive;
    if (!target || alive === null || alive <= 0) continue;
    const total = target.army.length;
    const s = c.epic.army ? epicState(c.epic.army, target, data.units) : null;
    const reached = alive <= total - want.drop;
    const early = !reached && want.earlyPct > 0 && alive === total - want.drop + 1
      && s?.weakestStack !== undefined && s.weakestStack <= want.earlyPct / 100;
    if (!reached && !early) continue;
    out.push({
      ...c,
      line: {
        epic: c.epic, name: target.name, alive, total, nextStack: s?.weakestStack, early,
        points: target.reward?.points, pointsLeft: s?.pointsLeft, chests: target.reward?.chests, chestsLeft: s?.chestsLeft,
      },
    });
  }
  return out;
}

/** A stack's share as the line shows it: whole percent, "<1%" for a sliver. */
function stackShare(share: number): string {
  return share > 0 && share < 0.005 ? '<1%' : `${Math.round(share * 100)}%`;
}

/** One message for every epic that reached the target: name, location, stacks, points and chests left; `url` (the Epics page) links the title. */
export function stackAlertEmbed(
  lines: StackAlertLine[], realm: number, drop: number, clanName: string, atMs: number, opts: { url?: string } = {},
): EmbedBuilder {
  const n = lines.length;
  const down = `down ${drop} stack${drop === 1 ? '' : 's'}`;
  const title = lines.some((l) => l.early)
    ? `🎯 ${n} epic${n === 1 ? '' : 's'} ${down} or about to be in K${realm}`
    : `🎯 ${n} epic${n === 1 ? '' : 's'} ${down} or more in K${realm}`;
  const body = lines.map((l) => {
    const stacks = `${l.alive} of ${l.total} stacks`;
    const parts = [`**${l.name}**`, `K:${l.epic.realm} X:${l.epic.x} Y:${l.epic.y}`,
      // "weakest stack", not "next at": that read as the next chest's mark (the user, Dec 19 2026).
      l.nextStack !== undefined && l.nextStack < 0.995 ? `${stacks} · weakest stack: ${stackShare(l.nextStack)} left` : stacks];
    if (l.points && l.pointsLeft !== undefined) parts.push(`${compactNumber(l.pointsLeft)} / ${compactNumber(l.points)} points`);
    if (l.chests && l.chestsLeft !== undefined) parts.push(`${l.chestsLeft}/${l.chests} chests`);
    return parts.join(' · ');
  }).join('\n');
  const embed = new EmbedBuilder()
    .setTitle(title)
    .setDescription(body.length > DESCRIPTION_MAX ? `${body.slice(0, DESCRIPTION_MAX - 1)}…` : body)
    .setColor(EPIC_COLOR)
    .setFooter({ text: `${clanName} · epic watch` })
    .setTimestamp(new Date(atMs));
  if (opts.url) embed.setURL(opts.url);
  return embed;
}

export interface StackAlertDeps {
  /** Post the message; throws when Discord didn't take it. */
  send: (embed: EmbedBuilder) => Promise<void>;
  now?: () => number;
  /** The game's files; default the newest battle-data.json. */
  data?: BattleData | null;
  /** The site's Epics page (epicsPageUrl), linked from the title. */
  pageUrl?: string;
}

const alerting = new Set<number>();

/** Post the clan's stack alert for the kingdom's epics newly at its target. Never throws. */
export async function postStackAlerts(
  clanId: number, realm: number, want: StackTarget, clanName: string, deps: StackAlertDeps,
): Promise<{ posted: number; error: string | null }> {
  if (alerting.has(clanId)) return { posted: 0, error: null };
  alerting.add(clanId);
  const now = deps.now ?? Date.now;
  try {
    const data = deps.data !== undefined ? deps.data : loadBattleData();
    if (!data) return { posted: 0, error: null };
    const due = epicsAtStackTarget(listEpicAlertCandidates(clanId, realm, Math.floor(now() / 1000), MAX_ATTEMPTS), data, want);
    if (!due.length) return { posted: 0, error: null };
    // They go together, so they wait together: any still backing off holds the message.
    if (due.some((d) => d.attempts > 0 && d.triedAt !== null && now() - d.triedAt < retryDelayMs(d.attempts))) return { posted: 0, error: null };
    const batch = due.slice(0, ALERT_LINES);
    const ids = batch.map((d) => d.epic.id);
    try {
      await deps.send(stackAlertEmbed(batch.map((d) => d.line), realm, want.drop, clanName, now(), { url: deps.pageUrl }));
    } catch (err) {
      const error = shorten(err);
      const attempts = markEpicAlertsFailed(clanId, ids, now());
      setClanEpicPostStatus(clanId, { at: new Date(now()).toISOString(), error });
      log.warn(
        { resolveKey: epicPostWarningKey(clanId) },
        `Clan #${clanId}: stack alert for ${ids.length} epic${ids.length === 1 ? '' : 's'} not posted to Discord (try ${attempts} of ${MAX_ATTEMPTS}): ${error}`,
      );
      return { posted: 0, error };
    }
    markEpicsAlerted(clanId, ids, new Date(now()).toISOString());
    setClanEpicPostStatus(clanId, { at: new Date(now()).toISOString(), error: '' });
    resolveEntries(epicPostWarningKey(clanId));
    log.info(`Clan #${clanId}: stack alert posted to Discord (${ids.length} epic${ids.length === 1 ? '' : 's'})`);
    return { posted: ids.length, error: null };
  } catch (err) {
    log.warn({ noAlert: true }, `Clan #${clanId}: stack alerts not posted this time: ${String(err)}`);
    return { posted: 0, error: null };
  } finally {
    alerting.delete(clanId);
  }
}

export function resetStackAlertsForTests(): void {
  alerting.clear();
}

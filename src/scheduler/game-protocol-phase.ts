/**
 * Game protocol capture — the first half of every clan's scan.
 *
 * Reads what the game server itself reports for the clan and stores it
 * (migration v102):
 *
 *   - the clan record: members (role, joined) and BOTH gift tabs, read before
 *     the scan claims anything;
 *   - every member's player record: name, might, hero level, city level, VIP,
 *     Gold Pass, current hero;
 *   - the Clan Capital ledger (~two weeks, stored by entry id).
 *
 * The scan (protocol-scan.ts) then records and claims the gifts on the same
 * session. This never throws out of its call site: a failure is a logged,
 * recorded outcome and the next cycle tries again. A definite logout flags the
 * clan for re-authentication. See docs/game-protocol.md.
 */
import path from 'path';
import { childLogger } from '../utils/logger.js';
import { clanDataDir, clanStorageStatePath } from '../config/clan-paths.js';
import { GameClient, GameProtocolError, SessionExpiredError, SessionLoggedOutError, WrongAccountError } from '../game-protocol/client.js';
import { getClanScanAccount } from '../data/repositories/scan-account-repo.js';
import { noteSessionHealthy, noteSessionLoggedOut } from './session-health.js';
import { loadGameNames, type GameNames } from '../game-protocol/static-data.js';
import type { Frame, Wire } from '../game-protocol/codec.js';
import {
  parseCapitalBorder,
  parseCityRecord,
  parseClanCapital,
  parseClanMedals,
  parseClanRanking,
  parseClanSummaries,
  CLAN_RANKING_KINDS,
  type ClanSummary,
  parseClanRecord,
  parseClanStats,
  parseEventList,
  parseEventRatingScopes,
  isEventRunning,
  parseLedger,
  parseMapCities,
  parseMapObjects,
  parsePlayers,
  plainWire,
  rankIn,
  splitCityReply,
  tileOf,
  tilesWithin,
  type CityRecord,
  type ClanRecord,
  type LedgerEntry,
  type PlayerRecord,
} from '../game-protocol/messages.js';
import { readEventStandings } from './event-read.js';
import { readOlympusMatchup } from './olympus-read.js';
import { isMatchupRankedRun, OLYMPUS_EVENT_TYPE } from '../game-protocol/olympus.js';
import { DARK_OMENS_EVENT_TYPE, darkOmensSubEvent } from '../game-protocol/dark-omens.js';
import { TilePlan } from './map-plan.js';
import { ANCIENTS_TREASURE_EVENT_TYPE } from '../game-protocol/ancients.js';
import { listRunsOfType, newestEventRun } from '../data/repositories/game-event-repo.js';
import {
  getClanInfo,
  getClanTechs,
  hasClanTechs,
  latestArchivedClanObject,
  saveClanInfo,
  saveClanMedals,
  saveClanStats,
  saveClanTechs,
  saveClanTreasury,
  saveClanRanking,
  type RankingEntry,
} from '../data/repositories/game-clan-repo.js';
import {
  rawCitiesMissingData,
  rawSnapshotsOldestFirst,
  pruneRawSnapshots,
  saveArtifacts,
  saveCaptainEquipment,
  saveCaptains,
  saveHeroEntryFromArchive,
  getParseMarker,
  setParseMarker,
  finishCaptureRun,
  hasRawSnapshot,
  saveCitySnapshot,
  updateCityDragon,
  updateCitySpeeds,
  updateCityStats,
  updateCityCrypts,
  vipAt,
  clanTechLevelsAt,
  saveGifts,
  saveLedger,
  saveCityStatuses,
  markVaultsGone,
  saveMapObjects,
  vaultsSeenSince,
  savePlayers,
  saveRawSnapshot,
  saveTechs,
  saveTitles,
  startCaptureRun,
  type MapObjectRow,
  type NamedGift,
} from '../data/repositories/game-protocol-repo.js';
import { syncMembersFromGame } from '../game-protocol/member-sync.js';
import { artifactsFromEffects } from '../game-protocol/artifacts.js';
import { citySpeeds } from '../game-protocol/city-speeds.js';
import { cityStats } from '../game-protocol/city-stats.js';
import { cryptCity } from '../game-protocol/crypts.js';
import { activeVipLevel, cityActivity } from '../game-protocol/city-activity.js';
import { captainEquipment, HERO_ENTRY_ID } from '../game-protocol/equipment.js';
import { currentGameDate } from '../utils/game-day.js';
import { READ_GAP, requestGap } from '../utils/request-gap.js';
import { loadTechTrees } from '../game-protocol/tech-trees.js';
import {
  CLAN_OBJECT_TYPES,
  altarView,
  parseClanMines,
  parseClanObject,
  type GameClanBuildings,
} from '../game-protocol/clan-buildings.js';
import { hasClanObjects, saveClanObjects, type ClanObjectInput } from '../data/repositories/game-clan-buildings-repo.js';

const log = childLogger('game-protocol');

/** The saved login signed in to a different game clan than the one this clan was read as before. */
export class WrongClanLoginError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WrongClanLoginError';
  }
}

/** Player lookups per request; the game client itself asks for ~90 at a time. */
const PLAYER_BATCH = 100;

export interface GameProtocolOutcome {
  ok: boolean;
  /** The saved website session is logged out (already recorded as needing re-auth). */
  loggedOut?: boolean;
  /** Recorded as needing re-auth (logged out, or the login is another account / clan): the System entry is that one. */
  needsReauth?: boolean;
  members?: number;
  giftEntries?: number;
  newGifts?: number;
  ledgerNew?: number;
  error?: string;
}

/** What a capture read, for callers that act on it (the protocol scan claims on the same session). */
export interface CaptureData {
  client: GameClient;
  names: GameNames;
  record: ClanRecord;
  byId: Map<number, PlayerRecord>;
  gifts: NamedGift[];
  ledger: LedgerEntry[];
  gameDate: string;
  /** game player id → our member id (after member sync). */
  memberIds: Map<number, number>;
}

/** The only session this scan may use is gone, and signing in would end the one someone plays on. */
export class NoSessionToReuseError extends Error {}

export interface ScanSessionOptions {
  /** A session still kept (the last scan's, or the login bridge's): used when the game still takes it. */
  reuse?: GameClient;
  /** Never sign in (someone plays on the account in the login bridge): NoSessionToReuseError instead. */
  mustReuse?: boolean;
  /** Right before a sign-in, which ends every other session on the account. */
  beforeSignIn?: () => Promise<void>;
}

/**
 * The game session a scan runs on, with the clan's record read on it: the live
 * one when there is one, a sign-in only when there isn't (Jan 2 2027, user:
 * "re-use existing active session whenever we can"). A sign-in ends whatever
 * else plays on the account. After a sign-in elsewhere the game still answers
 * some asks on the old session, never the event service's (docs/game-protocol.md
 * "Session is expired"), so that one is asked first: a half-dead session would
 * scan without the events' points.
 */
export async function openScanSession(
  clanId: number, opts: ScanSessionOptions,
): Promise<{ client: GameClient; clanFrame: Frame; reused: boolean }> {
  if (opts.reuse) {
    const client = opts.reuse;
    try {
      const run = newestEventRun(clanId);
      if (run) {
        await client.eventProgress(run.eventType, run.run).catch((err: unknown) => {
          // No header for this run is an answer too; a refused session is not.
          if (err instanceof SessionExpiredError || !(err instanceof GameProtocolError)) throw err;
        });
      }
      const clanFrame = await client.clanRecord();
      if (!parseClanRecord(clanFrame)?.members.length) throw new Error('it returned no member list');
      log.info(`Clan #${clanId}: scanning on the game session still open (${Math.round((Date.now() - client.signedInAt) / 60_000)} min old), no sign-in`);
      return { client, clanFrame, reused: true };
    } catch (err) {
      log.info(`Clan #${clanId}: the kept game session can't be scanned on${opts.mustReuse ? '' : ', signing in'}: ${String(err instanceof Error ? err.message : err)}`);
    }
  }
  if (opts.mustReuse) throw new NoSessionToReuseError("the login bridge's game session can't be used");
  await opts.beforeSignIn?.();
  const client = await GameClient.connect({
    storageStatePath: clanStorageStatePath(clanId),
    // The account this clan is scanned with: a login that now signs in as
    // another one stops before any token is presented (client.ts).
    expectSuid: getClanScanAccount(clanId),
    deviceFile: path.join(clanDataDir(clanId), 'game-device.json'),
  });
  noteSessionHealthy(clanId, 'the game capture signed in with the saved session');
  return { client, clanFrame: await client.clanRecord(), reused: false };
}

/**
 * The part of a scan that has to come before claiming: a session, the clan
 * record (members + gifts), player records, the ledger, member sync. The
 * slower collection (cities, map tiles, raw archive — collectCaptureExtras)
 * runs after the chests are opened, so a daily city pass or a backfill never
 * holds them up.
 */
export async function runGameProtocolCapture(
  clanId: number,
  opts: { rolloverUtcHour: number } & ScanSessionOptions,
): Promise<GameProtocolOutcome & { data?: CaptureData; clanFrame?: Frame; reused?: boolean; noSession?: boolean }> {
  const started = Date.now();
  const runId = startCaptureRun(clanId);
  let reused = false;
  try {
    const names = await loadGameNames();
    const open = await openScanSession(clanId, opts);
    const { client, clanFrame } = open;
    reused = open.reused;
    const record = parseClanRecord(clanFrame);
    if (!record || !record.members.length) {
      throw new Error(`the game returned no member list for clan ${client.clanId} — is the account still in the clan?`);
    }
    // A login that signs in to ANOTHER game clan is never scanned as this one:
    // nothing is written, the clan is flagged for a new login. A clan's game id
    // never changes. Nov 17 2026: SK7's saved login signed in as SIK's account
    // and two scans wrote SIK's members, chats and research into SK7.
    const known = getClanInfo(clanId);
    if (known && known.gameClanId !== record.clanId) {
      throw new WrongClanLoginError(
        `the saved login signs in to [${record.tag}] ${record.name} (game clan ${record.clanId}, account ${client.suid || 'unknown'}), `
        + `not this clan's [${known.tag}] ${known.name} (game clan ${known.gameClanId}) — log in again with this clan's account`,
      );
    }

    const players: PlayerRecord[] = [];
    const ids = record.members.map((m) => m.playerId);
    for (let i = 0; i < ids.length; i += PLAYER_BATCH) {
      players.push(...parsePlayers(await client.players(ids.slice(i, i + PLAYER_BATCH))));
    }
    const byId = new Map(players.map((p) => [p.playerId, p]));

    const ledger = parseLedger(await client.ledger(record.clanId));

    // Gift senders and ledger players outside the member list (left since)
    // still need a name.
    const strangers = [...new Set([...record.gifts.map((g) => g.senderId), ...ledger.map((e) => e.playerId)])]
      .filter((id) => !byId.has(id));
    for (let i = 0; i < strangers.length; i += PLAYER_BATCH) {
      for (const p of parsePlayers(await client.players(strangers.slice(i, i + PLAYER_BATCH)))) byId.set(p.playerId, p);
    }

    const gifts: NamedGift[] = record.gifts.map((g) => ({
      giftId: g.giftId,
      senderId: g.senderId,
      senderName: byId.get(g.senderId)?.name ?? '',
      giftType: g.giftType,
      chestName: names.gifts[g.giftType]?.chest ?? '',
      sourceName: names.gifts[g.giftType]?.source ?? '',
      count: g.count,
      tab: g.tab,
      arrivedAt: g.arrivedAt,
      expiresAt: g.expiresAt,
    }));

    const gameDate = currentGameDate(opts.rolloverUtcHour);
    savePlayers(clanId, record.members, players, new Date().toISOString(), gameDate);
    const newGifts = saveGifts(clanId, gifts);
    const { added: ledgerNew, updated: ledgerRaised } = saveLedger(clanId, ledger);
    const unnamed = gifts.filter((g) => !g.chestName).length;

    // Members: link to game ids, exact names, roles, seen, might/hero snapshot, departures.
    let memberIds = new Map<number, number>();
    let syncNote = '';
    try {
      const sync = syncMembersFromGame(clanId, record.members, players, gameDate);
      memberIds = sync.memberIds;
      syncNote = `members linked ${sync.linked} (+${sync.created} new, ` +
        `${sync.renamed} renamed, ${sync.departed} left)`;
    } catch (err) {
      log.warn({ noAlert: true }, `Clan #${clanId} member sync failed (capture data kept): ${String(err)}`);
    }

    const data: CaptureData = { client, names, record, byId, gifts, ledger, gameDate, memberIds };

    const outcome = {
      ok: true,
      members: record.members.length,
      giftEntries: gifts.length,
      newGifts,
      ledgerNew,
    };
    finishCaptureRun(runId, { ...outcome, gameClanId: record.clanId, namesVersion: names.version, durationMs: Date.now() - started });
    log.info(
      `Clan #${clanId} game capture: ${record.members.length} members, ${gifts.length} gift entries ` +
      `(${newGifts} new${unnamed ? `, ${unnamed} with no name yet` : ''}), ${ledgerNew} new ledger entries` +
      `${ledgerRaised ? ` (${ledgerRaised} raised since read)` : ''}; ` +
      `${syncNote} — in ${Date.now() - started} ms`,
    );
    return { ...outcome, data, clanFrame, reused };
  } catch (err) {
    const error = String(err instanceof Error ? err.message : err);
    finishCaptureRun(runId, { ok: false, error, durationMs: Date.now() - started });
    if (err instanceof NoSessionToReuseError) return { ok: false, error, noSession: true };
    if (reused) {
      // Nothing is claimed yet. It went away mid-read: once more, on a session of our own.
      log.info(`Clan #${clanId}: reading on the kept game session failed: ${error}`);
      return opts.mustReuse ? { ok: false, error, noSession: true } : runGameProtocolCapture(clanId, { ...opts, reuse: undefined });
    }
    const needsReauth = err instanceof SessionLoggedOutError || err instanceof WrongClanLoginError || err instanceof WrongAccountError;
    if (err instanceof SessionLoggedOutError) {
      // A definite logout is the same signal the scan's auth check acts on.
      noteSessionLoggedOut(clanId, 'saved Total Battle session is logged out (seen by the game capture)');
    } else if (needsReauth) {
      // Same remedy as a logout: a fresh login with the right account.
      noteSessionLoggedOut(clanId, error);
    } else {
      log.warn({ noAlert: true }, `Clan #${clanId} game capture failed: ${error}`);
    }
    return { ok: false, error, loggedOut: err instanceof SessionLoggedOutError, needsReauth };
  }
}

/** Cities per scan, a bound only: the game caps a clan at 100 members, so every scan reads them all. */
export const MAX_CITIES_PER_CYCLE = 120;
/** Game days of raw city replies kept (game_raw_snapshots kind 'city'). */
const RAW_CITY_DAYS = 60;

/**
 * Whose city a scan reads: every member with a city, every scan (Dec 21 2026,
 * user: "it should read when it scans"). The artifacts a captain wears are in
 * the city data only while he is in the line-up — a Crypt captain often just
 * for the crypts he explores — so reading once a game day (plus whoever's
 * might or hero level moved) missed a member's Torch of Olympus going 59 → 60
 * for a week.
 */
export function citiesToRead<P extends { cityId: number | null }>(players: readonly P[], max = MAX_CITIES_PER_CYCLE): P[] {
  return players.filter((p) => p.cityId !== null).slice(0, max);
}
/** Cities (or clan objects) per 601 request; the game client itself asks for 19 in one. */
const CITY_BATCH = 20;
/**
 * City-reply parsers added after replies were already archived, with their
 * version. The archive of raw city replies is replayed through each once per
 * version per clan (game_parse_markers) — bump a version when that parsing
 * changes, and every archived read is re-parsed on the next scan.
 */
// heroEquipment (Nov 2026): the hero's gear — field 9's entry id 1 — was left
// out; one re-read of the archive gives it history from the first archived read
// without touching the captains' equipment history already stored.
// dragon (Nov 2026): field 26's evolution stage and name — the archived days'
// snapshots get them, so the profile and the timeline need no new read.
// heroEntry (Nov 2026): the hero's own field-9 entry (level, XP) was stored only
// from live reads, so most heroes had no XP bar until their next daily read; the
// archive fills it now, newest read winning, first archived read as first seen.
// titles (Nov 2026): field 21, the titles a player holds (game-protocol/titles.ts)
// — the player record carries them every scan from now on; the archive gives
// them history from the first archived read, with each grant's event id.
// crypts (Dec 2026): the city's part of a Crypt march (crypts.ts cryptCity),
// so Tools → Crypts has every member's from their last archived read on.
// 2: the gems and enchantments (source 32) left out too — a line-up Carter's
// were counted twice.
// speeds 2, stats 2, crypts 3 (Dec 27 2026): VIP counts only while its status
// runs (field 16; city-activity.ts activeVipLevel) — 55 of 192 members had a
// lapsed VIP the site still added; the archive's 60 days are re-worked out.
export const CITY_PARSERS = { artifacts: 1, equipment: 1, heroEquipment: 1, dragon: 1, heroEntry: 1, titles: 1, speeds: 2, stats: 2, crypts: 3 } as const;
type CityParser = keyof typeof CITY_PARSERS;

const HERO_ONLY: ReadonlySet<number> = new Set([HERO_ENTRY_ID]);

/** Artifacts (field 14) and the hero's and captains' equipment (fields 9 + 10) of one city read. */
function saveCityGear(clanId: number, playerId: number, city: CityRecord, names: GameNames, at: string, only?: ReadonlySet<CityParser>): number {
  let changed = 0;
  // A reply without effects / items is malformed, not "nothing worn" — skip it
  // rather than mark everything benched or undressed.
  if ((!only || only.has('artifacts')) && city.effects.length && names.artifacts) {
    changed += saveArtifacts(clanId, playerId, artifactsFromEffects(city.effects, names.artifacts), at);
  }
  const allGear = !only || only.has('equipment');
  if ((allGear || only?.has('heroEquipment')) && city.items.length) {
    const wearers = city.captains.filter((c) => c.id === HERO_ENTRY_ID || names.captains?.[String(c.id)]);
    changed += saveCaptainEquipment(clanId, playerId, captainEquipment(wearers, city.items), at, allGear ? undefined : HERO_ONLY);
  }
  return changed;
}
/**
 * A Vault of the Ancients goes up by itself within 8–10 map squares of the
 * city of the player who raised it (the user, Nov 20 2026).
 */
const VAULT_RADIUS = 10;
/**
 * How far back a vault still counts as this run's: it stands 24 h at most,
 * and the next Ancients run is days away.
 */
const VAULT_RUN_LOOKBACK_MS = 30 * 3600_000;
/** Keep searching this long after Ancients' Treasure ends: a vault raised in its last minutes. */
const VAULT_SEARCH_GRACE_SEC = 2 * 3600;
const TILE_BATCH = 9;
// Varied, short gaps between reads (utils/request-gap.ts), never one fixed tick.
const pause = (): Promise<void> => requestGap(READ_GAP[0], READ_GAP[1]);

/**
 * The collection a scan does after its chests are opened, on the same game
 * session: cities, map tiles, the raw archive. Never throws; logs one line.
 */
export async function collectCaptureExtras(clanId: number, data: CaptureData, clanFrame: Frame): Promise<void> {
  const started = Date.now();
  try {
    const extras = await collectExtras(clanId, data, clanFrame);
    log.info(`Clan #${clanId} game collection: ${extras} — in ${Date.now() - started} ms`);
  } catch (err) {
    log.warn({ noAlert: true }, `Clan #${clanId} game collection failed: ${String(err)}`);
  }
}

/** Ranking kind of message 23 that is wealth points (verified against the in-game list). */
const RANKING_WEALTH = 7;
/** Clans per 15200 request (the game itself asks for a ranking list's 100 at once). */
const SUMMARY_BATCH = 100;

/**
 * Every clan ranking of the kingdom (23, each kind of CLAN_RANKING_KINDS), the
 * listed clans' tag, name, logo and members (15200, one request per 100 clans
 * across all lists), stored as the latest list per kind plus this clan's rank
 * and value. Returns the lists read, by kind.
 */
async function collectRankings(
  clanId: number,
  d: CaptureData,
  now: string,
  ask: <T>(label: string, fn: () => Promise<T>) => Promise<T | null>,
): Promise<Map<number, Array<{ clanId: number; value: number }>>> {
  const lists = new Map<number, Array<{ clanId: number; value: number }>>();
  for (const kind of CLAN_RANKING_KINDS) {
    const list = await ask(`ranking ${kind}`, async () => parseClanRanking(await d.client.clanRanking(kind)));
    if (list?.length) lists.set(kind, [...list].sort((a, b) => b.value - a.value));
  }
  if (!lists.size) return lists;
  const ids = [...new Set([...lists.values()].flatMap((l) => l.map((e) => e.clanId)))];
  const summaries = new Map<number, ClanSummary>();
  for (let i = 0; i < ids.length; i += SUMMARY_BATCH) {
    const batch = await ask('clan names', async () => parseClanSummaries(await d.client.clanSummaries(ids.slice(i, i + SUMMARY_BATCH))));
    for (const s of batch ?? []) summaries.set(s.clanId, s);
  }
  const own = d.record.clanId;
  for (const [kind, list] of lists) {
    const entries: RankingEntry[] = list.map((e) => {
      const s = summaries.get(e.clanId);
      return {
        clanId: e.clanId,
        value: e.value,
        tag: s?.tag ?? '',
        name: s?.name ?? '',
        logo: s?.logo ?? null,
        members: s?.members ?? null,
        memberLimit: s?.memberLimit ?? null,
      };
    });
    const at = list.findIndex((e) => e.clanId === own);
    saveClanRanking(clanId, d.gameDate, kind, entries, { rank: at < 0 ? null : at + 1, value: at < 0 ? null : list[at].value }, now);
  }
  return lists;
}

/**
 * The clan itself, every scan (Clan page): the Clan Capital (research, treasury,
 * position), might and wealth points (25), help points (14003), the medals
 * (28001), the kingdom's clan rankings (23, every kind, with the listed
 * clans' names and logos from 15200) — the read-only requests the
 * game sends whenever its clan window opens. Each one is isolated; whatever was
 * read is stored, a stats row per scan. Returns a summary for the log line.
 */
/**
 * Event standings, every scan: the events the account's realm runs (24001)
 * and, for each running one, its "Clan members" tab (38003) — the requests
 * the client sends when the event window opens, read-only. No per-event code:
 * whatever runs is read and stored per run (type, run, occurrence), titled
 * from T44. An event without a clan-members tab answers nothing or empty and
 * is skipped. Rise of the Ancients also reads its window header (38000:
 * summons left), and every read gets a row (v123) — event-read.ts. Raw replies
 * are archived (kinds 'event' / 'event_progress', one per run per game day) so
 * a field decoded later can be re-read. Between scans, event-poller.ts reads
 * a running Rise of the Ancients again on the session this scan leaves.
 */
async function collectEvents(clanId: number, d: CaptureData, now: string): Promise<{ note: string; treasure: boolean }> {
  const listFrame = await d.client.eventList(d.client.clanId || d.record.clanId, d.client.realmId);
  saveRawSnapshot(clanId, 'event_list', 0, d.gameDate, listFrame.body, now);
  const nowSec = Math.floor(Date.now() / 1000);
  const running = parseEventList(listFrame).filter((e) => isEventRunning(e, nowSec));
  const treasure = running.some((e) => e.type === ANCIENTS_TREASURE_EVENT_TYPE);
  let read = 0;
  let rows = 0;
  let moved = 0;
  let summons = '';
  const rankingNotes: string[] = [];
  const gameClanId = d.client.clanId || d.record.clanId;
  // Runs ranked across their matchup (Sealed in Flame) are read with their
  // Ranking tab too, asked by the scope and group the game gives (24203).
  const meta = (e: { type: number; run: number }) => d.names.events?.[`${e.type},${e.run}`];
  const ranked = running.filter((e) => isMatchupRankedRun({ code: meta(e)?.code ?? '', title: meta(e)?.title ?? '' }));
  const scopes = new Map<string, { scope: number; group: number }>();
  if (ranked.length) {
    try {
      for (const s of parseEventRatingScopes(await d.client.eventRatingScopes(ranked))) scopes.set(`${s.type},${s.run}`, s);
    } catch (err) {
      rankingNotes.push(`ranking scopes unreadable: ${String(err instanceof Error ? err.message : err)}`);
    }
    await pause();
  }
  // Spoils of Dread's per-member damage is asked with the running Dark Omens run (210200).
  const omens = running.find((e) => e.type === DARK_OMENS_EVENT_TYPE);
  for (const e of running) {
    const m = meta(e);
    const scope = scopes.get(`${e.type},${e.run}`);
    const damage = omens && darkOmensSubEvent({ code: m?.code ?? '', title: m?.title ?? '' }) === 'damage';
    // A matchup-ranked run without its scope isn't read: its Clan members tab
    // alone is all zeros — unless its members' own numbers come from elsewhere.
    if (ranked.includes(e) && !scope && !damage) continue;
    try {
      const got = await readEventStandings(clanId, d.client, { eventType: e.type, run: e.run, occurrence: e.occurrence }, {
        now, gameDate: d.gameDate, source: 'scan', pause,
        entry: { e, code: m?.code ?? '', title: m?.title ?? '' },
        ranking: scope ? { scope: scope.scope, group: scope.group, gameClanId } : undefined,
        damageOf: damage && omens ? { type: omens.type, run: omens.run } : undefined,
      });
      read++;
      if (got) {
        rows += got.rows;
        moved += got.moved;
        if (got.summonsLeft !== null) summons = `, Tin Man summons left ${got.summonsLeft}${got.summonsMax !== null ? ` of ${got.summonsMax}` : ''}`;
      }
      if (e.type === OLYMPUS_EVENT_TYPE || e.type === DARK_OMENS_EVENT_TYPE) {
        // The clan-vs-clan matchup: the same messages for both (Dark Omens has no talents).
        const isOlympus = e.type === OLYMPUS_EVENT_TYPE;
        await pause();
        const note = await readOlympusMatchup(clanId, d.client, { eventType: e.type, run: e.run, occurrence: e.occurrence }, {
          now, gameDate: d.gameDate, pause, ownClanId: gameClanId, talents: isOlympus, label: isOlympus ? 'olympus' : 'dark omens',
        }).catch((err) => `${isOlympus ? 'olympus' : 'dark omens'} matchup failed: ${String(err)}`);
        summons += `, ${note}`;
      }
    } catch (err) {
      // Not every event has a clan-members tab; nothing to keep. A ranking
      // that failed is worth a word in the scan's note.
      if (scope) rankingNotes.push(`${m?.title || `${e.type},${e.run}`} ranking unreadable: ${String(err instanceof Error ? err.message : err)}`);
    }
    await pause();
  }
  const notes = rankingNotes.map((n) => `, ${n}`).join('');
  return { note: `events: ${running.length} running, ${read} read, ${rows} member rows (${moved} moved)${summons}${notes}`, treasure };
}

async function collectClan(clanId: number, d: CaptureData, now: string, capitalFrame: Frame | null = null): Promise<string> {
  const rec = d.record;
  const notes: string[] = [];
  const capitalId = rec.capitalId;
  let position: [number, number, number] | null = null;
  let techChanges = 0;

  if (capitalId !== null) {
    // The archive first: research read before this table existed becomes the
    // baseline, dated to when it was read, so the live read below records
    // anything that moved since as a change.
    if (!hasClanTechs(clanId)) {
      const raw = latestArchivedClanObject(clanId, capitalId);
      const old = raw ? parseClanCapital({ type: 601, seq: 0, head: [601, 0], body: raw.body as Wire[], children: [], events: [] }) : null;
      if (raw && old && Object.keys(old.techs).length) {
        saveClanTechs(clanId, old.techs, raw.capturedAt);
        notes.push('research filled from the archive');
      }
    }
    try {
      // The buildings read (collectClanObjects) already holds the capital's reply.
      const capital = parseClanCapital(capitalFrame ?? await d.client.city(capitalId));
      if (capital) {
        position = capital.position;
        if (Object.keys(capital.techs).length) techChanges = saveClanTechs(clanId, capital.techs, now);
        if (Object.keys(capital.treasury).length) saveClanTreasury(clanId, d.gameDate, capital.treasury, now);
      }
    } catch (err) {
      notes.push(`capital unreadable: ${String(err instanceof Error ? err.message : err)}`);
    }
  }
  saveClanInfo(clanId, {
    gameClanId: rec.clanId,
    tag: rec.tag,
    name: rec.name,
    foundedAt: rec.foundedAt,
    language: rec.language,
    capitalId,
    position,
    logo: rec.logo,
  }, now);

  const raw: Record<string, unknown> = { record: plainWire(rec.extra) };
  const ask = async <T>(label: string, fn: () => Promise<T>): Promise<T | null> => {
    try {
      return await fn();
    } catch (err) {
      notes.push(`${label} unreadable: ${String(err instanceof Error ? err.message : err)}`);
      return null;
    }
  };
  const stats = await ask('clan stats', async () => parseClanStats(await d.client.clanStats(rec.clanId)));
  if (stats) raw.stats = stats.raw;
  const border = capitalId !== null ? await ask('help points', async () => parseCapitalBorder(await d.client.capitalBorder(capitalId))) : null;
  if (border) raw.border = border.raw;
  const medals = await ask('medals', async () => parseClanMedals(await d.client.clanMedals(rec.clanId)));
  if (medals?.length) saveClanMedals(clanId, medals, now);
  const rankings = await collectRankings(clanId, d, now, ask);
  const wealthList = rankings.get(RANKING_WEALTH);

  saveClanStats(clanId, d.gameDate, {
    members: rec.members.length,
    memberLimit: rec.memberLimit,
    // The clan record's own figure; message 25 carries the same number.
    might: rec.might ?? stats?.might ?? null,
    wealth: stats?.wealth ?? null,
    helpPoints: border?.helpPoints ?? null,
    wealthRank: wealthList?.length ? rankIn(wealthList, rec.clanId) : null,
    raw,
  }, now);
  return `clan: ${techChanges} research changes, ${rankings.size} rankings${notes.length ? ` (${notes.join('; ')})` : ''}`;
}

/** Archived clan-object replies are replayed into the buildings once per version (game_parse_markers). */
const CLAN_OBJECTS_PARSER = 'clan_objects';
const CLAN_OBJECTS_PARSER_VERSION = 1;

/** A single-object 601 body as the Frame the message parsers take. */
const frameOf = (body: Wire[]): Frame => ({ type: 601, seq: 0, head: [601, 0], body, children: [], events: [] });

/**
 * One read of the clan's objects → what to store: each object, with its
 * warehouse from the Capital's ClanMines (production buildings) or from the
 * Altar's bonus schedule (its essence, when it runs dry). `at` = unix s of the read.
 */
function clanObjectsFromBodies(bodies: Iterable<Wire[]>, cb: GameClanBuildings | undefined, at: number): ClanObjectInput[] {
  const read = [...bodies].map((body) => ({ body, o: parseClanObject(body) }));
  const capital = read.find((r) => r.o?.type === CLAN_OBJECT_TYPES.capital);
  const mines = new Map((capital ? parseClanMines(capital.body) : []).map((m) => [m.objectId, m]));
  const out: ClanObjectInput[] = [];
  for (const { o } of read) {
    if (!o) continue;
    const mine = mines.get(o.objectId);
    const altar = o.type === CLAN_OBJECT_TYPES.altar && cb && capital?.o ? altarView(cb, o.level, capital.o.buffs, at) : null;
    out.push({
      ...o,
      mineId: mine?.mineId ?? altar?.altarId ?? null,
      stock: mine?.itemsLeft ?? altar?.itemsLeft ?? null,
      stockAt: mine ? (mine.recountAt ?? at) : altar?.itemsLeft != null ? at : null,
      dryAt: altar?.dryAt ?? null,
    });
  }
  return out;
}

/**
 * The clan's buildings — Capital, Forts, the production buildings, the Altar —
 * every scan: all of them in one 601 request (two past CITY_BATCH), the way
 * the game client reads them. Burning, a Conflagration or a shield shows
 * within one scan. The archived daily replies (kept since Nov 16 2026) are
 * replayed once first, oldest day first, so level-ups and warehouses have
 * history from the first archived read. Returns the replies (for the raw
 * archive and the Capital's research and treasury) and a note for the log.
 */
async function collectClanObjects(clanId: number, d: CaptureData, now: string): Promise<{ bodies: Map<number, Wire[]>; note: string }> {
  const cb = d.names.clanBuildings;
  const notes: string[] = [];
  // Into an empty table only: replayed over live reads, old days would read as
  // level changes. Without the static tables (names.json older than format 23)
  // the Altar's essence can't be worked out — wait for them.
  if (cb && getParseMarker(clanId, CLAN_OBJECTS_PARSER) < CLAN_OBJECTS_PARSER_VERSION && !hasClanObjects(clanId)) {
    const days = new Map<string, { capturedAt: string; bodies: Wire[][] }>();
    for (const raw of rawSnapshotsOldestFirst(clanId, 'clan_object')) {
      const day = days.get(raw.gameDate) ?? { capturedAt: raw.capturedAt, bodies: [] };
      day.bodies.push(raw.body as Wire[]);
      if (raw.capturedAt > day.capturedAt) day.capturedAt = raw.capturedAt;
      days.set(raw.gameDate, day);
    }
    let events = 0;
    for (const [gameDate, day] of [...days].sort((a, b) => a[0].localeCompare(b[0]))) {
      const at = Math.floor(Date.parse(day.capturedAt) / 1000);
      events += saveClanObjects(clanId, gameDate, clanObjectsFromBodies(day.bodies, cb, at), { now: day.capturedAt }).events;
    }
    if (days.size) notes.push(`${days.size} archived days replayed (${events} events)`);
  }
  if (cb && getParseMarker(clanId, CLAN_OBJECTS_PARSER) < CLAN_OBJECTS_PARSER_VERSION) {
    setParseMarker(clanId, CLAN_OBJECTS_PARSER, CLAN_OBJECTS_PARSER_VERSION, now);
  }

  const ids = d.record.objects;
  const bodies = new Map<number, Wire[]>();
  for (let i = 0; i < ids.length; i += CITY_BATCH) {
    if (i) await pause();
    for (const c of splitCityReply(await d.client.cities(ids.slice(i, i + CITY_BATCH)))) bodies.set(c.cityId, c.body);
  }
  const objects = clanObjectsFromBodies(bodies.values(), cb, Math.floor(Date.parse(now) / 1000));
  // Only a read of every listed object may call one gone.
  const whole = objects.length === ids.length;
  const saved = saveClanObjects(clanId, d.gameDate, objects, { now, listed: whole ? ids : undefined });
  const burning = objects.filter((o) => o.onFire).length;
  notes.push(`${objects.length}/${ids.length} read, ${saved.events} events${burning ? `, ${burning} on fire` : ''}`);
  return { bodies, note: `buildings: ${notes.join('; ')}` };
}

/**
 * The map around members' cities (map-plan.ts decides which tiles): members'
 * own tiles every scan (shield, burning — and most vaults); while vaults are
 * being raised, the reach of every member still without one, dropped as each
 * vault turns up; each standing member vault's tile, for its "last seen".
 * Keeps vaults and member-owned objects on those tiles (game_map_objects) and
 * members' city state. Nothing further out: the 3×3 ring read every scan
 * until Nov 20 2026 found one member-owned object in 3½ days (a Mimic Chest).
 *
 * `treasure`: Ancients' Treasure is on (this scan's event list); null = the
 * list couldn't be read, so search to be safe. Searching also starts when the
 * game's run ended under VAULT_SEARCH_GRACE_SEC ago, or when a vault nobody
 * had seen turns up on the tiles read anyway.
 */
async function readMapPass(clanId: number, d: CaptureData, now: string, treasure: boolean | null): Promise<string> {
  const nowMs = Date.parse(now);
  const nowSec = Math.floor(nowMs / 1000);
  const memberIds = new Set(d.record.members.map((m) => m.playerId));

  // This run's vaults so far: whose are found, and which still stood at the last pass.
  const known = vaultsSeenSince(clanId, new Date(nowMs - VAULT_RUN_LOOKBACK_MS).toISOString());
  const knownIds = new Set(known.map((v) => v.objectId));
  const mine = known.filter((v) => v.ownerId !== null && memberIds.has(v.ownerId));
  const track = mine
    .filter((v) => v.x !== null && v.y !== null)
    .filter((v) => (v.expiresAt === null || v.expiresAt > nowSec) && v.goneAt === null)
    .map((v) => tileOf(v.x as number, v.y as number));

  const lastTreasure = listRunsOfType(clanId, ANCIENTS_TREASURE_EVENT_TYPE)[0];
  const inGrace = lastTreasure?.endsAt != null
    && (lastTreasure.startsAt ?? 0) <= nowSec && nowSec <= lastTreasure.endsAt + VAULT_SEARCH_GRACE_SEC;
  const search = treasure !== false || inGrace;

  const own = new Set<number>();
  const reach = new Map<number, number[]>();
  for (const m of d.record.members) {
    const pos = d.byId.get(m.playerId)?.position;
    if (!pos || pos[0] !== d.client.realmId) continue;
    own.add(tileOf(pos[1], pos[2]));
    reach.set(m.playerId, tilesWithin(pos[1], pos[2], VAULT_RADIUS));
  }
  const plan = new TilePlan({
    own,
    track,
    reach,
    found: mine.map((v) => v.ownerId as number),
    search,
  });

  const rows = new Map<number, MapObjectRow>();
  const cities = new Map<number, { playerId: number; shielded: boolean; burning: boolean }>();
  let requests = 0;
  for (let batch = plan.next(TILE_BATCH); batch.length; batch = plan.next(TILE_BATCH)) {
    const frame = await d.client.mapTiles(batch);
    requests++;
    plan.markRead(batch);
    for (const o of parseMapObjects(frame)) {
      const name = d.names.objects[String(o.type)] ?? '';
      const vault = /vault/i.test(name);
      if (!vault && !(o.ownerId !== null && memberIds.has(o.ownerId))) continue;
      rows.set(o.objectId, { objectId: o.objectId, type: o.type, name, level: o.level, realm: o.realm, x: o.x, y: o.y, ownerId: o.ownerId, expiresAt: o.expiresAt });
      if (!vault) continue;
      if (o.ownerId !== null && memberIds.has(o.ownerId)) plan.markFound(o.ownerId);
      // A vault nobody had seen: vaults are going up — look for the rest.
      if (!knownIds.has(o.objectId)) plan.startSearch();
    }
    for (const c of parseMapCities(frame)) {
      if (memberIds.has(c.ownerId)) cities.set(c.ownerId, { playerId: c.ownerId, shielded: c.shielded, burning: c.burning });
    }
    await pause();
  }
  const fresh = saveMapObjects(clanId, [...rows.values()], now);
  markVaultsGone(clanId, d.client.realmId, plan.readTiles, new Set(rows.keys()), now);
  const statusChanges = saveCityStatuses(clanId, [...cities.values()], now);
  const shielded = [...cities.values()].filter((c) => c.shielded).length;
  const burning = [...cities.values()].filter((c) => c.burning).length;
  const vaults = plan.isSearching ? `vault search on, ${plan.stillSearching} members without one` : 'vault search off';
  return `${rows.size} vaults/member objects on ${plan.readCount} tiles in ${requests} requests (${fresh} new; ${vaults}`
    + `${track.length ? `; ${track.length} standing tracked` : ''}); `
    + `${cities.size} member cities: ${shielded} shielded, ${burning} burning (${statusChanges} changed)`;
}

/**
 * Collect what we don't display yet but want history of — each part isolated,
 * so one failing never costs the others or the capture:
 *   - every scan: the clan's buildings (collectClanObjects);
 *   - daily: every member's city (research + hero talents, buildings, hero),
 *     the raw clan record, and every clan-owned object (Clan Capital) raw;
 *   - every cycle: the map around members' cities (readMapPass).
 * Returns a short summary for the log line.
 */
async function collectExtras(clanId: number, d: CaptureData, clanFrame: Frame): Promise<string> {
  const parts: string[] = [];
  const now = new Date().toISOString();

  try {
    // Rebuilds only when the game published a new version (one small request otherwise).
    await loadTechTrees();
  } catch (err) {
    parts.push(`tech trees unavailable: ${String(err)}`);
  }

  // The clan's buildings, every scan (one request); the archive and the clan
  // pass below reuse these replies.
  let objectBodies = new Map<number, Wire[]>();
  try {
    const got = await collectClanObjects(clanId, d, now);
    objectBodies = got.bodies;
    parts.push(got.note);
  } catch (err) {
    parts.push(`clan buildings failed: ${String(err)}`);
  }

  try {
    if (!hasRawSnapshot(clanId, 'clan_record', 0, d.gameDate)) {
      saveRawSnapshot(clanId, 'clan_record', 0, d.gameDate, clanFrame.body, now);
      let objects = 0;
      const wanted = d.record.objects.filter((id) => !hasRawSnapshot(clanId, 'clan_object', id, d.gameDate));
      for (const id of wanted) {
        const body = objectBodies.get(id);
        if (!body) continue;
        saveRawSnapshot(clanId, 'clan_object', id, d.gameDate, body, now);
        objects++;
      }
      // Anything the buildings read missed: all of them in one request (two
      // past CITY_BATCH), the way the game client reads them.
      const missing = wanted.filter((id) => !objectBodies.has(id));
      for (let i = 0; i < missing.length; i += CITY_BATCH) {
        for (const c of splitCityReply(await d.client.cities(missing.slice(i, i + CITY_BATCH)))) {
          saveRawSnapshot(clanId, 'clan_object', c.cityId, d.gameDate, c.body, now);
          objects++;
        }
        await pause();
      }
      parts.push(`clan record + ${objects} clan objects archived`);
    }
  } catch (err) {
    parts.push(`clan archive failed: ${String(err)}`);
  }

  try {
    const capitalBody = d.record.capitalId !== null ? objectBodies.get(d.record.capitalId) : undefined;
    parts.push(await collectClan(clanId, d, now, capitalBody ? frameOf(capitalBody) : null));
  } catch (err) {
    parts.push(`clan pass failed: ${String(err)}`);
  }

  // Whether Ancients' Treasure (vault day) is on, from this scan's event
  // list; null when the list couldn't be read — the map pass then searches.
  let treasure: boolean | null = null;
  try {
    const events = await collectEvents(clanId, d, now);
    treasure = events.treasure;
    parts.push(events.note);
  } catch (err) {
    parts.push(`events failed: ${String(err)}`);
  }

  try {
    // A parser added or changed since the replies were archived replays the
    // whole archive once (oldest read first), so its history starts at the
    // first archived read instead of today. Artifacts (city field 14) were in
    // every archived city reply before they were parsed (Nov 2026). No request.
    const due = new Set((Object.keys(CITY_PARSERS) as CityParser[])
      .filter((p) => getParseMarker(clanId, p) < CITY_PARSERS[p]));
    // Artifact names come with names.json format 3; without them, wait. The
    // same for speeds (format 13).
    if (!d.names.artifacts) due.delete('artifacts');
    if (!d.names.speeds) due.delete('speeds');
    if (!d.names.cityStats) due.delete('stats');
    if (!d.names.crypts) due.delete('crypts');
    if (due.size) {
      let replies = 0;
      let rows = 0;
      for (const raw of rawSnapshotsOldestFirst(clanId, 'city')) {
        const city = parseCityRecord({ type: 601, seq: 0, head: [601, 0], body: raw.body as Wire[], children: [], events: [] });
        if (!city) continue;
        rows += saveCityGear(clanId, raw.refId, city, d.names, raw.capturedAt, due);
        if (due.has('dragon') && city.dragon.level !== null) updateCityDragon(clanId, raw.refId, raw.gameDate, city.dragon);
        if (due.has('heroEntry')) {
          const hero = city.captains.find((c) => c.id === HERO_ENTRY_ID);
          if (hero) rows += saveHeroEntryFromArchive(clanId, raw.refId, hero, raw.capturedAt);
        }
        if (due.has('titles') && city.titles) rows += saveTitles(clanId, raw.refId, city.titles, raw.capturedAt);
        if ((due.has('speeds') && d.names.speeds) || (due.has('stats') && d.names.cityStats) || (due.has('crypts') && d.names.crypts)) {
          // VIP and the clan's research as they were when the city was read —
          // VIP only while its status ran then (field 16).
          const vip = activeVipLevel(city.timedEffects, d.names.speeds, Math.floor(Date.parse(raw.capturedAt) / 1000), vipAt(clanId, raw.refId, raw.capturedAt));
          const extra = { vip, clanLevels: clanTechLevelsAt(clanId, raw.capturedAt) };
          const speeds = due.has('speeds') && d.names.speeds ? citySpeeds(city.effects, d.names.speeds, extra) : null;
          if (speeds && updateCitySpeeds(clanId, raw.refId, raw.gameDate, speeds)) rows++;
          const stats = due.has('stats') && d.names.cityStats ? cityStats(city.effects, d.names.cityStats, extra) : null;
          if (stats && updateCityStats(clanId, raw.refId, raw.gameDate, stats)) rows++;
          const crypts = due.has('crypts') && d.names.crypts ? cryptCity(city.effects, d.names.crypts, d.names.cityStats?.techs, extra) : null;
          if (crypts && updateCityCrypts(clanId, raw.refId, raw.gameDate, crypts)) rows++;
        }
        replies++;
      }
      for (const p of due) setParseMarker(clanId, p, CITY_PARSERS[p]);
      parts.push(`${[...due].join(' + ')} re-read from ${replies} archived city replies (${rows} history rows)`);
    }
  } catch (err) {
    parts.push(`city archive replay failed: ${String(err)}`);
  }

  try {
    // What was already read comes first: a member with an archived city reply
    // but no research or captains stored (a parser fixed or added since — the
    // research parser missed players without tech 1215 until Nov 17 2026) is
    // filled from that reply, dated to when it was read. No request.
    let refilled = 0;
    for (const raw of rawCitiesMissingData(clanId)) {
      const city = parseCityRecord({ type: 601, seq: 0, head: [601, 0], body: raw.body as Wire[], children: [], events: [] });
      if (!city) continue;
      if (Object.keys(city.techs).length) saveTechs(clanId, raw.playerId, city.techs, raw.capturedAt);
      const captains = city.captains.filter((c) => c.id === HERO_ENTRY_ID || d.names.captains?.[String(c.id)]);
      if (captains.length) saveCaptains(clanId, raw.playerId, captains, raw.capturedAt);
      saveCityGear(clanId, raw.playerId, city, d.names, raw.capturedAt);
      refilled++;
    }
    if (refilled) parts.push(`${refilled} filled from archived city replies`);
  } catch (err) {
    parts.push(`archive re-read failed: ${String(err)}`);
  }

  try {
    // Every member's city, every scan (citiesToRead): research, captains and
    // the line-up's artifacts as they are now, each change dated to the scan
    // that saw it (history keeps every change).
    // The clan's research (read earlier this scan) counts in every member's speeds.
    const clanLevels = getClanTechs(clanId).levels;
    const todo = citiesToRead(d.record.members.map((m) => d.byId.get(m.playerId)).filter((p): p is PlayerRecord => !!p));
    let changed = 0;
    let failed = 0;
    let requests = 0;
    let firstError = '';
    const fail = (err: unknown): void => {
      // One unreadable city never stops the rest; it is retried next cycle.
      // Counted in the log line — a silent skip hid missing data before.
      failed++;
      if (!firstError) firstError = String(err instanceof Error ? err.message : err);
    };
    // CITY_BATCH cities per 601 request, as the game client asks for a clan's
    // objects — 120 cities used to be 120 requests.
    for (let i = 0; i < todo.length; i += CITY_BATCH) {
      const batch = todo.slice(i, i + CITY_BATCH);
      const bodies = new Map<number, Wire[]>();
      const singleFailed = new Set<number>();
      try {
        requests++;
        for (const c of splitCityReply(await d.client.cities(batch.map((p) => p.cityId as number)))) bodies.set(c.cityId, c.body);
      } catch {
        // The batch as a whole failed: read its cities one by one, so one bad
        // city costs only itself.
        for (const p of batch) {
          try {
            requests++;
            bodies.set(p.cityId as number, (await d.client.city(p.cityId as number)).body);
          } catch (err) {
            singleFailed.add(p.cityId as number);
            fail(err);
          }
          await pause();
        }
      }
      for (const p of batch) {
        const body = bodies.get(p.cityId as number);
        if (!body) {
          if (!singleFailed.has(p.cityId as number)) fail(`city ${p.cityId} missing from the reply`);
          continue;
        }
        try {
          const city = parseCityRecord({ type: 601, seq: 0, head: [601, 0], body, children: [], events: [] });
          if (!city) {
            fail(`city ${p.cityId} unreadable`);
            continue;
          }
          // The whole reply too (the day's latest read): a field decoded later
          // — captains were in it all along — can be re-parsed from this
          // instead of waiting for every city to be read again.
          saveRawSnapshot(clanId, 'city', p.playerId, d.gameDate, body, now);
          changed += saveTechs(clanId, p.playerId, city.techs, now);
          // The Statistics page's speeds (city-speeds.ts): field 14, VIP while
          // its status runs (field 16, city-activity.ts activeVipLevel — the
          // record keeps a level after it lapses) and the clan's research.
          const readSec = Math.floor(Date.parse(now) / 1000);
          const vip = activeVipLevel(city.timedEffects, d.names.speeds, readSec, p.vip);
          const speeds = d.names.speeds ? citySpeeds(city.effects, d.names.speeds, { vip, clanLevels }) : null;
          // Every other bonus too (city-stats.ts): production, army, crypts…
          const stats = d.names.cityStats ? cityStats(city.effects, d.names.cityStats, { vip, clanLevels }) : null;
          // The city's part of every Crypt march (crypts.ts), for Tools → Crypts.
          const crypts = d.names.crypts ? cryptCity(city.effects, d.names.crypts, d.names.cityStats?.techs, { vip, clanLevels }) : null;
          // What it is doing (city-activity.ts): research in progress, training, forge,
          // upgrades and the speed boosts running — a member's Right now, Tools → Costs.
          const activity = cityActivity(city, d.names, readSec);
          saveCitySnapshot(clanId, p.playerId, d.gameDate, { techCount: Object.keys(city.techs).length, buildings: city.buildings, dragon: city.dragon, speeds, stats, crypts, activity }, now);
          // Field 9 also holds the hero (id 1, no T75 row): kept for its level
          // and XP (no history row); otherwise named captains only.
          const captains = city.captains.filter((c) => c.id === HERO_ENTRY_ID || d.names.captains?.[String(c.id)]);
          if (captains.length) changed += saveCaptains(clanId, p.playerId, captains, now);
          // The artifacts the line-up captains wear (field 14) and every
          // captain's equipment (fields 9 + 10).
          changed += saveCityGear(clanId, p.playerId, city, d.names, now);
          // Its titles (field 21): the player record gave them this scan
          // already; this adds each grant's event id.
          if (city.titles) saveTitles(clanId, p.playerId, city.titles, now);
        } catch (err) {
          fail(err);
        }
      }
      await pause();
    }
    if (todo.length) {
      parts.push(`${todo.length} cities read in ${requests} requests (${changed} research/talent/captain/artifact changes${failed ? `; ${failed} failed: ${firstError}` : ''})`);
    }
    // ~5 KB per city per day: keep RAW_CITY_DAYS of them, not every day forever.
    const keepFrom = new Date(Date.parse(`${d.gameDate}T00:00:00Z`) - RAW_CITY_DAYS * 86_400_000).toISOString().slice(0, 10);
    pruneRawSnapshots('city', keepFrom);
  } catch (err) {
    parts.push(`city pass failed: ${String(err)}`);
  }

  try {
    parts.push(await readMapPass(clanId, d, now, treasure));
  } catch (err) {
    parts.push(`map pass failed: ${String(err)}`);
  }

  // The epic watch (kingdom-epics.ts): the clan's kingdom, and its standing
  // epics read on this scan's session (between scans, every 30 s on the kept one).
  try {
    const { refreshAtScan } = await import('./kingdom-epics.js');
    parts.push(await refreshAtScan(clanId, d.client));
  } catch (err) {
    parts.push(`epics failed: ${String(err)}`);
  }
  return parts.join('; ');
}


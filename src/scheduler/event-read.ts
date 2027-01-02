/**
 * One read of one event's standings, shared by the scan (collectEvents in
 * game-protocol-phase.ts) and the between-scans poller (event-poller.ts):
 *
 *   - Rise of the Ancients first: its window header (38000) — summons left and
 *     the Enchanted Figurine's summons — so the read is tagged with its summon;
 *   - with a Tin Man standing, his map object (601, as an epic is read): his
 *     health and stacks left;
 *   - then the "Clan members" standings (38003);
 *   - a run ranked across its matchup (Sealed in Flame, olympus.ts): the
 *     Ranking tab (24003, rating proxy) too — each member's place and points
 *     there replace the Clan members tab's zeros (overlayRanking);
 *   - stored: the standings (+ history rows for moved points), one read row
 *     (v123), the raw replies (one per run per game day, the day's latest).
 *
 * Read-only requests, exactly what the client sends when the event window
 * opens. Throws when the standings request fails; returns null when the reply
 * holds no standings (nothing stored).
 */
import { loadBattleData } from '../data/battle-data.js';
import { epicState, epicTarget, parseEpicRecord } from '../game-protocol/kingdom-epics.js';
import type { GameClient } from '../game-protocol/client.js';
import {
  parseEventProgress, parseEventRanking, parseEventStandings, parseOlympusMembers, parseOmensDamage, splitCityReply,
  type GameEventEntry, type GameEventProgress, type GameEventStanding,
} from '../game-protocol/messages.js';
import { ANCIENTS_EVENT_TYPE, TOME_ARTIFACT_ID, figurineSummons } from '../game-protocol/ancients.js';
import { OLYMPUS_EVENT_TYPE } from '../game-protocol/olympus.js';
import { DARK_OMENS_EVENT_TYPE } from '../game-protocol/dark-omens.js';
import { saveEventRead, saveEventRun, saveEventStandings, touchEventRun, type EventRunKey } from '../data/repositories/game-event-repo.js';
import { saveRawSnapshot } from '../data/repositories/game-protocol-repo.js';

export interface EventReadResult {
  rows: number;
  moved: number;
  changed: number;
  summonsLeft: number | null;
  summonsMax: number | null;
}

export async function readEventStandings(
  clanId: number,
  client: GameClient,
  key: EventRunKey,
  opts: {
    now: string;
    gameDate: string;
    source: 'scan' | 'poll';
    /** The list entry and its title (a scan): the run row is written. A poll only moves its last-read time. */
    entry?: { e: GameEventEntry; code: string; title: string };
    /** A short varied gap between the two requests. */
    pause?: () => Promise<void>;
    /**
     * The run is ranked across its matchup (isMatchupRankedRun): its Ranking
     * tab's scope and group (24203) and our clan's game id. A ranking that
     * can't be read stores nothing — the Clan members tab alone is all zeros.
     */
    ranking?: { scope: number; group: number; gameClanId: number };
    /** Spoils of Dread: the running Dark Omens run its members' damage (210200) is asked with. */
    damageOf?: { type: number; run: number };
  },
): Promise<EventReadResult | null> {
  const ref = key.eventType * 1000 + key.run;
  let progress: GameEventProgress | null = null;
  let standing: GameEventProgress['standing'] = null;
  let boss: { health: number | null; stacks: number | null } = { health: null, stacks: null };
  if (key.eventType === ANCIENTS_EVENT_TYPE) {
    try {
      const head = await client.eventProgress(key.eventType, key.run);
      progress = parseEventProgress(head);
      saveRawSnapshot(clanId, 'event_progress', ref, opts.gameDate, head.body, opts.now);
    } catch {
      // The standings still count; the read just has no summon tag.
    }
    // A header from another occurrence (the run rolled over) says nothing about this one.
    if (progress?.occurrence !== null && progress?.occurrence !== undefined && progress.occurrence !== key.occurrence) progress = null;
    if (progress?.standing && progress.standing.endsAt * 1000 > Date.parse(opts.now)) standing = progress.standing;
    if (standing) {
      await opts.pause?.();
      boss = await readStandingBoss(client, standing.objectId);
    }
    await opts.pause?.();
  }

  // Trials of Olympus and Dark Omens answer 38003 with every member at 0: their
  // Clan members tabs are 82003 and 230002 (olympus.ts, dark-omens.ts); Spoils
  // of Dread's per-member damage is 210200, asked with the Dark Omens run.
  const olympus = key.eventType === OLYMPUS_EVENT_TYPE;
  const omens = key.eventType === DARK_OMENS_EVENT_TYPE;
  const frame = olympus ? await client.olympusMembers(key.eventType, key.run)
    : omens ? await client.darkOmensMembers(key.eventType, key.run)
    : opts.damageOf ? await client.omensDamage(opts.damageOf.type, opts.damageOf.run)
    : await client.eventStandings(key.eventType, key.run);
  let standings = olympus || omens ? parseOlympusMembers(frame) : opts.damageOf ? parseOmensDamage(frame) : parseEventStandings(frame);
  if (!standings.length) return null;
  if (opts.ranking) {
    await opts.pause?.();
    const r = opts.ranking;
    const ranked = await client.eventRanking(key.eventType, key.run, r.scope, r.group, r.gameClanId);
    saveRawSnapshot(clanId, 'event_ranking', ref, opts.gameDate, ranked.body, opts.now);
    // Every member's damage is known (210200): one outside the Ranking tab's
    // top 100 keeps it, with no place.
    standings = overlayRanking(standings, parseEventRanking(ranked).rows, { keepUnplaced: !!opts.damageOf });
  }

  if (opts.entry) saveEventRun(clanId, opts.entry.e, { code: opts.entry.code, title: opts.entry.title }, opts.now);
  else touchEventRun(clanId, key, opts.now);
  const saved = saveEventStandings(clanId, key, standings, opts.now);
  const summonsLeft = progress?.summonsLeft ?? null;
  const figurine = figurineSummons(progress);
  saveEventRead(clanId, key, {
    readAt: opts.now,
    source: opts.source,
    members: standings.length,
    totalPoints: standings.reduce((s, r) => s + r.points, 0),
    changed: saved.changed,
    summonsLeft,
    summonsMax: figurine,
    summonsUsed: summonsLeft === null ? null : Math.max(figurine ?? 0, summonsLeft) - summonsLeft,
    bossId: progress?.bossId ?? null,
    // Read before the standings: once he is gone, these points are the summon's final ones.
    bossObject: !progress ? null : standing?.objectId ?? 0,
    bossHealth: boss.health,
    bossStacks: boss.stacks,
    bossEndsAt: standing?.endsAt ?? null,
    tomeLevel: progress?.artifacts[TOME_ARTIFACT_ID]?.level ?? null,
  });
  saveRawSnapshot(clanId, 'event', ref, opts.gameDate, frame.body, opts.now);
  return { rows: standings.length, moved: saved.moved, changed: saved.changed, summonsLeft, summonsMax: figurine };
}

/**
 * The standing Tin Man's health and stacks left, from his map object (601).
 * Nulls when he can't be read (he died between the two requests, or the game's
 * files aren't built yet): the standings count all the same.
 */
async function readStandingBoss(client: GameClient, objectId: number): Promise<{ health: number | null; stacks: number | null }> {
  const none = { health: null, stacks: null };
  try {
    const found = splitCityReply(await client.cities([objectId])).find((b) => b.cityId === objectId);
    const rec = found ? parseEpicRecord(found.body) : null;
    if (!rec) return none;
    const data = loadBattleData();
    const target = data ? epicTarget(data, rec.type) : null;
    const state = data && target ? epicState(rec.army, target, data.units) : null;
    return { health: state?.health ?? null, stacks: state?.stacksAlive ?? rec.army.filter(([, n]) => n > 0).length };
  } catch {
    return none;
  }
}

/**
 * A matchup-ranked run's standings: the clan's members as its Clan members tab
 * lists them, each with their place and points in the game's Ranking tab
 * (players of every clan of the matchup; only ours are kept). A member who
 * isn't in it — the tab shows the top 100 — has rank 0, "no rank", and 0
 * points; with `keepUnplaced` (the members' own points are real — Spoils of
 * Dread's, from 210200) they keep their points, still with no place.
 */
export function overlayRanking(
  members: GameEventStanding[], ranking: GameEventStanding[], opts: { keepUnplaced?: boolean } = {},
): GameEventStanding[] {
  const placed = new Map(ranking.map((r) => [r.playerId, r]));
  return members.map((m) => placed.get(m.playerId) ?? { playerId: m.playerId, points: opts.keepUnplaced ? m.points : 0, rank: 0 });
}

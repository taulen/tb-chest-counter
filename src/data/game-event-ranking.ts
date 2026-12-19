/**
 * A catalog event's run ranked by the game: for a run window as the Events
 * page shows it ([from, to), an occurrence), the members' own points in the
 * game's run of that event that started in it — its Clan members tab, or for
 * the epic events their result from the journal (event-result-repo.ts) —
 * best first. Null when the game has no points for the window: a run from
 * before the game was read, a live epic run (its result comes when it ends),
 * an event the game ranks nothing for — or only part of the clan: a normal
 * kingdom's epic result cut at the game's top 1,000 of a group
 * (isPartialResult), where a member missing from it may have played.
 * Readers fall back to chests then (member-events.ts eventRunRanking: the
 * profile's Events card, the Performance page's event runs).
 *
 * A run belongs to a catalog event by its English title
 * (event-mapping.ts catalogKeyForEventTitle), as everywhere else.
 */
import { catalogKeyForEventTitle } from '../game-protocol/event-mapping.js';
import { getEventStandings, listEventRuns, type EventRunKey, type StoredEventRun } from './repositories/game-event-repo.js';
import { gamePlayerNames } from './game-player-names.js';
import { isPartialResult } from './repositories/event-result-repo.js';
import { cached } from '../utils/ttl-cache.js';

/** The clan's runs by catalog event are read once a minute at most: a profile asks for ~50 windows. */
const RUNS_CACHE_TTL_MS = 60_000;

export interface GameRunRanking {
  /** Members with points: their place among everyone the game ranked in the run, and their points. */
  byMember: Map<number, { rank: number; points: number }>;
  /** Players with points in the run (members or not). */
  participants: number;
}

function runsByEvent(clanId: number): Map<string, StoredEventRun[]> {
  return cached(`gameRunsByEvent:${clanId}`, RUNS_CACHE_TTL_MS, () => {
    const out = new Map<string, StoredEventRun[]>();
    for (const r of listEventRuns(clanId)) {
      const key = catalogKeyForEventTitle(r.title);
      if (!key || r.startsAt === null) continue;
      const list = out.get(key) ?? [];
      list.push(r);
      out.set(key, list);
    }
    return out;
  });
}

export function gameRunRanking(clanId: number, key: string, from: string, to: string): GameRunRanking | null {
  const fromS = Date.parse(from) / 1000;
  const toS = Date.parse(to) / 1000;
  if (!Number.isFinite(fromS) || !Number.isFinite(toS)) return null;
  for (const run of runsByEvent(clanId).get(key) ?? []) {
    if (run.startsAt === null || run.startsAt < fromS || run.startsAt >= toS) continue;
    if (isPartialResult(clanId, run)) return null;
    const ranked = rankGameRun(clanId, run);
    if (ranked) return ranked;
  }
  return null;
}

/**
 * One stored run's standings as a ranking: members with points, best first.
 * Null when nobody has points in it. Also read for the events the site has no
 * tab for (the Performance page's season events, data/performance.ts).
 */
export function rankGameRun(clanId: number, run: EventRunKey): GameRunRanking | null {
  const scored = getEventStandings(clanId, run).filter((s) => s.points > 0).sort((a, b) => b.points - a.points);
  if (!scored.length) return null;
  const names = gamePlayerNames(clanId, scored.map((s) => s.playerId));
  const byMember = new Map<number, { rank: number; points: number }>();
  scored.forEach((s, i) => {
    const memberId = names.get(s.playerId)?.memberId;
    if (memberId != null && !byMember.has(memberId)) byMember.set(memberId, { rank: i + 1, points: s.points });
  });
  return { byMember, participants: scored.length };
}

/**
 * Tools → Crypts' Olympian Sigil planner, filled in from the game
 * (docs/crypts.md#the-sigil-planner-fills-itself-in): the player's last
 * personal goal in the Trial of Tartaros at their Guardsmen tier
 * (config/tartaros-goals.ts), and the Sigils they have in the running stage
 * as last read — every scan, and every ~10 minutes between scans while the
 * stage runs (scheduler/event-poller.ts). With no stage running, nothing is
 * collected yet: the whole goal is still to go.
 */
import { tartarosLastGoal, TARTAROS_STAGE_TITLE } from '../config/tartaros-goals.js';
import { OLYMPUS_CODE } from '../game-protocol/olympus.js';
import { getPlayerEventPoints, lastEventReadMs, liveEventRunByTitle } from './repositories/game-event-repo.js';
import { getGuardsLevels } from './repositories/guards-repo.js';
import { memberIdForPlayer } from './repositories/member-repo.js';

export interface TartarosGoal {
  /** The player's Guardsmen tier, from research. */
  guardsLevel: number;
  /** Their last personal goal at that tier (tournament points = Olympian Sigils). */
  goal: number;
  /** Sigils so far in the running stage; 0 when none runs. */
  points: number;
  /** Goal − points, never below 0. */
  need: number;
  /** A Trial of Tartaros runs now. */
  live: boolean;
  /** When the running stage's standings were last read (ISO); null when none runs or never read. */
  readAt: string | null;
  /** When the running stage ends (epoch s); null when none runs. */
  endsAt: number | null;
}

/** The player's goal and how far they are, or null when their Guardsmen tier isn't known. */
export function tartarosGoal(clanId: number, playerId: number, nowSec = Math.floor(Date.now() / 1000)): TartarosGoal | null {
  const memberId = memberIdForPlayer(clanId, playerId);
  const guardsLevel = memberId === null ? null : getGuardsLevels(clanId).get(memberId)?.level ?? null;
  const goal = tartarosLastGoal(guardsLevel);
  if (!guardsLevel || goal === null) return null;
  const run = liveEventRunByTitle(clanId, OLYMPUS_CODE, TARTAROS_STAGE_TITLE, nowSec);
  const points = run ? getPlayerEventPoints(clanId, run, playerId)?.points ?? 0 : 0;
  const readMs = run ? lastEventReadMs(clanId, run) : null;
  return {
    guardsLevel,
    goal,
    points,
    need: Math.max(0, goal - points),
    live: !!run,
    readAt: readMs === null ? null : new Date(readMs).toISOString(),
    endsAt: run?.endsAt ?? null,
  };
}

/**
 * Tools → Crypts' Sigil planner, filled in from the game (data/tartaros-goal.ts):
 * the member's last Trial of Tartaros personal goal at their Guardsmen tier,
 * less the Sigils they have in the running stage as last read. With no stage
 * running the whole goal is to go; another Olympus stage never counts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/config/index.js', () => ({
  loadConfig: () => ({ gameDayRolloverUtcHour: 17 }),
  getConfig: () => ({ gameDayRolloverUtcHour: 17 }),
  resetConfig: vi.fn(),
}));

import { getDb } from '../../src/data/database.js';
import { tartarosGoal } from '../../src/data/tartaros-goal.js';
import { saveEventRead, saveEventRun, saveEventStandings, type EventRunKey } from '../../src/data/repositories/game-event-repo.js';
import { invalidate } from '../../src/utils/ttl-cache.js';
import { makeTestDb, seedTwoClans } from '../helpers/test-db.js';
import { linkPlayer, readResearch, useResearchTrees } from '../helpers/research-tiers.js';

const CLAN = 1;
const PLAYER = 1297080241265;
const NOW = Math.floor(Date.parse('2026-12-20T23:30:00Z') / 1000);
const TARTAROS: EventRunKey = { eventType: 1022, run: 45, occurrence: 24 };

function member(name: string): number {
  const now = new Date().toISOString();
  return (getDb().prepare(
    `INSERT INTO members (clan_id, name, normalized_name, first_seen, last_seen, is_active)
     VALUES (?, ?, ?, ?, ?, 1) RETURNING id`,
  ).get(CLAN, name, name.toLowerCase(), now, now) as { id: number }).id;
}

/** A stage of Trials of Olympus, on from 17:01 to 17:00 the next day around NOW unless `endsAt` says otherwise. */
function stage(key: EventRunKey, title: string, endsAt = NOW + 17 * 3600): void {
  saveEventRun(CLAN, { type: key.eventType, run: key.run, occurrence: key.occurrence, state: 1, startsAt: endsAt - 86_340, endsAt }, { code: 'multistage', title });
}

function standings(key: EventRunKey, points: number, at: string): void {
  saveEventStandings(CLAN, key, [{ playerId: PLAYER, points, rank: 1 }, { playerId: 42, points: 99, rank: 2 }], at);
  saveEventRead(CLAN, key, {
    readAt: at, source: 'scan', members: 2, totalPoints: points + 99, changed: 0,
    summonsLeft: null, summonsMax: null, summonsUsed: null, bossId: null,
  });
}

describe('tartarosGoal', () => {
  let cleanup: () => void;
  let undoTrees: () => void;
  beforeEach(() => {
    cleanup = makeTestDb().cleanup;
    seedTwoClans();
    undoTrees = useResearchTrees();
    invalidate(''); // the guards levels are cached a minute: never the last test's
    const m = member('taulen');
    linkPlayer(m, PLAYER);
  });
  afterEach(() => {
    undoTrees();
    cleanup();
  });

  it('is the whole last goal of their Guardsmen tier while no Trial of Tartaros runs', () => {
    readResearch(CLAN, PLAYER, 8, '2026-12-20T18:00:00.000Z', '2026-12-20');
    expect(tartarosGoal(CLAN, PLAYER, NOW)).toEqual({
      guardsLevel: 8, goal: 402_900, points: 0, need: 402_900, live: false, readAt: null, endsAt: null,
    });
  });

  it('counts the Sigils they have in the running stage off the goal, with the read time', () => {
    readResearch(CLAN, PLAYER, 8, '2026-12-20T18:00:00.000Z', '2026-12-20');
    stage(TARTAROS, 'Trial of Tartaros');
    standings(TARTAROS, 185_640, '2026-12-20T23:27:50.790Z');
    expect(tartarosGoal(CLAN, PLAYER, NOW)).toEqual({
      guardsLevel: 8, goal: 402_900, points: 185_640, need: 217_260, live: true,
      readAt: '2026-12-20T23:27:50.790Z', endsAt: NOW + 17 * 3600,
    });
  });

  it('never goes below zero once the goal is reached', () => {
    readResearch(CLAN, PLAYER, 7, '2026-12-20T18:00:00.000Z', '2026-12-20');
    stage(TARTAROS, 'Trial of Tartaros');
    standings(TARTAROS, 250_000, '2026-12-20T23:27:50.790Z');
    expect(tartarosGoal(CLAN, PLAYER, NOW)).toMatchObject({ guardsLevel: 7, goal: 245_300, points: 250_000, need: 0 });
  });

  it('leaves out another Olympus stage, and a Trial of Tartaros that has ended', () => {
    readResearch(CLAN, PLAYER, 9, '2026-12-20T18:00:00.000Z', '2026-12-20');
    const lava = { eventType: 1022, run: 43, occurrence: 24 };
    stage(lava, 'Lava Fountain Trial');
    standings(lava, 50_000, '2026-12-20T23:00:00.000Z');
    stage(TARTAROS, 'Trial of Tartaros', NOW - 60);
    standings(TARTAROS, 300_000, '2026-12-20T22:58:00.000Z');
    expect(tartarosGoal(CLAN, PLAYER, NOW)).toMatchObject({ guardsLevel: 9, goal: 739_200, points: 0, need: 739_200, live: false });
  });

  it('is null while their research has not been read: no tier, no goal', () => {
    expect(tartarosGoal(CLAN, PLAYER, NOW)).toBeNull();
    expect(tartarosGoal(CLAN, 777, NOW)).toBeNull(); // no member for the player
  });
});

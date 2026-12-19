/**
 * The epic watch (docs/kingdom-epics.md): the epics of the active clan's
 * kingdom. requireAuth + requireClanContext; every member reads it — it is the
 * kingdom's map, nothing of the clan's own.
 *
 *   GET /api/kingdom/epics              standing epics + those gone this game day
 *   GET /api/kingdom/epics/history?offset=N   the epics that went N game days ago
 */
import { Router } from 'express';
import { loadConfig } from '../../config/index.js';
import { gameWindow } from '../../utils/game-day.js';
import { loadBattleData } from '../../data/battle-data.js';
import type { BattleData, BattleTarget } from '../../game-protocol/battle-data.js';
import { epicEnds, epicState, epicTarget } from '../../game-protocol/kingdom-epics.js';
import {
  getClanGameRealm, kingdomEpicsForPage, kingdomEpicsGoneBetween, lastEpicReadAt, typicalEarlyLifetimes, type KingdomEpicRow,
} from '../../data/repositories/kingdom-epic-repo.js';
import { itemIconUrls } from '../../game-art/item-icons.js';

/** How far back History goes (game days). */
export const HISTORY_DAYS = 60;

export interface EpicView {
  id: number;
  staticId: number;
  /** The game's English name (tGame on display); null when the game's files don't know the type. */
  name: string | null;
  realm: number;
  x: number;
  y: number;
  /** Epoch ms: the kingdom-chat post, the game's own creation and expiry. */
  postedAt: number;
  createdAt: number | null;
  expiresAt: number | null;
  /**
   * When it leaves the map (epoch ms): the game's expiry, unless its kind
   * usually goes early (an event's epics: Doomtree stays 2 hours) — then its
   * creation + that usual lifetime, `endsEstimated` true.
   */
  endsAt: number | null;
  endsEstimated: boolean;
  /** 0–1 at the last read; null before the first. */
  health: number | null;
  stacksAlive: number | null;
  stacksTotal: number | null;
  /** The next stack to go: the share (0–1) of its units it has left; null with none standing or before the first read. */
  nextStack: number | null;
  points: number | null;
  pointsLeft: number | null;
  chests: number | null;
  chestsLeft: number | null;
  /** Health (0–1) where the next chest drops. */
  nextChestAt: number | null;
  /** Epoch ms of the last read and of the last read whose health had moved (a hit). */
  checkedAt: number | null;
  changedAt: number | null;
  goneAt: number | null;
  goneReason: KingdomEpicRow['goneReason'];
}

/** What's the same for every epic of a kind: its name and its reward's icons. */
export interface EpicKind {
  name: string | null;
  /**
   * The army's strongest unit, when another epic has the same name but a
   * different one — "Epic Inferno squad" is the Fire Hydra's (4102) and the
   * Hell's Blacksmith's (4007). Null when the name says it alone.
   */
  boss: string | null;
  pointsIcon: string | null;
  chestIcon: string | null;
}

const EPIC_CLASSES = new Set([5, 7]);

/** The strongest unit's name when the epic's name is shared with another epic's army (EpicKind.boss). */
export function epicBoss(data: BattleData, t: BattleTarget): string | null {
  const top = (x: BattleTarget): string | null => data.units[String(x.army[0]?.[0])]?.name ?? null;
  const mine = top(t);
  if (!mine) return null;
  return data.targets.some((o) => o !== t && o.name === t.name && EPIC_CLASSES.has(o.cls) && top(o) !== mine) ? mine : null;
}

export function epicView(e: KingdomEpicRow, data: BattleData | null, usualLives: ReadonlyMap<number, number> = new Map()): EpicView {
  const target = data ? epicTarget(data, e.staticId) : null;
  const state = data && target && e.army ? epicState(e.army, target, data.units) : null;
  return {
    ...epicEnds(e, usualLives.get(e.staticId)),
    id: e.id,
    staticId: e.staticId,
    name: target?.name ?? null,
    realm: e.realm,
    x: e.x,
    y: e.y,
    postedAt: e.postedAt,
    createdAt: e.createdAt !== null ? e.createdAt * 1000 : null,
    expiresAt: e.expiresAt !== null ? e.expiresAt * 1000 : null,
    health: state?.health ?? e.health,
    stacksAlive: state?.stacksAlive ?? e.stacksAlive,
    stacksTotal: target?.army.length ?? null,
    nextStack: state?.weakestStack ?? null,
    points: target?.reward?.points ?? null,
    pointsLeft: state?.pointsLeft ?? null,
    chests: target?.reward?.chests ?? null,
    chestsLeft: state?.chestsLeft ?? null,
    nextChestAt: state?.nextChestAt ?? null,
    checkedAt: e.checkedAt,
    changedAt: e.changedAt,
    goneAt: e.goneAt,
    goneReason: e.goneReason,
  };
}

async function kindsOf(rows: KingdomEpicRow[], data: BattleData | null): Promise<Record<string, EpicKind>> {
  const types = [...new Set(rows.map((r) => r.staticId))];
  const targets = new Map(types.map((t) => [t, data ? epicTarget(data, t) : null]));
  const items = [...targets.values()].flatMap((t) => [t?.reward?.pointsItem, t?.reward?.chestItem]).filter((i): i is number => typeof i === 'number');
  const icons = items.length ? await itemIconUrls([...new Set(items)]) : new Map<number, string>();
  const out: Record<string, EpicKind> = {};
  for (const [type, t] of targets) {
    out[type] = {
      name: t?.name ?? null,
      boss: data && t ? epicBoss(data, t) : null,
      pointsIcon: t?.reward?.pointsItem !== undefined ? icons.get(t.reward.pointsItem) ?? null : null,
      chestIcon: t?.reward?.chestItem !== undefined ? icons.get(t.reward.chestItem) ?? null : null,
    };
  }
  return out;
}

export function createKingdomRouter(): Router {
  const router = Router();

  router.get('/epics', async (req, res) => {
    const realm = getClanGameRealm(req.clanId!);
    const now = Date.now();
    if (!realm) {
      res.json({ realm: null, now, lastReadAt: null, dayStart: null, epics: [], gone: [], kinds: {} });
      return;
    }
    const day = gameWindow('daily', 0, loadConfig().gameDayRolloverUtcHour, 'sunday', now)!;
    const dayStart = Date.parse(day.from);
    const rows = kingdomEpicsForPage(realm, dayStart);
    const data = loadBattleData();
    const lives = typicalEarlyLifetimes(realm, now);
    const views = rows.map((r) => epicView(r, data, lives));
    res.json({
      realm,
      now,
      lastReadAt: lastEpicReadAt(realm),
      dayStart,
      epics: views.filter((v) => v.goneAt === null),
      gone: views.filter((v) => v.goneAt !== null),
      kinds: await kindsOf(rows, data),
    });
  });

  router.get('/epics/history', async (req, res) => {
    const realm = getClanGameRealm(req.clanId!);
    const offset = Math.min(Math.max(Number.parseInt(String(req.query.offset ?? '1'), 10) || 0, 0), HISTORY_DAYS);
    const now = Date.now();
    const day = gameWindow('daily', offset, loadConfig().gameDayRolloverUtcHour, 'sunday', now)!;
    if (!realm) {
      res.json({ realm: null, now, offset, from: day.from, to: day.to, epics: [], kinds: {}, maxOffset: HISTORY_DAYS });
      return;
    }
    const rows = kingdomEpicsGoneBetween(realm, Date.parse(day.from), Date.parse(day.to));
    const data = loadBattleData();
    res.json({
      realm, now, offset, from: day.from, to: day.to, maxOffset: HISTORY_DAYS,
      epics: rows.map((r) => epicView(r, data)),
      kinds: await kindsOf(rows, data),
    });
  });

  return router;
}

/**
 * My Clan → Buildings (/api/game/clan/buildings): the stored buildings
 * (game-clan-buildings-repo.ts) with what the game's static tables say about
 * them (names.json clanBuildings): each one's name and icon for its level, a
 * production building's mode and how long its warehouse lasts, the Altar's
 * bonus tier, garrison units by name. Names are English — the page passes them
 * through tGame.
 */
import type { GameNames } from '../game-protocol/static-data.js';
import {
  CLAN_OBJECT_TYPES,
  SPEED_SCALE,
  iconForLevel,
  inConflagration,
  isShielded,
  mineView,
} from '../game-protocol/clan-buildings.js';
import {
  clanObjectsReadAt,
  getClanObjectEvents,
  getClanObjects,
  type ClanObjectRow,
} from './repositories/game-clan-buildings-repo.js';
import { gameArtUrl } from '../game-art/index.js';
import { safeArtName } from '../game-art/selection.js';
import { itemIconUrls } from '../game-art/item-icons.js';

/** CLAN_OBJECT_TYPES by T7 id → the page's key. */
const KIND_OF: Record<number, string> = Object.fromEntries(Object.entries(CLAN_OBJECT_TYPES).map(([k, v]) => [v, k]));
/** Events of the last this many days. */
const EVENT_DAYS = 90;

interface ItemRef { id: number; name: string; iconUrl: string | null }
interface BonusLine { label: string; pct: number; flat: number }

const artUrl = (icon: string): string | null => (icon ? gameArtUrl(safeArtName(icon)) : null);

/** An effect's lines with the game's labels (names.cityStats), e.g. the Altar's "Valor points bonus after victory +16%". */
function bonusLines(names: GameNames | null, effectId: number | null): BonusLine[] {
  const cs = names?.cityStats;
  if (!cs || effectId === null) return [];
  return (cs.effects[String(effectId)] ?? [])
    .map(([k, pct, flat]) => ({ label: cs.labels[cs.keys[k]] ?? '', pct, flat }))
    .filter((l) => l.label);
}

export async function clanBuildingsView(clanId: number, names: GameNames | null): Promise<unknown> {
  const cb = names?.clanBuildings;
  const rows = getClanObjects(clanId);
  const now = Math.floor(Date.now() / 1000);

  // Every item the page names: what each building makes and uses, the Altar's essence, objects' items.
  const itemIds = new Set<number>();
  for (const r of rows) {
    const mine = r.mineId !== null && r.type !== CLAN_OBJECT_TYPES.altar ? cb?.mines[String(r.mineId)] : undefined;
    if (mine) { itemIds.add(mine.produces); itemIds.add(mine.consumes); }
    const altar = r.type === CLAN_OBJECT_TYPES.altar && r.mineId !== null ? cb?.altars[String(r.mineId)] : undefined;
    if (altar) itemIds.add(altar.consumes);
    for (const id of Object.keys(r.items)) itemIds.add(Number(id));
  }
  const icons = await itemIconUrls([...itemIds]);
  const item = (id: number): ItemRef => ({ id, name: names?.gifts?.[String(id)]?.chest ?? '', iconUrl: icons.get(id) ?? null });

  const objects = rows.map((r: ClanObjectRow) => {
    const type = cb?.types[String(r.type)];
    const isAltar = r.type === CLAN_OBJECT_TYPES.altar;
    const mineRow = !isAltar && r.mineId !== null ? cb?.mines[String(r.mineId)] : undefined;
    const altarRow = isAltar && r.mineId !== null ? cb?.altars[String(r.mineId)] : undefined;
    let mine: unknown = null;
    if (mineRow && r.stock !== null) {
      const v = mineView(mineRow, r.stock);
      mine = {
        stock: r.stock,
        stockAt: r.stockAt,
        previousStock: r.previousStock,
        previousDate: r.previousDate,
        mode: v.mode,
        modes: v.modes,
        producePerHour: v.producePerHour,
        consumePerHour: v.consumePerHour,
        daysLeft: v.daysLeft,
        produces: item(v.produces),
        consumes: item(v.consumes),
        table: v.table,
      };
    }
    let altar: unknown = null;
    if (altarRow) {
      // The tier the essence stood in when read (the game's LevelStorage bands).
      let tier = 0;
      if (r.stock !== null && r.stock > 0) altarRow.tiers.forEach((t, i) => { if (r.stock! >= t[0]) tier = i + 1; });
      altar = {
        stock: r.stock,
        stockAt: r.stockAt,
        dryAt: r.dryAt,
        tier,
        tiers: altarRow.tiers.length,
        bonus: tier ? bonusLines(names, altarRow.tiers[tier - 1][2]) : [],
        consumes: item(altarRow.consumes),
        table: altarRow.tiers.map((t) => ({
          from: t[0],
          consumePerHour: Math.round((t[1] / SPEED_SCALE) * 3600),
          bonus: bonusLines(names, t[2]),
        })),
      };
    }
    return {
      objectId: r.objectId,
      type: r.type,
      kind: KIND_OF[r.type] ?? 'other',
      name: type?.name ?? names?.objects?.[String(r.type)] ?? '',
      iconUrl: type ? artUrl(iconForLevel(type.icons, r.level)) : null,
      level: r.level,
      realm: r.realm,
      x: r.x,
      y: r.y,
      createdAt: r.createdAt,
      onFire: r.onFire,
      conflagration: inConflagration(r, now),
      conflagrationUntil: r.conflagrationUntil,
      shielded: isShielded(r, now),
      shieldEnd: r.shieldEnd,
      guests: r.guests,
      garrison: r.garrison.map((g) => {
        const u = cb?.units[String(g.unitId)];
        return { unitId: g.unitId, count: g.count, name: u?.name ?? '', iconUrl: u ? artUrl(u.icon) : null };
      }),
      items: Object.entries(r.items).map(([id, amount]) => ({ ...item(Number(id)), amount })),
      mine,
      altar,
      firstSeen: r.firstSeen,
      lastSeen: r.lastSeen,
    };
  });

  const since = new Date(Date.now() - EVENT_DAYS * 86_400_000).toISOString();
  const events = getClanObjectEvents(clanId, since).map((e) => ({
    ...e,
    kind: KIND_OF[e.type] ?? 'other',
    name: cb?.types[String(e.type)]?.name ?? names?.objects?.[String(e.type)] ?? '',
  }));

  return { readAt: clanObjectsReadAt(clanId), now, objects, events };
}

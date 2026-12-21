/**
 * Tools → Crypts' starting numbers for one player (docs/crypts.md): the city's
 * part of a Crypt march from the last city read (game_city_snapshots.crypts),
 * plus the best Crypt captain's own — level, stars, the gear he wears with its
 * gems and enchantments — and the player's best Crypt artifact as last seen.
 *
 * An estimate, which the page lets the reader correct from the game's own
 * captain Statistics: an artifact worn by a benched captain is only known from
 * the last time it was in the line-up, and which artifact the Crypt captain
 * wears is a guess (the best one).
 */
import {
  CRYPT_FAMILIES, CRYPT_TAR, artifactCrypt, captainCrypt, cryptWeight, familyTotal, lockedCryptLevels, sumBonus,
  type CaptainCryptParts, type CryptBonus, type CryptFamily, type CryptSpec, type GameCrypts,
} from '../game-protocol/crypts.js';

import type { GameNames } from '../game-protocol/static-data.js';
import {
  getLatestCityCrypts, getPlayerArtifacts, getPlayerCaptains, getPlayerEquipment, getPlayerTechs,
} from './repositories/game-profile-repo.js';

export interface CryptFamilyView {
  family: CryptFamily;
  /** The game's name of the Tar it takes ("Tar", "Rare Tar", "Epic Tar", "Lava Oil"). */
  tar: string;
  /** Sprite names: the family's Crypt on the map, its Tar. */
  icon: string | null;
  tarIcon: string | null;
  levels: Array<{ level: number; spec: CryptSpec; sigils?: number }>;
}

/** Each kind of Crypt the game has, lowest level first. */
export function cryptFamilies(names: GameNames | null): CryptFamilyView[] {
  const crypts = names?.crypts;
  if (!crypts) return [];
  return CRYPT_FAMILIES
    .map((family) => ({
      family,
      tar: names?.gifts?.[String(CRYPT_TAR[family])]?.chest ?? '',
      icon: crypts.art?.crypts?.[family]?.icon ?? null,
      tarIcon: crypts.art?.tar?.[family]?.icon ?? null,
      levels: Object.entries(crypts.families[family] ?? {})
        .map(([level, spec]) => {
          // Tartaros: Olympian Sigils per step of health explored.
          const sigils = family === 'tartaros' ? crypts.sigils?.[level] : undefined;
          return { level: Number(level), spec, ...(sigils ? { sigils } : {}) };
        })
        .sort((a, b) => a.level - b.level),
    }))
    .filter((f) => f.levels.length);
}

export interface CryptLocks {
  /** Per kind of Crypt, the levels the player's research doesn't open yet (lowest first). */
  locked: Record<CryptFamily, number[]>;
  /** When the research was last read (ISO). */
  readAt: string | null;
}

/**
 * The Crypt levels one player can't explore yet, from their research as last
 * read against each level's own condition (names.json crypts.unlocks). Null
 * when either is missing — the page then treats every level as open.
 */
export function cryptLocks(clanId: number, playerId: number, names: GameNames | null): CryptLocks | null {
  const unlocks = names?.crypts?.unlocks;
  if (!unlocks) return null;
  const techs = getPlayerTechs(clanId, playerId);
  if (!Object.keys(techs.levels).length) return null;
  return { locked: lockedCryptLevels(unlocks, techs.levels), readAt: techs.readAt };
}

export interface CryptEstimate {
  /** When the city was read. */
  readAt: string;
  gameDate: string;
  city: CryptBonus;
  captain: { id: number; name: string; icon: string | null; level: number; stars: number; inLineup: boolean; parts: CaptainCryptParts } | null;
  artifact: { type: number; name: string; icon: string | null; level: number; star: number; inLineup: boolean; lastSeen: string; bonus: CryptBonus } | null;
  /** Efficiency and cost per kind of Crypt: what the calculator starts from. */
  totals: Record<CryptFamily, { eff: number; cost: number }>;
}

/** One player's estimate, or null before a city read carried the Crypt part (format 24 names). */
export function cryptEstimate(clanId: number, playerId: number, names: GameNames | null): CryptEstimate | null {
  const crypts: GameCrypts | undefined = names?.crypts;
  if (!crypts) return null;
  const read = getLatestCityCrypts(clanId, playerId);
  if (!read) return null;

  const equipment = getPlayerEquipment(clanId, playerId).filter((e) => e.itemType > 0);
  let captain: CryptEstimate['captain'] = null;
  let best = 0;
  for (const c of getPlayerCaptains(clanId, playerId)) {
    const worn = equipment.filter((e) => e.captainId === c.captainId).map((e) => ({ type: e.itemType, enchantment: e.enchantment, gems: e.gems }));
    const parts = captainCrypt({ id: c.captainId, level: c.level, stars: c.stars }, worn, crypts);
    const weight = cryptWeight(sumBonus(parts.level, parts.stars, parts.gear, parts.inserts));
    if (weight > best) {
      best = weight;
      captain = {
        id: c.captainId, name: names?.captains?.[String(c.captainId)]?.name ?? `#${c.captainId}`,
        icon: names?.captains?.[String(c.captainId)]?.icon || null,
        level: c.level, stars: c.stars, inLineup: c.slot > 0, parts,
      };
    }
  }

  let artifact: CryptEstimate['artifact'] = null;
  best = 0;
  for (const a of getPlayerArtifacts(clanId, playerId)) {
    const type = names?.artifacts?.[String(a.artifactType)];
    const bonus = artifactCrypt(a, type, crypts);
    const weight = cryptWeight(bonus);
    if (weight > best) {
      best = weight;
      artifact = {
        type: a.artifactType, name: type?.name ?? `#${a.artifactType}`, icon: type?.icon || null, level: a.level, star: a.star,
        inLineup: a.inLineup, lastSeen: a.lastSeen, bonus,
      };
    }
  }

  const total = sumBonus(read.crypts, captain?.parts.level, captain?.parts.stars, captain?.parts.gear, captain?.parts.inserts, artifact?.bonus);
  const totals = Object.fromEntries(CRYPT_FAMILIES.map((f) => [f, familyTotal(total, f)])) as CryptEstimate['totals'];
  return { readAt: read.capturedAt, gameDate: read.gameDate, city: read.crypts, captain, artifact, totals };
}

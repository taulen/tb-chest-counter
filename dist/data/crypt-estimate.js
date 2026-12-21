"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.cryptFamilies = cryptFamilies;
exports.cryptLocks = cryptLocks;
exports.cryptEstimate = cryptEstimate;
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
const crypts_js_1 = require("../game-protocol/crypts.js");
const game_profile_repo_js_1 = require("./repositories/game-profile-repo.js");
/** Each kind of Crypt the game has, lowest level first. */
function cryptFamilies(names) {
    const crypts = names?.crypts;
    if (!crypts)
        return [];
    return crypts_js_1.CRYPT_FAMILIES
        .map((family) => ({
        family,
        tar: names?.gifts?.[String(crypts_js_1.CRYPT_TAR[family])]?.chest ?? '',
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
/**
 * The Crypt levels one player can't explore yet, from their research as last
 * read against each level's own condition (names.json crypts.unlocks). Null
 * when either is missing — the page then treats every level as open.
 */
function cryptLocks(clanId, playerId, names) {
    const unlocks = names?.crypts?.unlocks;
    if (!unlocks)
        return null;
    const techs = (0, game_profile_repo_js_1.getPlayerTechs)(clanId, playerId);
    if (!Object.keys(techs.levels).length)
        return null;
    return { locked: (0, crypts_js_1.lockedCryptLevels)(unlocks, techs.levels), readAt: techs.readAt };
}
/** One player's estimate, or null before a city read carried the Crypt part (format 24 names). */
function cryptEstimate(clanId, playerId, names) {
    const crypts = names?.crypts;
    if (!crypts)
        return null;
    const read = (0, game_profile_repo_js_1.getLatestCityCrypts)(clanId, playerId);
    if (!read)
        return null;
    const equipment = (0, game_profile_repo_js_1.getPlayerEquipment)(clanId, playerId).filter((e) => e.itemType > 0);
    let captain = null;
    let best = 0;
    for (const c of (0, game_profile_repo_js_1.getPlayerCaptains)(clanId, playerId)) {
        const worn = equipment.filter((e) => e.captainId === c.captainId).map((e) => ({ type: e.itemType, enchantment: e.enchantment, gems: e.gems }));
        const parts = (0, crypts_js_1.captainCrypt)({ id: c.captainId, level: c.level, stars: c.stars }, worn, crypts);
        const weight = (0, crypts_js_1.cryptWeight)((0, crypts_js_1.sumBonus)(parts.level, parts.stars, parts.gear, parts.inserts));
        if (weight > best) {
            best = weight;
            captain = {
                id: c.captainId, name: names?.captains?.[String(c.captainId)]?.name ?? `#${c.captainId}`,
                icon: names?.captains?.[String(c.captainId)]?.icon || null,
                level: c.level, stars: c.stars, inLineup: c.slot > 0, parts,
            };
        }
    }
    let artifact = null;
    best = 0;
    for (const a of (0, game_profile_repo_js_1.getPlayerArtifacts)(clanId, playerId)) {
        const type = names?.artifacts?.[String(a.artifactType)];
        const bonus = (0, crypts_js_1.artifactCrypt)(a, type, crypts);
        const weight = (0, crypts_js_1.cryptWeight)(bonus);
        if (weight > best) {
            best = weight;
            artifact = {
                type: a.artifactType, name: type?.name ?? `#${a.artifactType}`, icon: type?.icon || null, level: a.level, star: a.star,
                inLineup: a.inLineup, lastSeen: a.lastSeen, bonus,
            };
        }
    }
    const total = (0, crypts_js_1.sumBonus)(read.crypts, captain?.parts.level, captain?.parts.stars, captain?.parts.gear, captain?.parts.inserts, artifact?.bonus);
    const totals = Object.fromEntries(crypts_js_1.CRYPT_FAMILIES.map((f) => [f, (0, crypts_js_1.familyTotal)(total, f)]));
    return { readAt: read.capturedAt, gameDate: read.gameDate, city: read.crypts, captain, artifact, totals };
}
//# sourceMappingURL=crypt-estimate.js.map
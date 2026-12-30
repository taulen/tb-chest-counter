"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createGameRouter = createGameRouter;
/**
 * Read API for what the game protocol collects about players: the profile
 * header (role, joined, city level, VIP, Gold Pass, hero), research and hero
 * talents with their change history, and per-member hero avatars for lists.
 *
 * Mounted at /api/game behind requireAuth + requireClanContext, so `req.clanId`
 * is the caller's active clan and every query is scoped to it. A member that is
 * not linked to a game player yet answers `{ linked: false }`, not an error.
 */
const express_1 = require("express");
const database_js_1 = require("../../data/database.js");
const game_player_names_js_1 = require("../../data/game-player-names.js");
const member_repo_js_1 = require("../../data/repositories/member-repo.js");
const game_profile_repo_js_1 = require("../../data/repositories/game-profile-repo.js");
const titles_js_1 = require("../../game-protocol/titles.js");
const game_clan_repo_js_1 = require("../../data/repositories/game-clan-repo.js");
const member_tiers_js_1 = require("../../data/member-tiers.js");
const avatar_repo_js_1 = require("../../data/repositories/avatar-repo.js");
const account_invite_repo_js_1 = require("../../data/repositories/account-invite-repo.js");
const roster_changes_js_1 = require("../../data/roster-changes.js");
const roster_changes_repo_js_1 = require("../../data/repositories/roster-changes-repo.js");
const member_timeline_js_1 = require("../../data/member-timeline.js");
const index_js_1 = require("../../config/index.js");
const tech_trees_js_1 = require("../../game-protocol/tech-trees.js");
const tech_first_seen_js_1 = require("../../game-protocol/tech-first-seen.js");
const tier_costs_js_1 = require("../../game-protocol/tier-costs.js");
const city_stats_js_1 = require("../../game-protocol/city-stats.js");
const static_data_js_1 = require("../../game-protocol/static-data.js");
const index_js_2 = require("../../game-art/index.js");
const selection_js_1 = require("../../game-art/selection.js");
const clan_logo_js_1 = require("../../game-art/clan-logo.js");
const clan_buildings_view_js_1 = require("../../data/clan-buildings-view.js");
const clan_wealth_view_js_1 = require("../../data/clan-wealth-view.js");
const clan_repo_js_1 = require("../../data/repositories/clan-repo.js");
const leaderboard_handler_js_1 = require("./leaderboard-handler.js");
const chat_commands_js_1 = require("../../scheduler/chat-commands.js");
const chat_command_repo_js_1 = require("../../data/repositories/chat-command-repo.js");
const user_repo_js_1 = require("../../data/repositories/user-repo.js");
const clan_announcement_repo_js_1 = require("../../data/repositories/clan-announcement-repo.js");
const translate_js_1 = require("../../external/translate.js");
const item_icons_js_1 = require("../../game-art/item-icons.js");
const messages_js_1 = require("../../game-protocol/messages.js");
const artifacts_js_1 = require("../../game-protocol/artifacts.js");
const equipment_js_1 = require("../../game-protocol/equipment.js");
const event_mapping_js_1 = require("../../game-protocol/event-mapping.js");
const olympus_js_1 = require("../../game-protocol/olympus.js");
const tournament_results_js_1 = require("../../game-protocol/tournament-results.js");
const game_event_repo_js_1 = require("../../data/repositories/game-event-repo.js");
const event_result_repo_js_1 = require("../../data/repositories/event-result-repo.js");
const hero_levels_js_1 = require("../../game-protocol/hero-levels.js");
const factions_js_1 = require("../../game-protocol/factions.js");
const dragon_js_1 = require("../../game-protocol/dragon.js");
const city_activity_js_1 = require("../../game-protocol/city-activity.js");
const battle_data_js_1 = require("../../data/battle-data.js");
/**
 * The trees with each tree's and node's sprite as a URL (the game's own icon
 * from the art pipeline), memoised per trees + art version.
 */
let withIconsMemo = null;
function treesWithIcons(trees) {
    const art = (0, index_js_2.currentGameArt)();
    const key = `${trees.version}|${art?.version ?? ''}`;
    if (withIconsMemo?.key === key)
        return withIconsMemo.value;
    const techIcons = art?.mappings?.techs ?? {};
    const value = {
        ...trees,
        trees: trees.trees.map((tr) => ({
            ...tr,
            // Image names are safeArtName forms (lower case); the tree data keeps the game's spelling.
            iconUrl: tr.icon ? (0, index_js_2.gameArtUrl)((0, selection_js_1.safeArtName)(tr.icon)) : null,
            nodes: tr.nodes.map((n) => {
                const name = techIcons[String(n.techId)] ?? (n.icon ? (0, selection_js_1.safeArtName)(n.icon) : '');
                return { ...n, iconUrl: name ? (0, index_js_2.gameArtUrl)(name) : null };
            }),
        })),
    };
    withIconsMemo = { key, value };
    return value;
}
/** Every research's sprite URL by tech id, from the trees — the ones the game doesn't draw too (null when the art has none). */
function techIconUrls(trees) {
    const withIcons = treesWithIcons(trees);
    const out = new Map();
    for (const t of trees.trees)
        for (const n of t.unplaced ?? [])
            out.set(n.techId, n.icon ? (0, index_js_2.gameArtUrl)((0, selection_js_1.safeArtName)(n.icon)) : null);
    for (const t of withIcons.trees)
        for (const n of t.nodes)
            out.set(n.techId, n.iconUrl);
    return out;
}
/** Unix seconds → ISO. */
const isoOf = (s) => new Date(s * 1000).toISOString();
/**
 * A city's activity (city-activity.ts) as the profile's "Right now" card
 * reads it: every id named (English — the page's tGame translates), with the
 * game's picture where the art has one, times as ISO.
 */
function activityView(a, names, techIcons) {
    const units = (0, battle_data_js_1.loadBattleData)()?.units ?? {};
    const equipmentArt = (0, index_js_2.currentGameArt)()?.mappings?.equipment ?? {};
    const r = a.research;
    return {
        research: r ? {
            techId: r.techId,
            name: names?.techs[String(r.techId)]?.name ?? null,
            maxLevel: names?.techs[String(r.techId)]?.maxLevel ?? null,
            iconUrl: techIcons.get(r.techId) ?? null,
            level: r.level,
            startedAt: isoOf(r.startedAt),
            endsAt: isoOf(r.endsAt),
        } : null,
        training: a.training.map((x) => {
            const u = units[String(x.unitId)];
            return {
                unitId: x.unitId,
                name: names?.units?.[String(x.unitId)] ?? u?.name ?? null,
                icon: u?.icon ?? null,
                tier: u?.tier ?? null,
                count: x.count,
                startedAt: isoOf(x.startedAt),
                endsAt: isoOf(x.endsAt),
            };
        }),
        forge: a.forge.map((x) => {
            const e = names?.equipment?.[String(x.equipmentId)];
            const img = equipmentArt[String(x.equipmentId)];
            return {
                equipmentId: x.equipmentId,
                name: e?.name ?? null,
                grade: e?.grade ?? null,
                gradeName: e?.grade ? names?.equipmentGrades?.[String(e.grade)] ?? null : null,
                iconUrl: img ? (0, index_js_2.gameArtUrl)(img) : null,
                startedAt: isoOf(x.startedAt),
                endsAt: isoOf(x.endsAt),
            };
        }),
        buildings: a.buildings.map((x) => ({
            type: x.type,
            name: names?.buildings?.[String(x.type)] ?? null,
            // The game's picture of the building at the level being built.
            iconUrl: (() => {
                const icon = (0, static_data_js_1.buildingIconAt)(names?.buildingIcons?.[String(x.type)], x.level);
                return icon ? (0, index_js_2.gameArtUrl)((0, selection_js_1.safeArtName)(icon)) : null;
            })(),
            level: x.level,
            startedAt: isoOf(x.startedAt),
            endsAt: isoOf(x.endsAt),
        })),
        unknown: a.unknown,
    };
}
const CHANGES_DAYS = 90;
/** The strip over My Clan's tabs shows the newest announcement of this many days. */
const LATEST_ANNOUNCEMENT_DAYS = 14;
/** The clan's newest announcement of the last LATEST_ANNOUNCEMENT_DAYS, headline only, or null. */
function latestAnnouncement(clanId) {
    const a = (0, clan_announcement_repo_js_1.listAnnouncements)(clanId, 1, new Date(Date.now() - LATEST_ANNOUNCEMENT_DAYS * 86_400_000).toISOString())[0];
    return a ? { entryId: a.entryId, at: a.at, author: a.author, headline: a.headline } : null;
}
/** Bonus changes one profile request sends at most (newest first). */
const STAT_CHANGES_MAX = 200;
/** Joins & leaves: a page, the most one request may ask for, and the header's window. */
const ROSTER_PAGE_DEFAULT = 50;
const ROSTER_PAGE_MAX = 200;
const ROSTER_COUNT_DAYS = 30;
/** A stored event run as the API sends it: the site's event key when the catalog knows the title. */
function eventRunApi(r, nowSec) {
    return {
        type: r.eventType,
        run: r.run,
        occurrence: r.occurrence,
        code: r.code,
        title: r.title,
        /** The event it is a run of (Events → In-game rankings ?event=). */
        group: (0, game_event_repo_js_1.eventGroupKey)(r),
        /** One of the short rotating tournaments (2–5 h). */
        short: (0, game_event_repo_js_1.isShortRun)(r),
        eventKey: (0, event_mapping_js_1.catalogKeyForEventTitle)(r.title),
        /** Ranked across its matchup (Sealed in Flame): ranks are the game's Ranking tab's, members outside its top 100 have none. */
        matchupRanked: (0, olympus_js_1.isMatchupRankedRun)(r),
        /** An epic event: the game ranks it only once it ends (its result in the journal), every member at 0 until then. */
        rankedAtEnd: r.eventType === tournament_results_js_1.EPIC_EVENT_TYPE,
        startsAt: r.startsAt ? new Date(r.startsAt * 1000).toISOString() : null,
        endsAt: r.endsAt ? new Date(r.endsAt * 1000).toISOString() : null,
        live: (r.startsAt ?? 0) <= nowSec && (r.endsAt === null || r.endsAt > nowSec),
        readAt: r.lastRead,
    };
}
/** game player id → the name the site shows (the linked member's) and the member id, for event standings. */
const playerNames = game_player_names_js_1.gamePlayerNames;
/**
 * names.json for the profile header (its titles). loadGameNames asks the
 * game's versions endpoint every call, and the header is on every profile
 * view: once names are in hand they are served at once and refreshed in the
 * background at most every 10 minutes. Only the very first call waits.
 */
const HEADER_NAMES_TTL_MS = 10 * 60_000;
let headerNamesCache = { at: 0, names: null, refreshing: null };
async function headerGameNames() {
    const c = headerNamesCache;
    if (c.names && Date.now() - c.at < HEADER_NAMES_TTL_MS)
        return c.names;
    if (!c.refreshing) {
        c.refreshing = (0, static_data_js_1.loadGameNames)()
            .then((n) => { headerNamesCache = { at: Date.now(), names: n, refreshing: null }; return n; })
            .catch(() => { headerNamesCache = { ...headerNamesCache, at: Date.now(), refreshing: null }; return headerNamesCache.names; });
    }
    return c.names ?? c.refreshing;
}
function createGameRouter() {
    const router = (0, express_1.Router)();
    /** Profile header data for one member. */
    router.get('/members/:memberId', async (req, res) => {
        const clanId = req.clanId;
        const memberId = Number.parseInt(String(req.params.memberId), 10);
        if (!Number.isFinite(memberId) || !(0, member_repo_js_1.getMemberById)(memberId, clanId)) {
            res.status(404).json({ error: 'Member not found' });
            return;
        }
        const playerId = (0, game_profile_repo_js_1.gamePlayerIdForMember)(memberId, clanId);
        if (playerId === null) {
            res.json({ linked: false });
            return;
        }
        // The titles they hold (402 field 19 / city field 21), still running:
        // names, bonus texts and durations from the titles table (T29), the
        // game's round icon and picture when extracted.
        const names = await headerGameNames();
        const art = (0, index_js_2.currentGameArt)()?.mappings;
        const titleUrl = (map) => (id) => {
            const img = map?.[String(id)];
            return img ? (0, index_js_2.gameArtUrl)(img) : null;
        };
        // Whether their VIP status ran at the newest city read (field 16, city-activity.ts):
        // the record keeps a level after it lapses. Null: not known (not read since v164).
        const vip = (0, game_profile_repo_js_1.getLatestCityActivity)(clanId, playerId)?.activity.vip;
        res.json({
            linked: true,
            player: (0, game_profile_repo_js_1.getGamePlayer)(clanId, playerId),
            vipActive: vip === undefined ? null : vip !== null,
            // When they left, for a member off the roster (the header says "Left the clan …"), else null.
            leftAt: (0, member_repo_js_1.getMemberLeftAt)(memberId, clanId),
            // The photo the player's own account uploaded (the profile shows it before the hero portrait), or null.
            photoUrl: (0, avatar_repo_js_1.photoUrlForPlayer)(playerId),
            city: (0, game_profile_repo_js_1.getLatestCity)(clanId, playerId),
            // G/S/E/M tiers and crypt level from the member's research (null until read).
            tiers: (0, member_tiers_js_1.getMemberTiers)(clanId).get(memberId) ?? null,
            titles: (0, titles_js_1.titleViews)(names, (0, game_profile_repo_js_1.getPlayerTitles)(clanId, playerId), Math.floor(Date.now() / 1000), {
                icon: titleUrl(art?.titles),
                art: titleUrl(art?.titleArt),
            }),
        });
    });
    /**
     * A member's Gold Ingots: the current value and one reading per game day
     * (the Might tab's chart). `days` bounds the history; 0 or absent = all of it.
     */
    router.get('/members/:memberId/gold-ingots', (req, res) => {
        const clanId = req.clanId;
        const memberId = Number.parseInt(String(req.params.memberId), 10);
        if (!Number.isFinite(memberId) || !(0, member_repo_js_1.getMemberById)(memberId, clanId)) {
            res.status(404).json({ error: 'Member not found' });
            return;
        }
        const playerId = (0, game_profile_repo_js_1.gamePlayerIdForMember)(memberId, clanId);
        if (playerId === null) {
            res.json({ linked: false, current: null, readAt: null, points: [] });
            return;
        }
        const days = Math.min(Math.max(Number.parseInt(String(req.query.days ?? '0'), 10) || 0, 0), 3650);
        const since = days > 0 ? new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10) : '';
        res.json({ linked: true, ...(0, game_profile_repo_js_1.getPlayerGoldIngotsDaily)(clanId, playerId, since) });
    });
    /** Research + hero talent levels for one member, and their recent changes. */
    router.get('/members/:memberId/techs', (req, res) => {
        const clanId = req.clanId;
        const memberId = Number.parseInt(String(req.params.memberId), 10);
        if (!Number.isFinite(memberId) || !(0, member_repo_js_1.getMemberById)(memberId, clanId)) {
            res.status(404).json({ error: 'Member not found' });
            return;
        }
        const playerId = (0, game_profile_repo_js_1.gamePlayerIdForMember)(memberId, clanId);
        if (playerId === null) {
            res.json({ linked: false, levels: {}, readAt: null, changes: [] });
            return;
        }
        const { levels, readAt } = (0, game_profile_repo_js_1.getPlayerTechs)(clanId, playerId);
        const since = new Date(Date.now() - CHANGES_DAYS * 86_400_000).toISOString();
        res.json({ linked: true, levels, readAt, changes: (0, game_profile_repo_js_1.getPlayerTechChanges)(clanId, playerId, since) });
    });
    /**
     * A member's construction, troop training and research speed — the game's
     * Statistics page, from their city (city-speeds.ts) — the latest read with
     * where each comes from, and one point per game day read since (history).
     */
    router.get('/members/:memberId/speeds', (req, res) => {
        const clanId = req.clanId;
        const memberId = Number.parseInt(String(req.params.memberId), 10);
        if (!Number.isFinite(memberId) || !(0, member_repo_js_1.getMemberById)(memberId, clanId)) {
            res.status(404).json({ error: 'Member not found' });
            return;
        }
        const playerId = (0, game_profile_repo_js_1.gamePlayerIdForMember)(memberId, clanId);
        if (playerId === null) {
            res.json({ linked: false, latest: null, history: [] });
            return;
        }
        const rows = (0, game_profile_repo_js_1.getPlayerSpeeds)(clanId, playerId);
        const last = rows[rows.length - 1] ?? null;
        // The boosts the newest read saw that are still running (city-activity.ts):
        // the game's Statistics page adds them on top while they run. The stored
        // speeds and their history stay the lasting bonuses.
        const nowSec = Math.floor(Date.now() / 1000);
        const boosts = ((0, game_profile_repo_js_1.getLatestCityActivity)(clanId, playerId)?.activity.boosts ?? [])
            .filter((b) => b.endsAt > nowSec)
            .map((b) => ({ endsAt: isoOf(b.endsAt), construction: b.speeds[0], training: b.speeds[1], research: b.speeds[2] }));
        res.json({
            linked: true,
            latest: last ? { gameDate: last.gameDate, readAt: last.capturedAt, speeds: last.speeds } : null,
            boosts,
            history: rows.map((r) => ({
                gameDate: r.gameDate,
                research: r.speeds.research.total,
                construction: r.speeds.construction.total,
                training: r.speeds.training.total,
            })),
        });
    });
    /**
     * What a member's city was doing at its newest read (city-activity.ts):
     * the research in progress, troops in training, the forge, buildings being
     * upgraded — the profile's "Right now". `readAt` null: not read since v164.
     */
    router.get('/members/:memberId/activity', async (req, res) => {
        const clanId = req.clanId;
        const memberId = Number.parseInt(String(req.params.memberId), 10);
        if (!Number.isFinite(memberId) || !(0, member_repo_js_1.getMemberById)(memberId, clanId)) {
            res.status(404).json({ error: 'Member not found' });
            return;
        }
        const playerId = (0, game_profile_repo_js_1.gamePlayerIdForMember)(memberId, clanId);
        if (playerId === null) {
            res.json({ linked: false, readAt: null });
            return;
        }
        const latest = (0, game_profile_repo_js_1.getLatestCityActivity)(clanId, playerId);
        if (!latest) {
            res.json({ linked: true, readAt: null });
            return;
        }
        const [names, trees] = await Promise.all([headerGameNames(), (0, tech_trees_js_1.loadTechTrees)().catch(() => null)]);
        res.json({
            linked: true,
            readAt: latest.capturedAt,
            ...activityView(latest.activity, names, trees ? techIconUrls(trees) : new Map()),
        });
    });
    /**
     * A member's every city bonus (city-stats.ts): the latest read and the
     * first one ("kind:label" → [percent, flat]), and every change between
     * reads, newest first.
     */
    router.get('/members/:memberId/stats', (req, res) => {
        const clanId = req.clanId;
        const memberId = Number.parseInt(String(req.params.memberId), 10);
        if (!Number.isFinite(memberId) || !(0, member_repo_js_1.getMemberById)(memberId, clanId)) {
            res.status(404).json({ error: 'Member not found' });
            return;
        }
        const playerId = (0, game_profile_repo_js_1.gamePlayerIdForMember)(memberId, clanId);
        if (playerId === null) {
            res.json({ linked: false, latest: null, first: null, changes: [], changeCount: 0 });
            return;
        }
        const rows = (0, game_profile_repo_js_1.getPlayerStats)(clanId, playerId);
        const last = rows[rows.length - 1] ?? null;
        const first = rows[0] ?? null;
        const changes = (0, city_stats_js_1.statChanges)(rows);
        // The boosts the newest read saw that still run, each line named as the
        // lasting bonuses are (city-activity.ts): the page adds them on top.
        const nowSec = Math.floor(Date.now() / 1000);
        const boosts = ((0, game_profile_repo_js_1.getLatestCityActivity)(clanId, playerId)?.activity.bonusBoosts ?? [])
            .filter((b) => b.endsAt > nowSec)
            .map((b) => ({ endsAt: isoOf(b.endsAt), stats: b.stats }));
        res.json({
            linked: true,
            latest: last ? { gameDate: last.gameDate, readAt: last.capturedAt, stats: last.stats } : null,
            boosts,
            first: first ? { gameDate: first.gameDate, stats: first.stats } : null,
            changes: changes.slice(0, STAT_CHANGES_MAX),
            changeCount: changes.length,
        });
    });
    /**
     * A member's captains as the game's Captains screen shows them — level, star
     * level, active line-up slot — with the portrait, full artwork, rarity and
     * the current star level's bonuses; plus recent level/star changes.
     */
    router.get('/members/:memberId/captains', async (req, res) => {
        const clanId = req.clanId;
        const memberId = Number.parseInt(String(req.params.memberId), 10);
        if (!Number.isFinite(memberId) || !(0, member_repo_js_1.getMemberById)(memberId, clanId)) {
            res.status(404).json({ error: 'Member not found' });
            return;
        }
        const playerId = (0, game_profile_repo_js_1.gamePlayerIdForMember)(memberId, clanId);
        if (playerId === null) {
            res.json({ linked: false, hero: null, dragon: null, hallOfFame: null, captains: [], changes: [], artifacts: [], artifactChanges: [], equipmentChanges: [] });
            return;
        }
        const names = await (0, static_data_js_1.loadGameNames)().catch(() => null);
        const mappings = (0, index_js_2.currentGameArt)()?.mappings;
        const portraits = mappings?.captains ?? {};
        // Artifact / equipment / gem icons from the game's bundles, null until extracted.
        const iconUrl = (map, id) => {
            const img = map?.[String(id)];
            return img ? (0, index_js_2.gameArtUrl)(img) : null;
        };
        const artifactIconUrl = (type) => iconUrl(mappings?.artifacts, type);
        const itemView = (type, enchantment, gems) => {
            const { icon: _icon, ...v } = (0, equipment_js_1.describeItem)(type, enchantment, gems, names);
            return {
                ...v,
                iconUrl: iconUrl(mappings?.equipment, type),
                enchantment: v.enchantment ? { ...v.enchantment, iconUrl: iconUrl(mappings?.inserts, v.enchantment.id) } : null,
                gems: v.gems.map((g) => ({ ...g, iconUrl: iconUrl(mappings?.inserts, g.id) })),
            };
        };
        // Every captain's worn items (city fields 9 + 10), by captain.
        const gear = new Map();
        for (const it of (0, game_profile_repo_js_1.getPlayerEquipment)(clanId, playerId)) {
            if (!gear.has(it.captainId))
                gear.set(it.captainId, []);
            gear.get(it.captainId).push({ position: it.position, itemType: it.itemType, firstSeen: it.firstSeen, ...itemView(it.itemType, it.enchantment, it.gems) });
        }
        // The game's captain tile pieces (rarity back + frame, stars) and the
        // captain screen's full-body art (carter_scaled), when extracted. The level
        // plate goes by the level: the page picks it (lib/game-art.js levelPlate).
        const tile = mappings?.captainTile;
        const fullArt = mappings?.captainArt ?? {};
        const describe = (id) => {
            const c = names?.captains?.[String(id)];
            const portrait = portraits[String(id)];
            const starLevels = Object.keys(c?.stars ?? {}).map(Number).filter(Number.isFinite);
            const rarity = c?.rarity ?? 0;
            const full = fullArt[String(id)];
            return {
                name: c?.name ?? `#${id}`,
                rarity,
                rarityName: c?.rarityName ?? '',
                maxStars: starLevels.length ? Math.max(...starLevels) : 0,
                iconUrl: portrait ? (0, index_js_2.gameArtUrl)(portrait) : null,
                artUrl: full ? (0, index_js_2.gameArtUrl)(full) : c?.art ? (0, index_js_2.gameArtUrl)((0, selection_js_1.safeArtName)(c.art)) : null,
                tileBackUrl: tile?.backs?.[String(rarity)] ? (0, index_js_2.gameArtUrl)(tile.backs[String(rarity)]) : null,
                tileFrameUrl: tile?.frames?.[String(rarity)] ? (0, index_js_2.gameArtUrl)(tile.frames[String(rarity)]) : null,
            };
        };
        const since = new Date(Date.now() - CHANGES_DAYS * 86_400_000).toISOString();
        // The hero leads the tab: its portrait in the player's frame with the
        // level plate, its level / XP and what it wears — all city field 9's
        // entry id 1 (level / XP stored since Nov 2026; the player record's hero
        // level until then). NOT city field 26: that is the dragon. The player
        // record and the city are both read every scan; the record's level is
        // the one shown, and the entry's XP only counts while it is at that level.
        const player = (0, game_profile_repo_js_1.getGamePlayer)(clanId, playerId);
        const heroEntry = (0, game_profile_repo_js_1.getPlayerHeroEntry)(clanId, playerId);
        const heroLevel = player?.heroLevel ?? heroEntry?.level ?? null;
        const heroXp = heroEntry && heroEntry.level === heroLevel ? heroEntry.xp : null;
        const heroView = heroLevel !== null && heroXp !== null ? (0, hero_levels_js_1.heroLevelView)(names, equipment_js_1.HERO_ENTRY_ID, heroLevel, 0, false) : null;
        const hero = player ? {
            name: names?.heroes?.[String(player.heroAvatar)]?.name || null,
            level: heroLevel,
            heroLevel,
            xp: heroXp,
            xpFloor: heroView?.xpFloor ?? null,
            xpNext: heroView?.xpNext ?? null,
            avatarUrl: player.avatarUrl,
            frameUrl: player.frameUrl,
            firstSeen: heroEntry?.firstSeen ?? null,
            // Level-ups from the player record (the hero has no captain history rows).
            changes: (0, game_profile_repo_js_1.getPlayerHeroLevelChanges)(clanId, playerId, since),
            equipment: gear.get(equipment_js_1.HERO_ENTRY_ID) ?? [],
            gearSlots: equipment_js_1.HERO_GEAR_POSITIONS,
        } : null;
        // The Hall of Fame: faction levels are city techs 800–803 (factions.ts).
        const techs = (0, game_profile_repo_js_1.getPlayerTechs)(clanId, playerId);
        const hallOfFame = (0, factions_js_1.hallOfFameView)(names, techs.readAt ? techs.levels : null, (n) => (0, index_js_2.gameArtUrl)((0, selection_js_1.safeArtName)(n)));
        // The dragon: city field 26 of the latest daily city snapshot, on the
        // Dragons table's levels and evolutions (dragon.ts).
        const city = (0, game_profile_repo_js_1.getLatestCity)(clanId, playerId);
        const dragon = city ? (0, dragon_js_1.dragonView)(names, city.dragon, (n) => (0, index_js_2.gameArtUrl)((0, selection_js_1.safeArtName)(n))) : null;
        res.json({
            linked: true,
            hero,
            dragon: dragon ? { ...dragon, readAt: city?.capturedAt ?? null } : null,
            hallOfFame,
            // Shared tile art: the star sprites (null until extracted).
            tileArt: {
                starOnUrl: tile?.starOn ? (0, index_js_2.gameArtUrl)(tile.starOn) : null,
                starOffUrl: tile?.starOff ? (0, index_js_2.gameArtUrl)(tile.starOff) : null,
            },
            captains: (0, game_profile_repo_js_1.getPlayerCaptains)(clanId, playerId).map((c) => {
                // The XP window of its level and the Stats screen (Heroes table, T10).
                const view = (0, hero_levels_js_1.heroLevelView)(names, c.captainId, c.level, c.stars);
                return {
                    ...c,
                    ...describe(c.captainId),
                    xpFloor: view?.xpFloor ?? null,
                    xpNext: view?.xpNext ?? null,
                    stats: view?.stats ?? null,
                    starBonuses: names?.captains?.[String(c.captainId)]?.stars?.[String(c.stars)] ?? [],
                    equipment: gear.get(c.captainId) ?? [],
                    gearSlots: equipment_js_1.CAPTAIN_GEAR_POSITIONS,
                };
            }),
            changes: (0, game_profile_repo_js_1.getPlayerCaptainChanges)(clanId, playerId, since).map((c) => {
                const { name, iconUrl } = describe(c.captainId);
                return { ...c, name, iconUrl };
            }),
            // The artifacts the line-up captains wear (city field 14): what the
            // game's artifact book shows for each, at its level / star level / rolls.
            artifacts: (0, game_profile_repo_js_1.getPlayerArtifacts)(clanId, playerId).map((a) => {
                const { icon: _icon, ...view } = (0, artifacts_js_1.describeArtifact)(a.artifactType, a.level, a.star, a.bonuses, names?.artifacts);
                return { ...a, ...view, iconUrl: artifactIconUrl(a.artifactType) };
            }),
            artifactChanges: (0, game_profile_repo_js_1.getPlayerArtifactChanges)(clanId, playerId, since).map((c) => {
                const { name, rarity } = (0, artifacts_js_1.describeArtifact)(c.artifactType, c.level, c.star, [], names?.artifacts);
                return { ...c, name, rarity, iconUrl: artifactIconUrl(c.artifactType) };
            }),
            equipmentChanges: (0, game_profile_repo_js_1.getPlayerEquipmentChanges)(clanId, playerId, since).map((c) => ({
                ...c,
                name: c.itemType ? (0, equipment_js_1.describeItem)(c.itemType, 0, [], names).name : '',
                grade: c.itemType ? (0, equipment_js_1.describeItem)(c.itemType, 0, [], names).grade : 0,
                prevName: c.prevType ? (0, equipment_js_1.describeItem)(c.prevType, 0, [], names).name : null,
                iconUrl: c.itemType ? iconUrl(mappings?.equipment, c.itemType) : null,
            })),
        });
    });
    /**
     * Event standings read from the game (Events → In-game rankings).
     * `events`: every event the scans saw standings for, one entry each (the
     * picker), less the nameless ones nobody scored in (listableEventRuns). `runs`, newest first: `?event=<group>` every run of that event;
     * else the runs overlapping `?from=&to=` (ISO; the last 7 days without
     * them). Each run carries its head count and leader, never its standings
     * (/events/standings).
     */
    router.get('/events', (req, res) => {
        const clanId = req.clanId;
        const nowSec = Math.floor(Date.now() / 1000);
        const q = req.query;
        const all = (0, game_event_repo_js_1.listableEventRuns)(clanId, (0, game_event_repo_js_1.listEventRuns)(clanId));
        const events = (0, game_event_repo_js_1.groupEventRuns)(all).map((g) => ({ ...g, eventKey: (0, event_mapping_js_1.catalogKeyForEventTitle)(g.title) }));
        let picked;
        if (q.event) {
            picked = all.filter((r) => (0, game_event_repo_js_1.eventGroupKey)(r) === q.event);
        }
        else {
            let from = q.from ? Math.floor(Date.parse(q.from) / 1000) : NaN;
            let to = q.to ? Math.ceil(Date.parse(q.to) / 1000) : NaN;
            if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
                from = nowSec - 7 * 86_400;
                to = nowSec + 1;
            }
            picked = all.filter((r) => (r.startsAt ?? 0) < to && (r.endsAt === null || r.endsAt > from));
        }
        const summaries = (0, game_event_repo_js_1.summarizeEventRuns)(clanId, picked);
        const names = playerNames(clanId, [...new Set(summaries.flatMap((s) => (s.leader ? [s.leader.playerId] : [])))]);
        res.json({
            events,
            runs: summaries.map((s) => ({
                ...eventRunApi(s, nowSec),
                members: s.members,
                withPoints: s.withPoints,
                leader: s.leader ? { points: s.leader.points, ...names.get(s.leader.playerId) } : null,
            })),
        });
    });
    /**
     * One run's standings: `?type=&run=&occurrence=`, or `?event=<catalog key>`
     * (+ optional `from`/`to` ISO window: the run overlapping it; else the
     * newest run of that event). Each row carries the member it links to and
     * the points before its last change (null on the run's first read).
     */
    router.get('/events/standings', (req, res) => {
        const clanId = req.clanId;
        const nowSec = Math.floor(Date.now() / 1000);
        const q = req.query;
        let run = null;
        if (q.type && q.run && q.occurrence) {
            const key = { eventType: Number(q.type), run: Number(q.run), occurrence: Number(q.occurrence) };
            if ([key.eventType, key.run, key.occurrence].every(Number.isInteger))
                run = (0, game_event_repo_js_1.getEventRun)(clanId, key);
        }
        else if (q.event) {
            const from = q.from ? Date.parse(q.from) / 1000 : NaN;
            const to = q.to ? Date.parse(q.to) / 1000 : NaN;
            const candidates = (0, game_event_repo_js_1.listEventRuns)(clanId).filter((r) => (0, event_mapping_js_1.catalogKeyForEventTitle)(r.title) === q.event);
            run = (Number.isFinite(from) && Number.isFinite(to)
                ? candidates.find((r) => (r.startsAt ?? 0) < to && (r.endsAt ?? Number.MAX_SAFE_INTEGER) > from)
                : candidates[0]) ?? null;
        }
        if (!run) {
            res.json({ run: null, standings: [] });
            return;
        }
        const standings = (0, game_event_repo_js_1.getEventStandings)(clanId, run);
        const names = playerNames(clanId, standings.map((s) => s.playerId));
        // Every run: each member's points in the event's run before — the newest
        // earlier one with points — for the change from one run to the next (the
        // event tabs). A run whose points came from its result in the journal (the
        // epic events) also gives each member's place in their division; it has no
        // change between reads (there was only the one).
        const results = (0, event_result_repo_js_1.getEventResults)(clanId, run);
        const key = (0, game_event_repo_js_1.eventGroupKey)(run);
        const startedAt = run.startsAt ?? 0;
        const before = (0, game_event_repo_js_1.listEventRuns)(clanId)
            .find((r) => (0, game_event_repo_js_1.eventGroupKey)(r) === key && (r.startsAt ?? 0) < startedAt && (0, event_result_repo_js_1.runHasPoints)(clanId, r)) ?? null;
        const beforePoints = before ? new Map((0, game_event_repo_js_1.getEventStandings)(clanId, before).map((s) => [s.playerId, s.points])) : null;
        res.json({
            run: {
                ...eventRunApi(run, nowSec),
                fromJournal: !!results,
                // The result lists only part of the clan (a group cut at the game's top 1,000).
                partial: !!results && (0, event_result_repo_js_1.isPartialResult)(clanId, run),
                previousRun: before ? { startsAt: before.startsAt ? new Date(before.startsAt * 1000).toISOString() : null } : null,
            },
            standings: standings.map((s) => {
                const line = results?.lines.get(s.playerId);
                const was = beforePoints?.get(s.playerId) ?? 0;
                return {
                    // 0 = no rank (outside a matchup-ranked run's top 100; didn't play an event read from the journal).
                    rank: s.rank || null,
                    points: s.points,
                    previousPoints: results ? null : s.previousPoints,
                    changedAt: results ? null : s.changedAt,
                    ...(results ? { place: line?.place ?? null, of: line?.divisionSize ?? null } : {}),
                    // null: not in the run before (or no run before to compare with).
                    previousRunPoints: beforePoints && was > 0 ? was : null,
                    ...names.get(s.playerId),
                };
            }),
        });
    });
    /**
     * The clan as the game's clan window shows it (Clan page): the Information
     * tab (tag, name, members / limit, might, founded, kingdom, capital, leader,
     * medals), wealth and help points with a daily history, the Clan Capital's
     * treasury, and the clan's research levels with their recent changes. The
     * trees themselves come from /tech-trees (kind 'clan').
     */
    router.get('/clan', async (req, res) => {
        const clanId = req.clanId;
        const info = (0, game_clan_repo_js_1.getClanInfo)(clanId);
        if (!info) {
            res.json({ linked: false });
            return;
        }
        const names = await (0, static_data_js_1.loadGameNames)().catch(() => null);
        const since = new Date(Date.now() - CHANGES_DAYS * 86_400_000).toISOString();
        const treasury = (0, game_clan_repo_js_1.getClanTreasury)(clanId);
        const icons = await (0, item_icons_js_1.itemIconUrls)(treasury.rows.map((r) => r.resourceId));
        res.json({
            linked: true,
            info: { ...info, leader: (0, game_clan_repo_js_1.getClanLeader)(clanId), logoUrl: (0, clan_logo_js_1.clanLogoUrl)(info.logo) },
            stats: (0, game_clan_repo_js_1.getLatestClanStats)(clanId),
            history: (0, game_clan_repo_js_1.getDailyClanStats)(clanId, since.slice(0, 10)),
            treasury: {
                ...treasury,
                // Each item's own icon, by id (Clan Shield of Peace, tournament proofs, …).
                rows: treasury.rows.map((r) => ({ ...r, name: names?.gifts?.[String(r.resourceId)]?.chest ?? '', iconUrl: icons.get(r.resourceId) ?? null })),
            },
            medals: (0, game_clan_repo_js_1.getClanMedals)(clanId).map((m) => {
                const g = names?.medals?.[String(m.medalId)];
                return {
                    ...m, name: g?.name ?? '', description: g?.description ?? '', tier: g?.tier ?? 0, tierName: g?.tierName ?? '',
                    iconUrl: g?.icon ? (0, index_js_2.gameArtUrl)((0, selection_js_1.safeArtName)(g.icon)) : null,
                };
            }),
            techs: { ...(0, game_clan_repo_js_1.getClanTechs)(clanId), changes: (0, game_clan_repo_js_1.getClanTechChanges)(clanId, since) },
            latestAnnouncement: latestAnnouncement(clanId),
        });
    });
    /**
     * The clan's buildings as the game's own Buildings tab lists them — the
     * Clan Capital, Forts, the production buildings and (Seasonal Kingdoms) the
     * Clan Altar — read every scan (game-protocol/clan-buildings.ts): level,
     * where, on fire / Conflagration / shield, a production building's
     * warehouse against the game's production modes, the Altar's Forest Essence
     * and bonus, and what happened to them lately. My Clan → Buildings.
     */
    router.get('/clan/buildings', async (req, res) => {
        const clanId = req.clanId;
        const names = await (0, static_data_js_1.loadGameNames)().catch(() => null);
        res.json(await (0, clan_buildings_view_js_1.clanBuildingsView)(clanId, names));
    });
    /**
     * The clan's wealth against the game's levels (T37): where it stands, its
     * pace over the last week, what climbing away from its milestone takes in
     * chests and in points, and what each source's chests add (measured by the
     * scanner's claims, v166). My Clan → Wealth; data/clan-wealth-view.ts.
     */
    router.get('/clan/wealth', async (req, res) => {
        const clanId = req.clanId;
        const names = await (0, static_data_js_1.loadGameNames)().catch(() => null);
        const view = await (0, clan_wealth_view_js_1.clanWealthView)(clanId, names, (0, leaderboard_handler_js_1.resolveWeeklyGoalPoints)((0, clan_repo_js_1.getClanById)(clanId)));
        // The Copy box: `wealth`'s reply in the viewer's language, ready for the
        // game's chat; and whether members can ask the scanner account for it.
        const lang = (0, user_repo_js_1.isValidLanguage)(req.query.lang) ? req.query.lang : 'en';
        const commands = (0, chat_command_repo_js_1.getChatCommandSettings)(clanId);
        res.json({
            ...view,
            chatText: (0, chat_commands_js_1.wealthChatText)(view, lang),
            chatCommand: commands.enabled && !commands.disabledCommands.includes('wealth'),
        });
    });
    /**
     * The clan's announcements, read from the scanner account's own journal
     * (every one lands there; chat links aren't read for them), newest first,
     * each with a one-line headline (docs/battle-reports.md). My Clan → Announcements.
     */
    router.get('/clan/announcements', (req, res) => {
        const limit = Math.min(Math.max(Number.parseInt(String(req.query.limit ?? ''), 10) || 50, 1), 200);
        res.json({ announcements: (0, clan_announcement_repo_js_1.listAnnouncements)(req.clanId, limit) });
    });
    /**
     * One announcement translated into the viewer's site language — the
     * Translate button, on request only, the same way as the Chats page's
     * (external/translate.ts). The text is read from the store (clan-scoped),
     * never taken from the request. `same: true` when it is already in that language.
     */
    router.post('/clan/announcements/translate', async (req, res) => {
        const entryId = String(req.body?.entryId ?? '');
        const lang = String(req.body?.lang ?? '');
        if (!/^[0-9a-f-]{36}$/i.test(entryId) || !translate_js_1.SITE_LANGUAGES.has(lang)) {
            res.status(400).json({ error: 'entryId and a site language are required' });
            return;
        }
        const text = (0, clan_announcement_repo_js_1.getAnnouncementText)(req.clanId, entryId);
        if (text === null) {
            res.status(404).json({ error: 'No such announcement' });
            return;
        }
        if (!/\p{L}/u.test(text)) {
            res.json({ from: null, text, same: true });
            return;
        }
        try {
            const tr = await (0, translate_js_1.translateChatLine)(`ann:${entryId}`, text, lang);
            res.json({ from: tr.from, text: tr.text, same: tr.from === lang || tr.text.trim() === text.trim() });
        }
        catch (err) {
            if (!(err instanceof translate_js_1.TranslateUnavailableError))
                throw err;
            res.status(503).json({ error: 'Translation is not available right now. Try again later.' });
        }
    });
    /**
     * The kingdom's clan rankings as the game's ranking window shows them: each
     * kind with its icon, the latest top-100 list (clans with their logo, tag,
     * name, members) and this clan's rank and value by game day. Loaded when the
     * Rankings tab opens.
     */
    router.get('/clan/rankings', (req, res) => {
        const clanId = req.clanId;
        const info = (0, game_clan_repo_js_1.getClanInfo)(clanId);
        const since = new Date(Date.now() - CHANGES_DAYS * 86_400_000).toISOString().slice(0, 10);
        const lists = new Map((0, game_clan_repo_js_1.getClanRankingLists)(clanId).map((l) => [l.kind, l]));
        res.json({
            gameClanId: info?.gameClanId ?? null,
            kinds: messages_js_1.CLAN_RANKING_KINDS.map((kind) => {
                const l = lists.get(kind);
                return {
                    kind,
                    iconUrl: (0, index_js_2.gameArtUrl)((0, selection_js_1.safeArtName)(selection_js_1.CLAN_RANKING_ICONS[kind] ?? '')),
                    capturedAt: l?.capturedAt ?? null,
                    entries: (l?.entries ?? []).map((e) => ({ ...e, logoUrl: (0, clan_logo_js_1.clanLogoUrl)(e.logo) })),
                };
            }),
            history: (0, game_clan_repo_js_1.getClanRankHistory)(clanId, since),
        });
    });
    /**
     * In-game rank changes (Home → roster changes): every promotion or demotion
     * in the clan over the last `?days=` (1–30, default 7), newest first, with
     * the member each links to. Ranks are numbers (1 Leader … 5 Soldier); the
     * page names them with the game's own words.
     */
    router.get('/clan/rank-changes', (req, res) => {
        const clanId = req.clanId;
        const days = Math.min(30, Math.max(1, Number.parseInt(String(req.query.days ?? '7'), 10) || 7));
        const since = new Date(Date.now() - days * 86_400_000).toISOString();
        res.json({ days, entries: (0, roster_changes_repo_js_1.recentRankChanges)(clanId, since) });
    });
    /**
     * Joins & leaves (My Clan): who joined the clan, who left, who came back,
     * newest first — the rules are data/roster-changes.ts's. `?filter=joined|left`,
     * `?q=` part of a name, `?before=` the cursor of the last entry shown,
     * `?limit=`. `counts` are the last 30 days' whatever the filter, and
     * `readSince` is the game's first read of the roster (join times exist for
     * everyone in the clan from then on). Each entry carries the player's
     * portrait and frame when the game has them.
     */
    router.get('/clan/roster-changes', (req, res) => {
        const clanId = req.clanId;
        const all = (0, roster_changes_js_1.buildRosterChanges)((0, roster_changes_repo_js_1.loadRosterSources)(clanId), (0, index_js_1.loadConfig)().gameDayRolloverUtcHour);
        const filter = req.query.filter === 'joined' || req.query.filter === 'left' ? req.query.filter : null;
        const query = typeof req.query.q === 'string' ? req.query.q.slice(0, 80) : '';
        const list = (0, roster_changes_js_1.filterRosterChanges)(all, { filter, query });
        const limit = Math.min(Math.max(Number.parseInt(String(req.query.limit ?? ''), 10) || ROSTER_PAGE_DEFAULT, 1), ROSTER_PAGE_MAX);
        const page = (0, member_timeline_js_1.pageNewestFirst)(list, { before: typeof req.query.before === 'string' ? req.query.before.slice(0, 200) : null, limit });
        // The portrait: a join's own player (an alt's is its own), else the member's.
        const byMember = (0, game_profile_repo_js_1.getGamePlayersByMember)(clanId);
        const byPlayer = new Map([...byMember.values()].map((p) => [p.playerId, p]));
        const profileOf = (e) => (e.playerId !== null
            ? byPlayer.get(e.playerId) ?? (0, game_profile_repo_js_1.getGamePlayer)(clanId, e.playerId)
            : e.memberId !== null ? byMember.get(e.memberId) ?? null : null);
        const since = new Date(Date.now() - ROSTER_COUNT_DAYS * 86_400_000).toISOString();
        res.json({
            entries: page.entries.map((e) => {
                const p = profileOf(e);
                return { ...e, avatarUrl: p?.avatarUrl ?? null, frameUrl: p?.frameUrl ?? null, heroLevel: p?.heroLevel ?? null };
            }),
            next: page.next,
            total: list.length,
            counts: { days: ROSTER_COUNT_DAYS, ...(0, roster_changes_js_1.countRosterChanges)(all, since) },
            readSince: (0, roster_changes_repo_js_1.rosterReadSince)(clanId),
        });
    });
    /** memberId → hero avatar id and a few headline game facts, for avatars in lists. */
    router.get('/roster', (req, res) => {
        const clanId = req.clanId;
        const tiers = (0, member_tiers_js_1.getMemberTiers)(clanId);
        // The picture a member shows (Members board): the linked account's own
        // photo, else the hero portrait, else the initial — avatar-repo's order.
        const photos = (0, avatar_repo_js_1.linkedPhotoUrlsForClan)(clanId);
        // Which members are the signed-in account's own players (alts too), for the board's "You".
        const mine = new Set(req.user ? (0, account_invite_repo_js_1.linkedPlayerIds)(req.user.id, clanId) : []);
        const out = {};
        for (const [memberId, p] of (0, game_profile_repo_js_1.getGamePlayersByMember)(clanId)) {
            out[memberId] = {
                heroAvatar: p.heroAvatar, avatarUrl: p.avatarUrl, frameUrl: p.frameUrl, heroLevel: p.heroLevel, role: p.role, goldPass: p.goldPass, vip: p.vip, cityLevel: p.cityLevel,
                tiers: tiers.get(memberId)?.tiers ?? null,
                avatar: (0, avatar_repo_js_1.resolveMemberAvatar)(p.name, p.avatarUrl, photos.get(p.playerId) ?? null),
                isYou: mine.has(p.playerId),
                joinedAt: p.joinedAt, burning: p.burning, mapSeenAt: p.mapSeenAt, might: p.might,
            };
        }
        res.json({ members: out });
    });
    /**
     * The game's research and talent trees (names, layout, prerequisites), for
     * drawing a member's levels. The same for every clan; the client caches it by
     * `version`.
     */
    router.get('/tech-trees', async (_req, res) => {
        try {
            res.json(treesWithIcons(await (0, tech_trees_js_1.loadTechTrees)()));
        }
        catch {
            res.status(503).json({ error: 'Research trees are not available yet' });
        }
    });
    /**
     * Per tree: since when this install has seen it in the game's data, and
     * whether it is live — any player (a clan, for a clan tree) the site reads
     * has a level in it. Only yes/no leaves here, never whose; null = no data yet.
     */
    router.get('/tech-tree-status', async (_req, res) => {
        try {
            const trees = await (0, tech_trees_js_1.loadTechTrees)();
            const seen = (0, tech_first_seen_js_1.firstSeenFor)(trees);
            const started = startedTechs();
            const out = {};
            for (const t of trees.trees) {
                const ids = [...t.nodes, ...(t.unplaced ?? [])].map((n) => n.techId);
                const set = t.kind === 'clan' ? started.clans : started.players;
                out[String(t.id)] = { firstSeen: seen.trees[String(t.id)] ?? null, live: set.size ? ids.some((id) => set.has(id)) : null };
            }
            res.json({ trees: out, since: Object.values(seen.trees).sort()[0] ?? null });
        }
        catch {
            res.status(503).json({ error: 'Research trees are not available yet' });
        }
    });
    /**
     * One tree's research level by level: cost, time, Might, bonus lines and
     * the building a level asks for (tech-trees.ts buildTechLevels), with the
     * cost items' names and icons. For a Research tab's node and What's new.
     */
    router.get('/tech-trees/:id/levels', async (req, res) => {
        try {
            const [trees, levels] = await Promise.all([(0, tech_trees_js_1.loadTechTrees)(), (0, tech_trees_js_1.loadTechLevels)()]);
            const tree = trees.trees.find((t) => t.id === Number(req.params.id));
            if (!tree || !levels) {
                res.status(404).json({ error: 'No levels for this tree' });
                return;
            }
            const techs = {};
            for (const n of [...tree.nodes, ...(tree.unplaced ?? [])]) {
                const list = levels.techs[String(n.techId)];
                if (list)
                    techs[String(n.techId)] = list;
            }
            res.json({ tree: tree.id, techs, items: await costItems(Object.values(techs).flat(), levels.items), buildings: levels.buildings });
        }
        catch {
            res.status(503).json({ error: 'Research levels are not available yet' });
        }
    });
    /**
     * Tools → Costs: every research and clan tree, its research in the tree's
     * order (left to right, top to bottom), each level's cost and time — the
     * game's own numbers, read every patch.
     */
    router.get('/research-costs', async (_req, res) => {
        try {
            const [raw, levels] = await Promise.all([(0, tech_trees_js_1.loadTechTrees)(), (0, tech_trees_js_1.loadTechLevels)()]);
            if (!levels) {
                res.status(503).json({ error: 'Research levels are not available yet' });
                return;
            }
            const withIcons = treesWithIcons(raw);
            const iconOf = new Map(withIcons.trees.flatMap((t) => t.nodes.map((n) => [n.techId, n.iconUrl])));
            const all = [];
            const rows = (nodes) => nodes.map((n) => {
                const list = levels.techs[String(n.techId)] ?? [];
                all.push(...list);
                return {
                    techId: n.techId,
                    name: n.name,
                    iconUrl: iconOf.get(n.techId) ?? (n.icon ? (0, index_js_2.gameArtUrl)((0, selection_js_1.safeArtName)(n.icon)) : null),
                    levels: list.map((l) => ({ cost: l.cost, seconds: l.seconds })),
                };
            });
            const out = withIcons.trees
                .filter((t) => (t.kind === 'research' || t.kind === 'clan') && (t.nodes.length || t.unplaced?.length))
                .map((t) => ({
                id: t.id,
                name: t.name,
                kind: t.kind,
                tab: t.tab,
                iconUrl: t.iconUrl,
                nodes: rows([...t.nodes].sort((a, b) => a.col - b.col || a.row - b.row)),
                unplaced: rows(t.unplaced ?? []),
            }));
            // A troop tier step by step (tier-costs.ts): "G5 → G6" and what it takes.
            const tiers = leanTiers(memoTierCosts(raw, levels));
            // Every research a path or a table names, by id: its name and picture.
            const techs = {};
            for (const t of raw.trees) {
                for (const n of [...t.nodes, ...(t.unplaced ?? [])]) {
                    techs[String(n.techId)] = { name: n.name, iconUrl: iconOf.get(n.techId) ?? (n.icon ? (0, index_js_2.gameArtUrl)((0, selection_js_1.safeArtName)(n.icon)) : null) };
                }
            }
            for (const f of tiers)
                for (const s of f.steps)
                    for (const it of [...s.items, ...s.optional])
                        all.push(...(levels.techs[String(it.techId)] ?? []));
            res.json({
                version: raw.version,
                trees: out,
                tiers,
                techs,
                buildings: levels.buildings,
                items: await costItems(all, levels.items),
            });
        }
        catch {
            res.status(503).json({ error: 'Research costs are not available yet' });
        }
    });
    /**
     * Tools → Costs for the one asking: the research of the game player their
     * account is linked to in this clan (their main, or `?player=` one of their
     * other linked players) — levels, troop tiers and every tier's path with
     * what they already have taken off (tier-costs.ts tiersForPlayer) — and the
     * clan's own research levels. Only the caller's own players; an account
     * linked to none gets `player: null`.
     */
    /**
     * The linked player's troop levels — their tier in Guardsmen, Specialists,
     * Monsters and Engineers from their research (tier-costs.ts: the highest
     * tier they have a unit of) — for the "Your levels" card of Tools → Citadel,
     * Monsters and Stacks. Picked as Tools → Costs picks: the account's players
     * in the ACTIVE clan, its main one unless `?player=` names another of them.
     * `player` null: not linked here; `levels` null: not read from the game yet.
     */
    router.get('/research-levels', async (req, res) => {
        const clanId = req.clanId;
        const links = req.user ? (0, account_invite_repo_js_1.linksInClan)(req.user.id, clanId) : [];
        const asked = Number.parseInt(String(req.query.player ?? ''), 10);
        const link = links.find((l) => l.playerId === asked) ?? (req.user ? (0, account_invite_repo_js_1.mainLink)(req.user.id, clanId) : null);
        const players = links.map((l) => ({ playerId: l.playerId, name: l.playerName }));
        if (!link) {
            res.json({ players, player: null });
            return;
        }
        const who = { playerId: link.playerId, name: link.playerName };
        const mine = (0, game_profile_repo_js_1.getPlayerTechs)(clanId, link.playerId);
        if (!mine.readAt) {
            res.json({ players, player: { ...who, readAt: null, levels: null } });
            return;
        }
        try {
            const [trees, levels] = await Promise.all([(0, tech_trees_js_1.loadTechTrees)(), (0, tech_trees_js_1.loadTechLevels)()]);
            if (!levels)
                throw new Error('no research levels');
            const tiers = (0, tier_costs_js_1.tiersForPlayer)(memoTierCosts(trees, levels), mine.levels, levels);
            // Every player starts at tier 1, and monsters at tier 3 — no lower monster tier exists (the user,
            // Nov 28 2026): research alone never reads below that.
            const of = (family, floor = 1) => Math.max(floor, tiers.find((f) => f.family === family)?.current ?? floor);
            res.json({
                players,
                player: { ...who, readAt: mine.readAt, levels: { g: of('guardsmen'), s: of('specialists'), m: of('monsters', 3), e: of('engineers') } },
            });
        }
        catch {
            res.status(503).json({ error: 'Research levels are not available yet' });
        }
    });
    router.get('/research-progress', async (req, res) => {
        const clanId = req.clanId;
        const links = req.user ? (0, account_invite_repo_js_1.linksInClan)(req.user.id, clanId) : [];
        const asked = Number.parseInt(String(req.query.player ?? ''), 10);
        const link = links.find((l) => l.playerId === asked) ?? (req.user ? (0, account_invite_repo_js_1.mainLink)(req.user.id, clanId) : null);
        const clan = (0, game_clan_repo_js_1.getClanTechs)(clanId);
        const base = {
            players: links.map((l) => ({ playerId: l.playerId, name: l.playerName })),
            clan: clan.readAt ? clan : null,
        };
        if (!link) {
            res.json({ ...base, player: null });
            return;
        }
        const who = { playerId: link.playerId, name: link.playerName };
        const mine = (0, game_profile_repo_js_1.getPlayerTechs)(clanId, link.playerId);
        if (!mine.readAt) {
            res.json({ ...base, player: { ...who, readAt: null } });
            return;
        }
        try {
            const [trees, levels] = await Promise.all([(0, tech_trees_js_1.loadTechTrees)(), (0, tech_trees_js_1.loadTechLevels)()]);
            if (!levels)
                throw new Error('no research levels');
            // The research in progress (city-activity.ts): the game took its cost
            // when it started, so it is not left to pay — taken off like a level
            // they have. Their tier still goes by what they have.
            const activity = (0, game_profile_repo_js_1.getLatestCityActivity)(clanId, link.playerId);
            const busy = activity?.activity.research ?? null;
            const inProgress = busy && (mine.levels[String(busy.techId)] ?? 0) < busy.level ? busy : null;
            const path = (0, tier_costs_js_1.tiersForPlayer)(memoTierCosts(trees, levels), mine.levels, levels, (0, city_activity_js_1.paidLevels)(mine.levels, inProgress));
            // Their research speed from the last city read (city-speeds.ts): what the calculator divides by.
            const speeds = (0, game_profile_repo_js_1.getPlayerSpeeds)(clanId, link.playerId);
            const last = speeds[speeds.length - 1];
            const researchSpeed = last ? { pct: last.speeds.research.total, readAt: last.capturedAt } : null;
            const researching = inProgress
                ? { techId: inProgress.techId, level: inProgress.level, endsAt: isoOf(inProgress.endsAt), readAt: activity.capturedAt }
                : null;
            res.json({ ...base, player: { ...who, readAt: mine.readAt, levels: mine.levels, path: leanTiers(path), researchSpeed, researching } });
        }
        catch {
            res.status(503).json({ error: 'Research costs are not available yet' });
        }
    });
    return router;
}
/** Every family's tier steps, worked out once per trees + levels version. */
let tierMemo = null;
function memoTierCosts(trees, levels) {
    const key = `${trees.version}|${levels.version}`;
    if (tierMemo?.key !== key)
        tierMemo = { key, value: (0, tier_costs_js_1.tierCosts)(trees, levels) };
    return tierMemo.value;
}
/** Tiers as the page reads them: a unit alone is its total, not its path. */
function leanTiers(families) {
    return families.map((f) => ({
        ...f,
        steps: f.steps.map((s) => ({ ...s, units: s.units.map((u) => ({ techId: u.techId, cost: u.cost, seconds: u.seconds })) })),
    }));
}
/** Tech ids any player / any clan the site reads has a level in; an hour old is fresh enough. */
let startedMemo = null;
function startedTechs() {
    if (startedMemo && Date.now() - startedMemo.at < 3600_000)
        return startedMemo;
    const db = (0, database_js_1.getDb)();
    const ids = (sql) => new Set(db.prepare(sql).all().map((r) => r.id));
    startedMemo = {
        at: Date.now(),
        players: ids('SELECT DISTINCT tech_id AS id FROM game_player_techs WHERE level > 0'),
        clans: ids('SELECT DISTINCT tech_id AS id FROM game_clan_techs WHERE level > 0'),
    };
    return startedMemo;
}
/**
 * The items levels cost, by id: the game's name, its own description of the
 * item ("Earned by collecting Campaign Chest rewards") and icon.
 */
async function costItems(levels, known = {}) {
    const ids = new Set();
    for (const l of levels)
        for (const id of Object.keys(l.cost))
            ids.add(Number(id));
    const names = await (0, static_data_js_1.loadGameNames)().catch(() => null);
    const icons = await (0, item_icons_js_1.itemIconUrls)([...ids]);
    const out = {};
    for (const id of ids) {
        const k = known[String(id)];
        out[String(id)] = { name: k?.name || names?.gifts?.[String(id)]?.chest || `#${id}`, tooltip: k?.tooltip ?? '', iconUrl: icons.get(id) ?? null };
    }
    return out;
}
//# sourceMappingURL=game.js.map
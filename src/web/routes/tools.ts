/**
 * Tools page data. The calculators themselves run in the browser
 * (web/public/lib/ancient-planner.js); the server supplies what they prefill
 * from and keeps each clan's starting values.
 *
 * Mounted at /api/tools behind requireAuth + requireClanContext. Reads are open
 * to every role; saving the clan's defaults is admin-only and lands on the
 * caller's active clan (req.clanId), so an admin can only ever set their own.
 * Citadel, stack and monster presets belong to the signed-in ACCOUNT
 * (req.user.id), any role, and are never visible to anyone else. GET /report-armies lists the
 * armies of shared battle reports: the account's own players' from every
 * clan's chats, anyone else's only as shared in the active clan.
 */
import { Router } from 'express';
import { REPORT_WINDOW_DAYS, loadCitadels, reportArmiesFor, reportPlayers } from '../../data/report-armies.js';
import { battleDataResponse, loadBattleData } from '../../data/battle-data.js';
import { playerEconomy, playerMarch } from '../../data/player-economy.js';
import { latestCityReads, latestLeaders } from '../../data/repositories/game-protocol-repo.js';
import type { CityStats } from '../../game-protocol/city-stats.js';
import { NAMES_FORMAT, cachedGameNames, loadGameNames } from '../../game-protocol/static-data.js';
import { waitingReportCount } from '../../data/repositories/battle-report-repo.js';
import { linksForUser, linksInClan, mainLink } from '../../data/repositories/account-invite-repo.js';
import { cryptEstimate, cryptFamilies, cryptLocks } from '../../data/crypt-estimate.js';
import { tartarosGoal } from '../../data/tartaros-goal.js';
import { getAncientRoster } from '../../data/ancient-roster.js';
import { getClanAncientDefaults, setClanAncientDefaults } from '../../data/repositories/clan-repo.js';
import {
  deleteCitadelPreset,
  getCitadelLevels,
  listCitadelPresets,
  MAX_PRESETS_PER_USER,
  parseCitadelLevels,
  parseCitadelPreset,
  saveCitadelLevels,
  saveCitadelPreset,
} from '../../data/repositories/citadel-preset-repo.js';
import {
  deleteStackPreset,
  listStackPresets,
  parseStackPreset,
  saveStackPreset,
} from '../../data/repositories/stack-preset-repo.js';
import {
  deleteMonsterPreset,
  listMonsterPresets,
  parseMonsterPreset,
  saveMonsterPreset,
} from '../../data/repositories/monster-preset-repo.js';
import { logAction } from '../../data/repositories/user-repo.js';
import { BUILT_IN_ANCIENT_DEFAULTS, parseAncientSettings } from '../../config/ancient-planner-defaults.js';
import { requireAdmin } from '../middleware/auth.js';
import { loadConfig } from '../../config/index.js';
import { currentGameDate } from '../../utils/game-day.js';

function ancientDefaults(clanId: number) {
  const saved = getClanAncientDefaults(clanId);
  return saved
    ? { source: 'clan' as const, ...saved }
    : { source: 'built-in' as const, settings: { ...BUILT_IN_ANCIENT_DEFAULTS }, savedAt: null, savedBy: null };
}

export function createToolsRouter(): Router {
  const router = Router();

  /**
   * Members per guards level for the Ancient planner (see data/ancient-roster.ts),
   * plus the values the page opens on.
   */
  router.get('/ancient-roster', (req, res) => {
    const clanId = req.clanId!;
    const today = currentGameDate(loadConfig().gameDayRolloverUtcHour);
    res.json({ today, ...getAncientRoster(clanId, today), defaults: ancientDefaults(clanId) });
  });

  /** Save the current planner settings as this clan's starting values. */
  router.put('/ancient-defaults', requireAdmin, (req, res) => {
    const clanId = req.clanId!;
    const parsed = parseAncientSettings(req.body?.settings);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.errors.join('; ') });
      return;
    }
    setClanAncientDefaults(clanId, {
      settings: parsed.settings,
      savedAt: new Date().toISOString(),
      savedBy: req.user!.username,
    });
    logAction(req.user!.id, 'ancient_defaults_save', { clanId, ...parsed.settings });
    res.json({ ok: true, defaults: ancientDefaults(clanId) });
  });

  /**
   * Battle-report armies for "fill in from a battle report" (Citadel, Stacks),
   * the last REPORT_WINDOW_DAYS only: the players to pick from — the
   * account's own (every clan's shares) and anyone who fought or posted a
   * readable battle in the active clan — and the battles. By default the
   * account's own players' together (`player` = their id when there's one,
   * 'own' for several, null for none); `?player=<id>` one player's — another
   * player's only as shared in the active clan. `?only=citadels`: citadel
   * battles only (Tools → Citadel).
   */
  router.get('/report-armies', async (req, res) => {
    const clanId = req.clanId!;
    const links = linksForUser(req.user!.id);
    const own = [...new Set(links.map((l) => l.playerId))];
    const citadels = req.query.only === 'citadels' ? await loadCitadels() : null;
    const filter = { targets: citadels ? Object.keys(citadels).map(Number) : null };
    const players = reportPlayers(clanId, own, filter);
    // An own player the scans haven't named yet takes the name its link was made with.
    for (const p of players) {
      if (!p.name && p.own) p.name = links.find((l) => l.playerId === p.playerId && l.playerName)?.playerName ?? '';
    }
    const mine = players.filter((p) => p.own).map((p) => p.playerId);
    const picked = players.find((p) => String(p.playerId) === String(req.query.player ?? '')) ?? null;
    const ids = picked ? [picked.playerId] : mine;
    const player: number | 'own' | null = picked ? picked.playerId : mine.length > 1 ? 'own' : mine[0] ?? null;
    const reports = ids.length
      ? await reportArmiesFor(ids, { clanId: picked && !picked.own ? clanId : null, namesClanId: clanId, ...filter })
      : [];
    res.json({
      linked: own.length > 0, players, player, reports, waiting: waitingReportCount(),
      windowDays: REPORT_WINDOW_DAYS, only: citadels ? 'citadels' : null,
    });
  });

  /**
   * What losses cost the viewer's own linked players (data/player-economy.ts):
   * per player, the training discounts per troop kind, the Temple's level and
   * the strength bonus against epic monsters, from their newest city read —
   * and what their marches hold (`march`: the Hero's and captains' Leadership,
   * Dominance and Authority at their levels, and the city's bonus to each).
   * Only the account's own players: Citadel and Monsters plan for them.
   */
  router.get('/player-economy', (req, res) => {
    const links = linksForUser(req.user!.id);
    const own = [...new Map(links.map((l) => [l.playerId, l])).values()];
    const reads = new Map(latestCityReads(own.map((l) => l.playerId)).map((r) => [r.playerId, r]));
    const templeType = loadBattleData()?.temple?.type ?? null;
    // The names as built: the Heroes table's levels (no version round trip; null before the first build).
    const names = cachedGameNames();
    const leaders = latestLeaders(own.map((l) => l.playerId));
    res.json({
      players: own.map((l) => {
        const r = reads.get(l.playerId);
        return {
          playerId: l.playerId,
          name: l.playerName,
          day: r?.gameDate ?? null,
          ...playerEconomy((r?.stats as CityStats | null) ?? null, r?.buildings ?? null, templeType),
          march: playerMarch((r?.stats as CityStats | null) ?? null, leaders.get(l.playerId), names),
        };
      }),
    });
  });

  /**
   * Tools → Crypts (data/crypt-estimate.ts, docs/crypts.md): every kind of
   * Crypt per level from the game's files, and — for the viewer's own player
   * in this clan (?player= picks another of theirs) — the efficiency and cost
   * the calculator starts from: the city's part from the last scan, the best
   * Crypt captain's own, the best Crypt artifact as last seen — the Crypt
   * levels their research doesn't open yet (no recommendation uses them),
   * and the Olympian Sigils they still need for their last Trial of Tartaros
   * personal goal (data/tartaros-goal.ts).
   */
  router.get('/crypts', async (req, res) => {
    const clanId = req.clanId!;
    // The names as built — no round trip to the game's versions endpoint on
    // every load. A copy from an older format that already has the Crypts is
    // served as it is while the new one builds in the background (index.ts
    // starts that build at startup too); only a server with no Crypts at all
    // waits for it.
    let names = cachedGameNames();
    if (!names?.crypts) names = await loadGameNames().catch(() => names);
    else if ((names.format ?? 0) < NAMES_FORMAT) void loadGameNames().catch(() => null);
    const families = cryptFamilies(names);
    if (!families.length) {
      res.status(503).json({ error: 'Crypt data is not available yet' });
      return;
    }
    const links = linksInClan(req.user!.id, clanId);
    const asked = Number.parseInt(String(req.query.player ?? ''), 10);
    const link = links.find((l) => l.playerId === asked) ?? mainLink(req.user!.id, clanId);
    res.json({
      families,
      sigilIcon: names?.crypts?.art?.sigil?.icon ?? null,
      players: links.map((l) => ({ playerId: l.playerId, name: l.playerName })),
      player: link
        ? { playerId: link.playerId, name: link.playerName, estimate: cryptEstimate(clanId, link.playerId, names), locks: cryptLocks(clanId, link.playerId, names), tartaros: tartarosGoal(clanId, link.playerId) }
        : null,
    });
  });

  /**
   * The Sigil planner's goal alone, for the page to follow a running Trial of
   * Tartaros without fetching every Crypt again: the viewer's own player in
   * this clan (?player= picks another of theirs), null when unknown.
   */
  router.get('/crypts/tartaros', (req, res) => {
    const clanId = req.clanId!;
    const links = linksInClan(req.user!.id, clanId);
    const asked = Number.parseInt(String(req.query.player ?? ''), 10);
    const link = links.find((l) => l.playerId === asked) ?? mainLink(req.user!.id, clanId);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ tartaros: link ? tartarosGoal(clanId, link.playerId) : null });
  });

  /**
   * Tools → Monsters' game data (data/battle-data.ts): every unit's numbers and
   * every monster target's army, from the game's own files, rebuilt each patch.
   * The browser keeps it ten minutes, then revalidates by ETag.
   */
  router.get('/battle-data', (req, res) => {
    const data = battleDataResponse();
    if (!data) {
      // Start the names build (it writes battle-data.json; one build at a time).
      loadGameNames().catch(() => { /* logged by the build */ });
      res.setHeader('Cache-Control', 'no-store');
      res.status(503).json({ error: 'The game data is not built yet. Try again in a few minutes.' });
      return;
    }
    res.setHeader('Cache-Control', 'private, max-age=600');
    res.setHeader('ETag', data.etag);
    res.setHeader('Vary', 'Accept-Encoding');
    if (req.fresh) {
      res.status(304).end();
      return;
    }
    res.type('application/json');
    if (req.acceptsEncodings('gzip')) {
      res.setHeader('Content-Encoding', 'gzip');
      res.send(data.gzip);
    } else {
      res.send(data.body);
    }
  });

  /** The signed-in account's saved citadel armies. */
  router.get('/citadel-presets', (req, res) => {
    res.json({ presets: listCitadelPresets(req.user!.id) });
  });

  /** Save the current army under a name (the same name overwrites). */
  router.put('/citadel-presets', (req, res) => {
    const parsed = parseCitadelPreset(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.errors.join('; ') });
      return;
    }
    const preset = saveCitadelPreset(req.user!.id, parsed.value.name, parsed.value.data);
    if (!preset) {
      res.status(409).json({ error: `You can keep at most ${MAX_PRESETS_PER_USER} saved armies. Delete one first.` });
      return;
    }
    res.json({ ok: true, preset, presets: listCitadelPresets(req.user!.id) });
  });

  router.delete('/citadel-presets/:id', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0 || !deleteCitadelPreset(req.user!.id, id)) {
      res.status(404).json({ error: 'No such saved army.' });
      return;
    }
    res.json({ ok: true, presets: listCitadelPresets(req.user!.id) });
  });

  /** The caller's unlocked troop tiers (per account; null = any). */
  router.get('/citadel-levels', (req, res) => {
    res.json({ levels: getCitadelLevels(req.user!.id) });
  });

  router.put('/citadel-levels', (req, res) => {
    const parsed = parseCitadelLevels(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.errors.join('; ') });
      return;
    }
    res.json({ ok: true, levels: saveCitadelLevels(req.user!.id, parsed.value) });
  });

  /** The signed-in account's saved stack-calculator armies. */
  router.get('/stack-presets', (req, res) => {
    res.json({ presets: listStackPresets(req.user!.id) });
  });

  /** Save the current troops and settings under a name (the same name overwrites). */
  router.put('/stack-presets', (req, res) => {
    const parsed = parseStackPreset(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.errors.join('; ') });
      return;
    }
    const preset = saveStackPreset(req.user!.id, parsed.value.name, parsed.value.data);
    if (!preset) {
      res.status(409).json({ error: `You can keep at most ${MAX_PRESETS_PER_USER} saved armies. Delete one first.` });
      return;
    }
    res.json({ ok: true, preset, presets: listStackPresets(req.user!.id) });
  });

  router.delete('/stack-presets/:id', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0 || !deleteStackPreset(req.user!.id, id)) {
      res.status(404).json({ error: 'No such saved army.' });
      return;
    }
    res.json({ ok: true, presets: listStackPresets(req.user!.id) });
  });

  /** The signed-in account's saved Monsters armies. */
  router.get('/monster-presets', (req, res) => {
    res.json({ presets: listMonsterPresets(req.user!.id) });
  });

  /** Save the current target, army and event bonus under a name (the same name overwrites). */
  router.put('/monster-presets', (req, res) => {
    const parsed = parseMonsterPreset(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.errors.join('; ') });
      return;
    }
    const preset = saveMonsterPreset(req.user!.id, parsed.value.name, parsed.value.data);
    if (!preset) {
      res.status(409).json({ error: `You can keep at most ${MAX_PRESETS_PER_USER} saved armies. Delete one first.` });
      return;
    }
    res.json({ ok: true, preset, presets: listMonsterPresets(req.user!.id) });
  });

  router.delete('/monster-presets/:id', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0 || !deleteMonsterPreset(req.user!.id, id)) {
      res.status(404).json({ error: 'No such saved army.' });
      return;
    }
    res.json({ ok: true, presets: listMonsterPresets(req.user!.id) });
  });

  return router;
}

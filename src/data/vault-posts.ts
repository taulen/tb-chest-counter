/**
 * Vaults members link in the clan's vault chat (v144: a picked group chat read
 * for 'vaults', e.g. CWB's "-CWB VAULTS-"; docs/battle-reports.md), matched to
 * the Vaults of the Ancients the map pass saw (game_map_objects,
 * listRaisedVaults) for Events → Ancients → Vaults.
 *
 * A link is a shared map location: `coord` with x, y, realmId and staticId —
 * the vault's T7 type, 150201–150499, whose last two digits are its level
 * (150244 = level 44; true for all 237 vaults seen by Nov 27 2026) — or the
 * battle report of attacking it (`journal` / attack on a vault type: RIDE and
 * WarChild SK posted theirs that way on Nov 26); the report, once read,
 * gives the tile (battle-report.ts targetAt). Neither names the raiser: a
 * link counts for the owner of the map vault it matches, whoever posted it,
 * else see attribute below.
 *
 * Matching: one tile holds several vaults over a run (CWB's 790:162 held a
 * level 39, then a level 44, then another 39 within a day), so a link matches
 * a map vault on the same kingdom and tile, the same type (level), and a time
 * that fits. The poster's own vault wins: any time from when it was raised to
 * MATCH_SLACK_MS after it was last seen. Another player's vault matches only if
 * it stood there as the link was posted — raised before, seen after (or within
 * STANDING_SLACK_MS) — since tiles are reused within hours (SK7, Dec 31 2026:
 * 7 links matched vaults raised hours later, or gone hours before).
 *
 * Every new link's tile is read within a minute of it (scheduler/vault-links.ts),
 * so the owner is normally known. When it isn't (attribute, below — the user,
 * Jan 1 2027): the poster gets the vault if it is the only one they posted that
 * run and the map has none of theirs; else its raiser is unknown.
 *
 * The clan chat is read too (the user, Jan 1 2027: BearHunter linked theirs
 * there, and someone else put it in the vault chat). Members also link each
 * other's vaults there to call for hits, so such a link only counts when it
 * shows a vault nothing else does, and never as posted.
 */
import zlib from 'zlib';
import { getDb } from './database.js';
import { parseChatSubs } from '../game-protocol/chat-text.js';
import { parseBattleReport } from '../game-protocol/battle-report.js';
import { vaultChats } from './repositories/battle-report-repo.js';
import type { RaisedVault } from './repositories/game-protocol-repo.js';

/** A Vault of the Ancients' T7 type, or not. */
export function isVaultType(id: unknown): id is number {
  return typeof id === 'number' && Number.isInteger(id) && id >= 150201 && id <= 150499;
}

/** Its level: the type's last two digits. */
export const vaultLevel = (type: number): number => type % 100;

const MATCH_SLACK_MS = 12 * 3_600_000;
const STANDING_SLACK_MS = 5 * 60_000;
/** The game's clock and the chat's may differ by a little. */
const CLOCK_SLACK_MS = 60_000;
/** Links of one member closer than this are the same run's (runs are days apart). */
const SAME_RUN_MS = 2 * 86_400_000;
/** Two members linking one tile and level this close linked the same vault. */
const SAME_VAULT_MS = 3_600_000;

export interface VaultPost {
  /** Posted in a vault chat; false = in the clan chat. */
  inVaultChat: boolean;
  messageId: number;
  chatName: string;
  /** When it was posted (ISO). */
  at: string;
  /** How we know who raised it: the map's owner, the poster (best effort), or not at all. */
  raiser: 'map' | 'poster' | 'unknown';
  /** The name of who posted it. */
  postedBy: string;
  /** Who the link counts for: player id, member row, name (null / '' when unknown). */
  playerId: number | null;
  memberId: number | null;
  name: string;
  realm: number | null;
  /** The tile; null for a battle report not read yet. */
  x: number | null;
  y: number | null;
  /** A location link, or the battle report of attacking the vault. */
  via: 'link' | 'report';
  objectType: number;
  level: number;
  /** The map vault it links to, or null: the map pass never saw it. */
  objectId: number | null;
}

/**
 * Pick the map vault a link points at, or null. Without a tile (a battle
 * report not read yet) only the poster's own vault of that type can match.
 */
export function matchVault(
  post: { realm: number | null; x: number | null; y: number | null; objectType: number; atMs: number; playerId: number | null },
  vaults: readonly RaisedVault[],
): RaisedVault | null {
  const onTile = (v: RaisedVault) => (post.x === null || post.y === null
    ? post.playerId !== null && v.ownerId === post.playerId
    : v.x === post.x && v.y === post.y);
  const fits = vaults.filter((v) => {
    if (!onTile(v) || v.objectType !== post.objectType) return false;
    if (post.realm !== null && v.realm !== null && v.realm !== post.realm) return false;
    // Someone else's vault has to have stood there; an unknown owner or poster can't be told apart.
    const other = post.playerId !== null && v.ownerId !== null && v.ownerId !== post.playerId;
    const from = v.raisedAt ? Date.parse(v.raisedAt) - CLOCK_SLACK_MS : Date.parse(v.firstSeen) - (other ? 0 : MATCH_SLACK_MS);
    const to = Date.parse(v.lastSeen) + (other ? STANDING_SLACK_MS : MATCH_SLACK_MS);
    return post.atMs >= from && post.atMs <= to;
  });
  const own = fits.filter((v) => post.playerId !== null && v.ownerId === post.playerId);
  const pool = own.length ? own : fits;
  if (!pool.length) return null;
  return [...pool].sort((a, b) => Math.abs(Date.parse(a.firstSeen) - post.atMs) - Math.abs(Date.parse(b.firstSeen) - post.atMs))[0];
}

/**
 * Who raised the vaults the map never saw: the poster, when it is the only
 * vault they posted that run and the map has none of theirs (a member raises
 * one a run); else unknown — unless another member, credited with theirs,
 * linked the same tile and level around then: that is the same vault.
 */
function attribute(posts: VaultPost[], posterOf: ReadonlyMap<VaultPost, number | null>, vaults: readonly RaisedVault[]): VaultPost[] {
  const sameRun = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) < SAME_RUN_MS;
  const keyOf = (p: VaultPost) => (p.objectId !== null ? `o${p.objectId}` : `${p.x}:${p.y}:${p.objectType}`);
  // Unmatched posts still carry their poster's id here; matched ones may carry the owner's.
  const byPoster = new Map<number | null | undefined, VaultPost[]>();
  for (const p of posts) byPoster.set(posterOf.get(p), [...(byPoster.get(posterOf.get(p)) ?? []), p]);
  // Calling out someone's vault in the clan chat takes nothing from a member's own link in the vault chat.
  const weighs = (q: VaultPost, p: VaultPost) => q.inVaultChat || !p.inVaultChat;
  const lost = new Set(posts.filter((p) => p.objectId === null && p.playerId !== null && (
    vaults.some((v) => v.ownerId === p.playerId && sameRun(v.raisedAt ?? v.firstSeen, p.at))
    || new Set((byPoster.get(posterOf.get(p)) ?? []).filter((q) => sameRun(q.at, p.at) && weighs(q, p)).map(keyOf)).size > 1)));
  const sameVault = (p: VaultPost, q: VaultPost) => p.x !== null && !lost.has(q) && q.memberId !== null
    && q.x === p.x && q.y === p.y && q.objectType === p.objectType
    && Math.abs(Date.parse(q.at) - Date.parse(p.at)) < SAME_VAULT_MS;
  // From the clan chat, only a vault neither the map nor a vault chat gives a raiser.
  const counts = (p: VaultPost) => p.inVaultChat || (p.objectId === null && !lost.has(p) && p.memberId !== null
    && !posts.some((q) => q.inVaultChat && sameVault(p, q)));
  return posts.filter(counts).map((p) => {
    if (!lost.has(p)) return p;
    const same = posts.find((q) => counts(q) && sameVault(p, q));
    return same
      ? { ...p, raiser: same.raiser, objectId: same.objectId, playerId: same.playerId, memberId: same.memberId, name: same.name }
      : { ...p, raiser: 'unknown' as const, playerId: null, memberId: null, name: '' };
  });
}

/**
 * Vault links posted in the clan's vault chats in [fromIso, toIso), oldest
 * first, each matched to `vaults` (the map's, any owner). Empty when the clan
 * has no vault chat.
 */
export function listVaultPosts(clanId: number, fromIso: string | null, toIso: string | null, vaults: readonly RaisedVault[]): VaultPost[] {
  const { posts, posterOf } = linkedVaults(clanId, fromIso, toIso, vaults);
  return attribute(posts, posterOf, vaults);
}

/** Every vault link of the vault chats and the clan chat, matched to the map, before `attribute` (vault-links.ts looks the unmatched ones up). */
export function linkedVaults(clanId: number, fromIso: string | null, toIso: string | null, vaults: readonly RaisedVault[]): {
  posts: VaultPost[]; posterOf: Map<VaultPost, number | null>;
} {
  const chats = vaultChats(clanId);
  if (!chats.length) return { posts: [], posterOf: new Map() };
  const names = new Map(chats.map((c) => [c.url, c.name]));
  const ph = chats.map(() => '?').join(',');
  const fromMs = fromIso ? Date.parse(fromIso) : null;
  const toMs = toIso ? Date.parse(toIso) : null;
  const db = getDb();
  const rows = db.prepare(
    `SELECT channel_url, message_id, created_at, sender_player_id, sender_name, data FROM chat_messages
     WHERE clan_id = ? AND (channel_url IN (${ph}) OR channel_url LIKE 'triumph_clan_channel_%') AND (data LIKE '%"coord"%' OR data LIKE '%"journal"%')
       AND (? IS NULL OR created_at >= ?) AND (? IS NULL OR created_at < ?)
     ORDER BY created_at, message_id`,
  ).all(clanId, ...chats.map((c) => c.url), fromMs, fromMs, toMs, toMs) as Array<{
    channel_url: string; message_id: number; created_at: number; sender_player_id: number | null; sender_name: string; data: string;
  }>;
  const posters = [...new Set(rows.map((r) => r.sender_player_id).filter((p): p is number => p !== null))];
  const members = new Map<number, { id: number; name: string }>();
  if (posters.length) {
    for (const m of db.prepare(`SELECT id, name, game_player_id FROM members WHERE clan_id = ? AND game_player_id IN (${posters.map(() => '?').join(',')})`)
      .all(clanId, ...posters) as Array<{ id: number; name: string; game_player_id: number }>) {
      members.set(m.game_player_id, { id: m.id, name: m.name });
    }
  }
  const reportAt = db.prepare("SELECT raw FROM battle_reports WHERE entry_id = ? AND status = 'ok' AND raw IS NOT NULL");
  const out: VaultPost[] = [];
  const posterOf = new Map<VaultPost, number | null>();
  for (const r of rows) {
    for (const sub of Object.values(parseChatSubs(r.data))) {
      if (!isVaultType(sub.staticId)) continue;
      let realm: number | null = null;
      let x: number | null = null;
      let y: number | null = null;
      let via: VaultPost['via'];
      if (sub.type === 'coord' && typeof sub.x === 'number' && typeof sub.y === 'number') {
        via = 'link';
        realm = typeof sub.realmId === 'number' ? sub.realmId : null;
        x = sub.x;
        y = sub.y;
      } else if (sub.type === 'journal' && sub.entryType === 'attack') {
        // The report of attacking the vault: its tile once the report is read.
        via = 'report';
        const id = typeof sub.journalV2EntryId === 'string' ? sub.journalV2EntryId.toLowerCase() : '';
        const raw = id ? (reportAt.get(id) as { raw: Buffer } | undefined)?.raw : undefined;
        if (raw) {
          try {
            const at = parseBattleReport(zlib.gunzipSync(raw))?.targetAt;
            if (at) ({ realm, x, y } = at);
          } catch { /* unreadable: matched by owner */ }
        }
      } else {
        continue;
      }
      const m = r.sender_player_id !== null ? members.get(r.sender_player_id) : undefined;
      const hit = matchVault({ realm, x, y, objectType: sub.staticId, atMs: r.created_at, playerId: r.sender_player_id }, vaults);
      const owner = hit && hit.ownerId !== null && hit.ownerId !== r.sender_player_id ? hit : null;
      const post: VaultPost = {
        inVaultChat: names.has(r.channel_url),
        messageId: r.message_id,
        chatName: names.get(r.channel_url) ?? '',
        at: new Date(r.created_at).toISOString(),
        raiser: hit && hit.ownerId !== null ? 'map' : 'poster',
        postedBy: m?.name ?? r.sender_name,
        playerId: owner ? owner.ownerId : r.sender_player_id,
        memberId: owner ? owner.memberId : m?.id ?? null,
        name: owner ? owner.ownerName ?? '' : m?.name ?? r.sender_name,
        realm,
        x,
        y,
        via,
        objectType: sub.staticId,
        level: vaultLevel(sub.staticId),
        objectId: hit?.objectId ?? null,
      };
      out.push(post);
      posterOf.set(post, r.sender_player_id);
    }
  }
  return { posts: out, posterOf };
}

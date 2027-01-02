import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '../../src/data/database.js';
import { deleteClan } from '../../src/data/repositories/clan-repo.js';
import { deleteUser } from '../../src/data/repositories/user-repo.js';
import { deleteOrphanedEmptyMembers } from '../../src/data/repositories/chest-repo.js';
import { makeTestDb, seedTwoClans } from '../helpers/test-db.js';

/**
 * Guard for hard-delete paths against schema drift.
 *
 * Every one of these paths ends in `DELETE FROM <parent>`, so it has to
 * account for EVERY table holding an FK to that parent. The recurring bug is
 * not that someone wrote the delete wrong — it's that a later feature adds a
 * new referencing table and nothing points back at the delete that now has a
 * hole. That is invisible to hand-written test cases: you only write the case
 * for the table you already remembered, which is the same table you didn't
 * forget.
 *
 * So this file works from the live schema instead:
 *
 *   1. EXPECTED_CHILDREN is compared against `PRAGMA foreign_key_list` at
 *      runtime. Add a table that references members/users/clans and this
 *      fails immediately, naming the delete paths that need auditing.
 *   2. The behavioural tests seed a row in every child table and then run the
 *      real delete, proving the current code actually handles them all.
 *
 * When (1) fails: fix the delete path, seed the new table in seedEverything()
 * below, then add it to EXPECTED_CHILDREN. In that order.
 */

const DELETE_PATHS: Record<string, string> = {
  members: 'chest-repo.deleteOrphanedEmptyMembers, clan-repo.deleteClan',
  users: 'user-repo.deleteUser',
  clans: 'clan-repo.deleteClan',
  chest_sources: 'database.ts migration v63',
};

const EXPECTED_CHILDREN: Record<string, string[]> = {
  members: [
    'chest_records.member_id',
    // ON DELETE CASCADE, so the member deletes take it out on their own —
    // still listed, because the point of this file is that every FK is
    // accounted for deliberately rather than by luck.
    'discord_member_links.member_id',
    // Also ON DELETE CASCADE — and the player merge repoints it rather than
    // letting the cascade silently drop an admin's entries.
    'member_guards_reports.member_id',
    // Also ON DELETE CASCADE — and the player merge repoints it.
    'member_level_reports.member_id',
    'member_snapshots.member_id',
    'resource_transactions.member_id',
    // ON DELETE SET NULL (the row falls back to its pasted name) — and the
    // player merge repoints it rather than letting it go unmatched.
    'tinman_scores.member_id',
    'triumphal_chest_records.member_id',
  ],
  users: [
    // Accounts from the game (v127): a used code keeps no actor once the
    // account is gone; the account's links to players go with it.
    'account_invite_codes.issued_by',
    'account_invite_codes.used_by',
    'audit_log.user_id',
    // ON DELETE CASCADE, and deleteUser clears both explicitly too: a player's
    // troop levels and saved armies on the Citadel, Stacks and Monsters tools
    // have no value once the account is gone.
    'citadel_levels.user_id',
    'citadel_presets.user_id',
    'clans.created_by',
    'event_schedule_corrections.created_by',
    'member_guards_reports.created_by',
    'monster_presets.user_id',
    'player_avatars.uploaded_by',
    'resource_upload_batches.uploaded_by',
    'share_links.created_by',
    'share_links.revoked_by',
    'stack_presets.user_id',
    // ON DELETE CASCADE, and deleteUser clears it explicitly too: the photo is
    // the account's own (v128).
    'user_avatars.user_id',
    'user_clan_access.user_id',
    'user_clan_main.user_id',
    'user_game_links.user_id',
    'user_sessions.user_id',
    'users.created_by',
  ],
  clans: [
    // Accounts from the game (v127).
    'account_invite_codes.clan_id',
    'account_invite_settings.clan_id',
    'audit_log.clan_id',
    // Battle reports shared in the clan's chats (v143).
    'battle_report_shares.clan_id',
    // In-game chat (v104).
    'chat_channels.clan_id',
    // Chat commands (v135).
    'chat_command_requests.clan_id',
    'chat_command_settings.clan_id',
    'chat_digest_posts.clan_id',
    'chat_digest_settings.clan_id',
    'chat_invite_requests.clan_id',
    'chat_invite_welcomes.clan_id',
    'chat_messages.clan_id',
    'chat_post_channels.clan_id',
    // The scanner account's sends and mute pauses (v131).
    'chat_send_state.clan_id',
    // Clan announcements from the scanner account's journal (v147).
    'clan_announcements.clan_id',
    'clan_goal_history.clan_id',
    'clan_journal_reads.clan_id',
    'clan_report_chats.clan_id',
    'clan_scan_accounts.clan_id',
    'discord_member_links.clan_id',
    // Dragon Coins back to members (v140).
    'dragon_coin_return_settings.clan_id',
    'dragon_coin_returns.clan_id',
    // Game protocol capture (v102, v103).
    'game_boss_reads.clan_id',
    'game_capture_runs.clan_id',
    'game_city_snapshots.clan_id',
    'game_city_status_history.clan_id',
    'game_claims.clan_id',
    // The clan's own game data (v111).
    'game_clan_info.clan_id',
    'game_clan_medals.clan_id',
    // The clan's buildings (v148).
    'game_clan_object_events.clan_id',
    'game_clan_object_stock.clan_id',
    'game_clan_objects.clan_id',
    'game_clan_ranking_lists.clan_id',
    'game_clan_rankings.clan_id',
    'game_clan_stats.clan_id',
    'game_clan_tech_history.clan_id',
    'game_clan_techs.clan_id',
    'game_clan_treasury.clan_id',
    // Event standings from the game (v121), every read of them (v123), and
    // Olympus' clan-vs-clan matchup (v136).
    'game_event_matchup_clans.clan_id',
    'game_event_matchups.clan_id',
    'game_event_reads.clan_id',
    // Tournament results from the journal (v160).
    'game_event_result_reads.clan_id',
    'game_event_results.clan_id',
    'game_event_runs.clan_id',
    'game_event_standing_history.clan_id',
    'game_event_standings.clan_id',
    'game_gifts.clan_id',
    'game_ledger.clan_id',
    'game_map_objects.clan_id',
    'game_parse_markers.clan_id',
    'game_player_artifact_history.clan_id',
    'game_player_artifacts.clan_id',
    'game_player_captain_equipment.clan_id',
    'game_player_captain_history.clan_id',
    'game_player_captains.clan_id',
    'game_player_daily.clan_id',
    'game_player_equipment_history.clan_id',
    'game_player_history.clan_id',
    'game_player_tech_history.clan_id',
    'game_player_techs.clan_id',
    // Players' titles (v125).
    'game_player_title_counts.clan_id',
    'game_player_titles.clan_id',
    'game_players.clan_id',
    'game_raw_snapshots.clan_id',
    'game_scan_comparisons.clan_id',
    // The epic watch (v159, v161): a clan's Discord posts and stack alerts of its kingdom's epics.
    'kingdom_epic_alerts.clan_id',
    'kingdom_epic_posts.clan_id',
    // Level-ups in chat (v146).
    'level_milestone_posts.clan_id',
    'level_milestone_settings.clan_id',
    'level_milestones.clan_id',
    'member_guards_reports.clan_id',
    'member_level_reports.clan_id',
    'members.clan_id',
    'resource_capture_cursor.clan_id',
    'resource_icon_templates.clan_id',
    'resource_transactions.clan_id',
    'resource_upload_batches.clan_id',
    'review_acknowledgments.clan_id',
    'share_links.clan_id',
    // deleteClan clears the values first: they point at these dated steps.
    'source_point_changes.clan_id',
    'source_point_overrides.clan_id',
    'tinman_scores.clan_id',
    'tinman_targets.clan_id',
    'tinman_uploads.clan_id',
    'user_clan_access.clan_id',
    'user_clan_main.clan_id',
    'user_game_links.clan_id',
    'user_sessions.active_clan_id',
    'users.clan_id',
  ],
  // Two paths hard-delete a chest_sources row: the admin source merge, and
  // migration v63's duplicate-spelling cleanup. Both must repoint every
  // referencing table first, or a record is left pointing at a gap.
  chest_sources: [
    'chest_records.chest_source_id',
    'triumphal_chest_records.chest_source_id',
  ],
};

function liveChildren(parent: string): string[] {
  const db = getDb();
  const tables = (db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
  ).all() as { name: string }[]).map((r) => r.name);
  const out: string[] = [];
  for (const t of tables) {
    const fks = db.prepare(`PRAGMA foreign_key_list("${t}")`).all() as
      { table: string; from: string }[];
    for (const fk of fks) if (fk.table === parent) out.push(`${t}.${fk.from}`);
  }
  return out.sort();
}

/**
 * Populate one row in every table that references clan 2, its member, and
 * user 2 — i.e. the worst case each delete path has to survive.
 *
 * Plus the handful of CLAN-SCOPED tables that carry a clan_id with no foreign
 * key behind it: chest_daily_summary and the ChestTracker ingest chain. The
 * drift detector above is built from `PRAGMA foreign_key_list` and is blind to
 * those by construction, which is exactly how the ingest tables stayed in
 * deleteClan's blind spot — a deleted clan's poll history and snapshots simply
 * stayed in the database. They are seeded here so the behavioural test can
 * assert on them directly.
 */
function seedEverything(): { clanId: number; userId: number; memberId: number } {
  const db = getDb();
  const now = new Date().toISOString();
  const clanId = 2;

  db.prepare(
    `INSERT INTO users (id, username, password_hash, role, created_at, clan_id)
     VALUES (1, 'super', 'x', 'superadmin', ?, NULL)`,
  ).run(now);
  db.prepare(
    `INSERT INTO users (id, username, password_hash, role, created_at, clan_id, created_by)
     VALUES (2, 'admin2', 'x', 'admin', ?, ?, 1)`,
  ).run(now, clanId);
  // users.created_by pointing AT the user being deleted.
  db.prepare(
    `INSERT INTO users (id, username, password_hash, role, created_at, clan_id, created_by)
     VALUES (3, 'made-by-2', 'x', 'user', ?, ?, 2)`,
  ).run(now, clanId);
  db.prepare('UPDATE clans SET created_by = 2 WHERE id = ?').run(clanId);

  const member = db.prepare(
    `INSERT INTO members (clan_id, name, normalized_name, first_seen, last_seen, is_active)
     VALUES (?, 'Zoe', 'zoe', ?, ?, 1) RETURNING id`,
  ).get(clanId, now, now) as { id: number };
  const session = db.prepare(
    `INSERT INTO scan_sessions (clan_id, started_at, completed_at, status, trigger_source)
     VALUES (?, ?, ?, 'completed', 'manual') RETURNING id`,
  ).get(clanId, now, now) as { id: number };
  const chest = db.prepare(
    `INSERT INTO chests (name, chest_type) VALUES ('Guard Chest', 'common')
     ON CONFLICT(name) DO UPDATE SET name = excluded.name RETURNING id`,
  ).get() as { id: number };
  const source = db.prepare(
    `INSERT INTO chest_sources (source) VALUES ('Guard Source')
     ON CONFLICT(source) DO UPDATE SET source = excluded.source RETURNING id`,
  ).get() as { id: number };

  db.prepare(
    `INSERT INTO chest_records
       (clan_id, session_id, member_id, chest_id, chest_source_id, point_value, captured_at)
     VALUES (?, ?, ?, ?, ?, 5, ?)`,
  ).run(clanId, session.id, member.id, chest.id, source.id, now);
  db.prepare(
    `INSERT INTO triumphal_chest_records
       (clan_id, session_id, member_id, chest_id, chest_source_id, point_value, captured_at)
     VALUES (?, ?, ?, ?, ?, 0, ?)`,
  ).run(clanId, session.id, member.id, chest.id, source.id, now);
  db.prepare(
    'INSERT INTO member_snapshots (member_id, level, power, captured_at, clan_id) VALUES (?, 9, 99, ?, ?)',
  ).run(member.id, now, clanId);
  db.prepare(
    'INSERT INTO chest_daily_summary (clan_id, member_id, game_day, chests, points) VALUES (?, ?, ?, 1, 5)',
  ).run(clanId, member.id, '2026-07-20');
  db.prepare(
    `INSERT INTO member_guards_reports (clan_id, member_id, level, observed_date, created_by, created_at)
     VALUES (?, ?, 8, '2026-07-20', 2, ?)`,
  ).run(clanId, member.id, now);

  db.prepare(
    `INSERT INTO member_level_reports (clan_id, member_id, observed_date, g_level, m_level, created_by, created_at)
     VALUES (?, ?, '2026-10-23', 8, 8, 'admin2', ?)`,
  ).run(clanId, member.id, now);

  const tinmanUpload = db.prepare(
    `INSERT INTO tinman_uploads (clan_id, tinman_date, summon, uploaded_by, uploaded_at)
     VALUES (?, '2026-10-23', 1, 'admin2', ?) RETURNING id`,
  ).get(clanId, now) as { id: number };
  db.prepare(
    `INSERT INTO tinman_scores (upload_id, clan_id, rank, raw_name, member_id, match_kind, points)
     VALUES (?, ?, 1, 'Zoe', ?, 'exact', 100)`,
  ).run(tinmanUpload.id, clanId, member.id);
  db.prepare(
    `INSERT INTO tinman_targets (clan_id, tinman_date, tiers, kills, saved_by, saved_at)
     VALUES (?, '2026-10-23', '{"g8":27200000}', 3, 'admin2', ?)`,
  ).run(clanId, now);

  const typeId = (db.prepare('SELECT id FROM resource_types ORDER BY id LIMIT 1')
    .get() as { id: number }).id;
  const batch = db.prepare(
    `INSERT INTO resource_upload_batches (clan_id, uploaded_by, uploaded_at, upload_date)
     VALUES (?, 2, ?, ?) RETURNING id`,
  ).get(clanId, now, now) as { id: number };
  db.prepare(
    `INSERT INTO resource_transactions
       (clan_id, batch_id, member_id, resource_type_id, direction, amount, transaction_date, created_at)
     VALUES (?, ?, ?, ?, 1, 100, '2026-07-20', ?)`,
  ).run(clanId, batch.id, member.id, typeId, now);
  db.prepare(
    'INSERT INTO resource_icon_templates (clan_id, resource_type_id, template_data, updated_at) VALUES (?, ?, ?, ?)',
  ).run(clanId, typeId, Buffer.from([1, 2, 3]), now);

  const link = db.prepare(
    `INSERT INTO share_links (clan_id, token, created_at, created_by, revoked_by)
     VALUES (?, 'guard-token', ?, 2, 2) RETURNING id`,
  ).get(clanId, now) as { id: number };
  db.prepare(
    'INSERT INTO share_link_daily (link_id, day, views) VALUES (?, ?, 3)',
  ).run(link.id, '2026-07-20');

  db.prepare(
    `INSERT INTO discord_member_links (clan_id, discord_user_id, member_id, linked_at)
     VALUES (?, 'guard-discord-user', ?, ?)`,
  ).run(clanId, member.id, now);

  db.prepare(
    "INSERT INTO audit_log (user_id, clan_id, action, details, created_at) VALUES (2, ?, 'guard', '{}', ?)",
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO review_acknowledgments (clan_id, category, acknowledged_at)
     VALUES (?, 'member', ?)`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO source_point_overrides (clan_id, source_key, chest_name, point_value, updated_at)
     VALUES (?, 'arena', '', 10, ?)`,
  ).run(clanId, now);
  // A dated change (v99): the step, and a value that belongs to it.
  const step = db.prepare(
    `INSERT INTO source_point_changes (clan_id, kind, effective_from, created_at)
     VALUES (?, 'step', '2026-11-01', ?) RETURNING id`,
  ).get(clanId, now) as { id: number };
  db.prepare(
    `INSERT INTO source_point_overrides (clan_id, source_key, chest_name, point_value, effective_from, change_id, updated_at)
     VALUES (?, 'arena', '', 0, '2026-11-01', ?, ?)`,
  ).run(clanId, step.id, now);
  db.prepare(
    `INSERT INTO user_sessions (user_id, token, expires_at, created_at, active_clan_id)
     VALUES (2, 'guard-session', ?, ?, ?)`,
  ).run(now, now, clanId);
  // Game protocol capture (v102).
  db.prepare(
    `INSERT INTO game_players (clan_id, player_id, name, first_seen, last_seen) VALUES (?, 77, 'Guard', ?, ?)`,
  ).run(clanId, now, now);
  db.prepare(
    `INSERT INTO game_player_history (clan_id, player_id, captured_at, name) VALUES (?, 77, ?, 'Guard')`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO game_gifts (clan_id, gift_id, sender_id, gift_type, arrived_at, expires_at, first_seen, last_seen)
     VALUES (?, 1, 77, 5622, 1, 2, ?, ?)`,
  ).run(clanId, now, now);
  db.prepare(
    `INSERT INTO game_ledger (clan_id, entry_id, player_id, kind, resource, amounts, occurred_at, captured_at)
     VALUES (?, 1, 77, 4, 20, '{}', 1, ?)`,
  ).run(clanId, now);
  db.prepare('INSERT INTO game_capture_runs (clan_id, started_at) VALUES (?, ?)').run(clanId, now);
  db.prepare(
    `INSERT INTO game_scan_comparisons (clan_id, session_id, capture_run_id, created_at, tab, game, ocr, matched, misreads, ocr_only, ocr_late, game_only, details)
     VALUES (?, 1, 1, ?, 1, 0, 0, 0, 0, 0, 0, 0, '{}')`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO game_claims (clan_id, session_id, gift_id, gift_type, tab, rewards, claimed_at) VALUES (?, 1, 1, 5622, 1, '{}', ?)`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO game_player_techs (clan_id, player_id, tech_id, level, first_seen, last_seen) VALUES (?, 77, 1197, 1, ?, ?)`,
  ).run(clanId, now, now);
  db.prepare(
    `INSERT INTO game_player_tech_history (clan_id, player_id, tech_id, level, changed_at) VALUES (?, 77, 1197, 1, ?)`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO game_city_snapshots (clan_id, player_id, game_date, captured_at) VALUES (?, 77, '2026-11-17', ?)`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO game_map_objects (clan_id, object_id, object_type, first_seen, last_seen) VALUES (?, 1, 150329, ?, ?)`,
  ).run(clanId, now, now);
  db.prepare(
    `INSERT INTO game_raw_snapshots (clan_id, kind, ref_id, game_date, captured_at, payload) VALUES (?, 'clan_record', 0, '2026-11-17', ?, x'00')`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO chat_channels (clan_id, channel_url, custom_type, first_seen, last_seen) VALUES (?, 'triumph_clan_channel_1', 'clanGroup', ?, ?)`,
  ).run(clanId, now, now);
  db.prepare(
    `INSERT INTO chat_digest_settings (clan_id, enabled, channel_name, updated_at) VALUES (?, 1, 'CWB • Carter', ?)`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO chat_post_channels (clan_id, channel_url, custom_type, name, seen_at) VALUES (?, 'sendbird_group_channel_1', 'publicGroup', 'CWB • Carter', ?)`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO battle_reports (entry_id, entry_type, first_shared_at) VALUES ('00000000-0000-4000-8000-00000000000' || ?, 'attack', 1)
     ON CONFLICT (entry_id) DO NOTHING`,
  ).run(clanId);
  db.prepare(
    `INSERT INTO battle_report_shares (clan_id, entry_id, channel_url, message_id, shared_at) VALUES (?, '00000000-0000-4000-8000-00000000000' || ?, 'triumph_clan_channel_1', 1, 1)`,
  ).run(clanId, clanId);
  db.prepare(
    `INSERT INTO clan_report_chats (clan_id, channel_url, name, added_at) VALUES (?, 'sendbird_group_channel_1', 'Tin Man hits', ?)`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO chat_digest_posts (clan_id, game_date, sent_game_date, channel_url, status, text, created_at, updated_at) VALUES (?, '2026-11-15', '2026-11-16', 'sendbird_group_channel_1', 'sent', 'x', ?, ?)`,
  ).run(clanId, now, now);
  // Clan announcements from the scanner account's journal (v147).
  db.prepare(
    `INSERT INTO clan_announcements (clan_id, entry_id, announced_at, author_player_id, text, read_at) VALUES (?, '00000000-0000-4000-8000-00000000000a', 1, 1, 'x', ?)`,
  ).run(clanId, now);
  db.prepare("INSERT INTO clan_journal_reads (clan_id, player_id, stop_cursor) VALUES (?, 1, '1')").run(clanId);
  // The epic watch (v159): the epic is the kingdom's; the clan's post of it goes with the clan.
  const epicId = Number(db.prepare(
    'INSERT INTO kingdom_epics (realm, static_id, x, y, posted_at, message_id) VALUES (1071, 4102, 495, 519, 1, 1)',
  ).run().lastInsertRowid);
  db.prepare('INSERT INTO kingdom_epic_posts (clan_id, epic_id, posted_at) VALUES (?, ?, ?)').run(clanId, epicId, now);
  db.prepare('INSERT INTO kingdom_epic_alerts (clan_id, epic_id, posted_at) VALUES (?, ?, ?)').run(clanId, epicId, now);
  // Level-ups in chat (v146).
  db.prepare(
    `INSERT INTO level_milestone_settings (clan_id, enabled, enabled_at, channel_url, channel_name, updated_at) VALUES (?, 1, ?, 'sendbird_group_channel_1', 'CWB • Carter', ?)`,
  ).run(clanId, now, now);
  const levelPost = db.prepare(
    `INSERT INTO level_milestone_posts (clan_id, channel_url, status, text, created_at, updated_at) VALUES (?, 'sendbird_group_channel_1', 'sent', 'x', ?, ?) RETURNING id`,
  ).get(clanId, now, now) as { id: number };
  db.prepare(
    `INSERT INTO level_milestones (clan_id, player_id, kind, from_level, to_level, seen_at, status, post_id, created_at) VALUES (?, 1, 'guardsmen', 5, 6, ?, 'posted', ?, ?)`,
  ).run(clanId, now, levelPost.id, now);
  db.prepare(
    `INSERT INTO game_player_captains (clan_id, player_id, captain_id, level, stars, xp, slot, first_seen, last_seen) VALUES (?, 1, 28, 164, 4, 198223137312, 2, ?, ?)`,
  ).run(clanId, now, now);
  db.prepare(
    `INSERT INTO game_player_captain_history (clan_id, player_id, captain_id, level, stars, changed_at) VALUES (?, 1, 28, 164, 4, ?)`,
  ).run(clanId, now);
  // Artifacts, captain equipment and archive re-parse markers (v112).
  db.prepare(
    `INSERT INTO game_player_artifacts (clan_id, player_id, artifact_type, level, star, bonuses, in_lineup, first_seen, last_seen) VALUES (?, 1, 16, 50, 21, '[9681]', 1, ?, ?)`,
  ).run(clanId, now, now);
  db.prepare(
    `INSERT INTO game_player_artifact_history (clan_id, player_id, artifact_type, level, star, bonuses, changed_at) VALUES (?, 1, 16, 50, 21, '[9681]', ?)`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO game_player_captain_equipment (clan_id, player_id, captain_id, position, item_uid, item_type, enchantment, gems, raw, first_seen, last_seen)
     VALUES (?, 1, 8, 3, '90000000000000001', 4423, 8408, '[257]', '[]', ?, ?)`,
  ).run(clanId, now, now);
  db.prepare(
    `INSERT INTO game_player_equipment_history (clan_id, player_id, captain_id, position, item_uid, item_type, enchantment, gems, changed_at)
     VALUES (?, 1, 8, 3, '90000000000000001', 4423, 8408, '[257]', ?)`,
  ).run(clanId, now);
  db.prepare(`INSERT INTO game_parse_markers (clan_id, parser, version, done_at) VALUES (?, 'artifacts', 1, ?)`).run(clanId, now);
  // Players' titles (v125).
  db.prepare(
    `INSERT INTO game_player_titles (clan_id, player_id, title_id, assigned_at, event_id, first_seen, last_seen) VALUES (?, 1, 29, 1794392169, 0, ?, ?)`,
  ).run(clanId, now, now);
  db.prepare(
    `INSERT INTO game_player_title_counts (clan_id, player_id, title_id, times, first_seen, updated_at) VALUES (?, 1, 29, 2, ?, ?)`,
  ).run(clanId, now, now);
  db.prepare(
    `INSERT INTO game_player_daily (clan_id, player_id, game_date, gold_ingots, captured_at) VALUES (?, 1, '2026-11-17', 12169, ?)`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO game_city_status_history (clan_id, player_id, changed_at, shielded, burning) VALUES (?, 1, ?, 1, 0)`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO chat_messages (clan_id, channel_url, message_id, created_at, captured_at) VALUES (?, 'triumph_clan_channel_1', 1, 1, ?)`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO game_clan_info (clan_id, game_clan_id, tag, name, updated_at) VALUES (?, 1297080123906, 'CWB', 'Chaos', ?)`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO game_clan_stats (clan_id, captured_at, game_date, members, member_limit, might) VALUES (?, ?, '2026-11-17', 69, 100, 1)`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO game_clan_techs (clan_id, tech_id, level, first_seen, last_seen) VALUES (?, 10000, 10, ?, ?)`,
  ).run(clanId, now, now);
  db.prepare(
    `INSERT INTO game_clan_tech_history (clan_id, tech_id, level, changed_at) VALUES (?, 10000, 10, ?)`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO game_clan_treasury (clan_id, game_date, resource_id, amount, captured_at) VALUES (?, '2026-11-17', 20, 5, ?)`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO game_clan_medals (clan_id, medal_id, earned_at, first_seen, last_seen) VALUES (?, 27, ?, ?, ?)`,
  ).run(clanId, now, now, now);
  db.prepare(
    `INSERT INTO game_clan_objects (clan_id, object_id, type, level, first_seen, last_seen) VALUES (?, 1297120823372, 10007, 25, ?, ?)`,
  ).run(clanId, now, now);
  db.prepare(
    `INSERT INTO game_clan_object_events (clan_id, object_id, type, at, event, level) VALUES (?, 1297120823372, 10007, ?, 'level', 25)`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO game_clan_object_stock (clan_id, object_id, game_date, stock, captured_at) VALUES (?, 1297120823372, '2026-11-29', 24500023578, ?)`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO game_clan_rankings (clan_id, captured_at, game_date, kind, rank, value) VALUES (?, ?, '2026-11-17', 7, 17, 297852373)`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO game_clan_ranking_lists (clan_id, kind, captured_at, entries) VALUES (?, 7, ?, '[]')`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO game_event_runs (clan_id, event_type, run, occurrence, code, title, first_seen, last_read) VALUES (?, 1024, 1, 242, 'clandoom_epic', 'Rise of the Ancients', ?, ?)`,
  ).run(clanId, now, now);
  db.prepare(
    `INSERT INTO game_event_standings (clan_id, event_type, run, occurrence, player_id, points, rank, first_seen, updated_at) VALUES (?, 1024, 1, 242, 1, 52586600, 1, ?, ?)`,
  ).run(clanId, now, now);
  db.prepare(
    `INSERT INTO game_event_standing_history (clan_id, event_type, run, occurrence, player_id, points, rank, changed_at) VALUES (?, 1024, 1, 242, 1, 52586600, 1, ?)`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO game_event_reads (clan_id, event_type, run, occurrence, read_at, source, members, total_points, changed, summons_left, summons_max, summons_used, boss_id) VALUES (?, 1024, 1, 242, ?, 'poll', 99, 52586600, 1, 1, 2, 1, 6130)`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO game_boss_reads (clan_id, event_type, run, occurrence, read_at, boss_id, object_id, health, stacks, ends_at) VALUES (?, 1024, 1, 242, ?, 6130, 77, 0.5, 4, 1797699660)`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO game_event_result_reads (clan_id, event_type, run, occurrence, entry_id, entry_at, players, read_at) VALUES (?, 1007, 19, 99, 'a2b64e53-b2f1-4ee9-8011-2a8efcf665ee', 1797699660, 1, ?)`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO game_event_results (clan_id, event_type, run, occurrence, player_id, points, place, division, division_size) VALUES (?, 1007, 19, 99, 1, 24763113, 31, 18, 384)`,
  ).run(clanId);
  db.prepare(
    `INSERT INTO game_event_matchups (clan_id, event_type, run, occurrence, group_id, reward_min_points, read_at) VALUES (?, 1032, 1, 23, 590, 600000, ?)`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO game_event_matchup_clans (clan_id, event_type, run, occurrence, game_clan_id, rank, points, kingdom, tag, name, read_at) VALUES (?, 1032, 1, 23, 674309866701, 2, 173519, 157, 'GOF', 'Godfather 3 new', ?)`,
  ).run(clanId, now);
  db.prepare(
    `INSERT INTO clan_scan_accounts (clan_id, account, player_id, source, updated_at) VALUES (?, 'tb:85164216', 1297080171719, 'scan', ?)`,
  ).run(clanId, now);
  // Extra-clan grants from both directions: user 2 is a guest of clan 1, and
  // a clan-1 account (user 4) is a guest of the clan being deleted.
  db.prepare(
    `INSERT INTO users (id, username, password_hash, role, created_at, clan_id)
     VALUES (4, 'guest-of-2', 'x', 'user', ?, 1)`,
  ).run(now);
  db.prepare(
    `INSERT INTO user_clan_access (user_id, clan_id, role, created_at) VALUES (2, 1, 'user', ?), (4, ?, 'admin', ?)`,
  ).run(now, clanId, now);
  // Accounts from the game (v127): user 2 linked to a clan-2 player, a code
  // they used, the clan's settings, a request and a welcome row.
  db.prepare(
    `INSERT INTO user_game_links (user_id, clan_id, player_id, player_name, linked_at, synced_at) VALUES (2, ?, 77, 'Guard', ?, ?)`,
  ).run(clanId, now, now);
  db.prepare(`INSERT INTO account_invite_settings (clan_id, enabled, updated_at) VALUES (?, 1, ?)`).run(clanId, now);
  const inviteReq = db.prepare(
    `INSERT INTO chat_invite_requests (clan_id, channel_url, message_id, sender_chat_id, player_id, requested_at, status, created_at, updated_at)
     VALUES (?, 'dm', 1, 'tb:77', 77, 1, 'sent', ?, ?) RETURNING id`,
  ).get(clanId, now, now) as { id: number };
  db.prepare(
    `INSERT INTO account_invite_codes (clan_id, player_id, chat_user_id, request_id, code_hash, created_at, expires_at, used_at, used_by, issued_by)
     VALUES (?, 77, 'tb:77', ?, 'guard-hash', ?, ?, ?, 2, 2)`,
  ).run(clanId, inviteReq.id, now, now, now);
  db.prepare(
    `INSERT INTO chat_invite_welcomes (clan_id, player_id, status, created_at, updated_at) VALUES (?, 77, 'sent', ?, ?)`,
  ).run(clanId, now, now);
  db.prepare(
    `INSERT INTO citadel_presets (user_id, name, data, updated_at) VALUES (2, 'Elven 25', '{"citadelId":"elven-25","rows":[]}', ?)`,
  ).run(now);
  db.prepare(`INSERT INTO citadel_levels (user_id, g, s, m, e, updated_at) VALUES (2, 8, 8, 8, 7, ?)`).run(now);
  db.prepare(
    `INSERT INTO stack_presets (user_id, name, data, updated_at) VALUES (2, 'Epic run', '{"rows":[],"settings":{}}', ?)`,
  ).run(now);
  db.prepare(
    `INSERT INTO monster_presets (user_id, name, data, updated_at)
     VALUES (2, 'Fenrir', '{"target":{"name":"Epic Fenrir squad","level":0,"variant":0},"rows":[],"eventPct":null}', ?)`,
  ).run(now);
  db.prepare(
    `INSERT INTO user_avatars (user_id, sha256, mime, width, height, bytes, updated_at)
     VALUES (2, 'ab', 'image/png', 64, 64, x'00', ?)`,
  ).run(now);

  // ChestTracker ingest: clan-scoped, but only by convention — no FK to clans.
  const playerRef = db.prepare(
    `INSERT INTO ct_player_ref (clan_id, name) VALUES (?, 'GuardPlayer') RETURNING id`,
  ).get(clanId) as { id: number };
  const snapshot = db.prepare(
    `INSERT INTO snapshot (clan_id, fetched_at, share_code, window_start, window_end, duration_days)
     VALUES (?, ?, 'GUARDCODE', '2026-07-13', '2026-07-20', 7) RETURNING id`,
  ).get(clanId, now) as { id: number };
  db.prepare(
    `INSERT INTO player_snapshot (snapshot_id, player_ref_id, guards_level, points, chests, clan_id)
     VALUES (?, ?, 1, 5, 1, ?)`,
  ).run(snapshot.id, playerRef.id, clanId);
  db.prepare(
    `INSERT INTO player_category (snapshot_id, player_ref_id, category, chests, clan_id)
     VALUES (?, ?, 'Crypt', 1, ?)`,
  ).run(snapshot.id, playerRef.id, clanId);
  const defRef = db.prepare(
    `INSERT INTO chest_definition_ref (type, name, source, points)
     VALUES ('common', 'Guard Chest', 'Guard Source', 5) RETURNING id`,
  ).get() as { id: number };
  db.prepare(
    'INSERT INTO snapshot_chest_definition (snapshot_id, chest_definition_ref_id, clan_id) VALUES (?, ?, ?)',
  ).run(snapshot.id, defRef.id, clanId);
  db.prepare(
    `INSERT INTO poll_log (polled_at, share_code, window_start, window_end, trigger, status, clan_id)
     VALUES (?, 'GUARDCODE', '2026-07-13', '2026-07-20', 'scheduled', 200, ?)`,
  ).run(now, clanId);

  return { clanId, userId: 2, memberId: member.id };
}

describe('hard-delete paths: schema drift', () => {
  let cleanup: () => void;
  beforeEach(() => { cleanup = makeTestDb().cleanup; });
  afterEach(() => cleanup());

  for (const parent of Object.keys(EXPECTED_CHILDREN)) {
    it(`every FK to ${parent}(id) is accounted for`, () => {
      expect(
        liveChildren(parent),
        `\nThe set of tables referencing ${parent}(id) changed.\n`
        + `Audit these delete paths before updating this list: ${DELETE_PATHS[parent]}\n`,
      ).toEqual(EXPECTED_CHILDREN[parent]);
    });
  }

  // A drift detector nobody has seen fail is indistinguishable from a
  // detector that can't fail. Add a referencing table to this test's throwaway
  // DB and prove the check goes red.
  it('notices a newly-added referencing table', () => {
    expect(liveChildren('members')).toEqual(EXPECTED_CHILDREN.members);
    getDb().exec(
      'CREATE TABLE drift_probe (id INTEGER PRIMARY KEY, member_id INTEGER REFERENCES members(id))',
    );
    expect(liveChildren('members')).toContain('drift_probe.member_id');
    expect(liveChildren('members')).not.toEqual(EXPECTED_CHILDREN.members);
  });
});

describe('hard-delete paths: survive a fully-populated schema', () => {
  let cleanup: () => void;
  beforeEach(() => {
    cleanup = makeTestDb().cleanup;
    seedTwoClans();
  });
  afterEach(() => cleanup());

  it('deleteClan removes a clan with data in every child table', () => {
    const { clanId } = seedEverything();
    const result = deleteClan(clanId);
    expect(result).toEqual({ ok: false, reason: '2 user(s) are still attached to this clan' });

    // Detach the users it (correctly) refuses to orphan, then retry.
    getDb().prepare('UPDATE users SET clan_id = NULL WHERE clan_id = ?').run(clanId);
    expect(deleteClan(clanId)).toEqual({ ok: true });

    const db = getDb();
    expect(db.prepare('SELECT id FROM clans WHERE id = ?').get(clanId)).toBeUndefined();
    // The audit trail survives the clan, unattributed.
    const audit = db.prepare("SELECT clan_id FROM audit_log WHERE action = 'guard'").get() as
      { clan_id: number | null };
    expect(audit.clan_id).toBeNull();
    // Live sessions lose only their active-clan pointer.
    const sess = db.prepare("SELECT active_clan_id FROM user_sessions WHERE token = 'guard-session'")
      .get() as { active_clan_id: number | null };
    expect(sess.active_clan_id).toBeNull();
    // Guests of the deleted clan lose the grant, and only that grant.
    expect(db.prepare('SELECT COUNT(*) c FROM user_clan_access WHERE clan_id = ?').get(clanId)).toEqual({ c: 0 });
    expect(db.prepare('SELECT id FROM users WHERE id = 4').get()).toBeTruthy();

    // Nothing clan-scoped is left behind, FK or not. A survivor here is not
    // harmless: clans(id) is an AUTOINCREMENT the next clan can be handed, and
    // orphaned rows would then read as that clan's history.
    const residue: Record<string, string> = {
      chest_daily_summary: 'SELECT COUNT(*) c FROM chest_daily_summary WHERE clan_id = ?',
      ct_player_ref: 'SELECT COUNT(*) c FROM ct_player_ref WHERE clan_id = ?',
      snapshot: 'SELECT COUNT(*) c FROM snapshot WHERE clan_id = ?',
      player_snapshot: 'SELECT COUNT(*) c FROM player_snapshot WHERE clan_id = ?',
      player_category: 'SELECT COUNT(*) c FROM player_category WHERE clan_id = ?',
      snapshot_chest_definition: 'SELECT COUNT(*) c FROM snapshot_chest_definition WHERE clan_id = ?',
      poll_log: 'SELECT COUNT(*) c FROM poll_log WHERE clan_id = ?',
    };
    for (const [table, sql] of Object.entries(residue)) {
      const row = db.prepare(sql).get(clanId) as { c: number };
      expect(row.c, `${table} still holds rows for the deleted clan`).toBe(0);
    }
  });

  it('deleteUser removes a user referenced from every direction', () => {
    const { userId } = seedEverything();
    expect(deleteUser(userId)).toBe(true);

    const db = getDb();
    expect(db.prepare('SELECT id FROM users WHERE id = ?').get(userId)).toBeUndefined();
    // History survives with a null actor rather than being destroyed.
    const audit = db.prepare("SELECT user_id FROM audit_log WHERE action = 'guard'").get() as
      { user_id: number | null };
    expect(audit.user_id).toBeNull();
    const batch = db.prepare('SELECT uploaded_by FROM resource_upload_batches LIMIT 1').get() as
      { uploaded_by: number | null };
    expect(batch.uploaded_by).toBeNull();
    const report = db.prepare('SELECT created_by FROM member_guards_reports LIMIT 1').get() as
      { created_by: number | null };
    expect(report.created_by).toBeNull();
    // The upload's transactions are untouched clan data.
    const txCount = db.prepare('SELECT COUNT(*) c FROM resource_transactions').get() as { c: number };
    expect(txCount.c).toBe(1);
    // Accounts this user created outlive them.
    expect(db.prepare('SELECT id FROM users WHERE id = 3').get()).toBeTruthy();
    // Their own saved citadel armies don't.
    expect(db.prepare('SELECT COUNT(*) c FROM citadel_presets WHERE user_id = ?').get(userId)).toEqual({ c: 0 });
    expect(db.prepare('SELECT COUNT(*) c FROM citadel_levels WHERE user_id = ?').get(userId)).toEqual({ c: 0 });
    expect(db.prepare('SELECT COUNT(*) c FROM stack_presets WHERE user_id = ?').get(userId)).toEqual({ c: 0 });
    expect(db.prepare('SELECT COUNT(*) c FROM monster_presets WHERE user_id = ?').get(userId)).toEqual({ c: 0 });
    // Nor their photo.
    expect(db.prepare('SELECT COUNT(*) c FROM user_avatars WHERE user_id = ?').get(userId)).toEqual({ c: 0 });
  });

  it('deleteOrphanedEmptyMembers skips blank members that still hold data', () => {
    const { clanId } = seedEverything();
    const db = getDb();
    const now = new Date().toISOString();

    // Blank member with a snapshot only -> should be collected.
    const disposable = db.prepare(
      `INSERT INTO members (clan_id, name, normalized_name, first_seen, last_seen, is_active)
       VALUES (?, '', '', ?, ?, 1) RETURNING id`,
    ).get(clanId, now, now) as { id: number };
    db.prepare(
      'INSERT INTO member_snapshots (member_id, level, power, captured_at, clan_id) VALUES (?, 1, 1, ?, ?)',
    ).run(disposable.id, now, clanId);

    // Blank member that still owns a resource transaction -> must be kept.
    // Distinct normalized_name because members are UNIQUE(clan_id,
    // normalized_name); the display name is what the cleanup matches on.
    const keep = db.prepare(
      `INSERT INTO members (clan_id, name, normalized_name, first_seen, last_seen, is_active)
       VALUES (?, '   ', 'ws-phantom', ?, ?, 1) RETURNING id`,
    ).get(clanId, now, now) as { id: number };
    const batchId = (db.prepare('SELECT id FROM resource_upload_batches LIMIT 1')
      .get() as { id: number }).id;
    db.prepare(
      `INSERT INTO resource_transactions
         (clan_id, batch_id, member_id, resource_type_id, direction, amount, transaction_date, created_at)
       VALUES (?, ?, ?, NULL, 1, 7, '2026-07-21', ?)`,
    ).run(clanId, batchId, keep.id, now);

    let removed = 0;
    expect(() => { removed = deleteOrphanedEmptyMembers(clanId); }).not.toThrow();
    expect(removed).toBe(1);
    expect(db.prepare('SELECT id FROM members WHERE id = ?').get(disposable.id)).toBeUndefined();
    expect(db.prepare('SELECT id FROM members WHERE id = ?').get(keep.id)).toBeTruthy();
    // Its orphaned snapshot went with it.
    const snaps = db.prepare(
      'SELECT COUNT(*) c FROM member_snapshots WHERE member_id = ?',
    ).get(disposable.id) as { c: number };
    expect(snaps.c).toBe(0);
  });
});

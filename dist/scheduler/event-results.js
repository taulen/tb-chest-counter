"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.readEventResult = readEventResult;
/**
 * Tournament results read from the scanner account's journal
 * (game-protocol/tournament-results.ts, docs/game-protocol.md#tournament-results).
 * The announcement sweep (clan-announcements.ts) pages the journal anyway and
 * hands each `global_tournament_user_result` entry here, on its open session.
 *
 * A result is read only for a run that needs it: one the scans saw (by type,
 * run and an end just before the entry), with nobody's points in its
 * standings — the epic events, whose Clan members tab answers every member at
 * 0 — and not read before. Then its journal item (the whole ranking, every
 * division) is fetched once and our players' lines kept; the division(s) they
 * were in are archived raw (game_raw_snapshots `event_result`). Read-only in
 * the game; never throws.
 */
const index_js_1 = require("../config/index.js");
const journal_js_1 = require("../game-protocol/journal.js");
const tournament_results_js_1 = require("../game-protocol/tournament-results.js");
const event_result_repo_js_1 = require("../data/repositories/event-result-repo.js");
const game_protocol_repo_js_1 = require("../data/repositories/game-protocol-repo.js");
const game_day_js_1 = require("../utils/game-day.js");
async function readEventResult(clanId, session, e, nowMs = Date.now()) {
    const head = e.payload ? (0, tournament_results_js_1.parseResultEntry)(e.payload) : null;
    if (!head || !e.itemId)
        return 'failed';
    const run = (0, event_result_repo_js_1.findRunForResult)(clanId, head.eventType, head.run, e.at);
    if (!run)
        return 'unknown-run';
    if ((0, event_result_repo_js_1.hasEventResult)(clanId, run) || (0, event_result_repo_js_1.runHasPoints)(clanId, run))
        return 'not-needed';
    let bytes;
    try {
        bytes = await (0, journal_js_1.fetchJournalItem)(session, e.entryId, e.itemId);
    }
    catch {
        return 'failed';
    }
    const result = bytes ? (0, tournament_results_js_1.parseResultItem)(bytes) : null;
    if (!result || result.eventType !== head.eventType || result.run !== head.run)
        return 'failed';
    try {
        const roster = (0, event_result_repo_js_1.rosterForRun)(clanId, run);
        const lines = (0, tournament_results_js_1.resultsFor)(result, new Set(roster));
        const now = new Date(nowMs).toISOString();
        // Only the division(s) our players were in: the whole ranking is every kingdom's.
        const ours = new Set(lines.map((l) => l.division));
        (0, game_protocol_repo_js_1.saveRawSnapshot)(clanId, 'event_result', run.eventType * 1000 + run.run, (0, game_day_js_1.gameDateFor)((run.endsAt ?? e.at) * 1000 - 1, (0, index_js_1.loadConfig)().gameDayRolloverUtcHour), { entryId: e.entryId, at: e.at, occurrence: run.occurrence, divisions: result.divisions.filter((d) => ours.has(d.division)) }, now);
        (0, event_result_repo_js_1.saveEventResult)(clanId, run, { entryId: e.entryId, at: e.at }, lines, roster, now);
        return 'saved';
    }
    catch {
        return 'failed';
    }
}
//# sourceMappingURL=event-results.js.map
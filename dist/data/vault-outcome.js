"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.STOOD_WITHIN_MS = void 0;
exports.vaultOutcome = vaultOutcome;
/** A vault seen this close to the end counts as not taken down. Checks are a minute apart now; older runs had a scan an hour or so. */
exports.STOOD_WITHIN_MS = 2 * 3_600_000;
/** The close itself: a check this close before the end may already miss vaults it removed. */
const CLOSE_SLACK_MS = 20_000;
function vaultOutcome(v, runs, nowMs) {
    const raised = Date.parse(v.raisedAt ?? v.firstSeen);
    const run = runs.find((r) => r.startsAt !== null && r.endsAt !== null && raised >= r.startsAt * 1000 - 120_000 && raised < r.endsAt * 1000);
    // No run on record: its own 24 h.
    const endMs = run ? run.endsAt * 1000 : raised + 86_400_000;
    if (v.goneAt !== null && Date.parse(v.goneAt) < endMs - CLOSE_SLACK_MS)
        return 'down';
    if (nowMs < endMs)
        return 'standing';
    return endMs - Date.parse(v.lastSeen) <= exports.STOOD_WITHIN_MS ? 'stood' : 'unknown';
}
//# sourceMappingURL=vault-outcome.js.map
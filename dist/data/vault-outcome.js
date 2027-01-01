"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.STOOD_WITHIN_MS = void 0;
exports.vaultOutcome = vaultOutcome;
exports.vaultChestLevels = vaultChestLevels;
exports.settleByChests = settleByChests;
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
/** The levels a Vault chest's source names: "Level 40–44 Vault of the Ancients", "Level 45 …". */
function vaultChestLevels(source) {
    const m = /(\d+)(?:\s*[–-]\s*(\d+))?/.exec(source);
    return m ? { from: Number(m[1]), to: Number(m[2] ?? m[1]) } : null;
}
/**
 * Vaults of a closed run nobody saw go ('stood' / 'unknown'), settled by the
 * chests of their level that came in after each was last seen: none = it
 * stood; one for every such vault = they were taken down; fewer = unknown.
 */
function settleByChests(vaults, chests) {
    const DAY = 86_400_000;
    const raised = (v) => Date.parse(v.raisedAt ?? v.firstSeen);
    const open = vaults.filter((v) => v.level !== null && (v.outcome === 'stood' || v.outcome === 'unknown'));
    return vaults.map((v) => {
        if (!open.includes(v))
            return v;
        const seen = Date.parse(v.lastSeen);
        // Its level's chests until its own 24 h ran out: the next run is days away.
        const after = chests.filter((c) => c.at > seen && c.at <= raised(v) + DAY && v.level >= c.from && v.level <= c.to);
        if (!after.length)
            return { ...v, outcome: 'stood' };
        const { from, to } = after[0];
        const rivals = open.filter((o) => o.level >= from && o.level <= to && Math.abs(raised(o) - raised(v)) < 2 * DAY).length;
        return { ...v, outcome: after.length >= rivals ? 'down' : 'unknown' };
    });
}
//# sourceMappingURL=vault-outcome.js.map
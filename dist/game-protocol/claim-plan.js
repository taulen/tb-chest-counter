"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.pickWealthProbes = pickWealthProbes;
exports.planGiftClaims = planGiftClaims;
/**
 * Which claim requests get the clan's wealth read right before and right
 * after (indexes into the requests' gift types), so each chest type's wealth
 * points are measured `samples` times and then no more: a type already
 * measured `measured.get(type)` times is skipped, and at most `max` requests
 * a scan are picked. The game keeps the per-chest number on its server (no
 * static table or reply carries it), but it recounts wealth on every read, so
 * the difference across one request is that chest type's points. Pure.
 */
function pickWealthProbes(types, measured, samples, max) {
    const taken = new Map();
    const out = new Set();
    for (let i = 0; i < types.length && out.size < max; i++) {
        const t = types[i];
        const n = taken.get(t) ?? 0;
        if ((measured.get(t) ?? 0) + n >= samples)
            continue;
        taken.set(t, n + 1);
        out.add(i);
    }
    return out;
}
function planGiftClaims(gifts, maxEntries, maxChests) {
    const byType = new Map();
    for (const g of gifts) {
        if (!(g.count > 0))
            continue;
        const list = byType.get(g.giftType) ?? [];
        list.push(g);
        byType.set(g.giftType, list);
    }
    const out = [];
    for (const [giftType, list] of byType) {
        let cur = null;
        for (const gift of list) {
            let left = gift.count;
            while (left > 0) {
                if (!cur || cur.parts.length >= maxEntries || cur.chests >= maxChests) {
                    cur = { giftType, parts: [], chests: 0 };
                    out.push(cur);
                }
                const n = Math.min(left, maxChests - cur.chests);
                cur.parts.push({ gift, n });
                cur.chests += n;
                left -= n;
            }
        }
    }
    return out;
}
//# sourceMappingURL=claim-plan.js.map
/**
 * How a scan opens Gifts-tab chests (message 15013, `{giftId: n}` — n is how
 * many of that entry's chests to open).
 *
 * One request per chest TYPE, the way the game's own "Claim chests" asks for
 * the whole tab, and each entry asked for with its chest count: a summon's
 * drop of 293 chests is one entry, `{id: 293}`. Until Nov 17 2026 stacked
 * entries went one chest per request, like the Open button on a bundle — SIK's
 * 473 chests (one entry of 293, 26 of 4–8) took 462 requests and ~100 s.
 *
 * Requests are capped in entries and in chests; an entry bigger than the chest
 * cap is split across requests (`{id: 100}`, `{id: 100}`, `{id: 93}`). Pure.
 */
export interface ClaimPart<G> {
  gift: G;
  /** Chests of this entry asked for in this request. */
  n: number;
}

export interface ClaimRequest<G> {
  giftType: number;
  parts: Array<ClaimPart<G>>;
  /** Chests the request opens: the parts' n summed. */
  chests: number;
}

/**
 * Which claim requests get the clan's wealth read right before and right
 * after (indexes into the requests' gift types), so each chest type's wealth
 * points are measured `samples` times and then no more: a type already
 * measured `measured.get(type)` times is skipped, and at most `max` requests
 * a scan are picked. The game keeps the per-chest number on its server (no
 * static table or reply carries it), but it recounts wealth on every read, so
 * the difference across one request is that chest type's points.
 *
 * The least-measured type goes first (counting this scan's picks), so every
 * type gets a reading before any gets another; ties in plan order. Until Dec
 * 30 2026 it took plan order: the same crypt chests filled the 20 a scan
 * until each had 8, and clan 5's Epic Ancient squad chests — 2,692 a week, an
 * epic squad chest worth ~3,100 against the 620 average — waited unmeasured.
 * Returned in plan order. Pure.
 */
export function pickWealthProbes(
  types: readonly number[],
  measured: ReadonlyMap<number, number>,
  samples: number,
  max: number,
): Set<number> {
  // Each type's requests in plan order, and its readings so far.
  const queue = new Map<number, number[]>();
  types.forEach((t, i) => (queue.get(t) ?? queue.set(t, []).get(t)!).push(i));
  const count = new Map([...queue.keys()].map((t) => [t, measured.get(t) ?? 0]));
  const out: number[] = [];
  while (out.length < max) {
    let best: number | null = null;
    for (const [t, idxs] of queue) {
      const n = count.get(t)!;
      if (!idxs.length || n >= samples) continue;
      if (best === null || n < count.get(best)! || (n === count.get(best)! && idxs[0] < queue.get(best)![0])) best = t;
    }
    if (best === null) break;
    out.push(queue.get(best)!.shift()!);
    count.set(best, count.get(best)! + 1);
  }
  return new Set(out.sort((a, b) => a - b));
}

export function planGiftClaims<G extends { giftId: number; giftType: number; count: number }>(
  gifts: readonly G[],
  maxEntries: number,
  maxChests: number,
): Array<ClaimRequest<G>> {
  const byType = new Map<number, G[]>();
  for (const g of gifts) {
    if (!(g.count > 0)) continue;
    const list = byType.get(g.giftType) ?? [];
    list.push(g);
    byType.set(g.giftType, list);
  }
  const out: Array<ClaimRequest<G>> = [];
  for (const [giftType, list] of byType) {
    let cur: ClaimRequest<G> | null = null;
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

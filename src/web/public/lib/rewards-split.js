// Tools → Rewards: the arithmetic. Plain ESM with no DOM access, so the tests
// import it directly (tests/web/rewards-split.test.ts).
//
// A clan reward pot (Dragon Coins, clan fragments) is shared out in proportion
// to each player's score: pot × score ÷ the included players' total. Coins
// don't split, so everyone first gets that rounded down, and the units left
// over go one each to the largest fractions (the largest-remainder method). So
// every player lands on their exact share rounded down or up, and the shares
// always add up to the pot exactly.
//
// totalcalculator.org/rewards.php, which this tool replaces, lands everyone on
// that same floor-or-ceiling too. Its Dragon Coins follow largest remainder in
// every probe, ties to the earlier line. Its fragments don't: which player gets
// a leftover fragment shifts with the size of the coin pot (probed 2026-11-07:
// 500 fragments over 100/50/25 is 286/143/71 beside 500 coins and 285/143/72
// beside 501). That is an artifact of how it orders players, not a rule, so
// here both pots split the same way and a player can differ from it by one
// fragment.
//
// Exact integer arithmetic (BigInt): a damage score runs to billions and a coin
// pot to millions, and their product is past what a double holds exactly — a
// float floor would hand out a unit too many or too few at the boundaries.

/**
 * Split `pot` whole units over `weights` in proportion, by largest remainder.
 * A tie on the fraction goes to the earlier entry, as on the reference — pass
 * players in rank order and that is the higher-ranked one. Zero, negative or
 * non-numeric weights get nothing, and so does everyone when the pot or the
 * weights total nothing.
 *
 * @param {number[]} weights
 * @param {number} pot
 * @returns {number[]}
 */
export function splitPot(weights, pot) {
  const out = weights.map(() => 0);
  const units = toUnits(pot);
  const ws = weights.map((w) => toUnits(w));
  const total = ws.reduce((a, b) => a + b, 0n);
  if (units === 0n || total === 0n) return out;

  const rest = [];
  let given = 0n;
  ws.forEach((w, i) => {
    const num = units * w;
    const whole = num / total;
    out[i] = Number(whole);
    given += whole;
    if (num % total > 0n) rest.push({ i, frac: num % total });
  });
  // Fewer units are left than players with a fraction: the fractions sum to
  // exactly that many whole units.
  rest.sort((a, b) => cmp(b.frac, a.frac) || a.i - b.i);
  const left = Number(units - given);
  for (let k = 0; k < left; k++) out[rest[k].i] += 1;
  return out;
}

/** A non-negative whole number as BigInt; anything else is 0. */
function toUnits(v) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? BigInt(n) : 0n;
}

function cmp(a, b) {
  return a > b ? 1 : a < b ? -1 : 0;
}

/**
 * A player's score after `day` of a pasted run. The in-game ranking is
 * cumulative, so it is their total in the newest snapshot at or before that
 * day; a day they are missing from carries their earlier total forward (as on
 * the Events page). 0 when no snapshot up to that day has them.
 *
 * @param {Record<number|string, number>} cumulative pasted day → points
 * @param {number} day
 */
export function scoreAfterDay(cumulative, day) {
  let best = -1;
  let score = 0;
  for (const [k, v] of Object.entries(cumulative || {})) {
    const d = Number(k);
    if (d <= day && d > best) {
      best = d;
      score = Number(v) || 0;
    }
  }
  return score;
}

/**
 * Share both pots over the players. Excluded players weigh nothing, so what
 * would have been theirs is spread over everyone else by score.
 *
 * @template {{ score: number, included: boolean }} P
 * @param {P[]} players
 * @param {{ coins: number, fragments: number }} pots
 * @returns {{ rows: Array<P & { share: number, coins: number, fragments: number }>, scoreTotal: number, recipients: number }}
 */
export function distributeRewards(players, pots) {
  const weights = players.map((p) => (p.included ? Math.max(0, Number(p.score) || 0) : 0));
  const scoreTotal = weights.reduce((a, b) => a + b, 0);
  const coins = splitPot(weights, pots.coins);
  const fragments = splitPot(weights, pots.fragments);
  const rows = players.map((p, i) => ({
    ...p,
    share: scoreTotal > 0 ? weights[i] / scoreTotal : 0,
    coins: coins[i],
    fragments: fragments[i],
  }));
  return { rows, scoreTotal, recipients: weights.filter((w) => w > 0).length };
}

/**
 * Share both pots over the players by several rankings at once — Dark Omens'
 * members ranking (Essence) and damage, at a share of the pot each (the
 * clan's choice, Dec 2026). Each pot is first cut into parts by the percents
 * (largest remainder, so the parts add up to the pot), then each part is shared
 * by its own ranking exactly as distributeRewards does, and a player's amounts
 * are the sum. Scores in different units never meet: a part only compares
 * players within its own ranking.
 *
 * A ranking nobody included scored in hands its part to the others, which
 * would otherwise go to no one (no damage yet early in a run). Excluded players
 * weigh nothing in every part.
 *
 * @template {{ scores: Record<string, number>, included: boolean }} P
 * @param {P[]} players
 * @param {{ coins: number, fragments: number }} pots
 * @param {Array<{ key: string, percent: number }>} parts whole percents
 * @returns {{
 *   rows: Array<P & { share: number, coins: number, fragments: number }>,
 *   scoreTotals: Record<string, number>,
 *   parts: Array<{ key: string, percent: number }>,
 *   recipients: number,
 * }}
 */
export function distributeMixedRewards(players, pots, parts) {
  const weightsOf = (key) => players.map((p) => (p.included ? Math.max(0, Number(p.scores?.[key]) || 0) : 0));
  const all = parts.map((part) => {
    const weights = weightsOf(part.key);
    return { key: part.key, percent: Math.max(0, Math.round(Number(part.percent) || 0)), weights, total: weights.reduce((a, b) => a + b, 0) };
  });
  const live = all.filter((part) => part.percent > 0 && part.total > 0);
  const percentSum = live.reduce((a, part) => a + part.percent, 0);
  const coinParts = splitPot(live.map((part) => part.percent), pots.coins);
  const fragmentParts = splitPot(live.map((part) => part.percent), pots.fragments);
  const coins = players.map(() => 0);
  const fragments = players.map(() => 0);
  const share = players.map(() => 0);
  live.forEach((part, k) => {
    splitPot(part.weights, coinParts[k]).forEach((v, i) => { coins[i] += v; });
    splitPot(part.weights, fragmentParts[k]).forEach((v, i) => { fragments[i] += v; });
    part.weights.forEach((w, i) => { share[i] += (part.percent / percentSum) * (w / part.total); });
  });
  return {
    rows: players.map((p, i) => ({ ...p, share: share[i], coins: coins[i], fragments: fragments[i] })),
    scoreTotals: Object.fromEntries(all.map((part) => [part.key, part.total])),
    // The parts that actually shared the pots, as percents of it.
    parts: live.map((part) => ({ key: part.key, percent: Math.round((part.percent / percentSum) * 100) })),
    recipients: share.filter((s) => s > 0).length,
  };
}

/**
 * Read a pot typed by hand: "7000000", "7,000,000", "7 000 000", or with a
 * k / m / b suffix ("7.5m", "7,5m"). Anything unreadable is 0.
 */
export function parsePot(raw) {
  const s = String(raw ?? '').trim().toLowerCase().replace(/\s+/g, '');
  if (!s) return 0;
  const suffix = s.match(/^(\d+(?:[.,]\d+)?)([kmb])$/);
  if (suffix) {
    const scale = { k: 1e3, m: 1e6, b: 1e9 }[suffix[2]];
    return Math.round(Number(suffix[1].replace(',', '.')) * scale);
  }
  const digits = s.replace(/[^\d]/g, '');
  return digits ? Number(digits) : 0;
}

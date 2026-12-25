// How much Tar a full Crypt exploration costs, and how far the next step down is.
//
// Pure and import-free (Tools → Crypts and its tests). Checked on real
// explorations — the account's own (Dec 3 2026) and every Crypt report shared
// in chat (docs/crypts.md):
//   - a strike of `tarPerStrike` Tar explores `strike × 1.1 × (1 + efficiency)`
//     of the Crypt's health (the 1.1 is the explore window's "Bonus +10%"
//     button); the Crypt takes whole strikes — Epic ones too, though their
//     window's step is two strikes (odd strike counts in shared reports);
//   - the Tar is the strikes × tarPerStrike × (1 + cost), rounded DOWN
//     (30,541 for 30,541.5);
//   - the Bonus button sends the Crypt's maximum itself, and a march explores
//     whole strikes only, so one march takes at most ⌊maximum ÷ tarPerStrike⌋
//     strikes (Rare 30: 80,000 → 13, not 13⅓) — Dec 25 2026, a Rare 30 at
//     885 % needed 14: 13 in the first march (99 %), 1 in a second. One that
//     can't finish the Crypt spends all its whole strikes; the one that
//     finishes stops at the strike that does. Splitting never changes the
//     total: the strikes are whole either way.
// Every efficiency line that reaches the Crypt ADDS: general + Common / Rare /
// Epic + the exploring captain's own.

/** The explore window's "Bonus +10%" for sending the Crypt's maximum Tar at once. */
export const EXPLORE_BONUS = 1.1;

const EPS = 1e-9;

/**
 * One Crypt's numbers from names.json `crypts.families.<family>.levels[level]`:
 * [health, strike, step, tarPerStrike, maxTar] (step: the window's slider unit
 * and the reward unit; maxTar: what the Bonus button sends, before the cost
 * reduction). `load`: the whole strikes one Bonus march can explore.
 */
function parts(spec) {
  const [hp, strike, , perStrike, max] = spec;
  return { hp, strike, perStrike, load: max > 0 ? Math.max(1, Math.floor(max / perStrike + EPS)) : Infinity };
}

/**
 * Tar for a full exploration of one Crypt at `effPct` total efficiency and
 * `costPct` total cost change (negative: −44 for −24 % and −20 %), always
 * using the Bonus button. → { tar, steps (strikes, all marches), marches }.
 */
export function cryptTar(spec, effPct, costPct) {
  const { hp, strike, perStrike, load } = parts(spec);
  const perStrikeDone = strike * EXPLORE_BONUS * (1 + Math.max(effPct, -99) / 100);
  let left = hp;
  let strikes = 0;
  let marches = 1;
  // Whole marches first, when one load can't finish it.
  while (left > load * perStrikeDone + EPS) {
    left -= load * perStrikeDone;
    strikes += load;
    marches += 1;
  }
  strikes += Math.max(1, Math.ceil(left / perStrikeDone - EPS));
  const price = Math.max(0, 1 + costPct / 100);
  return { tar: Math.floor(strikes * perStrike * price + 1e-6), steps: strikes, marches };
}

/**
 * The next whole-percent efficiency that makes the same Crypt cheaper, and
 * what it costs then; null when no efficiency below `limit` does (one strike
 * already). Whole percent: the game shows efficiency rounded.
 */
export function nextCryptStep(spec, effPct, costPct, limit = 100000) {
  const now = cryptTar(spec, effPct, costPct);
  if (now.steps <= 1 && now.marches === 1) return null;
  const { hp, strike } = parts(spec);
  // Single march: solve for the threshold directly (fast and exact).
  if (now.marches === 1) {
    const target = now.steps - 1;
    const need = (hp / (target * strike * EXPLORE_BONUS) - 1) * 100;
    const eff = Math.max(Math.floor(effPct) + 1, Math.ceil(need - EPS));
    if (eff > limit) return null;
    return { eff, ...cryptTar(spec, eff, costPct) };
  }
  // Several marches: walk up a percent at a time.
  for (let eff = Math.floor(effPct) + 1; eff <= limit; eff++) {
    const t = cryptTar(spec, eff, costPct);
    if (t.tar < now.tar) return { eff, ...t };
    if (eff - effPct > 20000) break;
  }
  return null;
}

/**
 * Olympian Sigils for a full Tartaros exploration: `perStep` (T22
 * rewardStep) for every step of the Crypt's health, the last part-step
 * counted whole — Tartaros 30 pays 57 × 102 = 5,814, Tartaros 25 40 × 76 =
 * 3,040 (shared reports). They go by the health explored, so a full Crypt pays
 * the same whatever the Lava Oil; the efficiency only changes the Oil.
 */
export function cryptSigils(spec, perStep) {
  const [hp, , step] = spec;
  return Math.ceil(hp / step - EPS) * perStep;
}

/**
 * The cheapest set of whole Crypts that pays at least `need` Sigils.
 * `options` are [{ level, sigils, oil }] (one full Crypt of each level);
 * any number of each may be taken. An exact minimum-cost cover (ties go to
 * fewer Crypts): mixing levels often beats repeating the thriftiest one,
 * e.g. 14,500 Sigils = 1 × Level 35 + 2 × Level 10 instead of 5 × Level 25.
 * A big target takes the thriftiest Crypt for its bulk first, so the search
 * stays small. → { counts: [{ level, n }] highest level first, oil, sigils,
 * crypts } or null.
 */
export function cheapestMix(options, need, limit = 200000) {
  const opts = options.filter((o) => o.sigils > 0 && o.oil > 0);
  const target = Math.ceil(Number(need) || 0);
  if (!opts.length || target <= 0) return null;
  const counts = new Map();
  let rest = target;
  let oil = 0;
  const thrifty = opts.reduce((a, o) => (o.oil / o.sigils < a.oil / a.sigils ? o : a));
  if (rest > limit) {
    const k = Math.floor((rest - limit) / thrifty.sigils);
    counts.set(thrifty.level, k);
    rest -= k * thrifty.sigils;
    oil += k * thrifty.oil;
  }
  // cost[x]: the least Oil for at least x Sigils; crypts[x]: with the fewest Crypts.
  const cost = new Float64Array(rest + 1);
  const crypts = new Int32Array(rest + 1);
  const pick = new Int16Array(rest + 1);
  for (let x = 1; x <= rest; x++) {
    let best = Infinity;
    let bestN = Infinity;
    let bestI = 0;
    for (let i = 0; i < opts.length; i++) {
      const prev = Math.max(0, x - opts[i].sigils);
      const c = cost[prev] + opts[i].oil;
      const n = crypts[prev] + 1;
      if (c < best - 1e-9 || (Math.abs(c - best) <= 1e-9 && n < bestN)) {
        best = c;
        bestN = n;
        bestI = i;
      }
    }
    cost[x] = best;
    crypts[x] = bestN;
    pick[x] = bestI;
  }
  for (let x = rest; x > 0;) {
    const o = opts[pick[x]];
    counts.set(o.level, (counts.get(o.level) ?? 0) + 1);
    x = Math.max(0, x - o.sigils);
  }
  oil += cost[rest];
  const list = [...counts].filter(([, n]) => n > 0).sort((a, b) => b[0] - a[0]).map(([level, n]) => ({ level, n }));
  const byLevel = new Map(opts.map((o) => [o.level, o]));
  return {
    counts: list,
    oil: Math.round(oil),
    sigils: list.reduce((a, c) => a + c.n * byLevel.get(c.level).sigils, 0),
    crypts: list.reduce((a, c) => a + c.n, 0),
  };
}

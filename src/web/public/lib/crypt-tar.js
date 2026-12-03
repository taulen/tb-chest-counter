// How much Tar a full Crypt exploration costs, and how far the next step down is.
//
// Pure and import-free (Tools → Crypts and its tests). The rule was checked on
// real explorations (Dec 3 2026, docs/crypts.md): a Crypt has health, a step of
// Tar explores `step × strike / tarPerStrike × 1.1 × (1 + efficiency)` of it
// (the 1.1 is the explore window's "Bonus +10%" button, which sends the
// Crypt's maximum Tar at once and gets back what it didn't use), and the Tar
// is the steps times the step's price after the exploration cost reductions.
// Every efficiency line that applies to the Crypt ADDS: general + Common /
// Rare / Epic + the exploring captain's own.

/** The explore window's "Bonus +10%" for sending the Crypt's maximum Tar at once. */
export const EXPLORE_BONUS = 1.1;

const EPS = 1e-9;

/**
 * One Crypt's numbers from names.json `crypts.families.<family>.levels[level]`:
 * [health, strike, step, tarPerStrike, maxTar] (maxTar = most one march carries,
 * before the cost reduction).
 */
function parts(spec) {
  const [hp, strike, step, perStrike, max] = spec;
  return { hp, step, max, perTar: strike / perStrike };
}

/**
 * Tar for a full exploration of one Crypt at `effPct` total efficiency and
 * `costPct` total cost change (negative: −44 for −24 % and −20 %), always
 * using the Bonus button. A march that can't finish the Crypt spends its whole
 * load; the one that finishes it stops at the step that does.
 * → { tar, steps, marches } (steps: of the finishing march's load and before).
 */
export function cryptTar(spec, effPct, costPct) {
  const { hp, step, max, perTar } = parts(spec);
  const perTarDone = perTar * EXPLORE_BONUS * (1 + Math.max(effPct, -99) / 100);
  let left = hp;
  let spent = 0;
  let marches = 1;
  // Whole marches first, when one load can't finish it.
  while (max > 0 && left > max * perTarDone + EPS) {
    left -= max * perTarDone;
    spent += max;
    marches += 1;
  }
  const lastSteps = Math.max(1, Math.ceil(left / (step * perTarDone) - EPS));
  spent += lastSteps * step;
  const price = Math.max(0, 1 + costPct / 100);
  return { tar: Math.round(spent * price), steps: Math.round(spent / step), marches };
}

/**
 * The next whole-percent efficiency that makes the same Crypt cheaper, and
 * what it costs then; null when no efficiency below `limit` does (one step
 * already). Whole percent: the game shows efficiency rounded.
 */
export function nextCryptStep(spec, effPct, costPct, limit = 100000) {
  const now = cryptTar(spec, effPct, costPct);
  if (now.steps <= 1 && now.marches === 1) return null;
  const { hp, step, max, perTar } = parts(spec);
  // Single march: solve for the threshold directly (fast and exact).
  if (now.marches === 1) {
    const target = now.steps - 1;
    const need = (hp / (target * step * perTar * EXPLORE_BONUS) - 1) * 100;
    const eff = Math.max(Math.floor(effPct) + 1, Math.ceil(need - EPS));
    if (eff > limit) return null;
    return { eff, ...cryptTar(spec, eff, costPct) };
  }
  // Several marches: walk up a percent at a time.
  for (let eff = Math.floor(effPct) + 1; eff <= limit; eff++) {
    const t = cryptTar(spec, eff, costPct);
    if (t.tar < now.tar) return { eff, ...t };
    if (max > 0 && eff - effPct > 20000) break;
  }
  return null;
}

/**
 * Olympian Sigils for a full Tartaros exploration. A Crypt's rewards come by
 * the health explored, `perStep` for each step's worth of it (T22
 * rewardStep), so a full Crypt pays the same whatever the Lava Oil — the
 * efficiency only changes the Oil. (Checked on Common Crypts' loot and
 * experience; not yet on a Tartaros exploration.)
 */
export function cryptSigils(spec, perStep) {
  const [hp, , step] = spec;
  return Math.round((hp / step) * perStep);
}

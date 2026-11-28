// What a march can hold (the user, Nov 28 2026: "the leadership of his
// highest level captain is only able to take about half of that"): Tools →
// Monsters suggested 16,000 Corax I for a Common squad that one captain leads.
//
// A march holds its leaders' Leadership, Dominance and Authority — the Hero's
// and each captain's at their level (the game's Heroes table) — raised by the
// city's bonus to each (research, VIP and the dragon: +49.5 % Leadership for
// taulen, +24.5 of it the dragon's). Every one of taulen's 21 shared battles
// fits inside that with its own march's bonus, up to 98.6 % full. The leaders
// are who the target lets lead: the Hero alone, the strongest captains, or
// both (monster-army.js targetCommand). The page lets the player type over it.
// Pure; tests/web/march-limits.test.ts.

/** The three capacities: the search's pool key, the server's field, the unit cost field in battle data. */
export const MARCH_POOLS = [
  { key: 'lead', field: 'leadership', cost: 'lead', label: 'Leadership' },
  { key: 'dom', field: 'dominance', cost: 'dom', label: 'Dominance' },
  { key: 'auth', field: 'authority', cost: 'auth', label: 'Authority' },
];

/**
 * The march's limits for a target from a player's `march` (player-economy:
 * { bonus, hero, captains strongest first }), or null when it can't be said.
 * @param {{ bonus?: Record<string, number>, hero?: { id: number, level: number, name?: string | null, leadership: number, dominance: number, authority: number } | null,
 *           captains?: Array<{ id: number, level: number, name?: string | null, leadership: number, dominance: number, authority: number }> } | null | undefined} march
 * @param {'hero'|'captains'|'both'|null} command who may lead (targetCommand)
 * @param {number} captains how many captains may join
 * @returns {{ lead: number, dom: number, auth: number, leaders: Array<{ id: number, level: number, name: string | null }> } | null}
 */
export function marchLimits(march, command, captains) {
  if (!march || !command) return null;
  const leaders = [];
  if (command === 'hero' || command === 'both') {
    if (march.hero) leaders.push(march.hero);
    else if (command === 'hero') return null;
  }
  if (command === 'captains' || command === 'both') leaders.push(...(march.captains ?? []).slice(0, Math.max(0, Math.floor(Number(captains) || 0))));
  if (!leaders.length) return null;
  const total = (field) => Math.floor(leaders.reduce((a, l) => a + (Number(l[field]) || 0), 0) * (1 + (Number(march.bonus?.[field]) || 0) / 100));
  return { lead: total('leadership'), dom: total('dominance'), auth: total('authority'), leaders: leaders.map((l) => ({ id: l.id, level: l.level, name: l.name ?? null })) };
}

/**
 * What an army takes of each capacity.
 * @param {Array<{ def: { lead?: number, dom?: number, auth?: number } | null, count: number }>} rows
 * @returns {{ lead: number, dom: number, auth: number }}
 */
export function marchUsed(rows) {
  const out = { lead: 0, dom: 0, auth: 0 };
  for (const r of rows ?? []) {
    const n = Number(r?.count) || 0;
    if (!(n > 0) || !r.def) continue;
    for (const p of MARCH_POOLS) out[p.key] += n * (Number(r.def[p.cost]) || 0);
  }
  return out;
}

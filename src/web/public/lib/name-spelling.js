// How the game spells a player's name for the one reading it — the browser's
// copy of src/game-protocol/name-spelling.ts (read that for the evidence).
// Pure, no imports: lib/i18n.js loads the game's table and calls these;
// tests/config/name-spelling-parity.test.ts holds the two copies together.
//
// The game sends one name per player; its client shows a viewer outside the
// table's locales (ru_RU) an all-Cyrillic name in Latin, letter by letter —
// "Фолладор" → "Follador", "ШЕРХАН" → "ShERKhAN" — and every other name
// (mixed "Микам from Chaos", Arabic, Chinese, Korean, Japanese) as typed.

/** The client's CheckCyrillicRegexp, verbatim; .NET's `\s` spelled out. */
export const GAME_SPELLED_NAME = /^[а-яА-ЯёЁ0-9\f\n\r\t\v\u0085\p{Z}]+$/u;

/** Does a viewer in site language `lang` read names as typed? The game compares whole locales ("ru_RU"). */
export function readsNamesAsTyped(spelling, lang) {
  const want = String(lang || '').toLowerCase();
  return Array.isArray(spelling?.locales)
    && spelling.locales.some((l) => typeof l === 'string' && l.split(/[_-]/)[0].toLowerCase() === want);
}

/** `name` as the game shows it outside the spelling's locales: the table's Latin for an all-Cyrillic name, else the name. */
export function gameSpelling(name, spelling) {
  if (!spelling || !spelling.table || typeof name !== 'string' || !name || !GAME_SPELLED_NAME.test(name)) return name;
  let out = '';
  for (const ch of name) {
    const lower = ch.toLowerCase();
    const spelled = Object.prototype.hasOwnProperty.call(spelling.table, lower) ? spelling.table[lower] : undefined;
    if (typeof spelled !== 'string') out += ch;
    else if (lower === ch) out += spelled;
    else out += spelled.charAt(0).toUpperCase() + spelled.slice(1);
  }
  return out;
}

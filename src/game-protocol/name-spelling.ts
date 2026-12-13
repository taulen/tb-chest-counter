/**
 * How the game spells a player's name for the one reading it (Dec 13 2026).
 *
 * The game sends ONE name per player — 402 `UserShortInfo` f2 `Name` (f3 is
 * `CountryCode`, not a second spelling; field names from the client's
 * global-metadata.dat) — and chat sends the same one. The Latin spelling an
 * English player sees for "Фолладор" ("Follador") is made in the viewer's
 * client: `Rk.Rubens.TransliterationExtention`, driven by the static client
 * config T1 `transliteration`:
 *
 *   {"cyrillic_locales": ["ru_RU"], "table": {"а": "a", …, "х": "kh", "щ": "sch", "ъ": "", "ё": "yo"}}
 *
 *   - a viewer whose locale is in `cyrillic_locales` sees every name as typed;
 *   - for anyone else, a name made only of Cyrillic letters, digits and
 *     whitespace — the client's `CheckCyrillicRegexp`, `^[а-яА-ЯёЁ0-9\s]+$` —
 *     goes letter by letter through the table; an upper-case letter gives its
 *     mapping with the first letter capitalised (`CreateUpperCaseTable` /
 *     `GetUpperLetter`): "ШЕРХАН" → "ShERKhAN", exactly what the OCR read off
 *     an English client in 2026;
 *   - any other name shows as typed: a mixed one ("Микам from Chaos" — the OCR
 *     read its Cyrillic as "Ma from Chaos" for weeks), Arabic (the client only
 *     fixes its right-to-left display, `TextExtension.FixRtl`), Chinese,
 *     Korean, Japanese (nothing at all).
 *
 * The table comes from the game's files with every patch (names.json
 * `nameSpelling`); the rule's shape is pinned here, and a config the rule
 * doesn't know — another script's table or locales — alerts on System
 * (`nameSpellingProblems`), since the client would then be spelling more
 * names than this mirrors. The browser's copy is lib/i18n.js `playerName`
 * (tests/config/name-spelling-parity.test.ts keeps the two together).
 */
import type { Wire } from './codec.js';
import { clientConfig } from './client-config.js';

/** The client's CheckCyrillicRegexp, verbatim; .NET's `\s` spelled out (JS `\s` differs at U+0085 and U+FEFF). */
export const GAME_SPELLED_NAME = /^[а-яА-ЯёЁ0-9\f\n\r\t\v\u0085\p{Z}]+$/u;

/** The client config key the rule reads. */
export const NAME_SPELLING_CONFIG_KEY = 'transliteration';

export interface NameSpelling {
  /** Viewer locales that see names as typed (the game's `ru_RU` form). */
  locales: string[];
  /** One lower-case letter → its spelling; upper case is derived. */
  table: Record<string, string>;
}

/** The config keys the client's TransliterationClientConfig has (Table, Cyrillic_locales). */
const KNOWN_KEYS = new Set(['table', 'cyrillic_locales']);

/**
 * The game's rule from the client config T1, and anything in it this mirror
 * doesn't cover (a key the client type doesn't have, a table entry outside the
 * Cyrillic the regex lets through). Null spelling when the key is missing or
 * unreadable. Pure.
 */
export function readNameSpelling(
  t1: unknown,
  str: (ref: Wire | undefined) => string | undefined,
): { spelling: NameSpelling | null; problems: string[] } {
  const cfg = clientConfig(t1, str, NAME_SPELLING_CONFIG_KEY);
  if (!cfg) return { spelling: null, problems: [`the client config has no readable "${NAME_SPELLING_CONFIG_KEY}"`] };
  const problems: string[] = [];
  for (const k of Object.keys(cfg)) if (!KNOWN_KEYS.has(k)) problems.push(`new key "${k}"`);
  const locales = Array.isArray(cfg.cyrillic_locales) ? cfg.cyrillic_locales.filter((l): l is string => typeof l === 'string') : [];
  if (!locales.length) problems.push('no cyrillic_locales');
  const table: Record<string, string> = {};
  const rawTable = cfg.table && typeof cfg.table === 'object' && !Array.isArray(cfg.table) ? (cfg.table as Record<string, unknown>) : null;
  if (!rawTable) problems.push('no table');
  for (const [letter, spelled] of Object.entries(rawTable ?? {})) {
    if (typeof spelled !== 'string' || [...letter].length !== 1) {
      problems.push(`unreadable entry ${JSON.stringify(letter)}`);
      continue;
    }
    // A letter the regex never lets through would mean the client spells more than "all Cyrillic" names.
    if (!/^[а-яё]$/.test(letter)) problems.push(`letter ${JSON.stringify(letter)} is outside the Cyrillic the client checks for`);
    table[letter] = spelled;
  }
  return { spelling: rawTable ? { locales, table } : null, problems };
}

/** Does a viewer in site language `lang` ("en", "ru") read names as typed? The game compares whole locales ("ru_RU"). */
export function readsNamesAsTyped(spelling: NameSpelling, lang: string): boolean {
  const want = lang.toLowerCase();
  return spelling.locales.some((l) => l.split(/[_-]/)[0].toLowerCase() === want);
}

/**
 * `name` as the game shows it to a viewer outside the spelling's locales: the
 * table's Latin for an all-Cyrillic name, else the name itself. Pure.
 */
export function gameSpelling(name: string, spelling: NameSpelling | null | undefined): string {
  if (!spelling || !name || !GAME_SPELLED_NAME.test(name)) return name;
  let out = '';
  for (const ch of name) {
    const lower = ch.toLowerCase();
    const spelled = spelling.table[lower];
    if (spelled === undefined) out += ch;
    else if (lower === ch) out += spelled;
    else out += spelled.charAt(0).toUpperCase() + spelled.slice(1);
  }
  return out;
}

/** `name` as a viewer reading site language `lang` sees it in the game. */
export function playerNameFor(name: string, spelling: NameSpelling | null | undefined, lang: string): string {
  if (!spelling || readsNamesAsTyped(spelling, lang)) return name;
  return gameSpelling(name, spelling);
}

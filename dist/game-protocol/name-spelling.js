"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.NAME_SPELLING_CONFIG_KEY = exports.GAME_SPELLED_NAME = void 0;
exports.readNameSpelling = readNameSpelling;
exports.readsNamesAsTyped = readsNamesAsTyped;
exports.gameSpelling = gameSpelling;
exports.playerNameFor = playerNameFor;
const client_config_js_1 = require("./client-config.js");
/** The client's CheckCyrillicRegexp, verbatim; .NET's `\s` spelled out (JS `\s` differs at U+0085 and U+FEFF). */
exports.GAME_SPELLED_NAME = /^[а-яА-ЯёЁ0-9\f\n\r\t\v\u0085\p{Z}]+$/u;
/** The client config key the rule reads. */
exports.NAME_SPELLING_CONFIG_KEY = 'transliteration';
/** The config keys the client's TransliterationClientConfig has (Table, Cyrillic_locales). */
const KNOWN_KEYS = new Set(['table', 'cyrillic_locales']);
/**
 * The game's rule from the client config T1, and anything in it this mirror
 * doesn't cover (a key the client type doesn't have, a table entry outside the
 * Cyrillic the regex lets through). Null spelling when the key is missing or
 * unreadable. Pure.
 */
function readNameSpelling(t1, str) {
    const cfg = (0, client_config_js_1.clientConfig)(t1, str, exports.NAME_SPELLING_CONFIG_KEY);
    if (!cfg)
        return { spelling: null, problems: [`the client config has no readable "${exports.NAME_SPELLING_CONFIG_KEY}"`] };
    const problems = [];
    for (const k of Object.keys(cfg))
        if (!KNOWN_KEYS.has(k))
            problems.push(`new key "${k}"`);
    const locales = Array.isArray(cfg.cyrillic_locales) ? cfg.cyrillic_locales.filter((l) => typeof l === 'string') : [];
    if (!locales.length)
        problems.push('no cyrillic_locales');
    const table = {};
    const rawTable = cfg.table && typeof cfg.table === 'object' && !Array.isArray(cfg.table) ? cfg.table : null;
    if (!rawTable)
        problems.push('no table');
    for (const [letter, spelled] of Object.entries(rawTable ?? {})) {
        if (typeof spelled !== 'string' || [...letter].length !== 1) {
            problems.push(`unreadable entry ${JSON.stringify(letter)}`);
            continue;
        }
        // A letter the regex never lets through would mean the client spells more than "all Cyrillic" names.
        if (!/^[а-яё]$/.test(letter))
            problems.push(`letter ${JSON.stringify(letter)} is outside the Cyrillic the client checks for`);
        table[letter] = spelled;
    }
    return { spelling: rawTable ? { locales, table } : null, problems };
}
/** Does a viewer in site language `lang` ("en", "ru") read names as typed? The game compares whole locales ("ru_RU"). */
function readsNamesAsTyped(spelling, lang) {
    const want = lang.toLowerCase();
    return spelling.locales.some((l) => l.split(/[_-]/)[0].toLowerCase() === want);
}
/**
 * `name` as the game shows it to a viewer outside the spelling's locales: the
 * table's Latin for an all-Cyrillic name, else the name itself. Pure.
 */
function gameSpelling(name, spelling) {
    if (!spelling || !name || !exports.GAME_SPELLED_NAME.test(name))
        return name;
    let out = '';
    for (const ch of name) {
        const lower = ch.toLowerCase();
        const spelled = spelling.table[lower];
        if (spelled === undefined)
            out += ch;
        else if (lower === ch)
            out += spelled;
        else
            out += spelled.charAt(0).toUpperCase() + spelled.slice(1);
    }
    return out;
}
/** `name` as a viewer reading site language `lang` sees it in the game. */
function playerNameFor(name, spelling, lang) {
    if (!spelling || readsNamesAsTyped(spelling, lang))
        return name;
    return gameSpelling(name, spelling);
}
//# sourceMappingURL=name-spelling.js.map
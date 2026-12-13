// How the game spells a player's name for the viewer (src/game-protocol/name-spelling.ts).
// The fixture is the game's own T1 "transliteration" config as read on Dec 13 2026.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, expect, it } from 'vitest';
import type { Wire } from '../../src/game-protocol/codec.js';
import {
  GAME_SPELLED_NAME,
  gameSpelling,
  playerNameFor,
  readNameSpelling,
  readsNamesAsTyped,
  type NameSpelling,
} from '../../src/game-protocol/name-spelling.js';

const CONFIG_JSON = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'game-name-spelling.json'),
  'utf8',
).trim();

/** A T1 with the given config rows ([key, json] → [keyRef, jsonRef] into a string pool). */
function t1Of(rows: Array<[string, string]>): { t1: Wire; str: (ref: Wire | undefined) => string | undefined } {
  const strings: string[] = [];
  const ref = (s: string): number => strings.push(s) - 1;
  const t1: Wire = rows.map(([k, v]) => [ref(k), ref(v)]);
  return { t1, str: (r) => (typeof r === 'number' ? strings[r] : undefined) };
}

const { t1, str } = t1Of([['clan', '{}'], ['transliteration', CONFIG_JSON]]);
const spelling = readNameSpelling(t1, str).spelling as NameSpelling;

describe('the game\'s name-spelling config', () => {
  it('reads the client config as the game ships it, with nothing it does not cover', () => {
    const read = readNameSpelling(t1, str);
    expect(read.problems).toEqual([]);
    expect(read.spelling?.locales).toEqual(['ru_RU']);
    expect(Object.keys(read.spelling?.table ?? {})).toHaveLength(33);
  });

  it('reports a config this mirror does not cover: another script, a new key, none at all', () => {
    const cfg = JSON.parse(CONFIG_JSON) as { table: Record<string, string> };
    const arabic = t1Of([['transliteration', JSON.stringify({ ...cfg, arabic_locales: ['ar_AE'], table: { ...cfg.table, 'ب': 'b' } })]]);
    const problems = readNameSpelling(arabic.t1, arabic.str).problems;
    expect(problems).toContain('new key "arabic_locales"');
    expect(problems.some((p) => p.includes('"ب"'))).toBe(true);
    const none = t1Of([['clan', '{}']]);
    expect(readNameSpelling(none.t1, none.str)).toEqual({ spelling: null, problems: ['the client config has no readable "transliteration"'] });
  });
});

describe('a player\'s name as the game shows it outside Russian', () => {
  it('spells an all-Cyrillic name letter by letter — what the OCR read off an English client', () => {
    // Each pair: the game's name and the spelling the 2026 screenshot reader
    // stored as an alias (prod members.aliases), i.e. what the screen showed.
    expect(gameSpelling('Фолладор', spelling)).toBe('Follador');
    expect(gameSpelling('Нимдуен', spelling)).toBe('Nimduen');
    expect(gameSpelling('Даигор', spelling)).toBe('Daigor');
    expect(gameSpelling('Кадал', spelling)).toBe('Kadal');
    expect(gameSpelling('Рили', spelling)).toBe('Rili');
    // An upper-case letter: its spelling with the first letter capitalised.
    expect(gameSpelling('ШЕРХАН', spelling)).toBe('ShERKhAN');
  });

  it('keeps digits and spaces, drops ъ/ь, and spells ё and й', () => {
    expect(gameSpelling('Саша Белый 2', spelling)).toBe('Sasha Belyj 2');
    expect(gameSpelling('ЗлойОтец', spelling)).toBe('ZlojOtets');
    expect(gameSpelling('Ёжик', spelling)).toBe('Yozhik');
    expect(gameSpelling('Объезд', spelling)).toBe('Obezd');
  });

  it('shows every other name as typed: mixed scripts, Arabic, CJK, Latin', () => {
    // The OCR read "Микам from Chaos" as "Ma from Chaos" for weeks: its Cyrillic was on screen.
    for (const name of ['Микам from Chaos', 'Арвинг SK', 'Саша Белый SK4', 'أوزيريس', 'ＣＲＹＳＴＡＬ 亗', '웃 T3li', 'Endless Sky SS ツ', 'Störtebeker', 'FENRØTH Øf CHAØS', '']) {
      expect(gameSpelling(name, spelling)).toBe(name);
    }
  });

  it('follows the client\'s regex exactly, .NET whitespace included', () => {
    expect(GAME_SPELLED_NAME.test('Рили Два')).toBe(true); // NBSP is \p{Z}
    expect(GAME_SPELLED_NAME.test('Рили\u0085')).toBe(true); // .NET \s has U+0085, JS \s does not
    expect(GAME_SPELLED_NAME.test('Рили﻿')).toBe(false); // JS \s has U+FEFF, .NET \s does not
    expect(GAME_SPELLED_NAME.test('Рилиї')).toBe(false); // Ukrainian ї is outside а-я
  });

  it('leaves names as typed for a viewer in the table\'s locales, and with no table', () => {
    expect(readsNamesAsTyped(spelling, 'ru')).toBe(true);
    expect(readsNamesAsTyped(spelling, 'en')).toBe(false);
    expect(playerNameFor('Фолладор', spelling, 'ru')).toBe('Фолладор');
    expect(playerNameFor('Фолладор', spelling, 'de')).toBe('Follador');
    expect(playerNameFor('Фолладор', null, 'en')).toBe('Фолладор');
  });
});

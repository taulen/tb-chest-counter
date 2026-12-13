/**
 * The browser's copy of the game's name spelling (web/public/lib/name-spelling.js,
 * behind playerName() in lib/i18n.js) must spell every name exactly as the
 * server's (src/game-protocol/name-spelling.ts, behind Discord and URL lookups):
 * a name the site shows as "Follador" has to be the name a lookup finds.
 *
 * A pure test — no DB, no server — so it runs as part of `npm run build`.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, expect, it } from 'vitest';
import * as server from '../../src/game-protocol/name-spelling.js';
// The frontend module is plain ESM with no imports and no DOM access.
import * as browser from '../../src/web/public/lib/name-spelling.js';

const cfg = JSON.parse(fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'game-name-spelling.json'),
  'utf8',
)) as { cyrillic_locales: string[]; table: Record<string, string> };
const spelling = { locales: cfg.cyrillic_locales, table: cfg.table };

const NAMES = [
  'Фолладор', 'ШЕРХАН', 'Нимдуен', 'Саша Белый 2', 'ЗлойОтец', 'Ёжик', 'Объезд', 'ТАНК', 'Странник',
  'Микам from Chaos', 'Арвинг SK', 'أوزيريس', 'ＣＲＹＳＴＡＬ 亗', '웃 T3li', 'Störtebeker', '123', ' ',
  'Рили Два', 'Рили\u0085', 'Рили﻿', 'Рилиї', 'Щука\tЩ', '',
];

describe('name spelling: browser and server agree', () => {
  it('use the same regex', () => {
    expect(browser.GAME_SPELLED_NAME.source).toBe(server.GAME_SPELLED_NAME.source);
    expect(browser.GAME_SPELLED_NAME.flags).toBe(server.GAME_SPELLED_NAME.flags);
  });

  it('spell every name the same', () => {
    for (const name of NAMES) expect([name, browser.gameSpelling(name, spelling)]).toEqual([name, server.gameSpelling(name, spelling)]);
  });

  it('agree on who reads names as typed', () => {
    for (const lang of ['en', 'es', 'fr', 'ru', 'de']) {
      expect([lang, browser.readsNamesAsTyped(spelling, lang)]).toEqual([lang, server.readsNamesAsTyped(spelling, lang)]);
    }
  });
});

/**
 * The level plate a hero's or captain's level is drawn on: the page's picker
 * (lib/game-art.js levelPlate) over the steps the server's ladder serves
 * (unit-frames.ts LEVEL_PLATES). Until Dec 24 2026 every hero got the green
 * plate and every captain the silver one, whatever the level — a level 255 hero
 * showed green, where the game shows gold (201–300).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { levelPlateArt } from '../../src/game-art/unit-frames.js';

type Plate = { url: string; w: number; h: number } | null;
let levelPlate: (level: unknown) => Plate;
let levelPlateStyle: (plate: Plate) => string;

const BASE = '/game-art/v/';
// Shield 5 (blue) not extracted: its levels get the plain plate, never a neighbour's colour.
const plates = levelPlateArt((n) => n !== 'icons_tir_shield_5');

beforeAll(async () => {
  const names = plates.flatMap((p) => (p.image ? [p.image] : []));
  vi.stubGlobal('fetch', async () => ({
    ok: true,
    json: async () => ({ version: 'v', base: BASE, names, categories: {}, mappings: { levelPlates: plates } }),
  }));
  const mod = await import('../../src/web/public/lib/game-art.js');
  await mod.loadGameArt();
  levelPlate = mod.levelPlate as typeof levelPlate;
  levelPlateStyle = mod.levelPlateStyle as typeof levelPlateStyle;
});

afterAll(() => vi.unstubAllGlobals());

const sprite = (level: unknown): string | null => levelPlate(level)?.url.slice(BASE.length, -'.png'.length) ?? null;

describe('level plate', () => {
  it('steps its colour every 100 levels', () => {
    expect(sprite(1)).toBe('icons_tir_shield_1'); // bronze
    expect(sprite(100)).toBe('icons_tir_shield_1');
    expect(sprite(101)).toBe('icons_tir_shield_2'); // silver
    expect(sprite(200)).toBe('icons_tir_shield_2');
    expect(sprite(201)).toBe('icons_tir_shield_3'); // gold
    expect(sprite(255)).toBe('icons_tir_shield_3');
    expect(sprite(300)).toBe('icons_tir_shield_3');
    expect(sprite(301)).toBe('icons_tir_shield_4'); // green
    expect(sprite(400)).toBe('icons_tir_shield_4');
    expect(sprite(501)).toBe('icons_tir_shield_6'); // violet
    expect(sprite(999)).toBe('icons_tir_shield_6');
  });

  it('gives no plate for a step whose sprite is missing, or for no level', () => {
    expect(levelPlate(401)).toBeNull();
    expect(levelPlate(445)).toBeNull();
    expect(levelPlate(0)).toBeNull();
    expect(levelPlate(null)).toBeNull();
    expect(levelPlate('x')).toBeNull();
  });

  it("carries the sprite's own size: shields 4–6 are wider", () => {
    expect(levelPlate(255)).toMatchObject({ w: 29, h: 35 });
    expect(levelPlate(383)).toMatchObject({ w: 35, h: 36 });
    expect(levelPlateStyle(levelPlate(383))).toBe(' style="--pw:35;--ph:36"');
    expect(levelPlateStyle(null)).toBe('');
  });
});

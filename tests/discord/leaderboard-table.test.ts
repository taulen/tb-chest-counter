/**
 * The Discord leaderboard table (scan report, /leaderboard, daily and weekly
 * digests) pads player names by monospace cells, not by string length. The
 * daily digest of 2026-12-11 had "ＣＲＹＳＴＡＬ 亗" (fullwidth letters + a CJK
 * character, two cells each) push its Points and Chests 7 columns right of
 * every other row.
 */
import { describe, expect, it } from 'vitest';
import { displayWidth, formatLeaderboardMessage } from '../../src/discord/embeds.js';
import type { LeaderboardEntry } from '../../src/models/types.js';

function entry(rank: number, memberName: string, totalPoints: number, totalChests: number): LeaderboardEntry {
  return { rank, memberId: rank, memberName, totalPoints, totalChests } as LeaderboardEntry;
}

function tableLines(message: string): string[] {
  const fenced = message.split('```')[1];
  return fenced.split('\n').filter((l) => l.length > 0);
}

describe('Discord leaderboard table widths', () => {
  it('counts cells: wide and fullwidth = 2, emoji = 2, combining accents = 0', () => {
    expect(displayWidth('Mr Mathman')).toBe(10);
    expect(displayWidth('ＣＲＹＳＴＡＬ 亗')).toBe(17);
    expect(displayWidth('ＣＲＹＳＴＡＬ')).toBe(14);
    expect(displayWidth('Endless Sky SS ツ')).toBe(17);
    expect(displayWidth('Фолладор')).toBe(8);
    expect(displayWidth('Nurgûl')).toBe(6);
    expect(displayWidth('🥇')).toBe(2);
    expect(displayWidth('한국')).toBe(4);
  });

  it('lines every row up with the header, whatever the name is written in', () => {
    const message = formatLeaderboardMessage([
      entry(1, 'Endless Sky SS ツ', 28140, 86),
      entry(2, 'taulen', 7658, 29),
      entry(3, 'Grinchy Princess', 7100, 15),
      entry(4, 'Mr Mathman', 6650, 17),
      entry(5, 'ＣＲＹＳＴＡＬ 亗', 3840, 33),
      entry(6, 'Фолладор', 835, 4),
      entry(7, 'Nurgûl', 753, 8),
      entry(8, 'FENRØTH Øf CHAØS', 511, 5),
      entry(9, 'King of the Valley Forge', 275, 3),
      entry(10, '한국어 플레이어 이름이 길다', 100, 1),
    ], 'daily');

    const [header, separator, ...rows] = tableLines(message);
    expect(separator).toMatch(/^-+$/);
    expect(rows).toHaveLength(10);
    for (const row of rows) {
      expect(displayWidth(row), row).toBe(displayWidth(header));
    }
  });

  it('keeps a name that fits whole, and cuts one too wide on a cell boundary', () => {
    const rows = tableLines(formatLeaderboardMessage([
      entry(1, 'a', 3, 1), entry(2, 'b', 2, 1), entry(3, 'c', 1, 1),
      entry(4, 'ＣＲＹＳＴＡＬ', 3840, 33),
      entry(5, 'Endless Sky SS ツ', 2814, 8),
      entry(6, 'ab한국어플레이어이름', 100, 1),
      entry(7, 'ＣＲＹＳＴＡＬ 亗', 50, 1),
    ], 'daily')).slice(2);

    expect(rows[3]).toContain('ＣＲＹＳＴＡＬ  ');
    expect(rows[3]).not.toContain('…');
    expect(rows[6]).toContain('ＣＲＹＳＴＡＬ… ');
    expect(rows[4]).toContain('Endless Sky SS… ');
    expect(rows[4]).not.toContain('ツ');
    // 15 cells before the ellipsis would split the last 어 — it stops at 14
    // and pads the spare cell instead.
    expect(rows[5]).toContain('ab한국어플레이…  ');
  });
});

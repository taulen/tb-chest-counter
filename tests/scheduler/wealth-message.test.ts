/**
 * `wealth` (chat command) and the Wealth page's Copy box: one plain-text
 * message from the clan's wealth view — where it stands, the chests' pace
 * against what climbing away takes, and the gap in chests, points and one
 * source alone. Clan 2's figures of Dec 30 2026.
 */
import { describe, expect, it } from 'vitest';
import { wealthChatText, wealthMessage } from '../../src/scheduler/chat-commands.js';
import { COMMAND_TEXTS } from '../../src/scheduler/chat-command-texts.js';
import type { ClanWealthView } from '../../src/data/clan-wealth-view.js';
import type { WealthGauge } from '../../src/game-protocol/clan-wealth.js';

const gauge: WealthGauge = {
  wealth: 299_926_337, readAt: '2026-12-30T21:13:25.543Z', level: 3, decayPerHour: 200_000,
  milestone: 3e8, next: 3e9, needPerDay: 48e6, gainPerDay: 11_300_000, netPerDay: -125_000, days: 7,
  state: 'held', daysTo: null, gapPerDay: 36_700_000, members: 91, chestsPerDay: 476,
  perChestFound: 24_400, extraChestsPerDay: 1506,
  points: { perDay: 53_253, neededPerDay: 226_699, perMemberWeek: 4096, neededPerMemberWeek: 17_438, weeklyGoal: 12_000 },
  kinds: [],
};
const source = (s: string, value: number, extraPerDay: number) => ({ source: s, topChest: 'Orc Chest', topChestIcon: null, topChestQuality: 0, value, count: 100, kinds: 1, measuredKinds: 1, share: 0.2, extraPerDay });
const view = (g: WealthGauge | null): ClanWealthView => ({
  levels: [], rewardChests: [], gauge: g, days: 7, measuredShare: 0.44, history: [],
  sources: [source('Level 25 Crypt', 428, 942.3), source('Level 20 Crypt', 169, 2385), source('Level 25 epic Crypt', 897, 450), source('Level 20 epic Crypt', 598, 674)],
});

describe('wealthMessage', () => {
  it('held: where it stands, the pace, and the gap in chests, points and one kind', () => {
    expect(wealthChatText(view(gauge), 'en')).toBe([
      'Clan wealth 299.9M · ● held at 300M',
      'Chests add 11.3M a day; pushing past 300M takes 48M (24%)',
      'To push past 300M: 36.7M more a day, about 1,506 more chests a day',
      'Points needed: 17,438 per member a week (last 7 days: 4,096, weekly goal 12,000)',
      'Or one source alone, a day: +943 Level 25 Crypt · +2,385 Level 20 Crypt · +450 Level 25 epic Crypt',
    ].join('\n'));
  });

  it('climbing or sliding: the glyph and how long at this pace', () => {
    const up = wealthChatText(view({ ...gauge, wealth: 1.5e9, state: 'climbing', daysTo: 15, gainPerDay: 148e6, gapPerDay: 0 }), 'en');
    expect(up.split('\n')).toEqual([
      'Clan wealth 1.5B · ▲ climbing to 3B, about 15d away',
      'Chests add 148M a day; pushing past 300M takes 48M (308%)',
      'The chests already beat the decay above 300M ✓',
    ]);
    const down = wealthChatText(view({ ...gauge, wealth: 485e6, state: 'sliding', daysTo: 6.2 }), 'en');
    expect(down.split('\n')[0]).toBe('Clan wealth 485M · ▼ sliding back to 300M, there in about 6d 4h');
  });

  it('every language, and nothing to say before a read or a pace', () => {
    expect(wealthChatText(view(gauge), 'de').split('\n')[0]).toBe('Clan-Wohlstand 299.9M · ● hängt bei 300M fest');
    expect(wealthChatText(view(null), 'fr')).toBe(COMMAND_TEXTS.fr.wealthNotRead);
    expect(wealthChatText(view({ ...gauge, gainPerDay: null }), 'en').split('\n')[1]).toBe(COMMAND_TEXTS.en.wealthNoPace);
  });

  it('fits a small chat: the list lines go from the bottom', () => {
    const tx = COMMAND_TEXTS.en;
    const fmt = new Intl.NumberFormat(tx.locale);
    const text = wealthMessage(view(gauge), tx, (n) => fmt.format(n), 'en', (t) => t.length <= 200);
    expect(text.length).toBeLessThanOrEqual(200);
    expect(text.startsWith('Clan wealth 299.9M')).toBe(true);
  });
});

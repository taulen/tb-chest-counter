/**
 * The chat command replies' other wordings (scheduler/chat-command-variants.ts)
 * and how alike two messages read (scheduler/chat-variety.ts).
 *
 * Every wording of a line must say what its first wording says: the same
 * numbers and names passed in, the same glyph, the tracker's name and its
 * maker's on the site and help lines, no link. A wording that dropped one
 * would tell some members less, at random.
 */
import { describe, expect, it } from 'vitest';
import { COMMAND_TEXTS, type CommandTexts, type ReplyLanguage } from '../../src/scheduler/chat-command-texts.js';
import { COMMAND_TEXT_VARIANTS, commandTexts, wordingsOf, type VariedKey } from '../../src/scheduler/chat-command-variants.js';
import { TOO_ALIKE, leastAlike, likeness, textShape } from '../../src/scheduler/chat-variety.js';

const LANGS: ReplyLanguage[] = ['en', 'es', 'fr', 'ru', 'de'];

/**
 * Arguments to call each line with, and what every wording must then contain
 * besides them. Strings are given unique ("G1", "P2") so each can be found.
 */
const SAMPLES: Record<VariedKey, { args: unknown[][]; also?: string[] }> = {
  thisWeek: { args: [[3, 7]] },
  rankOf: { args: [[5, 96]] },
  today: { args: [['W1']] },
  goalReached: { args: [['G1']] },
  goalOnPace: { args: [['G1', 'P2']] },
  goalBehind: { args: [['G1', 'P2', 'R3']] },
  fromJoin: { args: [[]] },
  lastWeek: { args: [['W1']] },
  topHead: { args: [[10, 'WK']] },
  pointsChests: { args: [[]] },
  you: { args: [[]] },
  progressHead: { args: [['NAME', 4]] },
  notInClanYet: { args: [[]] },
  thisWeekSoFar: { args: [[]] },
  eventsHead: { args: [[]] },
  liveNow: { args: [['EV', 'L1'], ['EV', null]] },
  nextUp: { args: [['EV', 'U1']] },
  noEvents: { args: [[]] },
  calendarDown: { args: [[]] },
  missingHead: { args: [['WK', 4, 96]] },
  missingPace: { args: [['P2', 'G1']] },
  nobodyBehind: { args: [['WK']] },
  noGoal: { args: [[]] },
  andMore: { args: [[4]] },
  leadersOnly: { args: [['missing']] },
  notOnBoard: { args: [[]] },
  counted: { args: [['A1', 'N1'], ['A1', null]] },
  countedJustNow: { args: [['N1'], [null]] },
  scoreLive: { args: [['EV', 'A1']] },
  scoreEnded: { args: [['EV', '2026-11-14']] },
  scoreGap: { args: [['GAP', 2]] },
  scoreNone: { args: [[]] },
  noScoredEvent: { args: [[]] },
  siteIs: { args: [['cwb . fyi']], also: ['TB Chest Counter', 'taulen'] },
  siteUnknown: { args: [[]], also: ['TB Chest Counter', 'taulen'] },
  siteCode: { args: [[]], also: ['code'] },
  siteCodePrivate: { args: [[]], also: ['code'] },
  inactiveHead: { args: [[3, 4, 96]] },
  inactiveNone: { args: [[3]] },
  helpHead: { args: [[]], also: ['TB Chest Counter', 'taulen'] },
  helpCode: { args: [['cwb . fyi'], [null]], also: ['code'] },
  helpCodePrivate: { args: [['cwb . fyi'], [null]], also: ['code'] },
  helpLeaders: { args: [['missing · inactive']] },
  commandOff: { args: [['top']], also: ['help'] },
  listSep: { args: [[]] },
  topLine: { args: [[1, 'NAME', 'P1', 'C1']] },
  chatsHead: { args: [[]] },
  chatsLine: { args: [['CHAT']] },
  wealthHead: { args: [['W1']] },
  wealthHeld: { args: [['M1']] },
  wealthClimbing: { args: [['N1', 'E1'], ['N1', null]] },
  wealthSliding: { args: [['M1', 'E1'], ['M1', null]] },
  wealthPace: { args: [['G1', 'N1', 'S1', 'M1']] },
  wealthGap: { args: [['GAP', 'C1', 'M1']] },
  wealthPoints: { args: [['N1', 'NOW', 'G1', 7], ['N1', 'NOW', null, 7]] },
  wealthKinds: { args: [['LIST']] },
  wealthDone: { args: [['M1']] },
  wealthNoPace: { args: [[]] },
  wealthNotRead: { args: [[]] },
};

const say = (w: unknown, args: unknown[]): string => (typeof w === 'function' ? (w as (...a: unknown[]) => string)(...args) : String(w));
const GLYPHS = ['✓', '◐', '↓'];

describe('every wording says what the first one says', () => {
  for (const lang of LANGS) {
    it(lang, () => {
      for (const key of Object.keys(COMMAND_TEXT_VARIANTS[lang]) as VariedKey[]) {
        expect(SAMPLES[key], `no samples for ${key}`).toBeDefined();
      }
      for (const key of Object.keys(SAMPLES) as VariedKey[]) {
        const wordings = wordingsOf(lang, key);
        const { args: calls, also = [] } = SAMPLES[key];
        for (const args of calls) {
          const first = say(wordings[0], args);
          const said = wordings.map((w) => say(w, args));
          expect(new Set(said).size, `${lang} ${key}: two wordings are the same`).toBe(said.length);
          for (const text of said) {
            const what = `${lang} ${key} ${JSON.stringify(args)}: ${text}`;
            if (key !== 'listSep') expect(text.trim(), what).not.toBe('');
            for (const a of args) if (a !== null) expect(text, what).toContain(String(a));
            for (const g of GLYPHS) if (first.includes(g)) expect(text, what).toContain(g);
            for (const word of also) expect(text, what).toContain(word);
            expect(text, what).not.toMatch(/https?:|www\./i);
          }
        }
      }
    });
  }
});

describe('drawing a version', () => {
  it('without a draw, or always drawing the first, is the first wording of every line', () => {
    for (const lang of LANGS) {
      expect(commandTexts(lang)).toBe(COMMAND_TEXTS[lang]);
      const first = commandTexts(lang, () => 0);
      for (const key of Object.keys(COMMAND_TEXTS[lang]) as Array<keyof CommandTexts>) expect(first[key], `${lang} ${key}`).toBe(COMMAND_TEXTS[lang][key]);
    }
  });

  it('draws each line from all its wordings', () => {
    const last = commandTexts('en', () => 0.999999);
    expect(last.helpHead).toBe(wordingsOf('en', 'helpHead').at(-1));
    expect(last.listSep).toBe(wordingsOf('en', 'listSep').at(-1));
    // The game's and the site's own words never change.
    expect(last.might).toBe(COMMAND_TEXTS.en.might);
    expect(last.sections).toBe(COMMAND_TEXTS.en.sections);
  });
});

describe('how alike two messages read', () => {
  it('numbers and case do not make a message different', () => {
    expect(textShape('Alpha: 1,234 points · #5 of 96')).toBe(textShape('alpha: 98 points · #12 of 97'));
    expect(likeness('Today: 1,234 points', 'Today: 5 points')).toBe(1);
  });

  it('a different wording reads differently; the same words in another order or with other marks do too', () => {
    expect(likeness('Weekly goal 700: on pace ◐ (271 by now)', 'Goal for the week (700): on pace ◐, 271 due by now')).toBeLessThan(TOO_ALIKE);
    expect(likeness('me · points · chests · top', 'me | points | chests | top')).toBeLessThan(TOO_ALIKE);
    expect(likeness('', 'anything')).toBe(0);
  });

  it('picks the version least like any recent message', () => {
    const recent = ['Today: 5 points', 'Last week: 9 points'];
    expect(leastAlike(['Today: 7 points', 'Since the reset: 7 points'], recent)).toEqual({ text: 'Since the reset: 7 points', likeness: expect.any(Number) });
    expect(leastAlike(['Today: 7 points'], recent).likeness).toBe(1);
    expect(leastAlike(['Today: 7 points'], [])).toEqual({ text: 'Today: 7 points', likeness: 0 });
  });
});

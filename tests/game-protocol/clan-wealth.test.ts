import { describe, expect, it } from 'vitest';
import {
  buildClanWealthLevels,
  chestWealthValues,
  levelAt,
  median,
  netPerDay,
  shareAtLevel,
  wealthGauge,
  type WealthGaugeInput,
  type WealthSample,
} from '../../src/game-protocol/clan-wealth.js';

// T37 as the game ships it (Dec 2026): [levelStorage, speed, storageToSlowdown, storageToSpeedup, reward].
const reward = (n: number) => [Object.fromEntries(Array.from({ length: n }, (_, i) => [String(200300 + i), 1])), {}, [], []];
const T37 = {
  0: [0, 55556, 300000, 0, reward(0)],
  300000: [300000, 555556, 3000000, 310000, reward(1)],
  3000000: [3000000, 5555556, 30000000, 3010000, reward(2)],
  30000000: [30000000, 55555556, 300000000, 30010000, reward(3)],
  300000000: [300000000, 555555556, 3000000000, 300010000, reward(4)],
  3000000000: [3000000000, 5555555556, 30000000000, 3000010000, reward(5)],
  30000000000: [30000000000, 55555555556, 300000000000, 30000010000, reward(6)],
};
const levels = buildClanWealthLevels(T37 as never);

describe('buildClanWealthLevels', () => {
  it('reads thresholds, the decay an hour (the game window: −200 … −200M) and the reward chests', () => {
    expect(levels.map((l) => l.from)).toEqual([0, 3e5, 3e6, 3e7, 3e8, 3e9, 3e10]);
    expect(levels.map((l) => l.decayPerHour)).toEqual([200, 2e3, 2e4, 2e5, 2e6, 2e7, 2e8]);
    expect(levels.map((l) => l.chests)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(levels[2].items).toEqual([200300, 200301]);
    expect(levels[4].fasterFrom).toBe(300_010_000);
  });

  it('the faster decay starts 10,000 above the threshold', () => {
    expect(levelAt(levels, 300_009_999)).toBe(3);
    expect(levelAt(levels, 300_010_000)).toBe(4);
    expect(levelAt(levels, 0)).toBe(0);
  });
});

describe('chestWealthValues', () => {
  const s = (key: string, group: string, batch: number, before: number, after: number): WealthSample => ({ key, group, batch, before, after });

  it('adds back a decay second the window crossed (prod readings, Dec 30 2026)', () => {
    const v = chestWealthValues([
      // Clan 2 above 300,010,000 (−556 a second): 169 − 556 = −387.
      s('Stone | L20', 'L20', 1, 300054986, 300054599),
      s('Stone | L20', 'L20', 1, 299952100, 299952269),
      // Clan 5 at 3B (−5,556 a second), seven chests: 7 × 428 − 5,556.
      s('Fire | L25', 'L25', 7, 3000327511, 3000324951),
    ], levels);
    expect(v.get('Stone | L20')).toMatchObject({ value: 169, samples: 2, agreeing: 2, fromGroup: false });
    expect(v.get('Fire | L25')?.value).toBe(428);
  });

  it('takes the value most readings agree on, over a crossed second', () => {
    // Bone L25: 428 at clan 2; at clan 5 five chests read −2,988 (another opening inside the window).
    const v = chestWealthValues([
      s('Bone | L25', 'L25', 1, 300055106, 300055534),
      s('Bone | L25', 'L25', 5, 3000264539, 3000261551),
      s('Bone | L25', 'L25', 1, 299951000, 299951428),
    ], levels);
    expect(v.get('Bone | L25')).toMatchObject({ value: 428, agreeing: 2 });
  });

  it('a lone reading far off its source (another member opening chests) takes the source value', () => {
    const v = chestWealthValues([
      s('Titansteel | L30e', 'L30e', 7, 3000142770, 3000151079),
      s('Cursed | L30e', 'L30e', 6, 3000232387, 3000239509),
      // +72,728 from someone else's openings inside the 390 ms.
      s('White Wood | L30e', 'L30e', 6, 3000146976, 3000226826),
    ], levels);
    expect(v.get('White Wood | L30e')).toMatchObject({ value: 1187, fromGroup: true });
    expect(v.get('Titansteel | L30e')?.value).toBe(1187);
  });

  it('a lone reading the source explains with a lost second is the source value (Scarab 254 + 56 = 310)', () => {
    const v = chestWealthValues([
      s('Minotaur | L15e', 'L15e', 1, 300055834, 300056144),
      s('House of Horrors | L15e', 'L15e', 1, 300057710, 300057464),
      // Clan 2 under 300,010,000: −56 a second.
      s('Scarab | L15e', 'L15e', 1, 299981101, 299981355),
    ], levels);
    expect(v.get('Scarab | L15e')).toMatchObject({ value: 310, agreeing: 1, fromGroup: false });
  });

  it('a lone reading defers to its source until a second agrees; two agreeing keep their own', () => {
    const group = [
      s('Titansteel | L30e', 'L30e', 7, 3000142770, 3000151079),
      s('Cursed | L30e', 'L30e', 6, 3000232387, 3000239509),
    ];
    // Minotaur once at 1,215 (= 1,187 + someone's 28): the source's 1,187.
    const once = chestWealthValues([...group, s('Minotaur | L30e', 'L30e', 1, 3000280154, 3000275813)], levels);
    expect(once.get('Minotaur | L30e')).toMatchObject({ value: 1187, fromGroup: true });
    // Twice at 1,215: its own.
    const twice = chestWealthValues([
      ...group,
      s('Minotaur | L30e', 'L30e', 1, 3000280154, 3000275813),
      s('Minotaur | L30e', 'L30e', 1, 3000300000, 3000301215),
    ], levels);
    expect(twice.get('Minotaur | L30e')).toMatchObject({ value: 1215, agreeing: 2, fromGroup: false });
  });

  it('a Chest of Wealth adds nothing, a lost second included', () => {
    const v = chestWealthValues([s('Uncommon CoW | wealth', 'wealth', 1, 299948511, 299948455)], levels);
    expect(v.get('Uncommon CoW | wealth')?.value).toBe(0);
  });
});

const H = 3_600_000;
const NOW = Date.parse('2026-12-30T21:00:00Z');
/** Hourly readings over `days`, wealth(t) for t hours back from now. */
const hourly = (days: number, wealth: (hoursAgo: number) => number) =>
  Array.from({ length: days * 24 + 1 }, (_, i) => days * 24 - i).map((h) => ({ at: NOW - h * H, wealth: wealth(h) }));

describe('netPerDay', () => {
  it('the change a day over the last day of readings', () => {
    expect(netPerDay(hourly(3, (h) => 5e8 - (h / 24) * 2e6), NOW)).toBeCloseTo(2e6, 0);
  });

  it('needs 12 hours of readings', () => {
    expect(netPerDay(hourly(1, () => 5e8).slice(-12), NOW)).toBeNull();
  });
});

describe('shareAtLevel', () => {
  it('the part of the time at or above the level, however often a stretch was read', () => {
    // At 300M for the last 12 of 48 hours; 100 extra readings in one minute of it change nothing.
    const r = hourly(2, (h) => (h < 12 ? 300_005_000 : 299_900_000));
    expect(shareAtLevel(r, 3e8, NOW - 48 * H, NOW)).toBeCloseTo(11.5 / 48, 6);
    const burst = Array.from({ length: 100 }, (_, i) => ({ at: NOW - 60_000 + i * 500, wealth: 300_005_000 }));
    expect(shareAtLevel([...r.slice(0, -1), ...burst, r[r.length - 1]], 3e8, NOW - 48 * H, NOW)).toBeCloseTo(11.5 / 48, 6);
  });

  it('a long gap says nothing; under 12 hours covered is null', () => {
    const r = [...hourly(2, () => 3e8).filter((x) => x.at <= NOW - 30 * H), ...hourly(1, () => 299e6).filter((x) => x.at >= NOW - 6 * H)];
    expect(shareAtLevel(r, 3e8, NOW - 48 * H, NOW)).toBeCloseTo(18 / 24, 6);
    expect(shareAtLevel(hourly(1, () => 3e8).slice(-10), 3e8, NOW - 48 * H, NOW)).toBeNull();
  });
});

describe('median', () => {
  it('the middle value, the mean of the middle two, null for none', () => {
    expect([median([9, 1, 2]), median([4, 1, 2, 90]), median([])]).toEqual([2, 3, null]);
  });
});

describe('wealthGauge', () => {
  // One member opening the week's 7,000 chests adds 560,000: × 90 members / 7 days = 7.2M a day.
  const base: Omit<WealthGaugeInput, 'readings'> = {
    levels, now: NOW, days: 7, members: 90, chestsFound: 7000, openingWealth: 560_000, points: 70000, weeklyGoal: 5000,
    kinds: [{ source: 'Level 25 Crypt', value: 428, count: 700 }],
  };

  it('held at 300M: the chests’ pace against the decay above, and the gap in chests, points and one source', () => {
    const g = wealthGauge({ ...base, readings: hourly(2, () => 299_990_000) })!;
    expect(g).toMatchObject({ milestone: 3e8, next: 3e9, level: 3, decayPerHour: 2e5, needPerDay: 48e6, state: 'held', daysTo: null, netPerDay: 0 });
    expect(g.gainPerDay).toBeCloseTo(7.2e6, 0);
    expect(g.gapPerDay).toBeCloseTo(40.8e6, 0);
    // 1,000 chests a day bring 7.2M: 7,200 each, every member's copy opened.
    expect(g.perChestFound).toBeCloseTo(7200, 3);
    expect(g.extraChestsPerDay).toBeCloseTo(40.8e6 / 7200, 3);
    // 10,000 points a day bring 7.2M: 48M takes 66,667 a day = 5,185 per member a week.
    expect(g.points?.neededPerDay).toBeCloseTo(66_666.67, 1);
    expect(g.points?.neededPerMemberWeek).toBeCloseTo(5185.2, 1);
    expect(g.points?.perMemberWeek).toBeCloseTo(777.8, 1);
    expect(g.kinds[0]).toMatchObject({ source: 'Level 25 Crypt', perChest: 428 * 90 });
    expect(g.kinds[0].extraPerDay).toBeCloseTo(40.8e6 / (428 * 90), 3);
  });

  it('holding the milestone takes the decay just below it, in wealth, chests and points', () => {
    const g = wealthGauge({ ...base, readings: hourly(2, () => 299_300_000) })!;
    // 200k an hour below 300M; 7.2M a day comes from 1,000 chests and 777.8 points per member a week.
    expect(g.hold?.perDay).toBe(4.8e6);
    expect(g.hold?.chestsPerDay).toBeCloseTo(4.8e6 / 7200, 3);
    expect(g.hold?.pointsPerMemberWeek).toBeCloseTo((777.78 * 4.8) / 7.2, 1);
    // Ten times as much at 3B, known without a pace.
    expect(wealthGauge({ ...base, members: null, readings: hourly(2, () => 2_995_000_000) })!.hold)
      .toEqual({ perDay: 48e6, perHour: 2e6, shareAt: 0, chestsPerDay: null, pointsPerMemberWeek: null });
    // Below the first milestone there is nothing to hold.
    expect(wealthGauge({ ...base, readings: hourly(2, () => 100_000) })!.hold).toBeNull();
  });

  it('the typical day is the median one: an event day lifts only the average', () => {
    const byDay = [50_000, 50_000, 40_000, 60_000, 50_000, 260_000, 50_000];
    const g = wealthGauge({ ...base, openingWealthByDay: byDay, readings: hourly(2, () => 299_990_000) })!;
    expect(g.typicalPerDay).toBe(50_000 * 90);
    expect(g.gainPerDay).toBeCloseTo(7.2e6, 0);
    expect(wealthGauge({ ...base, readings: hourly(2, () => 299_990_000) })!.typicalPerDay).toBeNull();
  });

  it('at the milestone with chests that beat the decay above: climbing away', () => {
    // 4.2M an opening × 90 / 7 = 54M a day against 48M.
    const g = wealthGauge({ ...base, openingWealth: 4_200_000, readings: hourly(2, () => 300_005_000) })!;
    expect(g.state).toBe('climbing');
    expect(g.gapPerDay).toBe(0);
    expect(g.daysTo).toBeCloseTo((3e9 - 300_005_000) / 6e6, 1);
  });

  it('away from the milestone and rising: days to the next one at the readings’ pace', () => {
    const g = wealthGauge({ ...base, readings: hourly(2, (h) => 1.5e9 - (h / 24) * 1e8) })!;
    expect(g.state).toBe('climbing');
    expect(g.netPerDay).toBeCloseTo(1e8, 0);
    expect(g.daysTo).toBeCloseTo(15, 1);
  });

  it('sliding back after a push: days back to the milestone', () => {
    // −30M a day from 485M (clan 2 after Tartaros, Dec 2026).
    const g = wealthGauge({ ...base, readings: hourly(2, (h) => 485e6 + (h / 24) * 30e6) })!;
    expect(g.state).toBe('sliding');
    expect(g.milestone).toBe(3e8);
    expect(g.daysTo).toBeCloseTo(185e6 / 30e6, 1);
  });

  it('just under a milestone counts as at it; no pace without members or chests', () => {
    const g = wealthGauge({ ...base, members: null, readings: hourly(2, () => 2_995_000_000) })!;
    expect(g).toMatchObject({ milestone: 3e9, gainPerDay: null, state: null, gapPerDay: null });
  });

  it('nothing without readings or levels', () => {
    expect(wealthGauge({ ...base, readings: [] })).toBeNull();
    expect(wealthGauge({ ...base, levels: [], readings: hourly(1, () => 1) })).toBeNull();
  });
});

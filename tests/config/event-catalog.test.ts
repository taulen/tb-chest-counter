/**
 * Pins the Events catalog's shape.
 *
 * The Ragnarok "Jormungandr" column read 0 for weeks with 2113 matching records
 * sitting in the DB: commit 89266dd renamed the chest to the umlaut spelling and
 * nothing connected that to the plain-o literal in event-catalog.ts. 652 tests
 * stayed green because no test imported EVENT_CATALOG at all. The spelling half
 * of that now lives in tests/config/chest-name-literals.test.ts (one spelling
 * per chest across every hand-written list); this file keeps the rest.
 */

import { describe, it, expect } from 'vitest';
import { EVENT_CATALOG, getEventCatalogSummary, hasEventWindows, isRollingEvent } from '../../src/config/event-catalog.js';
import { catalogKeyForEventTitle } from '../../src/game-protocol/event-mapping.js';
import { SEASON_EVENT_CODES } from '../../src/config/season-events.js';

function declaredNames(rule: { chestName?: string; chestNames?: string[] }): string[] {
  return [...(rule.chestName ? [rule.chestName] : []), ...(rule.chestNames || [])];
}

// Mirrors columnKeyForRule in src/data/repositories/event-repo.ts.
function columnKey(rule: { label?: string; chestName?: string; chestNames?: string[] }, i: number): string {
  return rule.label || rule.chestName || rule.chestNames?.[0] || `col-${i}`;
}

describe('EVENT_CATALOG', () => {
  it('gives every rule in an event a distinct column key', () => {
    // columnKeyForRule collisions don't error — the `if (!chestIdToColumn.has(id))`
    // first-wins guard in event-repo silently folds the second rule into the first,
    // so one of the two chests just stops being counted.
    for (const def of EVENT_CATALOG) {
      const keys = def.rules.map(columnKey);
      expect(new Set(keys).size, `duplicate column key in "${def.key}": ${keys.join(', ')}`).toBe(keys.length);
    }
  });

  it('gives every rule something to match on', () => {
    for (const def of EVENT_CATALOG) {
      def.rules.forEach((rule, i) => {
        const hasChest = declaredNames(rule).length > 0;
        const hasSource = Boolean(rule.sourceContains?.trim());
        expect(hasChest || hasSource, `${def.key} rule ${i} matches nothing`).toBe(true);
      });
    }
  });

  it('declares clan rewards by chest name, and still declares some', () => {
    // `clanReward` is what src/data/clan-reward-chests.ts reads to keep an
    // end-of-event placement prize — handed to one account for the whole clan —
    // out of every member ranking. Two ways it fails silently, both covered:
    //
    //  - the set going empty (a refactor drops the flag, or the last rule
    //    carrying it is edited away): the boards quietly go back to crowning
    //    whoever received the reward, with nothing red anywhere.
    //  - a rule flagged clanReward that matches on `sourceContains` alone:
    //    the resolver works from chest NAMES only, so such a rule excludes
    //    nothing while reading as if it did.
    const flagged = EVENT_CATALOG.flatMap((def) =>
      def.rules.filter((r) => r.clanReward).map((r) => ({ def, rule: r })));
    expect(flagged.length, 'no rule declares clanReward any more').toBeGreaterThan(0);
    for (const { def, rule } of flagged) {
      expect(
        declaredNames(rule).length,
        `${def.key}: a clanReward rule must name its chest(s) — the resolver keys on names`,
      ).toBeGreaterThan(0);
    }
  });

  it('keeps sourceContains needles lowercase and non-empty', () => {
    // sourcesMatching folds and lowercases BOTH sides, so an accented needle is
    // fine — but a needle that isn't already lowercase reads as if case matters.
    for (const def of EVENT_CATALOG) {
      for (const rule of def.rules) {
        if (rule.sourceContains === undefined) continue;
        expect(rule.sourceContains.trim()).not.toBe('');
        expect(rule.sourceContains).toBe(rule.sourceContains.toLowerCase());
      }
    }
  });

  it('declares level buckets ascending, non-overlapping, and only in level mode', () => {
    // Buckets are the event's columns, so an overlap doesn't error — a chest
    // just lands in whichever range `findBucket` reaches first and vanishes
    // from the other, which reads as a quiet tier rather than a config bug.
    // A descending pair is the same failure with the columns out of order.
    for (const def of EVENT_CATALOG) {
      if (!def.levelBuckets) continue;
      expect(def.columnMode, `"${def.key}" declares levelBuckets outside level mode`).toBe('level');
      expect(def.levelBuckets.length, `"${def.key}" declares an empty bucket list`).toBeGreaterThan(0);
      let prevTo = -Infinity;
      for (const b of def.levelBuckets) {
        expect(Number.isInteger(b.from) && Number.isInteger(b.to), `"${def.key}" bucket ${b.from}-${b.to} is not integral`).toBe(true);
        expect(b.to, `"${def.key}" bucket ${b.from}-${b.to} ends before it starts`).toBeGreaterThanOrEqual(b.from);
        expect(b.from, `"${def.key}" bucket ${b.from}-${b.to} overlaps the previous one`).toBeGreaterThan(prevTo);
        prevTo = b.to;
      }
    }
  });

  it('has unique keys and orders, a parseable cycle anchor, and no blank calendar names', () => {
    const keys = EVENT_CATALOG.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
    const orders = EVENT_CATALOG.map((e) => e.order);
    expect(new Set(orders).size).toBe(orders.length);

    for (const def of EVENT_CATALOG) {
      // Hash route + API path segment — see project convention: no spaces in URLs.
      expect(def.key, `event key "${def.key}" is not URL-safe`).toMatch(/^[a-z0-9-]+$/);
      if (def.cycle) {
        expect(Number.isFinite(Date.parse(def.cycle.anchor))).toBe(true);
        expect(def.cycle.days).toBeGreaterThan(0);
      }
      for (const name of def.calendarNames || []) {
        expect(name.trim()).not.toBe('');
      }
      // All three drive the same timeframe selector and mean different things.
      const sources = [def.cycle, def.calendarNames, def.gameEventCode].filter(Boolean).length;
      expect(sources, `"${def.key}" has more than one window source`).toBeLessThanOrEqual(1);
    }
  });

  it("lists a Seasonal Kingdom's own events for an SK clan only", () => {
    const normal = getEventCatalogSummary().map((e) => e.key);
    const sk = getEventCatalogSummary({ seasonalKingdom: true }).map((e) => e.key);
    expect(normal).not.toContain('gifts-of-the-forest');
    expect(sk).toContain('gifts-of-the-forest');
    // Everything else is everyone's but the events an SK doesn't run: the SK
    // list is the normal one minus those, plus its own.
    const skOnly = EVENT_CATALOG.filter((e) => e.seasonalKingdomOnly).map((e) => e.key);
    const normalOnly = EVENT_CATALOG.filter((e) => e.normalKingdomOnly).map((e) => e.key);
    expect(sk.filter((k) => !skOnly.includes(k))).toEqual(normal.filter((k) => !normalOnly.includes(k)));
  });

  it('leaves Olympus and Dark Omens off an SK clan\'s list: a Seasonal Kingdom runs neither', () => {
    const normal = getEventCatalogSummary().map((e) => e.key);
    const sk = getEventCatalogSummary({ seasonalKingdom: true }).map((e) => e.key);
    for (const key of ['olympus', 'dark-omens']) {
      expect(normal, key).toContain(key);
      expect(sk, key).not.toContain(key);
    }
    // An event can't be both kingdoms' only.
    for (const def of EVENT_CATALOG) {
      expect(def.seasonalKingdomOnly && def.normalKingdomOnly, def.key).toBeFalsy();
    }
  });

  it('times Gifts of the Forest by the game, back to back like a cycle', () => {
    const def = EVENT_CATALOG.find((e) => e.key === 'gifts-of-the-forest')!;
    expect(def.gameEventCode).toBe('battle_pass_forest');
    expect(isRollingEvent(def)).toBe(true);
    expect(hasEventWindows(def)).toBe(true);
    // Citadels has no windows; Triumphal rolls; Ancients follows the feed.
    expect(hasEventWindows(EVENT_CATALOG.find((e) => e.key === 'citadels')!)).toBe(false);
    expect(isRollingEvent(EVENT_CATALOG.find((e) => e.key === 'triumphal')!)).toBe(true);
    expect(isRollingEvent(EVENT_CATALOG.find((e) => e.key === 'ancients')!)).toBe(false);
  });

  it("keeps a battle pass's all-zero game standings off its tab", () => {
    // The game lists every member of Gifts of the Forest at 0 points: mapped to
    // the tab, that list would show as its "standings from the game".
    expect(catalogKeyForEventTitle('Gifts of the Forest')).toBeNull();
    // The title index still maps the events that have a ranking.
    expect(catalogKeyForEventTitle('Ragnarök')).toBe('ragnarok');
  });

  it("gives every Seasonal Kingdom event a tab of its own, timed by the game's runs and live while one is on", () => {
    for (const code of SEASON_EVENT_CODES) {
      const def = EVENT_CATALOG.find((e) => e.gameEventCode === code);
      expect(def, `no tab for season event ${code}`).toBeDefined();
      expect(def!.seasonalKingdomOnly, code).toBe(true);
      expect(hasEventWindows(def!), code).toBe(true);
      // Runs with gaps between them, not a battle pass's back-to-back weeks.
      expect(isRollingEvent(def!), code).toBe(false);
      // Its runs are ranked by the game, found by the tab's name.
      expect(catalogKeyForEventTitle(def!.name), code).toBe(def!.key);
    }
    // And every game-timed tab that isn't a battle pass is one the poller reads
    // in its last minutes: without that its 2-hour runs read partway.
    for (const def of EVENT_CATALOG.filter((e) => e.gameEventCode && !e.battlePass)) {
      expect(SEASON_EVENT_CODES, def.key).toContain(def.gameEventCode);
    }
    expect(catalogKeyForEventTitle('Doomtree Invasion')).toBe('doomtree-invasion');
  });
});

/**
 * A member's time out of the clan before their current stint (data/goal-away.ts),
 * read off the Joins & leaves, is what makes a partway joiner's goal their own:
 * a first join is away for all time before it, a return is away from the leave
 * it follows, and a return the site has no leave for counts as never away.
 */
import { describe, expect, it } from 'vitest';
import { buildRosterChanges, type RosterMember, type RosterPlayer, type RosterSources } from '../../src/data/roster-changes.js';
import { awaySpansFrom } from '../../src/data/goal-away.js';

const member = (id: number, name: string, firstSeen: string, over: Partial<RosterMember> = {}): RosterMember => ({
  id, name, normalizedName: name.toLowerCase(), aliases: [], firstSeen, lastSeen: '2026-11-30T00:00:00Z',
  isActive: true, leftAt: null, ...over,
});
const player = (playerId: number, memberId: number | null, joinedIso: string): RosterPlayer => ({
  playerId, name: `p${playerId}`, joinedAt: Date.parse(joinedIso) / 1000, inClan: true, memberId, linked: memberId !== null,
});
const left = (at: string, id: number, name: string) => ({
  at, action: 'member.left_clan', details: { id, name, source: 'game', linked: true },
});
const spans = (src: Partial<RosterSources>) =>
  awaySpansFrom(buildRosterChanges({ members: [], players: [], audit: [], ...src }, 17));

describe('time away before the current stint', () => {
  it('is all time before a first join', () => {
    const away = spans({
      members: [member(1, 'Newbie', '2026-11-26T09:40:00Z')],
      players: [player(10, 1, '2026-11-26T09:00:00Z')],
    });
    expect(away.get(1)).toEqual({ from: null, to: Date.parse('2026-11-26T09:00:00Z') });
  });

  it('runs from the leave a return follows to the rejoin', () => {
    const away = spans({
      members: [member(2, 'Back', '2026-08-01T00:00:00Z')],
      players: [player(11, 2, '2026-11-27T12:00:00Z')],
      audit: [left('2026-11-20T08:00:00Z', 2, 'Back'), left('2026-11-25T08:00:00Z', 2, 'Back')],
    });
    // The latest leave before the join.
    expect(away.get(2)).toEqual({ from: Date.parse('2026-11-25T08:00:00Z'), to: Date.parse('2026-11-27T12:00:00Z') });
  });

  it('is nothing for a return with no leave on record, or a member the game gives no join time', () => {
    const away = spans({
      members: [member(3, 'Seen', '2026-06-01T00:00:00Z'), member(4, 'OldRow', '2026-01-01T00:00:00Z')],
      players: [player(12, 3, '2026-11-27T12:00:00Z'), { ...player(13, 4, '2026-11-27T12:00:00Z'), joinedAt: null }],
    });
    expect(away.has(3)).toBe(false);
    expect(away.has(4)).toBe(false);
  });

  it('ignores a player no member is linked to', () => {
    const away = spans({
      members: [member(5, 'Someone', '2026-11-26T10:00:00Z')],
      players: [player(14, null, '2026-11-26T09:00:00Z')],
    });
    expect(away.size).toBe(0);
  });
});

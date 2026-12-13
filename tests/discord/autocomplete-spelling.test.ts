// /me's player autocomplete offers an all-Cyrillic member under both spellings
// (src/game-protocol/name-spelling.ts): a Discord reader may know "Фолладор"
// as the "Follador" the game shows them.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/game-protocol/static-data.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/game-protocol/static-data.js')>()),
  currentNameSpelling: () => ({ locales: ['ru_RU'], table: { ф: 'f', о: 'o', л: 'l', а: 'a', д: 'd', р: 'r', с: 's', т: 't', н: 'n', и: 'i', к: 'k' } }),
}));

const { getDb } = await import('../../src/data/database.js');
const { autocompleteMembers } = await import('../../src/discord/commands.js');
const { makeTestDb } = await import('../helpers/test-db.js');

let cleanup: () => void;
beforeEach(() => { ({ cleanup } = makeTestDb()); });
afterEach(() => cleanup());

function member(name: string): void {
  const now = new Date().toISOString();
  getDb().prepare(
    `INSERT INTO members (clan_id, name, normalized_name, aliases, first_seen, last_seen, is_active)
     VALUES (1, ?, ?, '[]', ?, ?, 1)`,
  ).run(name, name.toLowerCase(), now, now);
}

describe('/me player autocomplete and the game\'s name spelling', () => {
  it('finds a Cyrillic name by its Latin and shows both, the value staying the stored name', () => {
    member('Фолладор');
    member('Микам from Chaos');
    member('Folke');
    expect(autocompleteMembers(1, 'fol')).toEqual([
      { name: 'Folke', value: 'Folke' },
      { name: 'Фолладор (Follador)', value: 'Фолладор' },
    ]);
    // The stored spelling still finds it; a mixed name has no second spelling.
    expect(autocompleteMembers(1, 'фол')).toEqual([{ name: 'Фолладор (Follador)', value: 'Фолладор' }]);
    expect(autocompleteMembers(1, 'mikam')).toEqual([]);
    expect(autocompleteMembers(1, 'микам')).toEqual([{ name: 'Микам from Chaos', value: 'Микам from Chaos' }]);
  });
});

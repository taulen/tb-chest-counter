/**
 * One System entry per re-auth streak. On Dec 4 2026 every scan and every
 * 30-min session check of a dead login added another "Clan #2 needs
 * re-authentication" error — two rows of them, one per observer's wording —
 * while the clan's badge already said so.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const logged = vi.hoisted(() => ({ error: [] as Array<{ obj: unknown; msg: string }>, info: [] as string[] }));

vi.mock('../../src/utils/logger.js', () => ({
  childLogger: () => ({
    error: (obj: unknown, msg: string) => logged.error.push({ obj, msg }),
    warn: () => {},
    info: (msg: string) => logged.info.push(msg),
    debug: () => {},
  }),
}));
vi.mock('../../src/discord/bot.js', () => ({
  postReauthRequiredNotice: vi.fn(async () => {}),
  postReauthResolvedNotice: vi.fn(async () => {}),
}));

import { postReauthRequiredNotice } from '../../src/discord/bot.js';
import { getClanById, reauthWarningKey } from '../../src/data/repositories/clan-repo.js';
import { noteSessionHealthy, noteSessionLoggedOut } from '../../src/scheduler/session-health.js';
import { getDb } from '../../src/data/database.js';
import { makeTestDb } from '../helpers/test-db.js';

let cleanup: () => void;
beforeEach(() => {
  ({ cleanup } = makeTestDb());
  getDb().prepare(`INSERT OR REPLACE INTO clans (id, name, slug, game_url, is_active, created_at)
    VALUES (2, 'Clan 2', 'clan-2', 'https://totalbattle.com', 1, ?)`).run(new Date().toISOString());
  logged.error.length = 0;
  logged.info.length = 0;
  vi.mocked(postReauthRequiredNotice).mockClear();
});
afterEach(() => cleanup());

describe('noteSessionLoggedOut', () => {
  it('logs the error once per streak, however many observers see it', () => {
    noteSessionLoggedOut(2, 'saved Total Battle session is logged out (seen by the game capture)');
    noteSessionLoggedOut(2, 'saved Total Battle session is logged out (checked without a browser)');
    noteSessionLoggedOut(2, 'saved Total Battle session is logged out (seen by the game capture)');

    expect(getClanById(2)?.needsReauth).toBe(true);
    expect(logged.error).toHaveLength(1);
    expect(logged.error[0].obj).toEqual({ resolveKey: reauthWarningKey(2) });
    expect(logged.info).toHaveLength(2); // the repeats stay in the container log
    expect(postReauthRequiredNotice).toHaveBeenCalledTimes(1);
  });

  it('a new streak after a recovery logs again', () => {
    noteSessionLoggedOut(2, 'logged out');
    noteSessionHealthy(2, 'a login was saved');
    noteSessionLoggedOut(2, 'logged out');

    expect(logged.error).toHaveLength(2);
    expect(postReauthRequiredNotice).toHaveBeenCalledTimes(2);
  });
});

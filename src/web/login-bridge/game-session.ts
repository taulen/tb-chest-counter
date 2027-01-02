import type { CDPSession } from 'playwright';
import type { Wire } from '../../game-protocol/codec.js';
import { decodeFrames, messages } from '../../game-protocol/codec.js';
import { isTotalBattleHost } from '../../config/game-url.js';

/**
 * The game session the bridge's page plays on, as its own requests carry it.
 *
 * Two programs can use one session (measured Jan 2 2027: 24 asks of ours
 * answered beside a playing window, which was never refused), while a second
 * sign-in ends the first. So while someone plays in the bridge, the tracker
 * reads with the page's session instead of waiting for it to close.
 *
 * Held in memory only: never logged, stored or sent anywhere but the game.
 */
export interface PageGameSession {
  /** The kingdom's game server, as the page calls it. */
  url: string;
  realmId: number;
  playerId: number;
  session: Wire;
  accessToken: string;
}

/** The session in one game request ([type, seq, [[player], session], '', token]), or null: the login, or not a game frame. Pure. */
export function sessionInRequest(rawUrl: string, body: Buffer): PageGameSession | null {
  let url: URL;
  try { url = new URL(rawUrl); } catch { return null; }
  const realm = url.pathname.match(/^\/rubens-realm(\d+)\/?$/);
  if (!realm || url.protocol !== 'https:' || !isTotalBattleHost(url.hostname)) return null;
  let heads: Wire[];
  try { heads = messages(decodeFrames(body)).map((m) => m.head); } catch { return null; }
  for (const head of heads) {
    if (!Array.isArray(head)) continue;
    const who = head[2];
    if (!Array.isArray(who) || !Array.isArray(who[0])) continue;
    const playerId = who[0][0];
    const session = who[1];
    const accessToken = head[4];
    if (typeof playerId !== 'number' || !session || typeof accessToken !== 'string' || !accessToken) continue;
    return { url: url.href, realmId: Number(realm[1]), playerId, session, accessToken };
  }
  return null;
}

/**
 * Hear the session of every game request the page makes. CDP's Fetch domain,
 * not Playwright's route(): that one turns the HTTP cache off (nav-guard.ts),
 * and without interception the browser leaves out a body sent as a Blob,
 * which is how the game sends them. Every request goes on at once, before it
 * is looked at. `cdp` is a session of its own that lives as long as the page.
 */
export async function watchGameSession(cdp: CDPSession, onSession: (s: PageGameSession) => void): Promise<void> {
  cdp.on('Fetch.requestPaused', (event) => {
    void cdp.send('Fetch.continueRequest', { requestId: event.requestId }).catch(() => {});
    try {
      const { request } = event;
      if (request.method !== 'POST') return;
      const entries = request.postDataEntries ?? [];
      const body = Buffer.concat(entries.map((e) => Buffer.from(e.bytes ?? '', 'base64')));
      const found = body.length ? sessionInRequest(request.url, body) : null;
      if (found) onSession(found);
    } catch {
      // Never the page's problem: its request is already on its way.
    }
  });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*/rubens-realm*', requestStage: 'Request' }] });
}

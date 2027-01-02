/** The game session picked out of the bridge page's requests, and how long a bridge may stay open. */
import { describe, expect, it } from 'vitest';
import { encodeFrame } from '../../../src/game-protocol/codec.js';
import { loginHead, requestHead } from '../../../src/game-protocol/client.js';
import { sessionInRequest } from '../../../src/web/login-bridge/game-session.js';
import { BRIDGE_SIZES, bridgeSize, sessionOverdue } from '../../../src/web/login-bridge.js';

const URL_ = 'https://game-us62.totalbattle.com/rubens-realm1071';
const ask = Buffer.from(encodeFrame(requestHead(601, 7, 4599909974690, 'c2Vzcw==', 'tok'), []));

describe('sessionInRequest', () => {
  it('reads player, session and token from a request after the login', () => {
    expect(sessionInRequest(URL_, ask)).toEqual({ url: URL_, realmId: 1071, playerId: 4599909974690, session: 'c2Vzcw==', accessToken: 'tok' });
  });
  it('says nothing for the login itself, other servers, other sites, or bytes that are no game frame', () => {
    expect(sessionInRequest(URL_, Buffer.from(encodeFrame(loginHead(4599909974690), [])))).toBeNull();
    expect(sessionInRequest('https://game-us3.totalbattle.com/rubens-rating', ask)).toBeNull();
    expect(sessionInRequest('https://totalbattle.com.evil.example/rubens-realm1071', ask)).toBeNull();
    expect(sessionInRequest('http://game-us62.totalbattle.com/rubens-realm1071', ask)).toBeNull();
    expect(sessionInRequest(URL_, Buffer.from('hello'))).toBeNull();
  });
});

describe('sessionOverdue', () => {
  const MIN = 60_000;
  it('ends a session 30 min after the last input, and any session at 2 h', () => {
    expect(sessionOverdue(29 * MIN, 0, 0)).toBeNull();
    expect(sessionOverdue(30 * MIN, 0, 0)).toContain('not used');
    expect(sessionOverdue(119 * MIN, 0, 100 * MIN)).toBeNull();
    expect(sessionOverdue(120 * MIN, 0, 119 * MIN)).toContain('open for');
  });
});

describe('bridgeSize', () => {
  it('takes only the offered views, all at the frame\'s 16:10', () => {
    expect(bridgeSize(1920)).toEqual({ width: 1920, height: 1200 });
    expect(bridgeSize(5000)).toEqual(bridgeSize(undefined));
    for (const s of BRIDGE_SIZES) expect(s.width / s.height).toBe(1.6);
  });
});

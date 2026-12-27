import { describe, expect, it } from 'vitest';
import { decodeFrames, encodeFrame, type Frame, type Wire } from '../../src/game-protocol/codec.js';
import {
  GameClient, GameProtocolError, SessionExpiredError, describeLoginReply, describeReply, loginHead, loginReplySession, requestHead, saysSessionExpired,
} from '../../src/game-protocol/client.js';

// Shapes as the 351 client sends them (Dec 10 2026); every value is made up.
const PLAYER = 4_599_900_000_001;
const SESSION = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU=';
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJKb3VybmFsIn0=.c2lnbmF0dXJl';

const frame = (type: number, body: Wire[]): Frame => ({ type, seq: 1, head: [type, 1], body, children: [], events: [] });

describe('request head (ClientRequestHeader)', () => {
  it('has the five fields CmdId, RequestId, Session, ServerSig, AccessToken', () => {
    expect(requestHead(15000, 7, PLAYER, SESSION, JWT)).toEqual([15000, 7, [[PLAYER], SESSION], '', JWT]);
  });

  it('logs in with an empty session and an empty access token', () => {
    expect(loginHead(PLAYER)).toEqual([203, 1, [[PLAYER], ''], '', '']);
  });

  it('survives the wire: the decoded head keeps all five fields', () => {
    const [f] = decodeFrames(encodeFrame(requestHead(402, 3, PLAYER, SESSION, JWT), [[[[PLAYER]]]]));
    expect(f.head).toEqual([402, 3, [[PLAYER], SESSION], '', JWT]);
  });
});

describe('loginReplySession', () => {
  it('takes the base64 string session of the 351 login reply', () => {
    expect(loginReplySession([[PLAYER], 0, SESSION, null, 1])).toBe(SESSION);
  });

  it('still takes the binary id the 350 reply carried', () => {
    const bin = { $bin: 12, hex: 'ab'.repeat(12) };
    expect(loginReplySession([[PLAYER], 0, bin])).toEqual(bin);
  });

  it('is null for an empty string, a missing slot, a number or no list', () => {
    expect(loginReplySession([[PLAYER], 0, ''])).toBeNull();
    expect(loginReplySession([[PLAYER], 0])).toBeNull();
    expect(loginReplySession([[PLAYER], 0, 17])).toBeNull();
    expect(loginReplySession(undefined)).toBeNull();
    expect(loginReplySession({ $bin: 12, hex: '' })).toBeNull();
  });
});

describe('describeLoginReply', () => {
  it('says the reply was empty, or which messages came instead of 203', () => {
    expect(describeLoginReply([])).toBe('an empty reply');
    expect(describeLoginReply([frame(204, [[]]), frame(2, [])])).toBe('no 203 in the reply (message types 204, 2)');
  });

  it("names what sat in the session slot and quotes the game's own words", () => {
    expect(describeLoginReply([frame(203, [[[PLAYER], 0, 5, 'Maintenance in progress']])]))
      .toBe('the 203 reply\'s session slot held number; it said "Maintenance in progress"');
    expect(describeLoginReply([frame(203, [[[PLAYER], 0, null]])])).toBe("the 203 reply's session slot held null");
  });

  it('never repeats a token or a session: strings without a space stay out', () => {
    const text = describeLoginReply([frame(203, [[[PLAYER], 0, [SESSION], JWT, SESSION]])]);
    expect(text).toBe("the 203 reply's session slot held a list of 1");
    expect(text).not.toContain(SESSION);
    expect(text).not.toContain(JWT);
  });
});

// A reply without the asked message (GameClient.ask): what came instead, so a
// between-scans read the game left unanswered says what the game did send.
describe('describeReply', () => {
  it('says the reply was empty, or lists the message types that came', () => {
    expect(describeReply([])).toBe('an empty reply');
    expect(describeReply([frame(38000, [[1, 2]]), frame(9, [])])).toBe('message types 38000, 9');
  });

  it("quotes the game's own words, never a token or a session", () => {
    const text = describeReply([frame(17, [[0, 'Event is not available', [SESSION, JWT]]])]);
    expect(text).toBe('message types 17; it said "Event is not available"');
    expect(text).not.toContain(SESSION);
    expect(text).not.toContain(JWT);
  });
});

// SK7, Dec 27 2026: a login elsewhere on the scanner account (its owner plays
// it) ends the scan's session for the event service; the poller stops asking.
describe('a reply saying the session expired', () => {
  const EXPIRED = frame(4294767294, [[0, 'Session is expired: You: guid: `4599900000001` session key hash: `1234567890`']]);

  it('is told from any other missing answer', () => {
    expect(saysSessionExpired([EXPIRED])).toBe(true);
    expect(saysSessionExpired([frame(17, [[0, 'Event is not available']])])).toBe(false);
    expect(saysSessionExpired([])).toBe(false);
  });

  it('makes ask throw SessionExpiredError, still a GameProtocolError, with the same words', async () => {
    const client = (replies: Frame[]) => Object.assign(Object.create(GameClient.prototype), { request: async () => replies }) as GameClient;
    const err = await client([EXPIRED]).ask(38003, [[[1024, 2]]]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SessionExpiredError);
    expect(err).toBeInstanceOf(GameProtocolError);
    expect(String(err)).toContain('no 38003 reply (message types 4294767294; it said "Session is expired');
    const other = await client([frame(17, [[0, 'Event is not available']])]).ask(38003, []).catch((e: unknown) => e);
    expect(other).toBeInstanceOf(GameProtocolError);
    expect(other).not.toBeInstanceOf(SessionExpiredError);
  });
});

// The login-protocol guard: the live client's protocol types and command ids
// against what client.ts was written for (PROTOCOL_PIN). Dec 10 2026's change
// (ClientRequestHeader +AccessToken) is the worked case. Metadata is synthetic.

import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  METADATA_PATH,
  PROTOCOL_PIN,
  protocolChanges,
  protocolShapeFromMetadata,
  recheckClientProtocol,
  rememberClientProtocol,
  resetClientProtocolRetry,
  type ProtocolShape,
} from '../../src/game-patch/client-protocol.js';
import { readIl2CppMetadata } from '../../src/game-patch/il2cpp-metadata.js';
import { readPatchStatus, resetPatchStatusMemo } from '../../src/game-patch/status.js';
import { buildMetadata, type FixtureType } from './metadata-fixture.js';

const NS = 'Rk.Rubens.Generated';
const copy = (s: ProtocolShape): ProtocolShape => JSON.parse(JSON.stringify(s)) as ProtocolShape;

/** A client that speaks exactly the pin, with `edit` applied. */
function clientTypes(edit: (types: Record<string, string[]>, codes: Record<string, number>) => void = () => undefined): FixtureType[] {
  const types = Object.fromEntries(Object.entries(PROTOCOL_PIN.types).map(([k, v]) => [k, [...(v ?? [])]]));
  const codes: Record<string, number> = { ...(PROTOCOL_PIN.commands as Record<string, number>) };
  edit(types, codes);
  return [
    ...Object.entries(types).map(([name, fields]) => ({ ns: NS, name, fields })),
    { ns: NS, name: 'CommandCodes', fields: ['value__', ...Object.keys(codes)], constants: codes },
  ];
}

describe('protocolChanges', () => {
  it('is empty when the client speaks what we send', () => {
    expect(protocolChanges(copy(PROTOCOL_PIN))).toEqual([]);
  });

  it('names the field the 351 client added to every head (Dec 10 2026)', () => {
    const pin350 = copy(PROTOCOL_PIN);
    pin350.types.ClientRequestHeader = ['CmdId', 'RequestId', 'Session', 'ServerSig'];
    expect(protocolChanges(copy(PROTOCOL_PIN), pin350)).toEqual([
      'ClientRequestHeader +AccessToken (now CmdId, RequestId, Session, ServerSig, AccessToken)',
    ]);
  });

  it('names removed and reordered fields, a type gone, and commands renumbered or gone', () => {
    const shape = copy(PROTOCOL_PIN);
    shape.types.Account = ['CreatedAt', 'Id'];
    shape.types.ClientStatAppInfo = ['Name'];
    shape.types.RefState = null;
    shape.commands.GET_CLAN_DYN = 15001;
    shape.commands.CLAN_TAKE_CHEST_RANGE = null;
    expect(protocolChanges(shape)).toEqual([
      'RefState is gone from the client',
      'Account fields reordered (now CreatedAt, Id)',
      'ClientStatAppInfo −Version (now Name)',
      'command GET_CLAN_DYN is 15001, was 15000',
      'command CLAN_TAKE_CHEST_RANGE (15013) is gone from the client',
    ]);
  });

  it('ignores a pinned entry an older saved shape never read', () => {
    const shape = copy(PROTOCOL_PIN);
    delete (shape.types as Record<string, unknown>).EventHeader;
    delete (shape.commands as Record<string, unknown>).GET_ACCESS_TOKEN;
    expect(protocolChanges(shape)).toEqual([]);
  });
});

describe('protocolShapeFromMetadata', () => {
  it('reads every pinned type and command from the client', () => {
    const shape = protocolShapeFromMetadata(readIl2CppMetadata(buildMetadata(clientTypes())));
    expect(protocolChanges(shape)).toEqual([]);
    expect(shape.commands.LOGIN_USER).toBe(203);
  });

  it('refuses a read whose anchor is off: LOGIN_USER must be 203', () => {
    const meta = readIl2CppMetadata(buildMetadata(clientTypes((_t, c) => { c.LOGIN_USER = 204; })));
    expect(() => protocolShapeFromMetadata(meta)).toThrow(/LOGIN_USER as 204/);
  });
});

describe('every message client.ts sends is pinned', () => {
  it('matches the numbers in ask()/request()/the login head against PROTOCOL_PIN.commands', () => {
    const src = fs.readFileSync(path.resolve('src/game-protocol/client.ts'), 'utf8');
    const sent = new Set<number>([203]);
    for (const m of src.matchAll(/\b(?:ask|request)\((\d+),/g)) sent.add(Number(m[1]));
    expect(sent.size).toBeGreaterThan(20); // the regex still finds the sends
    const pinned = new Set(Object.values(PROTOCOL_PIN.commands));
    expect([...sent].filter((n) => !pinned.has(n))).toEqual([]);
  });
});

describe('rememberClientProtocol / recheckClientProtocol', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tbcc-protocol-'));
    process.env.GAME_PATCH_FILE = path.join(dir, 'game-patch.json');
    resetPatchStatusMemo();
    resetClientProtocolRetry();
  });
  afterEach(() => {
    delete process.env.GAME_PATCH_FILE;
    resetPatchStatusMemo();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const files = (types: FixtureType[]): Map<string, Buffer> => new Map([[METADATA_PATH, buildMetadata(types)]]);

  it('reports a client that speaks the pin as read', () => {
    rememberClientProtocol('build-a', files(clientTypes()), dir);
    expect(readPatchStatus().readers.protocol).toMatchObject({ ok: true, live: 'build-a' });
  });

  it('reports a changed head as a failed reader that names the change, and keeps it for a recheck', () => {
    rememberClientProtocol('build-b', files(clientTypes((t) => { t.ClientRequestHeader.push('Nonce'); })), dir);
    const st = readPatchStatus().readers.protocol!;
    expect(st.ok).toBe(false);
    expect(st.error).toMatch(/^the live client changed what the scan's login and requests send: ClientRequestHeader \+Nonce/);
    // A restart re-judges the kept shape without a download: still changed.
    resetPatchStatusMemo();
    recheckClientProtocol(dir);
    expect(readPatchStatus().readers.protocol!.ok).toBe(false);
  });

  it('reports a build without metadata as unreadable', () => {
    rememberClientProtocol('build-c', new Map(), dir);
    expect(readPatchStatus().readers.protocol).toMatchObject({ ok: false, live: 'build-c' });
    expect(readPatchStatus().readers.protocol!.error).toMatch(/has no Il2CppData/);
  });
});

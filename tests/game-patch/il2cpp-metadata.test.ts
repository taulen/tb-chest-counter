import { describe, expect, it } from 'vitest';
import { readIl2CppMetadata } from '../../src/game-patch/il2cpp-metadata.js';
import { buildMetadata } from './metadata-fixture.js';

const meta = buildMetadata([
  { ns: 'Game.Proto', name: 'Head', fields: ['Cmd', 'Seq', 'Session'] },
  { ns: 'Game.Proto', name: 'Codes', fields: ['value__', 'LOGIN', 'CLAN', 'NEGATIVE'], constants: { LOGIN: 203, CLAN: 15000, NEGATIVE: -7 } },
  { ns: 'Other', name: 'Head', fields: ['X'] },
  { ns: 'Game.Proto', name: 'Empty', fields: [] },
]);

describe('readIl2CppMetadata', () => {
  it('lists a type\'s fields in declaration order, by namespace and name', () => {
    const m = readIl2CppMetadata(meta);
    expect(m.version).toBe(31);
    expect(m.typeCount).toBe(4);
    expect(m.typeFields('Game.Proto.Head')).toEqual(['Cmd', 'Seq', 'Session']);
    expect(m.typeFields('Other.Head')).toEqual(['X']);
    expect(m.typeFields('Game.Proto.Empty')).toEqual([]);
    expect(m.typeFields('Game.Proto.Missing')).toBeNull();
  });

  it("reads a type's int32 constants, leaving out fields without one", () => {
    const codes = readIl2CppMetadata(meta).int32Constants('Game.Proto.Codes');
    expect(codes && Object.fromEntries(codes)).toEqual({ LOGIN: 203, CLAN: 15000, NEGATIVE: -7 });
    expect(readIl2CppMetadata(meta).int32Constants('Nope.Codes')).toBeNull();
  });

  it('fails loudly on another metadata version or a file that is not metadata', () => {
    expect(() => readIl2CppMetadata(buildMetadata([], { version: 29 }))).toThrow(/version 29 is not the one this reader knows/);
    expect(() => readIl2CppMetadata(buildMetadata([], { magic: 0x12345678 }))).toThrow(/bad magic/);
    expect(() => readIl2CppMetadata(Buffer.alloc(16))).toThrow(/too short/);
  });

  it('refuses a section that runs past the file', () => {
    const cut = meta.subarray(0, meta.length - 8);
    expect(() => readIl2CppMetadata(cut)).toThrow(/runs past the file/);
  });
});

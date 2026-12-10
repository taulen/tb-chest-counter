// A synthetic IL2CPP global-metadata.dat (version 31) holding only the types a
// test names — the layout il2cpp-metadata.ts reads, never game bytes (the repo
// is public). Sections the reader doesn't use are empty.

export interface FixtureType {
  ns: string;
  name: string;
  fields: string[];
  /** int32 constants by field name (an enum's values). */
  constants?: Record<string, number>;
}

const SECTION_COUNT = 20;
const IDX = { string: 2, fieldDefaultValues: 7, fieldAndParameterDefaultValueData: 8, fields: 11, typeDefinitions: 19 };

export function buildMetadata(types: FixtureType[], opts: { version?: number; magic?: number } = {}): Buffer {
  const pool: Buffer[] = [Buffer.from([0])];
  let poolSize = 1;
  const strIndex = new Map<string, number>([['', 0]]);
  const str = (s: string): number => {
    const known = strIndex.get(s);
    if (known !== undefined) return known;
    const at = poolSize;
    const b = Buffer.concat([Buffer.from(s, 'utf8'), Buffer.from([0])]);
    pool.push(b);
    poolSize += b.length;
    strIndex.set(s, at);
    return at;
  };

  const fieldRows: Buffer[] = [];
  const defaultRows: Buffer[] = [];
  const data: Buffer[] = [];
  const typeRows: Buffer[] = [];
  let fieldIndex = 0;
  let dataSize = 0;
  for (const t of types) {
    const row = Buffer.alloc(88);
    row.writeUInt32LE(str(t.name), 0);
    row.writeUInt32LE(str(t.ns), 4);
    row.writeInt32LE(t.fields.length ? fieldIndex : -1, 32);
    row.writeUInt16LE(t.fields.length, 68);
    typeRows.push(row);
    for (const f of t.fields) {
      const fr = Buffer.alloc(12);
      fr.writeUInt32LE(str(f), 0);
      fieldRows.push(fr);
      const c = t.constants?.[f];
      if (c !== undefined) {
        const dr = Buffer.alloc(12);
        dr.writeInt32LE(fieldIndex, 0);
        dr.writeInt32LE(dataSize, 8);
        defaultRows.push(dr);
        const v = Buffer.alloc(4);
        v.writeInt32LE(c, 0);
        data.push(v);
        dataSize += 4;
      }
      fieldIndex++;
    }
  }

  const sections = new Map<number, Buffer>([
    [IDX.string, Buffer.concat(pool)],
    [IDX.fields, Buffer.concat(fieldRows)],
    [IDX.fieldDefaultValues, Buffer.concat(defaultRows)],
    [IDX.fieldAndParameterDefaultValueData, Buffer.concat(data)],
    [IDX.typeDefinitions, Buffer.concat(typeRows)],
  ]);
  const header = Buffer.alloc(8 + SECTION_COUNT * 8);
  header.writeUInt32LE(opts.magic ?? 0xfab11baf, 0);
  header.writeInt32LE(opts.version ?? 31, 4);
  const bodies: Buffer[] = [];
  let off = header.length;
  for (let i = 0; i < SECTION_COUNT; i++) {
    const b = sections.get(i) ?? Buffer.alloc(0);
    header.writeUInt32LE(off, 8 + i * 8);
    header.writeUInt32LE(b.length, 12 + i * 8);
    bodies.push(b);
    off += b.length;
  }
  return Buffer.concat([header, ...bodies]);
}

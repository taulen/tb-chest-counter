/**
 * The game client's IL2CPP metadata (`global-metadata.dat`, packed in the
 * WebGL client's Triumph.data next to data.unity3d): every C# type's name and
 * its fields' names in declaration order, and the int32 constants of a type
 * (an enum's values). That is enough to tell whether the client still speaks
 * the protocol our direct client sends: the game's own protocol types are
 * generated classes (`Rk.Rubens.Generated.*`) whose field order IS the wire
 * order (client-protocol.ts).
 *
 * Only metadata version 31 is read (Unity 2021.3/2022, Nov–Dec 2026); its
 * type-definition layout is fixed (88 bytes). Another version fails loudly
 * rather than guessing a layout — a Unity upgrade is worth a look anyway.
 * Mirrors research/tools/meta.mjs, which found the Dec 10 2026 head change.
 */

const SANITY = 0xfab11baf;
export const METADATA_VERSION = 31;

const SECTIONS = [
  'stringLiteral', 'stringLiteralData', 'string', 'events', 'properties', 'methods', 'parameterDefaultValues',
  'fieldDefaultValues', 'fieldAndParameterDefaultValueData', 'fieldMarshaledSizes', 'parameters', 'fields',
  'genericParameters', 'genericParameterConstraints', 'genericContainers', 'nestedTypes', 'interfaces',
  'vtableMethods', 'interfaceOffsets', 'typeDefinitions',
] as const;
type Section = (typeof SECTIONS)[number];

/** Il2CppTypeDefinition, v31. */
const TYPEDEF_SIZE = 88;
const TD_NAME = 0;
const TD_NAMESPACE = 4;
const TD_FIELD_START = 32;
const TD_FIELD_COUNT = 68; // u16, after method_count and property_count
/** Il2CppFieldDefinition: nameIndex, typeIndex, token. */
const FIELD_SIZE = 12;
/** Il2CppFieldDefaultValue: fieldIndex, typeIndex, dataIndex. */
const FIELD_DEFAULT_SIZE = 12;

export interface Il2CppMetadata {
  version: number;
  typeCount: number;
  /** Field names of the type `namespace.Name`, in declaration order; null when no such type. */
  typeFields(fullName: string): string[] | null;
  /**
   * The constants of the type `namespace.Name` as little-endian int32: name →
   * value. Fields without a constant are left out. Null when no such type.
   */
  int32Constants(fullName: string): Map<string, number> | null;
}

export function readIl2CppMetadata(buf: Buffer): Il2CppMetadata {
  if (buf.length < 8 + SECTIONS.length * 8) throw new Error('global-metadata.dat is too short');
  if (buf.readUInt32LE(0) !== SANITY) throw new Error('not an IL2CPP global-metadata.dat (bad magic)');
  const version = buf.readInt32LE(4);
  if (version !== METADATA_VERSION) {
    throw new Error(`IL2CPP metadata version ${version} is not the one this reader knows (${METADATA_VERSION}) — the client's Unity changed`);
  }
  const sec = {} as Record<Section, { off: number; size: number }>;
  SECTIONS.forEach((name, i) => {
    const off = buf.readUInt32LE(8 + i * 8);
    const size = buf.readUInt32LE(12 + i * 8);
    if (off + size > buf.length) throw new Error(`metadata section ${name} runs past the file`);
    sec[name] = { off, size };
  });
  if (sec.typeDefinitions.size % TYPEDEF_SIZE) throw new Error('metadata type definitions are not 88-byte records');
  if (sec.fields.size % FIELD_SIZE || sec.fieldDefaultValues.size % FIELD_DEFAULT_SIZE) throw new Error('metadata field tables are misaligned');

  const strings = sec.string;
  const str = (idx: number): string => {
    const start = strings.off + idx;
    if (idx < 0 || start >= strings.off + strings.size) throw new Error(`metadata string ${idx} is outside the string pool`);
    const end = buf.indexOf(0, start);
    return buf.toString('utf8', start, end < 0 ? strings.off + strings.size : end);
  };
  const typeCount = sec.typeDefinitions.size / TYPEDEF_SIZE;
  const fieldCount = sec.fields.size / FIELD_SIZE;

  let index: Map<string, number> | null = null;
  const typeOffset = (fullName: string): number | null => {
    if (!index) {
      index = new Map();
      for (let i = 0; i < typeCount; i++) {
        const o = sec.typeDefinitions.off + i * TYPEDEF_SIZE;
        const ns = str(buf.readUInt32LE(o + TD_NAMESPACE));
        const full = ns ? `${ns}.${str(buf.readUInt32LE(o + TD_NAME))}` : str(buf.readUInt32LE(o + TD_NAME));
        if (!index.has(full)) index.set(full, o); // first wins: nested types have no namespace
      }
    }
    return index.get(fullName) ?? null;
  };
  const fieldRange = (o: number): [number, number] => {
    const start = buf.readInt32LE(o + TD_FIELD_START);
    const count = buf.readUInt16LE(o + TD_FIELD_COUNT);
    if (count && (start < 0 || start + count > fieldCount)) throw new Error('a type lists fields outside the field table');
    return [start, count];
  };

  let defaults: Map<number, number> | null = null;
  const defaultData = (fieldIndex: number): number | undefined => {
    if (!defaults) {
      defaults = new Map();
      for (let o = sec.fieldDefaultValues.off; o < sec.fieldDefaultValues.off + sec.fieldDefaultValues.size; o += FIELD_DEFAULT_SIZE) {
        defaults.set(buf.readInt32LE(o), buf.readInt32LE(o + 8));
      }
    }
    return defaults.get(fieldIndex);
  };

  return {
    version,
    typeCount,
    typeFields(fullName) {
      const o = typeOffset(fullName);
      if (o === null) return null;
      const [start, count] = fieldRange(o);
      const names: string[] = [];
      for (let f = 0; f < count; f++) names.push(str(buf.readUInt32LE(sec.fields.off + (start + f) * FIELD_SIZE)));
      return names;
    },
    int32Constants(fullName) {
      const o = typeOffset(fullName);
      if (o === null) return null;
      const [start, count] = fieldRange(o);
      const out = new Map<string, number>();
      const data = sec.fieldAndParameterDefaultValueData;
      for (let f = 0; f < count; f++) {
        const at = defaultData(start + f);
        if (at === undefined) continue;
        if (at < 0 || at + 4 > data.size) throw new Error('a constant points outside the default-value data');
        out.set(str(buf.readUInt32LE(sec.fields.off + (start + f) * FIELD_SIZE)), buf.readInt32LE(data.off + at));
      }
      return out;
    },
  };
}

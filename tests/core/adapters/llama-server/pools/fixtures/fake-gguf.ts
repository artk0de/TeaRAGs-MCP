/**
 * A minimal GGUF v3 file: magic, version, zero tensors and the KV pairs that
 * `readGgufContextLength` reads. No tensor data follows — enough for import
 * validation, never for llama-server.
 */

import { writeFile } from "node:fs/promises";

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
}

function u64(n: number): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
}

function ggufString(s: string): Buffer {
  const bytes = Buffer.from(s, "utf8");
  return Buffer.concat([u64(bytes.length), bytes]);
}

const TYPE_UINT32 = 4;
const TYPE_STRING = 8;

/** `contextLength` undefined → the header declares an architecture but no `<arch>.context_length`. */
export function fakeGgufBytes(o: { contextLength?: number; salt?: string } = {}): Buffer {
  const kv: Buffer[] = [Buffer.concat([ggufString("general.architecture"), u32(TYPE_STRING), ggufString("bert")])];
  if (o.salt !== undefined) {
    kv.push(Buffer.concat([ggufString("general.name"), u32(TYPE_STRING), ggufString(o.salt)]));
  }
  if (o.contextLength !== undefined) {
    kv.push(Buffer.concat([ggufString("bert.context_length"), u32(TYPE_UINT32), u32(o.contextLength)]));
  }
  return Buffer.concat([Buffer.from("GGUF", "ascii"), u32(3), u64(0), u64(kv.length), ...kv]);
}

export async function writeFakeGguf(path: string, o: { contextLength?: number; salt?: string } = {}): Promise<Buffer> {
  const bytes = fakeGgufBytes(o);
  await writeFile(path, bytes);
  return bytes;
}

/** Text form of a vector for a JSON file: base64 of its Float32 values, a quarter of the decimal form's size. */

export function encodeVector(vector: readonly number[]): string {
  return Buffer.from(Float32Array.from(vector).buffer).toString("base64");
}

export function decodeVector(encoded: string): number[] {
  // Copied: a pooled Buffer need not start at a multiple of four bytes.
  return Array.from(new Float32Array(Uint8Array.from(Buffer.from(encoded, "base64")).buffer));
}

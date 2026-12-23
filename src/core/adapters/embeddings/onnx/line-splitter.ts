import { StringDecoder } from "node:string_decoder";

/**
 * Newline framing for one daemon connection; both ends of the socket use one
 * instance per connection.
 *
 * Bytes are decoded here because only a decoder that outlives a chunk can hold
 * back the first half of a multi-byte character cut at a chunk boundary. Each
 * chunk is searched once: a line arriving in pieces is parked and joined when
 * its newline comes, not re-split from the start on every piece.
 */
export class LineSplitter {
  private readonly utf8 = new StringDecoder("utf8");
  /** Pieces of the line still waiting for its newline. */
  private pieces: string[] = [];
  private handler: ((line: string) => void) | null = null;

  onLine(handler: (line: string) => void): void {
    this.handler = handler;
  }

  feed(chunk: Buffer | string): void {
    const text = typeof chunk === "string" ? chunk : this.utf8.write(chunk);
    const lastNewline = text.lastIndexOf("\n");
    if (lastNewline === -1) {
      if (text) this.pieces.push(text);
      return;
    }

    const completed = this.pieces.join("") + text.slice(0, lastNewline);
    const tail = text.slice(lastNewline + 1);
    this.pieces = tail ? [tail] : [];
    for (const line of completed.split("\n")) {
      const trimmed = line.trim();
      if (trimmed) this.handler?.(trimmed);
    }
  }
}

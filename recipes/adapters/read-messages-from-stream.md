---
when:
  - receive JSON messages over a socket, one per line
  - split the output of another process into lines
  - non-English text arrives broken from a background process
  - read text that another process sends through a socket or pipe while it runs
  - a very large answer of a background process takes many seconds to read
when_on_review:
  - the diff adds or changes a data handler of a socket, a pipe or a child
    process output
  - the diff adds or changes code that splits incoming bytes into lines or
    messages
what:
  Decode a byte stream with one StringDecoder per connection and scan each chunk
  once, as DaemonFrameDecoder does; never call toString() on a single chunk
triggers:
  - "data.toString()"
check: "FrameDecoder"
tags: [daemon, performance]
paths:
  - "src/core/adapters/**"
---

# Reading messages from a stream

```ts
import { DaemonFrameDecoder } from "./frame-decoder.js";

const decoder = new DaemonFrameDecoder(); // one per connection
socket.on("data", (chunk: Buffer) => {
  for (const frame of decoder.push(chunk)) handle(JSON.parse(frame));
});
```

The ONNX daemon does the same for lines with `LineSplitter`. When the stream
belongs only to you, `stream.setEncoding("utf8")` solves the first problem too:
Node then keeps the incomplete character for you.

- A chunk can end in the middle of a character. `chunk.toString()` turns both
  halves into replacement characters.
- Do not add each chunk to one string and search that string from the start. The
  cost grows with the square of the message size. Keep the pieces and join them
  when the delimiter arrives.
- A bad message must not end the process: answer that request with an error.

## Why

For one short non-ASCII message 25 of 73 split points corrupted the text. A 128
MB message took 19.5 s to decode and takes 0.125 s now (bd tea-rags-mcp-hr4io).
A malformed message crashed the daemon (bd tea-rags-mcp-bobef).

## Verify

Cut a message with Cyrillic text at every byte and compare the result, as
`tests/core/adapters/duckdb/daemon/frame-decoder.test.ts` does. A test that
sends the message in one piece passes with the broken code.

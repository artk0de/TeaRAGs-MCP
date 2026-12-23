---
when:
  - collect values in an object keyed by variable, method or class names from
    source code
  - indexing crashes with push is not a function on one particular file
  - merge per-name maps from several extracted files
  - collect return types per method name into an object that gets serialized
    later
  - a file drops out of the graph because it has a method called toString
what:
  Create such an object with createIdentifierRecord and read it with
  identifierEntry; never use a plain {} for names that come from source code
triggers:
  - "Record<string, string> = {}"
  - "Record<string, string[]> = {}"
  - "Record<string, readonly string[]> = {}"
  - "LocalBinding[]> = {}"
  - "CallResultBinding[]> = {}"
check: "createIdentifierRecord"
tags: [language, call_graph, walker]
strength: must
paths:
  - "src/core/domains/language/**"
  - "src/core/domains/trajectory/codegraph/**"
  - "src/core/domains/ingest/**"
---

# Records keyed by names from source code

Source code contains methods called `constructor`, `toString` and `valueOf`. On
a plain `{}` those keys already have a value.

```ts
import {
  createIdentifierRecord,
  identifierEntry,
} from "<core>/contracts/identifier-record.js";

const bindings = createIdentifierRecord<LocalBinding[]>();
(bindings[name] ??= []).push(binding);

const known = identifierEntry(bindings, name);
```

- With `{}`, `(bucket["toString"] ??= [])` finds the inherited function and
  `.push` throws, so the file is lost from the graph.
- Reading an absent `constructor` returns `Object`, a false type.
- `record["__proto__"] = v` stores nothing.

Read through `identifierEntry` even when the writer is correct. A record that
crossed a JSON file or a worker boundary is a normal object again.

A `Map` is fine inside one function. The extraction shape needs records because
it is serialized.

The crash came back once in a merge step after the walkers were fixed (f4ce0,
2g2og.28). Verify with a fixture that has a method and a local variable named
`constructor`.

---
when:
  - record one more fact per variable, method or class name found in source code
  - indexing crashes with push is not a function on one particular file
  - combine what several source files declare about the same class or method
    name
  - collect return types of methods or types of fields for the call graph
  - a file drops out of the graph because it has a method called toString
when_on_review:
  - the diff adds or changes an object or Record whose keys are variable,
    method, class or field names from source code
  - the diff adds a merge of such records from several files or after a JSON or
    worker boundary
  - the diff adds a read by a name from source code from bindings, return types
    or field types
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

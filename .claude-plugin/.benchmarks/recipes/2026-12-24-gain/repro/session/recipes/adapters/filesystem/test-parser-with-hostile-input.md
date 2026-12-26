---
when:
  - write a parser for a text file of the user's project
  - read a config or manifest format line by line
  - add tests for a function that takes raw file text
  - a strange file in a repository crashes or hangs the scan
  - support another tool's version or settings file
what:
  Give the test file of a text parser a block `describe("hostile input")` that
  feeds the parser an empty string, a NUL byte and a line of 1_000_000
  characters
triggers:
  - regex: 'export function parse\w+\('
tags: [testing, error_handling]
paths:
  - "src/core/adapters/filesystem/**"
  - "tests/core/adapters/filesystem/**"
---

# Hostile input for a parser

```ts
describe("hostile input", () => {
  it("accepts an empty string", () => {
    expect(parseEditorConfig("").size).toBe(0);
  });
  it("accepts a NUL byte", () => {
    expect(() => parseEditorConfig("root\0= true")).not.toThrow();
  });
  it("accepts a line of 1_000_000 characters", () => {
    expect(() => parseEditorConfig("x".repeat(1_000_000))).not.toThrow();
  });
});
```

The block has this title in every file, so that `vitest -t "hostile input"` runs
all of them. State what the parser returns where that is clear.

## Why

Scanned projects contain broken and generated files. A regular expression that
was fine on normal lines ran for minutes on one minified line.

## Verify

`npx vitest run -t "hostile input"` lists the new parser.

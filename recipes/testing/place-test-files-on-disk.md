---
when:
  - a test has to write files or a database to disk
  - unrelated tests fail when the whole suite runs in parallel
  - check a lint rule or a scanner against sample code
  - test code that creates files in the current working directory
  - a scanner test sometimes finds a mystery file under src
when_on_review:
  - the diff adds or changes a test that creates a file or a database on disk
  - the diff adds or changes a test that lints or scans sample source code
  - the diff adds a test of code that writes relative to process.cwd()
what:
  Write test files into a directory of their own from mkdtemp, or lint text at a
  virtual path, never into src/ or a fixed path under the working directory
tags: [testing, concurrency]
paths:
  - "tests/**/*.test.ts"
---

# Files a test writes

```ts
root = mkdtempSync(join(tmpdir(), "my-feature-"));
// afterEach
rmSync(root, { recursive: true, force: true });
```

- Lint rules need no file:

```ts
const [result] = await eslint.lintText(fixture.source, {
  filePath: join(ROOT, fixture.path),
});
```

This is `tests/eslint-layer-guard.test.ts`; `fixture.path` names a file under
`src/` that does not exist.

- Code that writes relative to the working directory: point `process.cwd` at the
  temporary root for the test and restore it.
- Compare paths after `realpathSync`: on macOS the temporary directory is behind
  a symlink, while the code under test returns canonical paths.

## Why

Several tests scan all of `src/`. While the lint test kept its samples there,
those scanners failed in runs that happened to overlap (bd
tea-rags-mcp-bbo1h.7). Five graph tests shared one spill file under the working
directory and deleted it from under each other (bd tea-rags-mcp-bbo1h.8).

## Verify

`git status --short` is empty during and after the test, and the file passes
when started several times in parallel.

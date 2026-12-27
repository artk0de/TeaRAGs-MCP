---
when:
  - write a script that measures or replays what the indexer does
  - an offline measurement disagrees with a real index run
  - compare two variants of a product step offline, without a full index run
  - write a benchmark script for the chunking or call resolution step
  - the script reports a higher resolution rate than a real index does
when_on_review:
  - the diff adds a script that runs the chunker, a resolver or an indexing step
  - the diff changes an import of product code in scripts/ or benchmarks/
  - the diff changes which files or flags a measuring script feeds to a step
what:
  Build the measured part with the factory production uses, imported from src/,
  never from a copy of its list of steps in the script
triggers:
  - 'from "../build/'
  - 'from "../../build/'
check: "/src/"
tags: [scripts, measurement]
paths:
  - "scripts/**/*.ts"
  - "benchmarks/**"
---

# Scripts that replay production

```ts
const chain = createPythonSymbolResolutionChain(config, mapper);
```

The resolver, the tally script and the oracle script all call this one factory.

1. Find the function that composes the part in `src/`. If the composition is
   inline in a class, extract a factory and let the class call it too.
2. Take the inputs the same way as well: the files the indexer would accept, the
   project's own flags. A script that walked every file measured a group the
   product never indexes (commit efb8dfc4f).
3. Import from `src/`. Scripts run through `tsx`. Type checking in CI happens
   before the build, so an import from `build/` fails there while it passes
   locally (commit ced48f3b4).

One exception: a script that talks to the running graph daemon loads its client
from `build/`, because the daemon compares build fingerprints (bd
tea-rags-mcp-2m83f.31).

## Why

Two scripts held copies of the Python resolution chain. A step was added to the
product and to one copy. The other script went on printing verdicts, all of them
void: 552 sites of drift on one project (bd tea-rags-mcp-3yxmy).

## Verify

Compare one number with a real run on a small project before trusting the rest,
and test that the script's composition equals what the factory returns.

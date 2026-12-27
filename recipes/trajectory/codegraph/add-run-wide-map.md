---
when:
  - resolution needs a fact declared in another file of the project
  - calls in the edited file itself resolve wrong after a small incremental run
  - a call is linked to a class of the same name written in another language
  - a language resolver needs every declaration of one kind from the whole
    project
  - full index links calls right, incremental update loses facts from files not
    parsed
when_on_review:
  - the diff adds a field to CodegraphRunState or changes its absorb method
  - the diff adds a CallContext field filled from facts of several files
  - the diff changes the key or the merge rule of a map in CodegraphRunState
what:
  Register a new run-wide map in RUN_GLOBAL_MAP_PERSISTENCE, split it by
  language family when its key is a bare name, and hand it to resolvers through
  resolverInputChannels
tags: [call_graph, incremental, language]
paths:
  - "src/core/domains/trajectory/codegraph/symbols/**"
---

# A project-wide fact for the resolvers

An incremental run walks only the changed files, while the symbol table covers
the whole project. A map built from the walked files alone gives wrong targets,
not just fewer.

1. Extract the fact per file and merge it in `CodegraphRunState#absorb`
   (`run-state.ts`).
2. Register the field in `run-global-map-registry.ts`:

   ```ts
   returnTypes: { policy: "hydrate", sliceField: "functionReturnTypes" },
   ```

   `hydrate` stores the slice of each file and loads it for files the run did
   not walk. `batchOnly` needs its reason in the entry.

3. A map keyed by a class or method name lives in a `LanguageFamilyRecord`.
   Resolution reads the caller's part (`ancestorsFor(language)`), never the
   merged view, which is for diagnostics.
4. Add the channel to `resolverInputChannels` in `resolution-runner.ts`. The
   runner builds the call context in two places and both spread it.

What happened without each step:

- Not stored: every `SomeService.call` landed on the shared mixin, 200 of 200
  sampled edges, while the resolve rate stayed at 1.0 (znxg8).
- Not split: a TypeScript `Error` answered `super` of a Ruby `Error` (nbf8q).
- Not handed over: production ignored for two months a channel that both
  measuring scripts used.

Stored slices exist only after the next `--force-enrichments codegraph`. Verify
that a one-file run and a full run give the same edges.

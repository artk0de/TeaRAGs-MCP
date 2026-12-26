---
title: Adding a Linter Adapter
sidebar_position: 5
---

# Adding a Linter Adapter

A linter adapter carries [declared boundaries](/usage/advanced/boundaries) into a
project's own linter. Nothing outside an adapter knows which linter it serves, so
adding one does not touch the detector, the policy or the CLI commands.

1. **Implement the port**, `BoundaryLinterAdapter` in
   `src/core/contracts/types/boundary-linter.ts`, under
   `src/core/adapters/boundary-linters/<linter>/`. Its doc comments are the
   contract. The parts that are easy to get wrong: `detect`, `readRenderFacts`
   and `render` run no project code, `render` is a pure function of its
   arguments, and a rule the linter cannot express is named in `inexpressible`,
   never dropped. `detect` and `readRenderFacts` also get `ownsFile`, which says
   whether a declared layer owns a file: use it if your linter has configs per
   directory, so that one over no owned file does not count. Compile layer globs with `boundaryGlobPattern` and
   `boundarySlicePattern` from `src/core/primitives/boundaries/`, and treat
   policy text as untrusted when you embed it in generated code.
2. **Keep the generated files in `.tea-rags/generated/`.** That directory is
   what users commit and exclude from formatters. An adapter whose rules must
   live in a file users edit keeps everything there that it does not own.
3. **Implement `importRules`** even when the linter has nothing to import:
   return a rule set with no layers and list what you could not translate in
   `untranslated`.
4. **Run the contract suite.** Call `describeBoundaryLinterContract` from
   `tests/core/adapters/boundary-linters/boundary-linter-contract.ts` with a
   harness for your linter; `eslint/contract.test.ts` next to it is the worked
   example. Leave out `createInexpressibleCase` if the linter expresses every
   rule.
5. **Prove that the rules are enforced.** The harness member `reportsImport`
   runs your real linter over one import, and the suite asks it every case of
   `BOUNDARY_POLICY_CASES`, so a rendered rule that enforces nothing fails. The
   semantics to reproduce:
   - the first matching layer owns a file, and a file no layer owns is not
     judged;
   - slices of an `isolated` layer must not import each other;
   - a `typeOnly` permission allows a type-only import and forbids a runtime one;
   - an exception lifts the breach it covers, in its own rule set only;
   - a domain file judges only imports with both ends under its `root`;
   - an import must pass every rule set that covers it: the strictest wins.
6. **Register it.** Export the adapter from
   `src/core/adapters/boundary-linters/index.ts` and add it to the
   `BoundaryLinterRegistry` built by `loadBoundaryLinters` in
   `src/core/api/internal/ops/boundary-linter-ops.ts`.
7. **Update the boundaries page.**
   [Declared boundaries](/usage/advanced/boundaries) says that ESLint is the only
   linter adapter.

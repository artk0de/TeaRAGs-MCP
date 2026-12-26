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
   never dropped. Compile layer globs with `boundaryGlobPattern` and
   `boundarySlicePattern` from `src/core/primitives/boundaries/`, and treat
   policy text as untrusted when you embed it in generated code.
2. **Run the contract suite.** Call `describeBoundaryLinterContract` from
   `tests/core/adapters/boundary-linters/boundary-linter-contract.ts` with a
   harness for your linter; `eslint/contract.test.ts` next to it is the worked
   example.
3. **Register it.** Export the adapter from
   `src/core/adapters/boundary-linters/index.ts` and add it to the
   `BoundaryLinterRegistry` built by `loadBoundaryLinters` in
   `src/core/api/internal/ops/boundary-linter-ops.ts`.

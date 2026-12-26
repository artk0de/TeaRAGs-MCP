---
when:
  - exempt entry points or contract directories from an architecture check
  - an architecture finding is false for wiring files or shared types
  - two architecture reports disagree about the same dependency
  - treat wiring modules or shared base packages leniently in layering checks,
    any repo
  - architecture report flags normal code in projects whose folder names it does
    not know
when_on_review:
  - the diff makes an architecture check skip or relax findings for some modules
  - the diff adds or changes a component role such as entry or foundation
  - the diff adds a check that judges dependencies between components
what:
  Derive a component's role from the graph, as entryFacade and
  measureLayeringFoundationComponents do; never from a list of directory names
triggers:
  - '"contracts"'
check: "measureLayeringFoundationComponents"
tags: [call_graph, architecture]
paths:
  - "src/core/domains/trajectory/codegraph/symbols/boundary-diagnostics/**"
  - "src/core/domains/trajectory/codegraph/component-geometry/**"
  - "src/core/domains/trajectory/codegraph/temporal/**"
  - "src/core/api/internal/ops/**"
---

# The role of a component

The detectors run on any repository. `contracts`, `bootstrap` and `src/index.ts`
are names of this one.

| Role                    | Measured as                                                 | Read from                             |
| ----------------------- | ----------------------------------------------------------- | ------------------------------------- |
| Entry, composition root | module facade that nothing imports                          | `ArchitectureComponent.entryFacade`   |
| Foundation              | no outgoing dependency, only abstract types, enough of them | `measureLayeringFoundationComponents` |
| Wiring table            | fan-out that the project's distribution does not explain    | `ComponentGraph.compositionTables`    |

1. Read the existing mark first; `component-graph.ts` sets it once for all
   detectors.
2. For a new role, state the property that makes the finding false, then measure
   that property. Take a limit from the project's distribution, not a constant.
3. Give the full report and the diff review the same predicate.
4. A component the measurement misses stays unmarked. Do not patch it with a
   name.

The diff review once looked for a `contracts` path segment while the full report
measured the same thing, so they judged one edge in two ways (89k7k.35.11). A
list of entry paths let `src/index.ts` own 105 files and hide the real cycles
(r8hme.52.4).

Verify on a fixture with neutral directory names (`a/`, `b/`): the role must
still be found.

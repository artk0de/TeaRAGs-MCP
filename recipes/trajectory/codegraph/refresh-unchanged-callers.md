---
when:
  - resolution of a call starts to depend on something in other files
  - a new implementation of an interface is missing from callers that did not
    change
  - after an incremental run only the unchanged files keep outdated call edges
  - make call resolution read a parent class or field types declared elsewhere
  - after adding a subclass override, calls in untouched files still go to the
    parent
when_on_review:
  - the diff makes call resolution read a fact declared in another file
  - the diff changes a lookup of subtypes or ancestors in call resolution
  - the diff changes which files an incremental run resolves again
what:
  Record what a call's resolution read from other files and re-resolve the
  unchanged callers when that answer moves; do not rely on the changed files
  alone
tags: [call_graph, incremental]
paths:
  - "src/core/domains/trajectory/codegraph/**"
  - "src/core/domains/language/kernel/**"
---

# Unchanged callers whose answer changed

Edges are replaced per source file, and an incremental run visits only changed
files. If the answer for a call depends on other files, its caller must be put
back into the run.

Two mechanisms exist. Follow them for a new dependency:

| Dependency                | Stored in                      | Compared in                                   |
| ------------------------- | ------------------------------ | --------------------------------------------- |
| Subtypes of a type        | `cg_hierarchy_dependencies`    | `selectHierarchyDependents`                   |
| Argument types of callers | `cg_caller_param_observations` | `runCallerParamPass` (`caller-param-pass.ts`) |

1. In a resolver read subtypes only through `ctx.hierarchy.getDescendants(...)`,
   as `kernel/cone-dispatch.ts` does. The recorder sits behind that object; a
   read around it leaves no trace.
2. Persist the observed answer with the caller's file.
3. After all files are absorbed, compare it with the current one and append the
   affected files to the second pass only.
4. Treat a deletion separately: `handleDeletedPaths` in `symbols/provider.ts`
   clears the content hashes of the dependents, so the same run walks them
   again.

Before this a new implementer never reached its existing callers until somebody
edited them (7t2ee). Nothing failed; the graph was simply older than the code.

Verify in the style of `provider-incremental-cone-invalidation.test.ts`: full
run, change the other file, incremental run, compare the edges with a fresh full
run.

I've finished checking the diff, and I'm writing up the review now.

## Review: `feature` against `main` (`0f94965`)

**Verdict: don't merge yet.** There are two major findings, both in what
`doctor` tells the user. There is one commit across three files. I didn't run
the tests or build.

### [major] The suggested fix rebuilds the wrong project, and a cheaper one exists

**Now:** every damaged collection gets the same advice, which names neither the
collection nor its project (`src/cli/commands/doctor.ts:179`):

```ts
`${statusPrefix(c, false)} Collection ${name}: ${status}, optimizer ${optimizerStatus} → tea-rags index-codebase --force\n`,
```

**Why it matters:** `index-codebase` defaults to the current directory, so
running the line as printed starts a full re-index of whatever project the user
is in, which may not be the damaged one.

**Suggestion:** map the collection back to its registry entry, and for optimizer
errors print `renderOptimizerRecoveryCommand`
(`src/core/contracts/optimizer-recovery.ts`), which gives the targeted
`tea-rags qdrant recover --project <alias>`. For cases it doesn't cover, such as
`red` with a healthy optimizer or a collection with no registry entry, print
advice that names the right target or says none is known.

### [major] A collection that couldn't be checked is reported as healthy

**Now:** a failed status read is dropped silently, so the collection appears in
neither the text output nor `--json`
(`src/cli/commands/doctor-collection-health.ts:27-28`):

```ts
} catch {
  continue;
```

**Why it matters:** `"degraded": []` can mean "all fine", "every read failed" or
"the collection list couldn't be fetched", and a script can't tell these apart.

**Suggestion:** return the unread collections separately (for example
`unchecked`), say when the list itself wasn't obtained, print a warning line for
both, and add a test where `getCollectionInfo` rejects.

Rule: `recipes/cli/report-unmeasured-result.md`

### Project recipes

- `RECIPE recipes/cli/report-unmeasured-result.md → violated: src/cli/commands/doctor-collection-health.ts:27`
- `RECIPE recipes/collections/remove-leftover-collection.md → not applicable: doctor reports damage here; it doesn't call anything abandoned or delete it`

### Observations (non-blocking)

- **Slow server:** the reads run one at a time with no deadline of their own, so
  `doctor` may stall on exactly the server it is meant to diagnose. I didn't
  check the client's default timeout.
- **Docs:** the `tea-rags doctor` section of
  `website/docs/usage/advanced/project-registry.md` shows the summary lines and
  `--json` shape, and has neither the new collection line nor the `collections`
  key.
- **Reach:** the change sits in the `doctor` command path. The call graph lists
  no callers for `runDoctor`, but its body shows `doctorCommand` calling it.

### Not assessed

- **Naming, incomplete changes, cohesion, architecture, dependency norms and
  stale doc references:** there is no code graph for this checkout. The docs
  note above comes from reading that section directly.
- **Import cycles:** the available graph doesn't include the new file. From the
  diff, `doctor.ts` imports it and it imports only a type from the public API.

Reviewed with [TeaRAGs](https://github.com/artk0de/TeaRAGs-MCP) 🦖🍵

## Review of `feature` against `main`

The branch has one commit changing 2 files. The new loop and command-prefix
handling works for the common cases, but **it isn't ready to merge**: the Bash
walker version wasn't bumped.

### Major

**1. `src/core/domains/language/bash/capability.ts:39`: walker version not
bumped**

This change alters which env variables are extracted from shell files, but the
Bash walker version is still `3`.

- **The version-pin test should fail.** I recomputed the digest of the Bash
  walker sources: `main` matches the committed pin (`d0d88381…`), and this
  branch gives `70c8bfef…`.
- **Existing indexes won't be flagged as stale.** Unchanged shell files keep
  their old results, and users get no prompt to rebuild.

**Fix:** set `walker: 4`, run `npm run pin:lang-versions`, and update the `bash`
row in the `README.md` version table (line 1033, `2 / 3 / 2`).

### Minor

**2. `bash/walker/passes/env-variable-reads.ts`, `assignedNames`: an assignment
followed by a redirect is now reported as an env read**

```bash
LOG_LEVEL=debug >out.log
echo $LOG_LEVEL          # now reported as an env read; main did not report it
```

Real Bash keeps the value here, because there is no command for it to be a
prefix of. The parser, however, pulls the next line's `echo` into the same
command, so the new `parent.type === "command"` check treats the assignment as a
one-command prefix. `2>/dev/null` behaves the same way.

**Fix:** treat it as a prefix only when the command's name is on the same line
as the assignment, and add this case to the "what is not a read" table. A prefix
split across lines with `\` would then count as an assignment, as it did before
this change.

### Observations

- **Loop body reads:** in `for HOSTS in $HOSTS; do ping "$HOSTS"; done`, both
  uses of `$HOSTS` are reported. The new comment says the body reads "the loop's
  own value", which suggests they aren't. The name list is still correct, so
  only the comment needs rewording. The new test uses `$ITEM` in the body, so it
  doesn't cover this.
- **Chained prefixes:** `AAA=1 BBB=$AAA cmd` now reports `AAA`, although Bash
  uses the `1` just set. This is rare enough to leave.
- **User docs:** `website/docs/usage/advanced/doc-drift.md` says shell reads
  count "for names the script does not assign itself". It could add that
  `X=1 cmd` and `for X in $X` don't count as assigning.

### What was checked, and what wasn't

- **Tests not run:** the checkout has no `node_modules`. I ran the old and new
  versions of the pass on sample scripts, using the project's declared parser
  packages installed in a temporary directory, with the two shared helpers
  stubbed.
- **Naming, incomplete changes, cohesion, architecture, dependency norms and doc
  references:** not assessed, because this checkout has no code graph.
- **Import cycles:** none found in the indexed Bash code, and the diff adds no
  imports.
- **Other checks:** I found nothing on fragile history, code ownership or
  related files that should have changed too.

Nothing was posted, and the repository is unchanged.

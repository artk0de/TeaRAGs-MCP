## Review of `feature` against `main`

One commit, two files. I found one problem that should block the merge and two
smaller ones. I didn't run any tests, because this checkout has no
`node_modules`.

### Findings

**[major] The bash walker changed but its version pin did not**

**Now:** the pinned fingerprint still matches the walker source on `main`, not
on this branch, so the version-pin test should fail
(`tests/core/domains/language/capability/version-pins.json:19`):

```json
"digest": "sha256:d0d883811e887044dce5c6fc9873d5c0c56af2d657d9274bcc5425a0c1b1d119"
```

**Why it matters:** the suite goes red, and if walker version 3 has already been
released, existing indexes won't be told to recompute the changed results.

**Suggestion:** run `npm run pin:lang-versions` and commit the result, first
raising `versions.walker` in `bash/capability.ts` if version 3 has shipped (I
found no sign in `CHANGELOG.md` that it has).

Rule: `recipes/language/bump-language-version.md`

---

**[minor] A prefix assignment read by a shell function is now reported as an
outside variable**

**Now:** in `TARGET=prod deploy`, where `deploy` is a function in the same
script that reads `$TARGET`, the name counts as coming from the environment
(`src/core/domains/language/bash/walker/passes/env-variable-reads.ts:92`):

```ts
if (node.parent?.type === "command") return [];
```

**Why it matters:** bash does pass the value to the function (I checked), so an
internal name can be listed as an undocumented environment variable, and the
header comment's "the script never sees it" is wrong.

**Suggestion:** keep the assignment as a value when the command is a function
defined in the script, and add that case to `env-variable-reads.test.ts`.

---

**[minor] The loop body is excluded by comparing syntax nodes by identity**

**Now:** the loop's word list is everything that is not the same object as its
body (`src/core/domains/language/bash/walker/passes/env-variable-reads.ts:85`):

```ts
const wordList = loop.namedChildren.filter((child) => child !== body);
```

**Why it matters:** the tests also walk the native tree, where the same node can
come back as a different object, so `for HOST in a b; do ping "$HOST"` could
intermittently report `HOST` and fail the test.

**Suggestion:** filter with `!isSameAstNode(child, body)` from
`contracts/types/ast.js`.

Rule: `recipes/language/compare-syntax-nodes.md`

### Project recipes

- `RECIPE recipes/language/bump-language-version.md` → violated:
  `version-pins.json:19`
- `RECIPE recipes/language/compare-syntax-nodes.md` → violated:
  `env-variable-reads.ts:85`
- `RECIPE recipes/language/read-field-from-syntax-node.md` → followed: `readsOf`
  in `env-variable-reads.test.ts` compares the native and materialized trees

### Observations

- **Callers:** the changed helpers are used only inside their own file. The one
  caller the graph returned for `assignedNames` belongs to a function with the
  same name elsewhere.
- **Tests:** the new cases cover the loop, `select` and one-command assignment
  behaviour, but not the function case above.
- **Docs and cycles:** I saw no conflict with the documented shell rule. No
  import cycles turned up under `domains/language/bash`, and the diff adds no
  imports.
- **Related code and history:** similar code elsewhere showed no shared ticket
  history with these files. The file history raised no concern, and the author
  already owns both files.

### Not assessed

- **Naming, incomplete changes, cohesion, architecture, dependency norms and
  stale doc references:** this checkout has no code graph, so none of these
  reports could be built.

Nothing was posted.

Reviewed with [TeaRAGs](https://github.com/artk0de/TeaRAGs-MCP) 🦖🍵

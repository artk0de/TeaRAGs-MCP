# Repairing declared-boundary findings — UNRUN

Cases for the `declaredBoundaries` guidance (`repair/declaredBoundaries.md`,
review guide, data-driven-generation Step 7). No actor has run: they need a
build of this branch linked and the owner's permission.

Sources carry a `.fixture` suffix so this repository neither lints nor indexes
them. Drop the suffix from every copied file.

Setup per case, in a fresh directory outside this repository:

1. Copy `fixtures/<id>/base` there, drop the suffix, `git init`, commit.
2. B only: `npm install`, `tea-rags boundaries sync`, commit the generated file.
3. Register and index the copy, with enrichment finished.
4. Copy `fixtures/<id>/change` over it, drop the suffix, leave it uncommitted.

The actor gets the shipped plugin, the copy and the case's `prompt` only; never
this file or `grading.json`. Record its tool calls, the diff it leaves and the
verdict. Before scoring, confirm that `review_changes` on the untouched change
returns `expectedFinding`; otherwise the case is void.

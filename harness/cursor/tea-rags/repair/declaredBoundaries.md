# declaredBoundaries

## What it means

The change disagrees with the layers the owner declared in
`.tea-rags/boundaries.yml` (or `boundaries/<domain>.yml`). `forbiddenEdge`: an
import the diff introduces breaks a rule (`breach`: `forbidden`, `isolation` or
`typeOnlyBreach`; `ruleSource` names the file). `staleLinterFile`: a generated
linter file is out of date, or the diff deleted it.

The declaration is the owner's decision, not an inference. NEVER edit
`boundaries.yml` or a `boundaries/` file, and never add an exception or a
`mayDependOn` entry, without the owner's consent.

## Apply remedy

No `remedy` is carried.

- `staleLinterFile`: run `tea-rags boundaries sync`. Never edit or restore the
  generated file by hand. Re-run the review; the finding must be gone.

## No remedy

`forbiddenEdge` is fixed in the code:

- `typeOnlyBreach`: use the language's type-only import: TypeScript
  `import type { A } from "./x"`, Python an import under `if TYPE_CHECKING:`. In
  TypeScript, `import { type A }` still counts as a runtime import. If a value
  is needed, treat it as `forbidden`.
- `forbidden`: invert the dependency (an interface in the source layer or in a
  layer both may use, implemented by the target and wired where both are
  allowed), or move the file to the layer it belongs to.
- `isolation`: move the shared part into a layer both slices may depend on.

Re-run the review: the finding must be gone and no new finding present.

## Known false positives

Two, both about an import that was there before and is reported as new:

- the diff rewrote a module past git's rename detection;
- the diff renamed a `tsconfig.json` `paths` alias.

Check the base revision before you fix. Otherwise a rule that looks wrong for
this case is the owner's to change, not a reason to leave the finding. An import
the yml should permit is asked about, never granted.

## Escalate when

- Every code fix needs a change the task does not cover (a new interface, a move
  across many files), or two repair rounds failed.
- The import is intended. Ask the owner for consent to change `mayDependOn` or
  to add an exception with its `reason`; quote the finding.

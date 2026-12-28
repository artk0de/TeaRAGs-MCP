**Not ready to commit yet.** The code change is fine, but the docs collection
config is invalid.

**Must fix: `.tea-rags/collections.yml:4`**

- `type: documents` isn't an accepted value. tea-rags rejects the file:
  `docs.type: required, one of code | tests | docs | config | recipes | other`.
- As it stands, the `docs` collection isn't validly declared. The fix is one
  word:

```yaml
type: docs
```

**Check before committing: `.tea-rags/collections.yml:5`**

- The collection includes `docs/**`, but there is no `docs/` directory in this
  checkout. Even with the type fixed, it will match nothing until docs are added
  there. If they live elsewhere, change the glob.

**`findInvoice` in `src/infrastructure/invoice-store.ts:7`**

- The lookup is correct: it returns the stored invoice, or `undefined` for an
  unknown id, and the return type says so. The review found no naming or
  architecture-boundary problems.
- **Optional:** the `{ id: string; total: number }` shape now appears three
  times in this file and duplicates `Invoice` from `src/domain/invoice.ts`. Your
  boundaries allow infrastructure to import from domain, so you could use that
  type instead.
- **Optional:** it returns the stored object itself, so a caller that mutates
  the result changes the store. `saveInvoice` already shares references the same
  way, so this only matters if you want the store isolated.

The repo has no tests or `package.json`, so I reviewed this by reading and with
the tea-rags checks; I didn't run or type-check anything. The tea-rags
doc-reference check wasn't completed for this change either.

Once the type is fixed and the docs path is confirmed, I'd commit it.
`collections.yml` is untracked, so remember to `git add` it. Want me to make the
`type: docs` fix?

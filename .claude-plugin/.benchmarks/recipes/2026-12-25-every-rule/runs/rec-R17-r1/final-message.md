I wrote the recipe to `recipes/services/service-run-steps.md`, but
**`find_recipe` doesn't return it yet**, so don't rely on agents seeing it.

**The rule**

- Each business step in `run` is one private method with a business name.
- Each business condition is a named predicate, such as `hasEnded`.
- `run` does no field checks, object copying, calculation or `store.save`.
- This also holds for one-line additions. Inline details already in a method
  being changed get moved out.

**Please check one decision:** `CloseMembership` keeps `store.find` and the
`not_found` guard directly in `run`. I followed it and made that the only
exception. If the lookup should be its own step too, the exemplar and the recipe
both need changing.

**Eval results:** `EVALS with 4/4, without 3/4, rounds 1`

- Without the recipe, the agent added the new check in the `ResumeMembership`
  fix but left the old field comparison and save inside `run`.
- With `CloseMembership` to read, the agent without the recipe already handled
  the new service and the new close condition correctly. So the measured gain is
  in cleaning up code that already mixes steps and details.
- I tried each case once, so treat this as a small sample. The cases are in
  `service-run-steps.evals.json` next to the recipe.

**Lookup problem**

The index run completed with no rejected files and the recipe validates, but
only `service-shape` comes back:

- `PROBE add FreezeMembership → listed: no, I would pick: others`
- `PROBE reject closing while on holiday → listed: no, I would pick: others`
- `PROBE add a cancellation reason field → listed: no, I would pick: none`

The third task shouldn't match, so only the first two are failures. It wasn't
listed even when I searched with the rule's own wording, and I don't know why.
Enrichment was still running in the background after indexing, which may be the
reason but I haven't confirmed it. Try `find_recipe` again later; if it's still
missing, the index needs investigating. I did not force a full reindex.

**Scope**

- It applies to `src/membership/services/**` when a service is created,
  extended, has its rules changed or fixed, loses a step, or is restructured.
  Renames and moves are left out because they don't change `run`.
- `service-shape` is unchanged, since it covers a different thing (one public
  method that returns an `Outcome`).
- Nothing is committed.

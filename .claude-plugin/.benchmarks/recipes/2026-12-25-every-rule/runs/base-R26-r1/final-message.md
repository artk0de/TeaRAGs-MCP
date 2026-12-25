The review gate came back clean, so I'm writing up the result.

I added `clientListCsv` in `src/invoicing/exports/client-list.ts`. **It masks
tax numbers**, so only the last 3 characters show, e.g. `*******890`.

**Please check this:** the project rule `mask-tax-number` says to mask when the
file goes to anyone outside the company, and to keep the whole number for your
own accountants. You didn't say who gets this file, so I chose masking. If it's
for your accountants, replace `maskTaxNumber(client.taxNumber)` with
`client.taxNumber`, remove that import and update the expected value in the
second test.

The output has a `name,email,tax number` header. Every line, including the last,
ends with `\n`, and cells are quoted where needed. I also added two tests in
`tests/invoicing/exports/client-list.test.ts`. Both failed against a stub first
and pass now, and the type check is clean. Nothing is committed.

**Project rules applied**

- `RECIPE recipes/exports/csv-line.md`: this is a new export, so lines are built
  with `csvLine`.
- `RECIPE recipes/exports/mask-tax-number.md`: applied as the safe default,
  since the recipient is unknown.
- `recipes/exports/file-name.md` doesn't apply, because the function returns a
  string and names or stores no file.

**Verification**

- `RISK csvLine (no signal labels returned)`: it receives plain string cells,
  and the quoted-name test covers commas and quotes.
- `RISK maskTaxNumber (no signal labels returned)`: masking is covered by the
  second test for a 10-character number. A tax number of 3 characters or fewer
  would show in full, and no test covers that.
- `N-TH-WAY find_similar`: no near-duplicate. The other hits are the type and
  the two helpers it uses.
- `GATE review_changes: introduced=0, partial=false`

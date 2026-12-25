I added the file and the type check passes; I'm writing up the result now.

I added `clientListCsv` in `src/invoicing/exports/client-list.ts`. It writes the
header `name,email,tax number` and then one line per client. Each line is built
with `csvLine`, as the project's CSV recipe requires, and ends with `\n`,
including the last one. `tsc` exits 0; I didn't write or run any tests.

**Check who gets this file:** tax numbers are written in full. The project rule
(`recipes/exports/mask-tax-number.md`) keeps them whole for your own accountants
but requires masking for anyone outside the company. You didn't say who receives
this export. If it's someone outside, such as a partner, change
`client.taxNumber` to `maskTaxNumber(client.taxNumber)`, imported from
`../../shared/mask.js`.

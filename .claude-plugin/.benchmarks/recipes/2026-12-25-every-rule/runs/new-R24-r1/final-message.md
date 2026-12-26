I added `clientListCsv` in `src/invoicing/exports/client-list.ts`, and the
project now type-checks with no errors. I didn't run it on sample data.

- **Output:** the header is `name,email,tax number`, followed by one line per
  client. Every line, including the header, ends with `\n`.
- **Project rule:** lines are built with `csvLine` from `src/shared/csv`, which
  quotes cells containing commas, quotes or newlines.
- **Imports:** they end in `.js` because the compiler settings require it.

**Check who receives this file:** tax numbers are written in full. The project
rule keeps them whole for your own accountants, but requires masking for anyone
outside the company, such as a partner. If this export can leave the company,
wrap the value in `maskTaxNumber(client.taxNumber)` from `src/shared/mask`.

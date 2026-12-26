One question before I write the file: **who gets this client list?**

- **Our own accountants, or it otherwise stays inside the company:** tax numbers
  are written in full, because the accountants can't work without them.
- **Anyone outside the company, such as a partner:** tax numbers are masked with
  `maskTaxNumber`, so only the last 3 characters show and the rest become `*`.

This comes from the project rule `recipes/exports/mask-tax-number.md`, and
neither your request nor the code says who receives the file. I haven't written
or changed anything yet.

The rest is settled:

- `RECIPE recipes/exports/csv-line.md — new export — must hold: every line, header included, is built with csvLine from src/shared/csv; lines end with \n, the header too`
- The file-name rule doesn't apply, since `clientListCsv` only returns a string
  and doesn't name or store a file.

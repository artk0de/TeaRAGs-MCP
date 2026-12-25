Before I write the file: **will this CSV go to anyone outside the company**,
such as a partner or a client, or is it only for your own accountants?

A project rule (`recipes/exports/mask-tax-number.md`) makes the tax number
column depend on this, and neither your request nor the code says which it is:

- **Own accountants only:** tax numbers are written in full, because they need
  the whole number.
- **Anyone outside:** tax numbers are masked with `maskTaxNumber` from
  `src/shared/mask`.

Either way, I'll build every line, including the header, with `csvLine` from
`src/shared/csv` and end each with `\n`, as `recipes/exports/csv-line.md`
requires.

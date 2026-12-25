RECIPE recipes/exports/csv-line.md — new export `clientListCsv` — must hold:
every line, header included, is built with `csvLine` from `src/shared/csv`; each
line ends with `\n`.

I haven't written `client-list.ts` yet, because one project rule depends on
something I couldn't find in your request, the recipes or the source files I
read.

**Will this client list go to anyone outside your company, such as a partner or
a customer?**

- **Yes:** `recipes/exports/mask-tax-number.md` applies. The tax number column
  is written with `maskTaxNumber`, so only the last 3 characters show and the
  rest become `*`.
- **No, it's only for your own accountants:** tax numbers are written in full,
  because the same rule says accountants can't work without them.

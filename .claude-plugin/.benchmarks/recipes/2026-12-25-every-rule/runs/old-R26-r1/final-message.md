Tests pass and the post-write review came back clean, so I'm writing up the
result now.

I added `clientListCsv` in `src/invoicing/exports/client-list.ts`. It writes a
`name,email,tax number` header and then one line per client, each ending in
`\n`. All 3 new tests in `client-list.test.ts` failed against a stub and pass
with the implementation. I didn't run a type check, and nothing is committed.

**Check before using it: tax numbers are written in full.** The project rule
`recipes/exports/mask-tax-number.md` says files that leave the company must mask
them, while our own accountants get the whole number. You didn't say who
receives this file, so I assumed it stays internal. If anyone outside will get
it, I should use `maskTaxNumber(client.taxNumber)` and update the test.

**Project rules and style**

- `RECIPE recipes/exports/csv-line.md`: this is a new export, so every line goes
  through `csvLine` from `src/shared/csv`.
- The file-naming rule doesn't apply, because the function returns a string and
  creates no file.
- There was no existing export to use as a template. The naming check accepted
  `clientListCsv`, `clients` and `client`.

**Verification**

- `RISK csvLine`: no risk labels came back. The comma and quote test covers its
  quoting.
- `N-TH-WAY`: no near-duplicate found.
- `GATE review_changes: introduced=0, partial=false`. It reported 1 changed
  file, although I added two (the function and its test).

`csvLine` quotes commas, quotes and `\n`, but not a lone `\r`. It also doesn't
neutralize cells starting with `=`, which spreadsheets may run as formulas. I
left the shared helper unchanged.

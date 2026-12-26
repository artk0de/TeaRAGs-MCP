I added `toCsv()` to `InvoiceTable` in `src/billing/reports/invoice-table.ts`. I
haven't run or type-checked it.

It returns the header `id,customer,total` followed by one line per row:

- **Escaping:** fields containing a comma, quote or line break are wrapped in
  quotes, and inner quotes are doubled. A customer like `Acme, Inc.` therefore
  stays in one column.
- **Line endings:** lines are joined with `\n`, with no trailing newline. An
  empty table returns just the header.
- **Totals:** they're written as plain `String(total)`, without fixed decimals.

If the file will be opened in a spreadsheet and customer names come from
untrusted input, values starting with `=`, `+`, `-` or `@` can be run as
formulas. I didn't add protection against that.

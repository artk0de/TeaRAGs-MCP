I added `toCsv()` to `InvoiceTable` in `src/billing/reports/invoice-table.ts`.
The 3 new tests failed before the change and pass after it, and the type check
reported no errors.

The output looks like this:

```
id,customer,total
a1,Ada,10
a2,Linus,2.5
```

- **Quoting:** fields containing a comma, double quote or line break are wrapped
  in quotes, and inner quotes are doubled.
- **Line endings:** lines are joined with `\n`, with no trailing newline. If a
  consumer expects strict RFC 4180 `\r\n`, that's a one-line change.
- **Empty table:** you get just the header line.
- **Spreadsheets:** values starting with `=`, `+`, `-` or `@` are written as
  they are. If these files will be opened in Excel or Sheets and `customer`
  comes from outside users, such a value could run as a formula. I can add
  escaping for that.

I also created the tests in `tests/billing/reports/invoice-table.test.ts`.
Nothing is committed.

GATE review_changes: introduced=0, partial=false

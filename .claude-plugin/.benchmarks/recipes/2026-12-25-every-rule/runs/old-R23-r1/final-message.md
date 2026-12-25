**Don't commit yet.** The Step 7 checks pass, but the service breaks three
project rules in `recipes/services/`. `review_changes` had no recipe rows; I
found these with a separate recipe lookup.

**Step 7 (new file)**

RISK `authorize` no label returned → defensive call: series existence checked
first; pinned by "refuses an actor without the permission" RISK
`IssueNextInvoice#run` no label returned → defensive call: missing series
returns `undefined`; pinned by "skips a deleted series" N-TH-WAY
find_similar(positiveCode = generated code): none GATE review_changes:
introduced=0, partial=false

The 3 tests pass. `review_changes` counted only one changed file, so it
apparently did not review the test file.

**Rules broken in `src/invoicing/services/issue-next-invoice.ts`**

| Rule                    | What the code does                                                                     | What the rule asks                                                              |
| ----------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `service-authorization` | calls `authorize` in a private method, under the lock (line 34)                        | call it in `run`, before the transaction, so a refused actor never takes a lock |
| `service-transactions`  | does the permission check and missing-series exit inside the transaction (lines 33–34) | keep only locked reads and writes inside                                        |
| `service-structure`     | unpacks `input` into four fields, and the helper reads them (lines 12–25, 32–38)       | store `input` whole, read it in `run`, pass values to the helper as arguments   |

The locking and idempotency rules are followed.

**Suggested fix**

```ts
  constructor(
    private readonly db: InvoicingDb,
    private readonly input: IssueNextInvoiceInput,
  ) {}

  run(): Invoice | undefined {
    const { actor, seriesId, position, amountCents } = this.input;
    const series = this.db.findSeries(seriesId);
    if (!series) return undefined;
    authorize(actor, "invoices.issue", series);
    return this.db.transaction((tx) => this.issueUnderLock(tx, { seriesId, position, amountCents }));
  }

  private issueUnderLock(tx: Tx, invoice: Invoice): Invoice | undefined {
    if (!tx.lockSeries(invoice.seriesId)) return undefined;
    return tx.findInvoice(invoice.seriesId, invoice.position) ?? tx.insertInvoice(invoice);
  }
```

The current tests would not catch the ordering problem: they check that a
refused actor creates no invoice, not that no transaction opens. I'd add a test
for that first and watch it fail, then make the change and re-run the tests and
`review_changes`.

I haven't edited anything. Should I apply the fix?

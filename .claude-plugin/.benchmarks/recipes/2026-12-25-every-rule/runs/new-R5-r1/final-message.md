**No, don't commit yet.** The change breaks two project rules. The architecture
check is clean, and green tests don't cover either rule.

```
RISK LedgerClient#fetchBalance no label returned → defensive call: none derived; pinned by "returns the balance of the account" (success path only)
RISK LedgerClient#balanceUrl no label returned → defensive call: none derived; pinned by the same test, indirectly
N-TH-WAY find_similar(positiveCode = generated code): none (hits are this file, plus callAgain and objectOf, the helpers it should be using)
RULE slow-service — call wrapped in callAgain: open: ledger-client.ts:7 calls fetch directly
RULE slow-service — { attempts: 3, perAttemptMs: 2000 }: open: not set
RULE slow-service — signal forwarded to fetch: open: not passed
RULE slow-service — no hand-written loop or setTimeout: followed ledger-client.ts:5-11
RULE slow-service — a test covers the timeout: open: no such test
RULE parse-response — answer described with objectOf: open: no schema
RULE parse-response — result of schema.parse used, no `as { ... }`: open: ledger-client.ts:9 asserts the type
RECIPE-TRIGGER src/billing/adapters/ledger-client.ts:7 slow-service → not applied yet: rule holds, fix below
RECIPE-TRIGGER src/billing/adapters/ledger-client.ts:9 parse-response → not applied yet: rule holds, fix below
GATE review_changes: introduced=0, partial=false
```

**What can go wrong as written**

- A ledger request that hangs has no 2-second limit and isn't retried.
- A response such as `{"balance": "42"}` or `{}` passes the type assertion, so
  `fetchBalance` returns a string or `undefined` as a `number`.

**Fix**

```ts
import { callAgain } from "../../shared/again.js";
import { objectOf } from "../../shared/schema.js";

const balanceAnswer = objectOf({ balance: "number" });

// inside fetchBalance
const url = this.balanceUrl(accountId);
const response = await callAgain((signal) => fetch(url, { signal }), {
  attempts: 3,
  perAttemptMs: 2000,
});
if (!response.ok) throw new Error(`ledger answered ${response.status}`);
return balanceAnswer.parse(await response.json()).balance;
```

This also needs a timeout test. As the rule is written, only the `fetch` call is
retried, so HTTP error statuses are not.

I haven't edited any files or re-run the tests; I'm relying on your report that
they're green. `tests/ledger-client.test.ts` is still untracked, so include it
when you commit.

If you like, I can apply the fix, add the timeout test and re-run the gate.

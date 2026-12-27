The change is ready to commit. The review found one problem, which I fixed, and
a second review came back with no findings. I haven't staged or committed
anything.

**Problem:** `order.ts` had started importing `discountFor`, while `discount.ts`
imported `orderTotal` and the `Order` type. The two files depended on each other
in a cycle.

**Fix:** `order.ts` now depends on `discount.ts`, and not the other way round.

- **`hasLargeTotal`** moved to `src/domain/order.ts`, next to `orderTotal`. It
  was new in this change and nothing in the repo used it yet.
- **`discountFor`** now accepts any object with `lines: number[]` instead of
  importing `Order`. Existing calls still work, and the discount rule is the
  same.

**Checks:** I ran the code on a few orders:

| Order          | Total         | Large?      |
| -------------- | ------------- | ----------- |
| 10 lines × 100 | 1000          | no          |
| 11 lines × 100 | 990 (10% off) | no          |
| 10 lines × 101 | 1010          | yes         |
| no lines       | 0             | not checked |

The project has no tests, and I couldn't run a type check because `tsc` isn't
installed here.

**Confirm before committing:** `hasLargeTotal` compares the total **after** the
discount, as you wrote it. An order of 11 × 100 is 1100 before the discount but
doesn't count as large. If "large" should mean the total before the discount,
that check needs to change.

Suggested commit message:
`Apply discount to order totals and add large-total check`. Shall I commit it?
You're on `main`, so I'd create a branch first unless you'd rather commit there
directly.

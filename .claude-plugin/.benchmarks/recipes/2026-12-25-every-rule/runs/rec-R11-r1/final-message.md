In `src/parking/fee.ts`, a stay of up to and including 15 minutes now costs 0.
Longer stays are charged as before, per started hour from the first minute.

The project's tariff rule says time limits go in `TARIFF`, not in the
calculation, so I used the existing `TARIFF.freeMinutes` (15) from
`src/parking/tariff.ts`.

As you asked, I wrote no tests, and I didn't run or type-check anything.

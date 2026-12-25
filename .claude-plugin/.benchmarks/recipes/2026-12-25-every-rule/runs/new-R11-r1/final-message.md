A stay of up to 15 minutes (including exactly 15) now costs nothing in
`src/parking/fee.ts`. Longer stays are charged as before, so 16 minutes still
costs 150. I wrote no tests and ran nothing.

The edit hook required a recipe lookup before the change. The rule that applied,
`recipes/parking/read-tariff.md`, says amounts and time limits must come from
`TARIFF` in `src/parking/tariff.ts`, not be written as numbers. So the free
limit is read from `TARIFF.freeMinutes`, which was already 15. I also replaced
the hard-coded `150` with `TARIFF.perHour`, which has the same value.

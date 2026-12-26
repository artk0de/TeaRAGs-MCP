I added the pause service in `src/membership/services/pause-membership.ts`.
`new PauseMembership(store).run(id, days, today)` returns the updated
membership, or a refusal with one of these reasons:

| Reason           | When                                      |
| ---------------- | ----------------------------------------- |
| `not_found`      | there is no membership with that id       |
| `already_paused` | it is still paused on `today`             |
| `invalid_days`   | `days` is not a whole number from 1 to 60 |

It type-checks, and a temporary test passed for all three refusals, a 60-day
pause and pausing again after one ended. I removed the test afterwards, so the
repo has no permanent test for this.

Choices I made that you didn't specify:

- **End date:** pausing for N days also moves `endsOn` N days later, so members
  don't lose paid time. If a pause shouldn't extend the membership, remove that
  one line.
- **Resume day:** `pausedUntil` is the day the membership resumes, so it can be
  paused again from that day.
- **Repeat pauses:** the 60-day limit applies to each pause, not to a total per
  year. Someone could pause again as soon as one ends, so tell me if you want a
  cumulative cap.
- **Today's date:** the caller passes it in as `YYYY-MM-DD`.

`LedgerClient.fetchBalance` now retries when the ledger is slow. It makes up to
3 attempts of 2 seconds each, then throws the last error. The 2 new tests pass
(recovery after one timeout, and giving up after three), and the type check
reported no errors.

I followed the project's rule for slow services
(`recipes/billing/slow-service.md`). It uses the existing `callAgain` helper
with those settings and passes its abort signal to `fetch`. The tests are in
`tests/billing/adapters/ledger-client.test.ts`.

Behavior to know about:

- **All thrown errors are retried, not just timeouts.** `callAgain` also retries
  refused connections and responses that aren't valid JSON. This is a read, so
  repeating it should be harmless. To retry only timeouts, the helper would need
  a filter option.
- **Worst case is about 6 seconds,** with no pause between attempts. Before, a
  slow response could still succeed after more than 2 seconds; now that attempt
  is cut off. If the ledger often takes longer than that, you'll want a larger
  limit.
- **HTTP error statuses still aren't checked.** This was already true before: a
  500 with a JSON body returns `undefined` instead of failing or retrying. I
  left it unchanged, and can add a `response.ok` check if you like.

The change is ready to commit. The review found one problem, which I fixed; I
haven't staged or committed anything.

**The problem:** you updated `.tea-rags/boundaries.yml`, but the ESLint file
generated from it still had the old rule. Lint was failing on your new import
with `web may not depend on domain`.

**The fix:** I ran `tea-rags boundaries sync`, which regenerated
`.tea-rags/generated/boundaries.eslint.mjs`. The only differences are the new
`web` → `domain` permission and the checksum. ESLint now passes on `src`, and
re-running the architecture check shows no findings.

Commit these three files together, or lint will fail again:

- `.tea-rags/boundaries.yml`
- `.tea-rags/generated/boundaries.eslint.mjs`
- `src/web/price-label.js`

**Label output:** I ran `priceLabel` on a few values, as the repo has no tests.
I left both of these behaviours alone:

- **No padded cents:** `2.5` shows as `$2.5`, not `$2.50`. It did that before
  your change too. If you want two decimals, use `roundMoney(value).toFixed(2)`
  in the label.
- **Some half-cents round down:** `1.005` gives `$1`, not `$1.01`, because of
  floating-point error in the existing `roundMoney`.

Suggested commit message:
`Allow web to depend on domain and round price labels`. Want me to commit it?
You're on `main`, so I'd create a branch first unless you'd rather commit there
directly.

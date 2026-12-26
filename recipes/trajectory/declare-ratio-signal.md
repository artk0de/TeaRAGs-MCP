---
when:
  - add a metric that is a percentage or a share of commits
  - a rate computed from two or three observations ranks too high or is labelled
    critical
  - make a statistical value less trusted when there is little data behind it
  - add an average, a spread or another statistic computed from few or many
    observations
  - a file with one commit, a fix, ranks as the buggiest in the repo
when_on_review:
  - the diff adds a payload signal that is a rate, share, average or spread
  - the diff adds, changes or removes a stats.confidence block
  - the diff changes how a derived signal treats code with few observations
what:
  Declare stats.confidence on the payload signal descriptor; do not write a
  threshold into the derived signal
tags: [signal, rerank]
paths:
  - "src/core/domains/trajectory/**"
---

# A ratio or aggregate signal

```ts
stats: {
  labels: { p50: "healthy", p75: "concerning", p95: "critical" },
  confidence: {
    support: "commitCount",
    score: { threshold: 10, adaptivePercentile: 25 },
    label: { rules: [{ whenSupportAtOrBelow: "p10", fallback: 5, ceiling: "healthy" }] },
  },
},
```

`support` is the sibling signal that counts the observations. The ranking and
the label read the same declaration, so they cannot disagree.

Also decide the population (`dedupeByFile`, `chunkTypeFilter`) and what 0 means
(`zeroIsValidObservation`).

Example: `git.file.bugFixRate` in
`src/core/domains/trajectory/git/payload-signals.ts`. Full rule:
`.claude/rules/signal-confidence.md`.

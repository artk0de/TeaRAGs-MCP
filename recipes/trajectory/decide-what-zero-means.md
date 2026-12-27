---
when:
  - a file at the worst possible value of a rate is still labelled healthy
  - every band of a signal collapses onto the same threshold
  - add low, typical and high labels to a number that is zero or at its maximum
    for many files
  - add a per-chunk count that is zero for most of the code
  - lowest band of a rate starts well above zero, as if clean files never
    existed
when_on_review:
  - the diff adds stats labels or percentiles to a numeric payload signal
  - the diff changes zeroIsValidObservation, structuralAtoms or coSignalClass
  - the diff changes the cases in which a stored signal gets the value 0
what:
  State on the descriptor what special values mean, with
  stats.zeroIsValidObservation for a measured 0 and stats.structuralAtoms for a
  class value; the sampler drops zeros by default
tags: [signal, stats]
paths:
  - "src/core/domains/trajectory/**"
---

# Zeros and class values in a distribution

`admittedSignalValue` drops 0, because for most signals 0 means nobody measured
the unit. Decide per signal, by asking its producer:

| The value                                  | Declare                        |
| ------------------------------------------ | ------------------------------ |
| 0 was measured: no fixes among the commits | `zeroIsValidObservation: true` |
| the value names a class, 0 or 1 by nature  | `structuralAtoms: [0, 1]`      |
| a sibling signal defines the class         | `coSignalClass`                |
| 0 means not measured                       | nothing                        |

```ts
// codegraph.file.instability: 1 = nobody imports it, 0 = imports nothing
structuralAtoms: [0, 1],
```

An atom leaves the sample and is still labelled against the remaining bands. A
`coSignalClass` member gets the class label instead.

Do not sweep one answer over all signals; that is a guess about producers.

Why: with zeros dropped, the bands described only code that had a fix, all three
collapsed onto 100, and a 100% rate read `healthy` (tea-rags-mcp-j5b5i). With
atoms kept, the p95 of instability was exactly 1.0 (z4lgo).

These fields also move filter-preset thresholds. Read the presets that name the
signal before and after.

Verify: sample a collection where half the units hold the value, then check that
the bands differ from each other.

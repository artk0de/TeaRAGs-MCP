---
when:
  - add a normalized value that rankings can weigh
  - a ranking factor is always zero or always at its maximum
  - combine the file's and the chunk's number into one score
  - make an existing ranking factor read one more metric
  - my derived score is scaled the same on every repo, whatever the data is
when_on_review:
  - the diff adds a class that implements DerivedSignalDescriptor
  - the diff changes which raw fields or ctx.bounds keys an extract method reads
  - the diff changes the sources or the name of a derived signal
what:
  List every payload field the extractor reads in sources with its file. or
  chunk. prefix, never a bare field name
tags: [signal, rerank]
paths:
  - "src/core/domains/trajectory/**"
---

# Sources of a derived signal

```ts
export class StabilitySignal implements DerivedSignalDescriptor {
  readonly name = "stability";
  readonly sources = ["file.commitCount", "chunk.commitCount"];
  readonly defaultBound = 50;
  extract(rawSignals: Record<string, unknown>, ctx?: ExtractContext): number {
    const fb = ctx?.bounds?.["file.commitCount"] ?? this.defaultBound;
    const cb = ctx?.bounds?.["chunk.commitCount"] ?? this.defaultBound;
    return (
      1 - blendNormalized(rawSignals, "commitCount", fb, cb, ctx?.signalLevel)
    );
  }
}
```

The reranker computes one bound per entry in `sources`. A key read from
`ctx.bounds` that is not listed is undefined, and the signal silently normalizes
by `defaultBound`, the same number in every project.

A bare `commitCount` resolves to whichever descriptor registered first, so it
can change when a trajectory is added.

| The signal reads         | `sources`                              |
| ------------------------ | -------------------------------------- |
| file and chunk           | both                                   |
| chunk, dampened by alpha | `chunk.<field>` and `file.commitCount` |
| file only                | `file.<field>`                         |

Names share one namespace over all trajectories. A second `churn` stops the
server at start, so qualify it, as codegraph did with `chunkFanIn`.

Why: twelve signals had to be rewritten from bare names (tea-rags-mcp-94y).

Verify: compare each `ctx.bounds["..."]` in `extract` with `sources`. Full rule:
`.claude/rules/derived-signals.md`.

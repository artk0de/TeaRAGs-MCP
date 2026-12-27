---
title: "Signal Scoring Methods"
sidebar_position: 7
sections:
  "1. Normalization — Making Numbers Comparable":
    - "src/core/contracts/signal-utils.ts#normalize"
  "2. Weighted Scoring — Combining Multiple Signals":
    - "src/core/domains/explore/reranker.ts#calculateScore"
  "3. Confidence Dampening — Trusting Reliable Data":
    - "src/core/contracts/signal-utils.ts#confidenceDampening"
  "4. Alpha-Blending — Chunk vs. File Granularity":
    - "src/core/contracts/signal-utils.ts#computeAlpha"
    - "src/core/domains/trajectory/git/rerank/derived-signals/helpers.ts#blendSignal"
    - "src/core/domains/trajectory/git/rerank/derived-signals/helpers.ts#blendNormalized"
  "5. Adaptive Bounds — Adjusting to the Data":
    - "Reranker#computeAdaptiveBounds"
    - "Reranker#extractAllDerived"
  "Appendix: Signal Method Matrix":
    - src/core/domains/trajectory/git/rerank/derived-signals/
    - src/core/domains/trajectory/static/rerank/derived-signals/
---

# Signal Scoring Methods

How does a code search engine decide that one result is more relevant than another? Raw numbers from git history — like "142 days old" or "23 commits" — are not directly comparable. They live on different scales, have different distributions, and carry different levels of reliability.

This article explains the **five scoring methods** that TeaRAGs uses to transform raw code metrics into meaningful, comparable scores. We build from the simplest concept (normalization) to the most sophisticated (adaptive bounds), using git metrics as a running example.

---

## 1. Normalization — Making Numbers Comparable

### Without Normalization

Imagine you want to rank code by a combination of age and commit count. You have three files:

| File | Age (days) | Commits | Raw sum |
|------|:-:|:-:|:-:|
| auth.ts | 142 | 23 | 165 |
| utils.ts | 10 | 48 | 58 |
| config.ts | 300 | 3 | 303 |

If you just add the raw numbers, `config.ts` wins — but only because age is measured in days (large numbers) while commits are small numbers. **Age dominates the score by accident of scale**, not because it's more important. Swapping to hours (142 × 24 = 3408) would change the ranking entirely.

### With Normalization

**Normalization** squeezes any number into the range **0 to 1**, where 0 means "minimum" and 1 means "maximum." The formula is:

$$
\text{normalized} = \min\!\Bigl(1,\;\frac{\text{value}}{\text{bound}}\Bigr)
$$

The **bound** is the upper limit — any value at or above it maps to 1.0.

Now the same three files:

| File | Age | age / 365 | Commits | commits / 50 | Sum |
|------|:-:|:-:|:-:|:-:|:-:|
| auth.ts | 142 | 0.39 | 23 | 0.46 | **0.85** |
| utils.ts | 10 | 0.03 | 48 | 0.96 | **0.99** |
| config.ts | 300 | 0.82 | 3 | 0.06 | **0.88** |

Both signals contribute fairly. `utils.ts` ranks highest because it genuinely has high activity, not because of unit scale.

### Example

If the bound for age is 365 days:

| Raw age (days) | Calculation | Normalized |
|:-:|:-:|:-:|
| 0 | 0 / 365 | **0.00** |
| 30 | 30 / 365 | **0.08** |
| 142 | 142 / 365 | **0.39** |
| 365 | 365 / 365 | **1.00** |
| 500 | min(1, 500/365) | **1.00** (clamped) |

### Inversion

Some signals are "better when lower." For example, **recency** — code that was modified recently (low age) should score high. We simply flip the result:

$$
\text{recency} = 1 - \text{normalize}(\text{ageDays},\; 365)
$$

| Age (days) | normalize(age, 365) | recency = 1 − normalized |
|:-:|:-:|:-:|
| 7 | 0.02 | **0.98** (very recent) |
| 142 | 0.39 | **0.61** |
| 300 | 0.82 | **0.18** (old) |

---

## 2. Weighted Scoring — Combining Multiple Signals

### Without Weighted Scoring

After normalization, you could simply average all signals:

| File | similarity | recency | churn | **Average** |
|------|:-:|:-:|:-:|:-:|
| auth.ts | 0.85 | 0.61 | 0.46 | **0.64** |
| utils.ts | 0.40 | 0.98 | 0.96 | **0.78** |

But this treats every signal as equally important. For a "tech debt" analysis, you care about code age and churn far more than how well it matches the search query. With equal weights, semantic similarity drowns out the signals that actually matter for the task.

### With Weighted Scoring

**Weighted scoring** lets each analysis preset prioritize different signals. The tech debt preset gives similarity only 15% influence, while chunk churn gets 30%:

$$
\text{score} = \frac{\sum_{i}\; w_i \times s_i}{\sum_{i}\; |w_i|}
$$

where $w_i$ is the weight and $s_i$ is the signal value.

### Example: Tech Debt Preset

| Signal | Weight ($w$) | Value ($s$) | Contribution ($w \times s$) |
|--------|:-:|:-:|:-:|
| similarity | 0.15 | 0.80 | 0.120 |
| age | 0.15 | 0.70 | 0.105 |
| chunkChurn | 0.30 | 0.60 | 0.180 |
| burstActivity | 0.20 | 0.25 | 0.050 |
| bugFix | 0.05 | 0.40 | 0.020 |
| chunkRelativeChurn | 0.05 | 0.30 | 0.015 |
| relativeChurnNorm | 0.05 | 0.20 | 0.010 |
| blockPenalty | −0.05 | 0.00 | 0.000 |

$$
\text{score} = \frac{0.120 + 0.105 + 0.180 + 0.050 + 0.020 + 0.015 + 0.010 + 0.000}{0.15 + 0.15 + 0.30 + 0.20 + 0.05 + 0.05 + 0.05 + 0.05} = \frac{0.500}{1.00} = 0.50
$$

These are the weights used without the call graph; with it, the preset lowers them slightly to make room for `fanIn`. The weight sum is 1.0, so the division keeps the score in range. If weights don't sum to 1.0, the formula still normalizes correctly — it's the **ratios** between weights that matter, not their absolute values.

### Negative Weights

The `blockPenalty` signal uses a **negative weight** (−0.05). This means: when this signal is high, the score goes *down*. It applies only to `block` chunks — leftover code that is not a named function or class — and is strongest when the block has little git data of its own.

---

## 3. Confidence Dampening — Trusting Reliable Data

### Without Dampening

Consider a search for bug-prone code. Three files come back:

| File | Commits | Bug fixes | Bug fix rate | Normalized |
|------|:-:|:-:|:-:|:-:|
| auth.ts | 50 | 20 | 40% | **0.40** |
| utils.ts | 2 | 1 | 50% | **0.50** |
| config.ts | 100 | 30 | 30% | **0.30** |

`utils.ts` ranks highest — but its 50% rate is based on just 2 commits. One of them happened to be a fix. That's not a pattern, that's noise. With 50 more commits, the rate would likely drop to 5%. **The ranking is dominated by statistically meaningless data.**

### With Dampening

**Confidence dampening** reduces a signal's strength when the underlying data is too sparse to be reliable. After dampening (threshold = 10):

| File | Bug fix rate | Commits | Dampening $(n/k)^2$ | Dampened score |
|------|:-:|:-:|:-:|:-:|
| auth.ts | 0.40 | 50 | 1.00 | **0.40** |
| utils.ts | 0.50 | 2 | 0.04 | **0.02** |
| config.ts | 0.30 | 100 | 1.00 | **0.30** |

Now `auth.ts` correctly ranks first. `utils.ts` is suppressed to near-zero because 2 commits provide almost no statistical confidence.

The formula is:

$$
\text{dampening} = \begin{cases}
1 & \text{if } n \geq k \\[4pt]
\left(\dfrac{n}{k}\right)^{\!2} & \text{if } n < k
\end{cases}
$$

where $n$ is the commit count and $k$ is the **confidence threshold**. File and chunk values are dampened separately, each by its own commit count.

The final signal value is multiplied by this dampening factor:

$$
\text{dampened} = \text{signal} \times \text{dampening}
$$

### Why Quadratic?

The exponent of 2 (squaring) makes dampening **aggressive for low commit counts** but gentle near the threshold:

| Commits ($n$) | Threshold ($k$) | $n/k$ | $(n/k)^2$ | Effect |
|:-:|:-:|:-:|:-:|---|
| 1 | 10 | 0.1 | **0.01** | Signal almost eliminated |
| 2 | 10 | 0.2 | **0.04** | 4% of full strength |
| 5 | 10 | 0.5 | **0.25** | Quarter strength |
| 7 | 10 | 0.7 | **0.49** | Half strength |
| 10 | 10 | 1.0 | **1.00** | Full strength |
| 20 | 10 | 2.0 | **1.00** | Full strength (clamped) |

A linear formula ($n/k$) would give 50% strength at 5 commits — too generous for such sparse data. The quadratic curve is stricter, reaching 50% only around 7 commits.

### Where Does the Threshold Come From?

Most dampened signals use a fixed threshold: 8 for `volatility`, 5 for `ownership`, `density` and the rest (see the appendix).

`bugFix` adapts to the codebase. Its threshold $k$ is the larger of two numbers: a **collection-wide statistic** and a **declared floor** of 10. After indexing a codebase, TeaRAGs computes the 25th percentile (p25) of commit counts, over files for the file value and over chunks for the chunk value. Whichever is larger, p25 or the floor, becomes $k$.

**Why p25?** It represents the boundary of "low data" — code below this threshold has fewer commits than 75% of the codebase, so its statistical signals are unreliable.

**Why a floor on top of it?** Commit counts are whole numbers, so on a young or very wide repository p25 lands on 1. Dampening is capped at 1 as soon as $n$ reaches $k$, which means a threshold of 1 leaves every file with a single commit completely undampened — the mechanism switches itself off exactly where small samples are most common. The declared floor keeps it working on those collections, and the percentile takes over as soon as the codebase's own distribution is richer.

If collection stats are not yet computed, the declared floor is used on its own.

### Example

Given collection p25 = 8 commits, below the floor, so $k$ = 10:

| File | Bug Fix Rate | Commits | Dampening | Dampened Score |
|------|:-:|:-:|:-:|:-:|
| auth.ts | 40% → 0.40 | 50 | 1.00 | **0.40** |
| utils.ts | 50% → 0.50 | 2 | 0.04 | **0.02** |
| config.ts | 30% → 0.30 | 6 | 0.36 | **0.108** |

Despite having the highest raw bug fix rate (50%), `utils.ts` scores lowest after dampening — because 2 commits provide almost no statistical confidence.

---

## 4. Alpha-Blending — Chunk vs. File Granularity

### Without Alpha-Blending

TeaRAGs indexes code at two levels — files and chunks (functions/blocks). Suppose you search for bug-prone code and a file `payment.ts` has two functions:

| Level | Bug fix rate | Commits |
|-------|:-:|:-:|
| **File** (payment.ts) | 35% | 80 |
| **Chunk** (processRefund) | 100% | 1 |

Using chunk data only: `processRefund` scores 1.0 — but its 100% rate is based on a single commit (which happened to be a fix). Misleading.

Using file data only: `processRefund` scores 0.35 — accurate for the file, but ignores that this specific function might genuinely be different from the rest of the file.

Neither approach is right. We need a way to **gradually trust chunk data as it matures**.

### With Alpha-Blending

**Alpha-blending** mixes chunk and file values based on how mature and representative the chunk data is:

$$
\text{effective} = \alpha \times \text{chunk} + (1 - \alpha) \times \text{file}
$$

Each side is normalized with its own bound before the mix, because file and chunk values have different distributions. For signals with confidence dampening, each side is also dampened by its own commit count.

$\alpha$ (alpha) is a blending factor between 0 and 1:

$$
\alpha = \min\!\Bigl(1,\;\underbrace{\frac{\text{chunkCommits}}{\text{fileCommits}}}_{\text{coverage}} \;\times\; \underbrace{\min\!\Bigl(1,\;\frac{\text{chunkCommits}}{3}\Bigr)}_{\text{maturity}}\Bigr)
$$

Alpha has two components:

1. **Coverage** = what fraction of the file's history does this chunk represent?
2. **Maturity** = does this chunk have enough commits to be statistically meaningful? (Threshold: 3 commits)

### Example

| Scenario | Chunk commits | File commits | Coverage | Maturity | $\alpha$ | Meaning |
|----------|:-:|:-:|:-:|:-:|:-:|---|
| New function | 1 | 50 | 0.02 | 0.33 | **0.007** | Almost pure file signal |
| Growing function | 5 | 50 | 0.10 | 1.00 | **0.100** | 10% chunk, 90% file |
| Mature function | 20 | 50 | 0.40 | 1.00 | **0.400** | Significant chunk influence |
| Dominant function | 45 | 50 | 0.90 | 1.00 | **0.900** | Mostly chunk signal |

### Why Maturity Matters

Without the maturity factor, a chunk with 1 commit in a file with 2 commits would get $\alpha = 0.5$ — equal weight to chunk and file data. But 1 commit tells us almost nothing. The maturity threshold of 3 prevents low-commit chunks from having outsized influence.

### When Chunk Data Is Missing

If a chunk has no git-specific data (e.g., the chunk was never individually tracked), $\alpha = 0$ and the formula falls back to pure file-level values. Presets that rank at file level, such as `ownership` or `bugHunt`, also set $\alpha = 0$.

---

## 5. Adaptive Bounds — Adjusting to the Data

### Without Adaptive Bounds

In section 1, we used a fixed bound of 365 for age normalization. This works for a project that's about a year old. But consider two different projects:

**Young project** (2 months old):

| File | Age (days) | normalize(age, 365) |
|------|:-:|:-:|
| main.ts | 60 | 0.16 |
| utils.ts | 45 | 0.12 |
| config.ts | 30 | 0.08 |

All values are squeezed into 0.08–0.16. The age signal is practically useless — it can't distinguish files that are meaningfully different in age for this project.

**Old project** (5 years old):

| File | Age (days) | normalize(age, 365) |
|------|:-:|:-:|
| legacy.ts | 1800 | 1.00 (clamped) |
| core.ts | 900 | 1.00 (clamped) |
| api.ts | 400 | 1.00 (clamped) |

Everything clamps to 1.0. Again, no discrimination — you can't tell "5 years old" from "1 year old."

### With Adaptive Bounds

**Adaptive bounds** compute the normalization bound dynamically for each search query, based on the actual values in the result set:

$$
\text{bound} = \max\!\bigl(\text{p95}_{\text{batch}},\;\text{p95}_{\text{collection}} \;\text{or}\; \text{defaultBound}\bigr)
$$

The process:

1. **Collect** raw values from all results in the current search batch
2. **Compute p95** — the 95th percentile of those values
3. **Floor** with the collection-level p95 from pre-computed stats, or with the hardcoded default bound while the collection has no stats

File and chunk values get separate bounds. Once collection stats are loaded the default bound is not used at all, and no bound goes below 1.

Age is stored as a timestamp, so its bound works on derived days: the batch p95 of the ages, floored with the age of the collection's 5th-percentile timestamp.

### Why p95 and Not Mean or Median?

The bound is the **denominator** in normalization: `value / bound`. The choice of statistic determines how values distribute across the [0, 1] range:

| Statistic | What happens | Problem |
|-----------|---|---|
| **Mean** | ~40-50% of values clamp to 1.0 | Upper half indistinguishable |
| **Median (p50)** | ~50% of values clamp to 1.0 | Half the results are identical |
| **p95** | Only ~5% of values clamp to 1.0 | 95% of values spread across [0, 1] |

p95 gives the best **discrimination** — almost all values get a unique position in the normalized range. Only true outliers (top 5%) are clamped, and those extreme values shouldn't distort the scale anyway.

### Why a Floor?

The floor prevents pathological cases:

- **Tiny batch** (20 results or fewer): p95 is simply the largest value — the floor keeps the bound sensible
- **Homogeneous batch** (all values similar): p95 would be very small, making normalization hypersensitive to noise
- **All zeros**: the batch has no p95, and the floor prevents division by zero

### Example

A search returns 10 results with `ageDays` values, and the collection floor is lower than the batch p95:

```
[5, 10, 20, 35, 50, 80, 120, 200, 300, 500]
```

| Method | Bound | normalize(200, bound) | normalize(50, bound) |
|--------|:-:|:-:|:-:|
| Fixed default (365) | 365 | 0.55 | 0.14 |
| p95 of batch (500) | 500 | 0.40 | 0.10 |
| Mean (132) | 132 | 1.00 ← clamped | 0.38 |
| Median (65) | 65 | 1.00 ← clamped | 0.77 |

With p95, both values get meaningful, distinguishable scores. With mean or median, the higher value is clamped to 1.0 — you lose the ability to tell "200 days" apart from "300 days."

---

## How It All Fits Together

Each raw signal value passes through a pipeline of these methods. Here's the complete flow:

```
Raw payload value (e.g., ageDays = 142, commitCount = 23)
│
├─ 1. Adaptive bounds ─────── Compute per-query bounds, file and chunk apart
│     bound = max(batchP95, collectionP95 or default)
│
├─ 2. Normalization ────────── Scale each side to [0, 1]
│     normalized = min(1, value / bound)
│
├─ 3. Confidence dampening ── Reduce unreliable signals, each side by its own commits
│     dampened = normalized × min(1, (commitCount / threshold)²)
│
├─ 4. Alpha-blending ──────── Merge chunk + file values
│     α = coverage × maturity
│     effective = α × chunk + (1−α) × file
│     (optional: invert with 1 − effective)
│
└─ 5. Weighted scoring ────── Combine into final score
      score = Σ(weight × signal) / Σ|weight|
```

Not every signal uses every method. The table below shows which methods apply to each signal.

---

## Appendix: Signal Method Matrix

### Git Signals

| Signal | Normalization | Adaptive Bound | Alpha-Blend | Dampening | Inversion | Dampening Fallback |
|--------|:-:|:-:|:-:|:-:|:-:|:-:|
| recency | ageDays / bound | 365 | blendSignal | — | 1 − ... | — |
| age | ageDays / bound | 365 | blendSignal | — | — | — |
| stability | commitCount / bound | 50 | blendSignal | — | 1 − ... | — |
| churn | commitCount / bound | 50 | blendSignal | — | — | — |
| bugFix | bugFixRate / bound | 100 | blendSignal | $(n/k)^2$ | — | 10 |
| volatility | churnVolatility / bound | 100 | blendSignal | $(n/k)^2$ | — | 8 |
| density | changeDensity / bound | 20 | blendSignal | $(n/k)^2$ | — | 5 |
| ownership | blameDominantAuthorPct / 100 (live-line) | — | — | $(n/k)^2$ | — | 5 |
| knowledgeSilo | step function on `blameContributorCount` (live-line) | — | blendSignal | $(n/k)^2$ | — | 5 |
| recentActivityConcentration | recentDominantAuthorPct / 100 (commit-window) | — | — | $(n/k)^2$ | — | 5 |
| relativeChurnNorm | relativeChurn / bound | 5.0 | blendSignal | $(n/k)^2$ | — | 5 |
| burstActivity | recencyWeightedFreq / bound | 10.0 | blendSignal | — | — | — |
| chunkChurn | chunk.commitCount / bound | 30 | × alpha | — | — | — |
| chunkRelativeChurn | chunk.churnRatio / bound | 1.0 | × alpha | — | — | — |
| blockPenalty | — | — | 1 − alpha | — | — | — |

### Structural Signals

| Signal | Normalization | Adaptive Bound | Alpha-Blend | Dampening | Inversion |
|--------|:-:|:-:|:-:|:-:|:-:|
| similarity | passthrough (vector score) | — | — | — | — |
| chunkSize | methodLines / bound (functions and tests) | 500 | — | — | — |
| chunkDensity | methodDensity / bound (methods of at least median size) | 120 | — | — | — |
| symbolCount | moduleMethodCount / bound | 40 | — | — | — |
| documentation | binary (0 or 1) | — | — | — | — |
| headingRelevance | query and heading word overlap × heading depth weight | — | — | — | — |
| imports | imports.length / 20 (fixed) | — | — | — | — |
| pathRisk | binary (0 or 1) | — | — | — | — |

**Legend:**
- **Adaptive Bound** column shows the `defaultBound`, the floor used while the collection has no stats; with stats, the floor is the collection p95
- **blendSignal** = full alpha-blending of the normalized chunk + file values
- **× alpha** = signal value multiplied directly by alpha (chunk-only signals)
- **1 − alpha** = inverse alpha, for `block` chunks only (0 for every other chunk type)
- **Dampening Fallback** = the threshold $k$ used when the signal has no adaptive one. For `bugFix`, 10 is also the minimum: $k$ rises above it when the collection's own commit distribution is higher

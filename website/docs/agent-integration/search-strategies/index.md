---
title: Search Strategies
sidebar_position: 1
covers:
  - "src/core/domains/trajectory/git/rerank/presets/**"
  - "src/core/domains/trajectory/static/rerank/presets/**"
  - "src/core/domains/trajectory/codegraph/symbols/rerank/presets/**"
  - "src/core/api/internal/composite-presets/**"
---

# Search Strategies for Agentic Flows

How AI agents (Claude, GPT, Gemini, custom LLM agents) can leverage tea-rags reranking presets and custom weights to get **task-appropriate** code search results instead of generic similarity matches.

## The Problem

Default semantic search returns results ranked by vector similarity only. But an agent investigating a production bug needs different results than an agent onboarding a new developer, even for the same query. Reranking solves this by re-scoring results using git metadata signals (churn, age, ownership, etc.) combined with task-specific weight profiles.

## Available Tools and Their Presets

### `search_code` (practical development)

| Preset | Main signals | Best for |
|--------|---------|----------|
| `relevance` | similarity only | General code lookup (default) |
| `recent` | similarity + recency + burstActivity | Sprint review, incident response |
| `stable` | similarity + stability + age, minus bugFix and volatility | Finding reliable implementations |
| `proven` | stability + age, minus bugFix and knowledgeSilo | Code to copy from |
| `bugHunt` | churn + bugFix + density | Historically buggy code |

### `semantic_search` / `hybrid_search` (analytics)

The five presets above work here too, along with:

| Preset | Main signals | Best for |
|--------|-------------|----------|
| `techDebt` | chunkChurn + burstActivity + age | Legacy code that keeps changing |
| `hotspots` | chunkChurn + chunkRelativeChurn + bugFix | Bug-prone areas, risk assessment |
| `dangerous` | bugFix + churn + recency + density + knowledgeSilo | High-risk modification targets |
| `codeReview` | recency + chunkChurn + recentActivityConcentration + burstActivity | Recent changes review |
| `refactoring` | chunkSize + chunkChurn + chunkDensity + volatility | Refactor candidates |
| `decomposition` | chunkSize + chunkDensity | Methods to split |
| `godModule` | symbolCount | Files that declare too much |
| `onboarding` | documentation + stability + age | New developer entry points |
| `documentationRelevance` | headingRelevance + documentation | Finding the right doc section |
| `securityAudit` | age + bugFix + pathRisk + volatility + ownership | Old critical code, security review |
| `ownership` | ownership + knowledgeSilo | Knowledge silos, bus factor |

These presets need the call graph (`CODEGRAPH_ENABLED`, on by default):

| Preset | Main signals | Best for |
|--------|-------------|----------|
| `blastRadius` | transitiveImpact + churn + fanIn + bugFix | What a change can break |
| `architecturalHub` | isHub + fanIn | Structural backbone of the project |
| `criticalPath` | pageRank + bugFix + churn | Central code that also breaks |
| `entryPoint` | fanOutPerLine, minus fanIn | Where execution starts |
| `criticalMethod` | pageRank | Most central methods |
| `hotMethod` | chunkFanIn | Most called methods |
| `godMethod` | chunkFanOut | Methods that call too much |

With the call graph on, several git presets also weigh it: `hotspots`, `techDebt`, `dangerous`, `codeReview`, `ownership` and `securityAudit` add `fanIn`, `bugHunt` adds `pageRank`, `decomposition` adds `chunkFanOut`, and `godModule` adds `fanIn`, `transitiveImpact` and `isHub`.

To list the exact callers of one symbol, use `get_callers` instead of a ranked search.

### Custom Weights

Any signal can be combined with arbitrary weights:

```json
{
  "rerank": {
    "custom": {
      "similarity": 0.4,
      "burstActivity": 0.3,
      "bugFix": 0.2,
      "pathRisk": 0.1
    }
  }
}
```

Available weight keys:

- **Structural:** `similarity`, `chunkSize`, `chunkDensity`, `symbolCount`, `documentation`, `headingRelevance`, `pathRisk`, `imports`
- **Git:** `recency`, `age`, `stability`, `churn`, `density`, `burstActivity`, `bugFix`, `volatility`, `relativeChurnNorm`, `chunkChurn`, `chunkRelativeChurn`, `ownership`, `knowledgeSilo`, `recentActivityConcentration`, `blockPenalty`
- **Call graph:** `fanIn`, `fanOut`, `fanOutPerLine`, `transitiveImpact`, `instability`, `isHub`, `isLeaf`, `chunkFanIn`, `chunkFanOut`, `pageRank`

A negative weight pushes matching code down. `imports` counts what a file imports, not what imports it; for dependents use `fanIn` or `transitiveImpact`.

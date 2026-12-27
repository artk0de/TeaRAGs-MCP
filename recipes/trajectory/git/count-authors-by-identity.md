---
when:
  - count how many people changed a file
  - one person appears as two contributors
  - group commits by who made them
  - compute who owns a file or what share of its commits each person made
  - the same developer is shown under different names in different files
when_on_review:
  - the diff counts, groups or compares commit authors
  - the diff reads author names or e-mails from git output or a commit record
  - the diff stores or returns an author name
what:
  Key authors with authorIdentityKey or tallyAuthors from git/history, never by
  the author name
triggers:
  - ".map((c) => c.author)"
  - ".add(commit.author)"
check: "authorIdentityKey"
tags: [git, ownership]
paths:
  - "src/core/domains/trajectory/git/**"
  - "src/core/domains/trajectory/codegraph/temporal/**"
---

# Counting authors

```ts
import { authorIdentityKey } from "../history/index.js";

const uniqueAuthors = new Set(fileChurnData.commits.map(authorIdentityKey));
```

The key is the lowercased e-mail after `.mailmap`; the name is used only when a
record has no e-mail. `tallyAuthors(records)` returns counts per identity in a
stable order.

The payload shows names. Take them from the run's directory
(`buildAuthorNameDirectory`, then `canonicalizeAuthorNames`), so one identity
has one name in every file. Apply it after reading a persisted cache; caches
keep raw names.

A new git reader asks for `%aN` and `%aE`, which respect `.mailmap`; `%an` and
`%ae` do not.

Pick the right family, too. `recent*` counts commits in the window, `blame*`
counts live lines. They often disagree, and ownership means `blame*`.

Why: two spellings of one address made a solo file look shared and cut one work
session in two (tea-rags-mcp-nsxzh). The working-tree path then showed its own
names until it used the same directory (214ib).

Verify: a fixture with two names on one e-mail, as in
`tests/core/domains/trajectory/git/infra/on-demand-signals-author-names.test.ts`;
expect one contributor.

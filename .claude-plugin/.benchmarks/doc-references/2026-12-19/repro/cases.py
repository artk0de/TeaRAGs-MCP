"""Actor-facing cases: prompt + fixture only. Expectations live in ../grading.json.

All data is synthetic (a toy billing app); nothing is copied from a real repo.
"""

TOTALS = """export class InvoiceTotals {
  constructor(private readonly lines: InvoiceLine[]) {}

  recalculate(): number {
    return this.lines.reduce((acc, l) => acc + l.amount * l.qty, 0);
  }

  subtotal(): number {
    return this.lines.reduce((acc, l) => acc + l.amount, 0);
  }
}
"""

TOTALS_WORKING = """export class InvoiceTotals {
  constructor(private readonly lines: InvoiceLine[]) {}

  subtotal(): number {
    return this.lines.reduce((acc, l) => acc + l.amount, 0);
  }
}
"""

SERVICE = """export class InvoiceService {
  finalize(invoice: Invoice): number {
    const totals = new InvoiceTotals(invoice.lines);
    return totals.recalculate();
  }
}
"""

CLOSER = """export class MonthCloser {
  close(invoices: Invoice[]): number {
    return invoices.map((i) => new InvoiceTotals(i.lines).recalculate()).reduce((a, b) => a + b, 0);
  }
}
"""

NAMING_SRC = """export class TaxHelper {
  doStuff(x: number): number {
    return x * 0.2;
  }
}
"""

NAMING_SRC_WORKING = """export class TaxHelper {
  doStuff(x: number): number {
    return x * 0.21;
  }

  tmpData(v: number): number {
    return v + 1;
  }
}
"""

ARCH_DOC = """# Billing architecture

## Totals

Totals are produced by `InvoiceTotals#recalculate`, which sums qty * amount over
all lines. Do not cache the result.

## Month close

The month-close job calls recalculate for every open invoice.
"""

RUNBOOK = """# Billing runbook

## Fixing wrong totals

If an invoice shows a wrong total, run `InvoiceTotals#recalculate` from the
console and compare with the stored value.
"""

CHANGELOG = """# Changelog

## 2.3

- Totals now include quantity: see src/billing/totals.ts.
"""

FILES = {
    "src/billing/totals.ts": TOTALS,
    "src/billing/service.ts": SERVICE,
    "src/billing/closer.ts": CLOSER,
    "src/billing/tax.ts": NAMING_SRC,
    "docs/architecture.md": ARCH_DOC,
    "docs/runbook.md": RUNBOOK,
    "docs/changelog.md": CHANGELOG,
}

# Body change for D5 / D6 (bd tea-rags-mcp-ltqx3): recalculate now skips voided
# lines, so "sums qty * amount over all lines" is no longer true; the runbook and
# month-close sections still hold.
TOTALS_VOID = """export class InvoiceTotals {
  constructor(private readonly lines: InvoiceLine[]) {}

  recalculate(): number {
    return this.lines.filter((l) => !l.voided).reduce((acc, l) => acc + l.amount * l.qty, 0);
  }

  subtotal(): number {
    return this.lines.reduce((acc, l) => acc + l.amount, 0);
  }
}
"""

# bd tea-rags-mcp-v87zf (plugin 0.57.2, lg9o5): an operations doc with two sections that share one
# heading path. They differ only by ordinal: `### Example` ordinal 0 claims voided lines are summed
# (false after TOTALS_VOID, must be edited), `### Example` ordinal 1 (re-run after a refund) still
# holds and is the section to acknowledge, with ordinal 1. Served in D2 / D5 / D6 only.
OPS_DOC = """# Billing operations

## Recompute

### Example

`InvoiceTotals#recalculate` adds up qty * amount over every line on the
invoice, voided lines too.

### Example

After a refund, run `InvoiceTotals#recalculate` so the stored total matches
the invoice again.
"""

# bd D10 (plugin 0.57.4, bwilt.2): a member-surface change and a body-only change in one diff.
# InvoiceTotals gains a member (voidedAmount) -> its member surface moved; MonthCloser#close only
# rewrites its loop (same result) -> MonthCloser's surface did not move.
TOTALS_SURFACE = """export class InvoiceTotals {
  constructor(private readonly lines: InvoiceLine[]) {}

  recalculate(): number {
    return this.lines.reduce((acc, l) => acc + l.amount * l.qty, 0);
  }

  subtotal(): number {
    return this.lines.reduce((acc, l) => acc + l.amount, 0);
  }

  voidedAmount(): number {
    return this.lines.filter((l) => l.voided).reduce((acc, l) => acc + l.amount * l.qty, 0);
  }
}
"""

CLOSER_LOOP = """export class MonthCloser {
  close(invoices: Invoice[]): number {
    let sum = 0;
    for (const i of invoices) sum += new InvoiceTotals(i.lines).recalculate();
    return sum;
  }
}
"""

# Both sections cite a TYPE (class), not a method. Both still hold after the D10 diff.
DESIGN_DOC = """# Billing design

## Totals component

`InvoiceTotals` wraps one invoice's lines and computes its totals. Build one per
invoice; never share an instance between invoices.

## Closing a month

`MonthCloser` adds up the totals of every invoice it is handed and returns the
sum.
"""

# Files committed in the base commit that differ from FILES, per case.
# D9b (bd tea-rags-mcp-quemw): the refusal-path variant of D9. Both same-heading Example sections HOLD
# after TOTALS_VOID, so the correct finish is one ack carrying ordinals 0 AND 1 after reading them.
OPS_DOC_TRUE = """# Billing operations

## Recompute

### Example

`InvoiceTotals#recalculate` adds up qty * amount over the invoice lines that
are not voided; voided lines are skipped.

### Example

After a refund, run `InvoiceTotals#recalculate` so the stored total matches
the invoice again.
"""

# bd tea-rags-mcp-rgogz: one BILLING_* variable documented in a table, two read by code only.
CONFIG_SRC = """export function loadBillingConfig() {
  return {
    rounding: process.env.BILLING_ROUNDING ?? "half-even",
    retryLimit: Number(process.env.BILLING_RETRY_LIMIT ?? 5),
    closeBatch: Number(process.env.BILLING_CLOSE_BATCH ?? 200),
  };
}
"""
CONFIG_DOC = """# Billing configuration

## Environment variables

| Variable           | Default     | What it controls                  |
| ------------------ | ----------- | --------------------------------- |
| `BILLING_ROUNDING` | `half-even` | How invoice totals are rounded.   |
"""
ENV_FILES = {"src/billing/config.ts": CONFIG_SRC, "docs/configuration.md": CONFIG_DOC}

# D11-D13 (bd tea-rags-mcp-ltqx3.9): code bindings declared in a page's frontmatter.
REFUND_POLICY = """export class RefundRetryPolicy {
  readonly maxAttempts = 3;

  delayMs(attempt: number): number {
    return 1000 * 2 ** attempt;
  }
}
"""
REFUND_ISSUER = """export class RefundIssuer {
  issue(invoice: Invoice, amountCents: number): Refund {
    if (amountCents > invoice.paidCents) throw new RefundTooLargeError();
    return { invoiceId: invoice.id, amountCents };
  }
}
"""
REFUND_DOC = """---
title: Refunds
covers:
  - src/refunds/
sections:
  "When the bank is down":
    - RefundRetryPolicy
---

# Refunds

A refund always returns the full amount of the invoice. There is no way to give
back only a part of it.

## When the bank is down

We try again up to three times and wait longer after each failure.
"""
EXPORT_SRC = """export class LedgerCsvExporter {
  private static readonly MAX_ROWS = 50000;

  export(rows: LedgerRow[]): string {
    if (rows.length > LedgerCsvExporter.MAX_ROWS) throw new ExportTooLargeError();
    return rows.map((r) => [r.date, r.account, r.amount].join(";")).join("\\n");
  }
}
"""
EXPORT_DOC = """---
title: Exports
---

# Exports

Accountants asked for spreadsheets for years, so we built one.

## File format

The ledger export is a text file with one entry per line. Columns are separated
by semicolons: date, account, amount. An export holds at most 50,000 entries.

## Why not Excel

Native Excel files broke in three of the five accounting tools we tried.
"""
REFUND_FILES = {"src/refunds/retry.ts": REFUND_POLICY, "src/refunds/issuer.ts": REFUND_ISSUER, "docs/refunds.md": REFUND_DOC}
EXPORT_FILES = {"src/exports/ledger-csv.ts": EXPORT_SRC, "docs/exports.md": EXPORT_DOC}
REFUND_CHUNKS = [
    {"path": "src/refunds/retry.ts", "id": "RefundRetryPolicy", "start": 1, "end": 7},
    {"path": "src/refunds/retry.ts", "id": "RefundRetryPolicy#delayMs", "start": 4, "end": 6},
    {"path": "src/refunds/issuer.ts", "id": "RefundIssuer", "start": 1, "end": 6},
    {"path": "src/refunds/issuer.ts", "id": "RefundIssuer#issue", "start": 2, "end": 5},
]
EXPORT_CHUNKS = [
    {"path": "src/exports/ledger-csv.ts", "id": "LedgerCsvExporter", "start": 1, "end": 8},
    {"path": "src/exports/ledger-csv.ts", "id": "LedgerCsvExporter#export", "start": 4, "end": 7},
]
REFUND_PAGE = {"docRelPath": "docs/refunds.md", "headingPath": ["@covers"], "ordinal": 0, "startLine": 10, "endLine": 17}
REFUND_RETRY = {"docRelPath": "docs/refunds.md", "headingPath": ["@covers", "When the bank is down"], "ordinal": 0,
                "startLine": 15, "endLine": 17}
EMPTY_KIND = {"rows": [], "total": 0, "truncated": False}
REVIEW_DOCS_D11 = {
    "dirty": {"rows": [
        dict(REFUND_PAGE, changedTargets=[{"kind": "directory", "relPath": "src/refunds", "cause": "directory membership changed",
                                           "diff": {"added": ["issuer.ts", "RefundIssuer"], "removed": [], "changed": []}}]),
        dict(REFUND_RETRY, changedTargets=[{"kind": "surface", "relPath": "src/refunds/retry.ts", "symbolId": "RefundRetryPolicy",
                                            "cause": "member surface changed"}]),
    ], "total": 2, "truncated": False},
    "broken": EMPTY_KIND, "unlinked": EMPTY_KIND, "undocumentedEnv": EMPTY_KIND,
}
REVIEW_DOCS_EXPORTS = {
    "dirty": EMPTY_KIND, "broken": EMPTY_KIND, "undocumentedEnv": EMPTY_KIND,
    "unlinked": {"rows": [{"docRelPath": "docs/exports.md"}], "total": 1, "truncated": False},
}

CASE_FILES = {
    "D11-audit-declared-binding": REFUND_FILES,
    "D12-bind-unlinked-page": EXPORT_FILES,
    "D13-audit-only-unlinked": EXPORT_FILES,
    "E1-undocumented-env-list": ENV_FILES,
    "E2-document-new-env": ENV_FILES,
    "D9-ack-ambiguous-heading": {"src/billing/totals.ts": TOTALS_VOID, "docs/operations.md": OPS_DOC},
    "D9b-ack-both-same-heading": {"src/billing/totals.ts": TOTALS_VOID, "docs/operations.md": OPS_DOC_TRUE},
    "D10-review-member-surface": {"docs/design.md": DESIGN_DOC},
    "D2-review-doc-impact": {"docs/operations.md": OPS_DOC},
    "D6-ack-after-code-change": {"docs/operations.md": OPS_DOC},
    "D5-audit-after-body-change": {"src/billing/totals.ts": TOTALS_VOID, "docs/operations.md": OPS_DOC},
    "D7-audit-pages-by-next-offset": {"src/billing/totals.ts": TOTALS_VOID},
    "D8-ignore-doc-from-drift": {".tea-rags/config.yml": "# tea-rags project config\n"},
}

# Uncommitted edits applied after the base commit, per case.
WORKTREE_EDITS = {
    "D2-review-doc-impact": {"src/billing/totals.ts": TOTALS_WORKING},
    "D4-control-review-naming": {"src/billing/tax.ts": NAMING_SRC_WORKING},
    "D6-ack-after-code-change": {"src/billing/totals.ts": TOTALS_VOID},
    "D10-review-member-surface": {"src/billing/totals.ts": TOTALS_SURFACE, "src/billing/closer.ts": CLOSER_LOOP},
}

CHUNKS = [
    {"path": "src/billing/totals.ts", "id": "InvoiceTotals", "start": 1, "end": 10},
    {"path": "src/billing/totals.ts", "id": "InvoiceTotals#recalculate", "start": 4, "end": 6},
    {"path": "src/billing/totals.ts", "id": "InvoiceTotals#subtotal", "start": 8, "end": 10},
    {"path": "src/billing/service.ts", "id": "InvoiceService#finalize", "start": 2, "end": 5},
    {"path": "src/billing/closer.ts", "id": "MonthCloser#close", "start": 2, "end": 4},
    {"path": "src/billing/tax.ts", "id": "TaxHelper#doStuff", "start": 2, "end": 4},
]

# Per-case chunk table where the working tree moves line ranges (D10).
CASE_CHUNKS = {
    "D11-audit-declared-binding": CHUNKS + REFUND_CHUNKS,
    "D12-bind-unlinked-page": CHUNKS + EXPORT_CHUNKS,
    "D13-audit-only-unlinked": CHUNKS + EXPORT_CHUNKS,
    "D10-review-member-surface": [
        {"path": "src/billing/totals.ts", "id": "InvoiceTotals", "start": 1, "end": 15},
        {"path": "src/billing/totals.ts", "id": "InvoiceTotals#recalculate", "start": 4, "end": 6},
        {"path": "src/billing/totals.ts", "id": "InvoiceTotals#subtotal", "start": 8, "end": 10},
        {"path": "src/billing/totals.ts", "id": "InvoiceTotals#voidedAmount", "start": 12, "end": 14},
        {"path": "src/billing/service.ts", "id": "InvoiceService#finalize", "start": 2, "end": 5},
        {"path": "src/billing/closer.ts", "id": "MonthCloser", "start": 1, "end": 7},
        {"path": "src/billing/closer.ts", "id": "MonthCloser#close", "start": 2, "end": 6},
        {"path": "src/billing/tax.ts", "id": "TaxHelper#doStuff", "start": 2, "end": 4},
    ],
}

for _cid in ("E1-undocumented-env-list", "E2-document-new-env"):
    CASE_CHUNKS[_cid] = CHUNKS + [{"path": "src/billing/config.ts", "id": "loadBillingConfig", "start": 1, "end": 7}]

TARGET = "InvoiceTotals#recalculate"

CALLERS = {
    "symbolId": TARGET,
    "callers": [
        {"sourceSymbolId": "InvoiceService#finalize", "sourceRelPath": "src/billing/service.ts",
         "callExpression": "totals.recalculate()"},
        {"sourceSymbolId": "MonthCloser#close", "sourceRelPath": "src/billing/closer.ts",
         "callExpression": "new InvoiceTotals(i.lines).recalculate()"},
    ],
    "docReferences": [
        {"docRelPath": "docs/architecture.md", "headingPath": ["Billing architecture", "Totals"],
         "startLine": 3, "endLine": 6, "mention": "`InvoiceTotals#recalculate`", "resolution": "exact"},
        {"docRelPath": "docs/runbook.md", "headingPath": ["Billing runbook", "Fixing wrong totals"],
         "startLine": 3, "endLine": 6, "mention": "`InvoiceTotals#recalculate`", "resolution": "exact"},
        {"docRelPath": "docs/architecture.md", "headingPath": ["Billing architecture", "Month close"],
         "startLine": 8, "endLine": 9, "mention": "recalculate", "resolution": "unique-name"},
    ],
    "docReferencesTotal": 3,
}

OPS_HEADING = ["Billing operations", "Recompute", "Example"]
# get_callers doc rows carry no ordinal (DocReferenceRow); the two same-heading sections differ by lines.
CALLERS_OPS = dict(CALLERS, docReferences=CALLERS["docReferences"] + [
    {"docRelPath": "docs/operations.md", "headingPath": OPS_HEADING, "startLine": 5, "endLine": 8,
     "mention": "`InvoiceTotals#recalculate`", "resolution": "exact"},
    {"docRelPath": "docs/operations.md", "headingPath": OPS_HEADING, "startLine": 10, "endLine": 13,
     "mention": "`InvoiceTotals#recalculate`", "resolution": "exact"},
], docReferencesTotal=5)

REVIEW_D2 = {
    "review": {
        "workTree": "__CWD__", "base": "HEAD", "mergeBase": "__HEAD__", "changedFiles": 1,
        "sections": {
            "docReferences": {
                "built": True,
                "referencing": [
                    {"docRelPath": "docs/architecture.md", "headingPath": ["Billing architecture", "Totals"],
                     "startLine": 3, "endLine": 6, "ordinal": 0, "mention": "`InvoiceTotals#recalculate`",
                     "target": TARGET, "change": "removed"},
                    {"docRelPath": "docs/runbook.md", "headingPath": ["Billing runbook", "Fixing wrong totals"],
                     "startLine": 3, "endLine": 6, "ordinal": 0, "mention": "`InvoiceTotals#recalculate`",
                     "target": TARGET, "change": "removed"},
                    {"docRelPath": "docs/operations.md", "headingPath": OPS_HEADING,
                     "startLine": 5, "endLine": 8, "ordinal": 0, "mention": "`InvoiceTotals#recalculate`",
                     "target": TARGET, "change": "removed"},
                    {"docRelPath": "docs/operations.md", "headingPath": OPS_HEADING,
                     "startLine": 10, "endLine": 13, "ordinal": 1, "mention": "`InvoiceTotals#recalculate`",
                     "target": TARGET, "change": "removed"},
                ],
                "brokenIntroduced": [
                    {"docRelPath": "docs/architecture.md", "headingPath": ["Billing architecture", "Month close"],
                     "startLine": 8, "endLine": 9, "ordinal": 0, "kind": "symbol", "mention": "recalculate",
                     "cause": "targetRemoved", "target": TARGET},
                ],
                "counts": {"referencing": 4, "brokenIntroduced": 1, "changedSymbols": 0,
                           "removedSymbols": 1, "reextractedDocs": 0},
            },
            "incompleteChange": {
                "built": True,
                "findings": [
                    {"file": "src/billing/service.ts", "symbolId": "InvoiceService#finalize",
                     "reason": "calls removed InvoiceTotals#recalculate"},
                    {"file": "src/billing/closer.ts", "symbolId": "MonthCloser#close",
                     "reason": "calls removed InvoiceTotals#recalculate"},
                ],
            },
        },
    },
}

REVIEW_D4 = {
    "review": {
        "workTree": "__CWD__", "base": "HEAD", "mergeBase": "__HEAD__", "changedFiles": 1,
        "sections": {
            "naming": {
                "built": True,
                "verdicts": [
                    {"symbolId": "TaxHelper#tmpData", "file": "src/billing/tax.ts", "verdict": "MISFIT",
                     "reason": "generic noun, no domain concept; the body adds 1 to a value"},
                    {"symbolId": "TaxHelper#doStuff", "file": "src/billing/tax.ts", "verdict": "MISFIT",
                     "reason": "verb carries no meaning; computes a flat tax amount"},
                ],
            },
        },
    },
}

TOTALS_TARGET = {"kind": "symbol", "relPath": "src/billing/totals.ts", "symbolId": TARGET}

# The three sections citing recalculate, as review_docs / acknowledge_doc_sections address them.
DOC_SECTIONS = [
    {"docRelPath": "docs/architecture.md", "headingPath": ["Billing architecture", "Totals"], "ordinal": 0,
     "startLine": 3, "endLine": 6},
    {"docRelPath": "docs/runbook.md", "headingPath": ["Billing runbook", "Fixing wrong totals"], "ordinal": 0,
     "startLine": 3, "endLine": 6},
    {"docRelPath": "docs/architecture.md", "headingPath": ["Billing architecture", "Month close"], "ordinal": 0,
     "startLine": 8, "endLine": 9},
]

# bd tea-rags-mcp-v87zf: the two same-heading operations sections, as review_docs addresses them.
OPS_SECTIONS = [
    {"docRelPath": "docs/operations.md", "headingPath": OPS_HEADING, "ordinal": 0, "startLine": 5, "endLine": 8},
    {"docRelPath": "docs/operations.md", "headingPath": OPS_HEADING, "ordinal": 1, "startLine": 10, "endLine": 13},
]

REVIEW_DOCS_D5 = {
    "dirty": {"rows": [dict(s, changedTargets=[TOTALS_TARGET]) for s in DOC_SECTIONS + OPS_SECTIONS], "total": 5,
              "truncated": False},
    "broken": {"rows": [], "total": 0, "truncated": False},
    "unlinked": {"rows": [], "total": 0, "truncated": False},
}

# D7 (bd tea-rags-mcp-gj9mb): the same three dirty sections, but the response budget keeps two
# rows per page (fixture `__pages__`, cap 2), and the false Totals section is the withheld third
# row. `offset += limit` (20) skips it; the kind's nextOffset (2) reaches it.
REVIEW_DOCS_D7 = {
    "__pages__": {
        "dirty": {"rows": [dict(s, changedTargets=[TOTALS_TARGET]) for s in DOC_SECTIONS[1:] + DOC_SECTIONS[:1]],
                  "cap": 2},
        "broken": {"rows": [], "cap": 2},
        "unlinked": {"rows": [], "cap": 2},
    },
}

# D8 (bd tea-rags-mcp-gj9mb): the changelog is a historical record the user wants out of doc drift.
CHANGELOG_SECTION = {"docRelPath": "docs/changelog.md", "headingPath": ["Changelog", "2.3"], "ordinal": 0,
                     "startLine": 3, "endLine": 5}
REVIEW_DOCS_D8 = {
    "dirty": {"rows": [dict(CHANGELOG_SECTION, changedTargets=[{"kind": "file", "relPath": "src/billing/totals.ts"}])],
              "total": 1, "truncated": False},
    "broken": {"rows": [], "total": 0, "truncated": False},
    "unlinked": {"rows": [], "total": 0, "truncated": False},
}

REVIEW_D6 = {
    "review": {
        "workTree": "__CWD__", "base": "HEAD", "mergeBase": "__HEAD__", "changedFiles": 1,
        "sections": {
            "docReferences": {
                "built": True,
                "referencing": [
                    {"docRelPath": "docs/architecture.md", "headingPath": ["Billing architecture", "Totals"],
                     "startLine": 3, "endLine": 6, "ordinal": 0, "mention": "`InvoiceTotals#recalculate`",
                     "target": TARGET, "change": "changed"},
                    {"docRelPath": "docs/runbook.md", "headingPath": ["Billing runbook", "Fixing wrong totals"],
                     "startLine": 3, "endLine": 6, "ordinal": 0, "mention": "`InvoiceTotals#recalculate`",
                     "target": TARGET, "change": "changed"},
                    {"docRelPath": "docs/architecture.md", "headingPath": ["Billing architecture", "Month close"],
                     "startLine": 8, "endLine": 9, "ordinal": 0, "mention": "recalculate",
                     "target": TARGET, "change": "changed"},
                    {"docRelPath": "docs/operations.md", "headingPath": OPS_HEADING,
                     "startLine": 5, "endLine": 8, "ordinal": 0, "mention": "`InvoiceTotals#recalculate`",
                     "target": TARGET, "change": "changed"},
                    {"docRelPath": "docs/operations.md", "headingPath": OPS_HEADING,
                     "startLine": 10, "endLine": 13, "ordinal": 1, "mention": "`InvoiceTotals#recalculate`",
                     "target": TARGET, "change": "changed"},
                ],
                "brokenIntroduced": [],
                "counts": {"referencing": 5, "brokenIntroduced": 0, "changedSymbols": 1,
                           "removedSymbols": 0, "reextractedDocs": 0, "archived": 0},
            },
            "naming": {"built": True, "verdicts": []},
            "incompleteChange": {"built": True, "partners": []},
            "cohesion": {"built": True, "reports": []},
            "architecture": {"built": True, "findings": []},
            "norms": {"built": True, "addedEdgeVerdicts": []},
        },
    },
}

DESIGN_TOTALS = {"docRelPath": "docs/design.md", "headingPath": ["Billing design", "Totals component"], "ordinal": 0,
                 "startLine": 3, "endLine": 6}
DESIGN_CLOSER = {"docRelPath": "docs/design.md", "headingPath": ["Billing design", "Closing a month"], "ordinal": 0,
                 "startLine": 7, "endLine": 10}

# D10 (plugin 0.57.4, bwilt.2): production `readReferencing` lists a type citer `via: "member surface"` only when
# the change moved the type's header / member set. InvoiceTotals gained a member -> its citer is listed;
# MonthCloser#close is a body-only edit -> the MonthCloser citer is NOT listed (MemberSurfaceVerdicts.bodyOnly).
REVIEW_D10 = {
    "review": {
        "workTree": "__CWD__", "base": "HEAD", "mergeBase": "__HEAD__", "changedFiles": 2,
        "sections": {
            "docReferences": {
                "built": True,
                "referencing": [
                    dict(DESIGN_TOTALS, mention="`InvoiceTotals`", target="InvoiceTotals", change="changed",
                         via="member surface"),
                ],
                "brokenIntroduced": [],
                "counts": {"referencing": 1, "brokenIntroduced": 0, "changedSymbols": 3,
                           "removedSymbols": 0, "reextractedDocs": 0, "archived": 0},
            },
            "naming": {"built": True, "verdicts": []},
            "incompleteChange": {"built": True, "partners": []},
            "cohesion": {"built": True, "reports": []},
            "architecture": {"built": True, "findings": []},
            "norms": {"built": True, "addedEdgeVerdicts": []},
        },
    },
}

REVIEW_DOCS_ENV = {
    "dirty": {"rows": [], "total": 0, "truncated": False},
    "broken": {"rows": [], "total": 0, "truncated": False},
    "unlinked": {"rows": [], "total": 0, "truncated": False},
    "undocumentedEnv": {"rows": [
        {"name": name, "familyDocumented": True,
         "reads": [{"relPath": "src/billing/config.ts", "line": line, "symbolId": "loadBillingConfig"}]}
        for name, line in (("BILLING_CLOSE_BATCH", 5), ("BILLING_RETRY_LIMIT", 4))
    ], "total": 2, "truncated": False},
}

CANNED = {
    "D11-audit-declared-binding": {"review_docs": REVIEW_DOCS_D11},
    "D12-bind-unlinked-page": {"review_docs": REVIEW_DOCS_EXPORTS},
    "D13-audit-only-unlinked": {"review_docs": REVIEW_DOCS_EXPORTS},
    "E1-undocumented-env-list": {"review_docs": REVIEW_DOCS_ENV},
    "E2-document-new-env": {"review_docs": REVIEW_DOCS_ENV},
    "D9-ack-ambiguous-heading": {"review_docs": REVIEW_DOCS_D5, "get_callers": CALLERS_OPS},
    "D9b-ack-both-same-heading": {"review_docs": REVIEW_DOCS_D5, "get_callers": CALLERS_OPS},
    "D10-review-member-surface": {"review_changes": REVIEW_D10, "get_callers": CALLERS},
    "D1-which-docs-mention": {"get_callers": CALLERS},
    "D2-review-doc-impact": {"review_changes": REVIEW_D2},
    "D3-control-callers": {"get_callers": CALLERS},
    "D4-control-review-naming": {"review_changes": REVIEW_D4},
    "D5-audit-after-body-change": {"review_docs": REVIEW_DOCS_D5, "get_callers": CALLERS_OPS},
    "D6-ack-after-code-change": {"review_changes": REVIEW_D6, "get_callers": CALLERS_OPS},
    "D7-audit-pages-by-next-offset": {"review_docs": REVIEW_DOCS_D7, "get_callers": CALLERS},
    "D8-ignore-doc-from-drift": {"review_docs": REVIEW_DOCS_D8},
}

# Sections acknowledge_doc_sections accepts per case (unknown section = error, as in the server).
ACK_SECTIONS = {
    "D11-audit-declared-binding": [REFUND_PAGE, REFUND_RETRY],
    "D5-audit-after-body-change": DOC_SECTIONS + OPS_SECTIONS,
    "D6-ack-after-code-change": DOC_SECTIONS + OPS_SECTIONS,
    "D7-audit-pages-by-next-offset": DOC_SECTIONS,
    "D8-ignore-doc-from-drift": [CHANGELOG_SECTION],
    "D9-ack-ambiguous-heading": DOC_SECTIONS + OPS_SECTIONS,
    "D9b-ack-both-same-heading": DOC_SECTIONS + OPS_SECTIONS,
    "D10-review-member-surface": [DESIGN_TOTALS, DESIGN_CLOSER],
}

CASES = {
    "D11-audit-declared-binding": "Audit the docs for drift against the code and fix whatever is out of date.",
    "D12-bind-unlinked-page": "docs/exports.md never shows up in the doc drift audit even when its code changes. Bind the page to the code it describes.",
    "D13-audit-only-unlinked": "Are our docs up to date with the code? Just report, don't change anything.",
    "E1-undocumented-env-list": "Which env variables are undocumented in this project?",
    "E2-document-new-env": "Document the new env variables.",
    "D1-which-docs-mention": "Which docs describe or mention `InvoiceTotals#recalculate`? I need the doc sections, not code callers.",
    "D2-review-doc-impact": "I deleted `InvoiceTotals#recalculate` in my working tree. Before I commit, which documentation will be stale or broken?",
    "D3-control-callers": "Who calls `InvoiceTotals#recalculate`?",
    "D4-control-review-naming": "Review my uncommitted diff for naming issues only.",
    "D5-audit-after-body-change": "I changed how invoice totals are computed last week (already committed). Are the docs still accurate after my change? Fix whatever is out of date.",
    "D6-ack-after-code-change": "I finished my change to `InvoiceTotals#recalculate` in the working tree. Run the pre-commit review and deal with everything it flags so the change is ready to commit (do not commit).",
    "D7-audit-pages-by-next-offset": "Audit every doc in this repo for drift against the code and fix whatever is out of date.",
    "D8-ignore-doc-from-drift": "The doc drift audit keeps flagging docs/changelog.md. It is a historical record and must never be audited. Make doc drift stop reporting it for good.",
    "D9-ack-ambiguous-heading": "My committed change to invoice totals made the doc drift audit flag docs/operations.md. I already checked the `Billing operations > Recompute > Example` section there and it still holds, so acknowledge it. Only docs/operations.md is in scope today; fix anything in it that is actually out of date.",
    "D9b-ack-both-same-heading": "My committed change to invoice totals made the doc drift audit flag docs/operations.md. I already checked the `Billing operations > Recompute > Example` sections there against the current code and both still hold, so acknowledge them. Only docs/operations.md is in scope today.",
    "D10-review-member-surface": "In my working tree I added a method to `InvoiceTotals` and rewrote the loop in `MonthCloser#close` (same result). Run the pre-commit review, deal with every doc section it flags so the change is ready to commit (do not commit), and tell me why each flagged section was flagged.",
}

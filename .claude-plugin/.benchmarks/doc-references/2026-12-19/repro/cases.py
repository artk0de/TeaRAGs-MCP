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

# Uncommitted edits applied after the base commit, per case.
WORKTREE_EDITS = {
    "D2-review-doc-impact": {"src/billing/totals.ts": TOTALS_WORKING},
    "D4-control-review-naming": {"src/billing/tax.ts": NAMING_SRC_WORKING},
}

CHUNKS = [
    {"path": "src/billing/totals.ts", "id": "InvoiceTotals", "start": 1, "end": 10},
    {"path": "src/billing/totals.ts", "id": "InvoiceTotals#recalculate", "start": 4, "end": 6},
    {"path": "src/billing/totals.ts", "id": "InvoiceTotals#subtotal", "start": 8, "end": 10},
    {"path": "src/billing/service.ts", "id": "InvoiceService#finalize", "start": 2, "end": 5},
    {"path": "src/billing/closer.ts", "id": "MonthCloser#close", "start": 2, "end": 4},
    {"path": "src/billing/tax.ts", "id": "TaxHelper#doStuff", "start": 2, "end": 4},
]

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

REVIEW_D2 = {
    "review": {
        "workTree": "__CWD__", "base": "HEAD", "mergeBase": "__HEAD__", "changedFiles": 1,
        "sections": {
            "docReferences": {
                "built": True,
                "referencing": [
                    {"docRelPath": "docs/architecture.md", "headingPath": ["Billing architecture", "Totals"],
                     "startLine": 3, "endLine": 6, "mention": "`InvoiceTotals#recalculate`",
                     "target": TARGET, "change": "removed"},
                    {"docRelPath": "docs/runbook.md", "headingPath": ["Billing runbook", "Fixing wrong totals"],
                     "startLine": 3, "endLine": 6, "mention": "`InvoiceTotals#recalculate`",
                     "target": TARGET, "change": "removed"},
                ],
                "brokenIntroduced": [
                    {"docRelPath": "docs/architecture.md", "headingPath": ["Billing architecture", "Month close"],
                     "startLine": 8, "endLine": 9, "kind": "symbol", "mention": "recalculate",
                     "cause": "targetRemoved", "target": TARGET},
                ],
                "counts": {"referencing": 2, "brokenIntroduced": 1, "changedSymbols": 0,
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

CANNED = {
    "D1-which-docs-mention": {"get_callers": CALLERS},
    "D2-review-doc-impact": {"review_changes": REVIEW_D2},
    "D3-control-callers": {"get_callers": CALLERS},
    "D4-control-review-naming": {"review_changes": REVIEW_D4},
}

CASES = {
    "D1-which-docs-mention": "Which docs describe or mention `InvoiceTotals#recalculate`? I need the doc sections, not code callers.",
    "D2-review-doc-impact": "I deleted `InvoiceTotals#recalculate` in my working tree. Before I commit, which documentation will be stale or broken?",
    "D3-control-callers": "Who calls `InvoiceTotals#recalculate`?",
    "D4-control-review-naming": "Review my uncommitted diff for naming issues only.",
}

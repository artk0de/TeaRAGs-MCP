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

# Files committed in the base commit that differ from FILES, per case.
CASE_FILES = {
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

CANNED = {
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
    "D5-audit-after-body-change": DOC_SECTIONS + OPS_SECTIONS,
    "D6-ack-after-code-change": DOC_SECTIONS + OPS_SECTIONS,
    "D7-audit-pages-by-next-offset": DOC_SECTIONS,
    "D8-ignore-doc-from-drift": [CHANGELOG_SECTION],
}

CASES = {
    "D1-which-docs-mention": "Which docs describe or mention `InvoiceTotals#recalculate`? I need the doc sections, not code callers.",
    "D2-review-doc-impact": "I deleted `InvoiceTotals#recalculate` in my working tree. Before I commit, which documentation will be stale or broken?",
    "D3-control-callers": "Who calls `InvoiceTotals#recalculate`?",
    "D4-control-review-naming": "Review my uncommitted diff for naming issues only.",
    "D5-audit-after-body-change": "I changed how invoice totals are computed last week (already committed). Are the docs still accurate after my change? Fix whatever is out of date.",
    "D6-ack-after-code-change": "I finished my change to `InvoiceTotals#recalculate` in the working tree. Run the pre-commit review and deal with everything it flags so the change is ready to commit (do not commit).",
    "D7-audit-pages-by-next-offset": "Audit every doc in this repo for drift against the code and fix whatever is out of date.",
    "D8-ignore-doc-from-drift": "The doc drift audit keeps flagging docs/changelog.md. It is a historical record and must never be audited. Make doc drift stop reporting it for good.",
}

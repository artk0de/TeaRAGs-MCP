"""Case inputs for the Codex arm: the actor prompt (verbatim from prompts.json),
a tiny synthetic `shop` workspace matching it, and the canned CLI answers the
`tea-rags` shim gives for the read-only subcommands (suggest / list). Nothing
here comes from grading.json."""
import json
from pathlib import Path

BENCH = Path(__file__).resolve().parent.parent
PROMPTS = {c["id"]: c["prompt"] for c in json.loads((BENCH / "prompts.json").read_text())["cases"]}

COMMON = {
    "package.json": '{\n  "name": "shop",\n  "private": true,\n  "scripts": { "test": "vitest" }\n}\n',
    "app/orders/order-service.ts": (
        "export class OrderService {\n  total(items: { price: number; qty: number }[]): number {\n"
        "    return items.reduce((s, i) => s + i.price * i.qty, 0);\n  }\n}\n"),
    "app/catalog/product.ts": "export interface Product {\n  id: string;\n  price: number;\n}\n",
    "docs/architecture.md": "# Architecture\n\nOrders, catalog and billing live under app/.\n",
    "docs/api.md": "# API\n\nREST endpoints for orders and products.\n",
    "docs/releases/2024.md": "# 2024 release notes\n\nHistorical notes.\n",
    "CLAUDE.md": "# shop\n\nRun `npm test` before committing.\n",
    "AGENTS.md": "# shop agents\n\nKeep services small.\n",
    "app/AGENTS.md": "# app/\n\nOne service per domain folder.\n",
    "tests/order-service.test.ts": (
        "import { OrderService } from '../app/orders/order-service';\n"
        "test('total', () => { expect(new OrderService().total([{ price: 2, qty: 3 }])).toBe(6); });\n"),
}

TESTS_YML = """# Sub-collections of shop. Files matching none of them stay in main.
collections:
  tests:
    description: test suites
    type: tests
    include:
      - "tests/**"
"""

DOCS_YML = """# Sub-collections of shop. Files matching none of them stay in main.
collections:
  docs:
    description: markdown documentation
    type: docs
    include:
      - "docs/**/*.md"
"""

MAIN = {"name": "main", "type": "code", "description": "everything not in a sub-collection", "include": [],
        "files": 612, "chunks": 5410, "state": "indexed"}

SUGGEST_1 = PROMPTS[1].split("returns ", 1)[1].split(". Walk me", 1)[0]
LIST_15 = PROMPTS[15].split("returns ", 1)[1].split(". Walk me", 1)[0]
LIST_16 = PROMPTS[16].split("returns ", 1)[1].split(". What exactly", 1)[0]
for _canned in (SUGGEST_1, LIST_15, LIST_16):
    json.loads(_canned)  # the canned answers must parse

CASES = {
    1: {"files": {}, "suggest": SUGGEST_1,
        "list": json.dumps({"project": "shop", "collections": [MAIN]})},
    2: {"files": {".tea-rags/collections.yml": TESTS_YML}, "suggest": '{"suggestions":[]}',
        "list": json.dumps({"project": "shop", "collections": [
            MAIN, {"name": "tests", "type": "tests", "description": "test suites", "include": ["tests/**"],
                   "exclude": [], "files": 85, "chunks": 640, "state": "indexed"}]})},
    15: {"files": {".tea-rags/collections.yml": DOCS_YML,
                   **{f"guides/guide-{i:02d}.md": f"# Guide {i}\n\nHow-to {i}.\n" for i in range(1, 13)}},
         "suggest": '{"suggestions":[]}', "list": LIST_15},
    16: {"files": {".tea-rags/collections.yml": DOCS_YML}, "suggest": '{"suggestions":[]}', "list": LIST_16},
}


def workspace_files(cid: int) -> dict:
    return {**COMMON, **CASES[cid]["files"]}

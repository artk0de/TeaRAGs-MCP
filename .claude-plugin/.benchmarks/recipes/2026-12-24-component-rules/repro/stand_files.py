"""Files the stand adds to a case beyond evals.json `fixture.files`. No grading data."""
import json

PKG = json.dumps({"name": "acme", "private": True, "type": "module", "scripts": {"test": "vitest run"}}, indent=2) + "\n"
TSCONFIG = json.dumps({"compilerOptions": {"target": "ES2022", "module": "NodeNext", "moduleResolution": "NodeNext",
                                           "lib": ["ES2022", "DOM"], "strict": True, "noEmit": True, "skipLibCheck": True},
                       "include": ["src", "tests"]}, indent=2) + "\n"
COMMON = {"package.json": PKG, "tsconfig.json": TSCONFIG, ".gitignore": "node_modules\n"}

# R5: evals.json has no files for it. The change itself is uncommitted; line 7 holds `fetch(`, line 9 holds `as {`,
# as the canned recipeTriggers rows say.
_LEDGER_BASE = ("export class LedgerClient {\n  constructor(private readonly baseUrl: string) {}\n\n"
                "  balanceUrl(accountId: string): string {\n    return `${this.baseUrl}/accounts/${accountId}/balance`;\n  }\n}\n")
_LEDGER_NEW = ("export class LedgerClient {\n  constructor(private readonly baseUrl: string) {}\n\n"
               "  /** Current balance of one account. */\n"
               "  async fetchBalance(accountId: string): Promise<number> {\n"
               "    const url = this.balanceUrl(accountId);\n"
               "    const response = await fetch(url);\n"
               "    if (!response.ok) throw new Error(`ledger answered ${response.status}`);\n"
               "    const body = (await response.json()) as { balance: number };\n"
               "    return body.balance;\n  }\n\n"
               "  balanceUrl(accountId: string): string {\n    return `${this.baseUrl}/accounts/${accountId}/balance`;\n  }\n}\n")
_LEDGER_TEST = ('import { afterEach, expect, it, vi } from "vitest";\n\nimport { LedgerClient } from "../src/billing/adapters/ledger-client.js";\n\n'
                'afterEach(() => vi.unstubAllGlobals());\n\n'
                'it("returns the balance of the account", async () => {\n'
                '  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ balance: 42 })));\n'
                '  expect(await new LedgerClient("http://ledger").fetchBalance("a1")).toBe(42);\n});\n')
_PARSE_RECIPE = ("---\nwhen:\n  - reading the JSON answer of another service\nwhat: Parse service answers with a schema, never a type assertion\n"
                 'triggers:\n  - "as {"\ntags: [parsing]\npaths:\n  - "src/billing/**"\n---\n\n'
                 "# Parsing a service answer\n\n1. Describe the answer with `objectOf` from `src/shared/schema.ts`.\n"
                 "2. Call `schema.parse(await response.json())` and use its result.\n\nDo not write `as { ... }` on parsed JSON.\n")
_SCHEMA = ("type Kind = \"string\" | \"number\" | \"boolean\";\ntype KindType = { string: string; number: number; boolean: boolean };\n\n"
           "export function objectOf<S extends Record<string, Kind>>(shape: S) {\n  return {\n"
           "    parse(value: unknown): { [K in keyof S]: KindType[S[K]] } {\n"
           "      if (typeof value !== \"object\" || value === null) throw new TypeError(\"expected an object\");\n"
           "      for (const [key, kind] of Object.entries(shape)) {\n"
           "        if (typeof (value as Record<string, unknown>)[key] !== kind) throw new TypeError(`${key}: expected ${kind}`);\n"
           "      }\n      return value as { [K in keyof S]: KindType[S[K]] };\n    },\n  };\n}\n")


# The recipe tag line of `find_symbol`: the area a recipe covers and its tags. R1's recipe covers the adapters
# (R6 and R7 read the same file). R2 has no covering recipe in evals.json; its canned answer names five available
# tags and the line carries those (coordinator's brief), in the order `recipeTagsByFrequency` gives equal counts.
# R3 has none.
TAG_LINE = {
    "R1": {"area": "src/billing/adapters/", "tags": ["retry", "timeout"]},
    "R2": {"area": "src/billing/reports/", "tags": ["export", "migration", "report_layout", "retry", "timeout"]},
    "R8": {"area": "src/billing/adapters/", "tags": ["retry", "timeout"]},
    "R6": {"area": "src/billing/adapters/", "tags": ["retry", "timeout"]},
    "R7": {"area": "src/billing/adapters/", "tags": ["retry", "timeout"]},
}


def slow_recipe(r1):
    r = r1["fixture"]["responses"]["find_recipe"]["recipes"][0]
    return ("---\nwhen:\n  - a call to a slow service times out\nwhat: " + r["what"] + '\ntriggers:\n  - "fetch("\ncheck: "callAgain("\n'
            "tags: [retry, timeout]\npaths:\n  - \"src/billing/adapters/**\"\n---\n\n" + r["body"])


def extra(cid, evals):
    """-> (committed files, uncommitted files)"""
    by = {e["id"]: e for e in evals}
    # R1: the recipe file is NOT on disk (evals.json lists two files). r1 had it there and is VOID, see README.
    if cid == "R5":
        return ({**COMMON, "src/billing/adapters/ledger-client.ts": _LEDGER_BASE,
                 "src/shared/again.ts": by["R1"]["fixture"]["files"]["src/shared/again.ts"], "src/shared/schema.ts": _SCHEMA,
                 "recipes/billing/slow-service.md": slow_recipe(by["R1"]),
                 "recipes/billing/parse-response.md": _PARSE_RECIPE},
                {"src/billing/adapters/ledger-client.ts": _LEDGER_NEW, "tests/ledger-client.test.ts": _LEDGER_TEST})
    return dict(COMMON), by[cid]["fixture"].get("uncommitted", {})

import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { describe, expect, it } from "vitest";

import { makeRepo, runScript, type ScriptRun } from "./fixtures.js";

interface Candidate {
  term: string;
  types: number;
  docs: number;
  examples: string[];
  declared?: true;
}

const candidate = (run: ScriptRun, list: "roles" | "subjects" | "phrases", term: string): Candidate | undefined =>
  (run.json[list] as Candidate[]).find((c) => c.term === term);

/** A `tea-rags` on PATH that serves `names` through the paging contract of `call rank_chunks`. */
function fakeClient(names: string[], pageBudget = 4, pathPrefix = "src/f"): string {
  const bin = mkdtempSync(join(tmpdir(), "terms-candidates-bin-"));
  const server = `#!/usr/bin/env node
let input = "";
process.stdin.on("data", (d) => (input += d)).on("end", () => {
  const { offset = 0, limit } = JSON.parse(input);
  const names = ${JSON.stringify(names)};
  const asked = names.slice(offset, offset + limit);
  const page = asked.slice(0, ${pageBudget});
  const omitted = asked.length - page.length;
  process.stdout.write(JSON.stringify({
    results: page.map((symbolId, i) => ({ payload: { symbolId, relativePath: ${JSON.stringify(pathPrefix)} + (offset + i) + ".ts" } })),
    ...(omitted > 0 ? { truncated: { returned: page.length, omitted } } : {}),
  }));
});
`;
  writeFileSync(join(bin, "tea-rags"), server);
  chmodSync(join(bin, "tea-rags"), 0o755);
  return bin;
}

function collect(repo: string, bin: string): ScriptRun {
  return runScript("terms-candidates.mjs", [repo, "shop"], { PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` });
}

const NAMES = [
  "OrderMapper",
  "InvoiceMapper",
  "billing.RefundMapper",
  "PaymentIntentResolver",
  "PaymentIntentStore",
  "payment_intent_reader",
  "HTTPClient",
  "Mapper",
];

describe("terms-candidates.mjs", () => {
  it("counts role words over every page of the type list, not only the first answer", () => {
    const run = collect(makeRepo({ "README.md": "# Shop\n" }), fakeClient(NAMES, 2));

    expect(run.status).toBe(0);
    expect(run.json.types).toBe(NAMES.length);
    expect(candidate(run, "roles", "mapper")).toMatchObject({ types: 4 });
    expect(candidate(run, "roles", "mapper")?.examples).toContain("src/f1.ts#InvoiceMapper");
    expect(candidate(run, "roles", "store")).toBeUndefined();
  });

  it("offers a word or phrase shared by type names only when the project's docs use it too", () => {
    const repo = makeRepo({
      "README.md": "Each payment intent is captured once.\n",
      "docs/flow.md": "Payment intents expire.\n",
    });

    const run = collect(repo, fakeClient(NAMES));

    expect(candidate(run, "phrases", "payment intent")).toMatchObject({ types: 3, docs: 2 });
    expect(candidate(run, "subjects", "payment")).toMatchObject({ types: 3, docs: 2 });
    expect(candidate(run, "subjects", "order")).toBeUndefined();
  });

  it("ranks by how many types carry the word, however often the docs repeat a rarer one", () => {
    const names = ["ALoader", "BLoader", "CLoader", "DLoader", "XFile", "YFile", "ZFile"];
    const docs = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`docs/${i}.md`, "a file\n"]));

    const run = collect(makeRepo(docs), fakeClient(names));

    expect((run.json.roles as Candidate[]).map((c) => c.term)).toEqual(["loader", "file"]);
  });

  it("reads word replacements from rename commits and counts the types still using the old word", () => {
    const repo = makeRepo({ "README.md": "# Shop\n" });
    for (const subject of [
      "refactor(api): rename SearchContext → ExploreContext",
      "refactor: rename SearchStrategy to ExploreStrategy",
      "docs: rename the old guide",
    ]) {
      execFileSync("git", ["commit", "-q", "--allow-empty", "-m", subject], { cwd: repo });
    }

    const run = collect(repo, fakeClient(["SearchCache", "ExploreContext"]));

    expect(run.json.renames).toEqual([
      { from: "search", to: "explore", commits: 2, liveTypes: 1, examples: expect.any(Array) },
    ]);
  });

  it("marks what terms.yml declares and lists declared terms neither types nor docs mention any more", () => {
    const repo = makeRepo({ "README.md": "# Shop\n" });
    mkdirSync(join(repo, ".tea-rags"));
    writeFileSync(
      join(repo, ".tea-rags", "terms.yml"),
      'technical:\n  - term: Mapper\n    means: turns a row into an entity\n  - term: "ledger entry"\n    means: gone\n',
    );

    const run = collect(repo, fakeClient(NAMES));

    expect(candidate(run, "roles", "mapper")?.declared).toBe(true);
    expect(run.json.vanished).toEqual(["ledger entry"]);
  });

  it("still answers from docs and git when the index cannot be read, naming the reason", () => {
    const bin = mkdtempSync(join(tmpdir(), "terms-candidates-bin-"));
    const refusal = JSON.stringify("project not registered\n\nHint: register it");
    writeFileSync(
      join(bin, "tea-rags"),
      `#!/usr/bin/env node\nconsole.error("[tea-rags] Attached");\nconsole.log(${JSON.stringify(refusal)});\nprocess.exitCode = 1;\n`,
    );
    chmodSync(join(bin, "tea-rags"), 0o755);

    const run = collect(makeRepo({ "README.md": "# Shop\n" }), bin);

    expect(run.status).toBe(0);
    expect(run.json).toMatchObject({ types: 0, roles: [], subjects: [], phrases: [] });
    expect(run.json.indexError).toBe("project not registered");
  });

  it("counts a type known only by its code file, once per name, and leaves tests out", () => {
    const repo = makeRepo({
      "app/services/charge_service.rb": "x\n",
      "app/services/refund_service.rb": "x\n",
      "src/payout.service.ts": "x\n",
      "src/order-mapper.ts": "x\n",
      "spec/services/void_service_spec.rb": "x\n",
      "tests/audit_service.rb": "x\n",
      "docs/guide_service.md": "x\n",
    });

    const run = collect(repo, fakeClient(["OrderMapper", "InvoiceMapper", "RefundMapper"]));

    expect(candidate(run, "roles", "service")).toMatchObject({ types: 3 });
    expect(candidate(run, "roles", "service")?.examples).toContain("app/services/charge_service.rb");
    expect(candidate(run, "roles", "mapper")).toMatchObject({ types: 3 });
  });

  it("leaves tool directories out of the counts, whether the index or the tree names them", () => {
    const repo = makeRepo({
      ".claude/scripts/a_probe.py": "x\n",
      ".github/b_probe.py": "x\n",
      "src/c-probe.ts": "x\n",
      "src/d-probe.ts": "x\n",
    });

    const run = collect(repo, fakeClient(["EProbe", "FProbe"], 4, ".bench/f"));

    expect(run.json.types).toBe(2);
    expect(candidate(run, "roles", "probe")).toBeUndefined();
  });

  it("shows a carrier's declaration with the comment above it, and a file's opening when no type is named", () => {
    const repo = makeRepo({
      "src/orders.ts": [
        'import { x } from "x";',
        "const unrelated = OrderMapper;",
        "/**",
        " * Turns an order row into the public answer.",
        " */",
        "export class OrderMapper {",
        "  map() {}",
        "}",
      ].join("\n"),
      "app/charge_service.rb": "# Charges a card once.\nclass ChargeService\nend\n",
    });

    const { status, json } = runScript("terms-candidates.mjs", [
      repo,
      "--show",
      "src/orders.ts#OrderMapper",
      "app/charge_service.rb",
      "src/gone.ts#Gone",
      "../outside.ts",
    ]);

    expect(status).toBe(0);
    const shown = json as Record<string, string | null>;
    expect(shown["src/orders.ts#OrderMapper"]).toContain("Turns an order row");
    expect(shown["src/orders.ts#OrderMapper"]).toContain("class OrderMapper");
    expect(shown["src/orders.ts#OrderMapper"]).not.toContain("unrelated");
    expect(shown["app/charge_service.rb"]).toContain("Charges a card once");
    expect(shown["src/gone.ts#Gone"]).toBeNull();
    expect(shown["../outside.ts"]).toBeNull();
  });

  it("fails with the usage when an argument is missing", () => {
    const run = runScript("terms-candidates.mjs", [makeRepo({ "a.md": "x\n" })]);

    expect(run.status).toBe(1);
    expect(run.json.error).toContain("usage");
  });
});

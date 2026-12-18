/**
 * The index report prints a sub-collection's identity drift under its outcome
 * line, and `--json` carries it on that outcome (bd tea-rags-mcp-bp46g.2).
 */

import { describe, expect, it } from "vitest";

import { JsonProgressRenderer } from "../../../src/cli/index-progress/renderer.js";
import { IndexRunReportPrinter } from "../../../src/cli/index-progress/report-printer.js";
import { createColorizer } from "../../../src/cli/infra/color.js";
import type { CollectionIndexOutcome, IndexStatus } from "../../../src/core/api/public/index.js";

const plain = createColorizer({ env: {}, isTTY: false });
const docsDrift = {
  key: "EMBEDDING_MODEL",
  declared: "model-docs-next",
  indexed: "model-docs",
  source: "collections.yml" as const,
};
const projectRun: IndexStatus & { collections: CollectionIndexOutcome[] } = {
  isIndexed: true,
  status: "indexed",
  collectionName: "code_x",
  chunksCount: 100,
  collections: [
    { collection: "main", collectionName: "code_x", status: "completed" as const, filesRouted: 120, chunksCount: 900 },
    {
      collection: "docs",
      collectionName: "code_x__docs",
      status: "completed" as const,
      filesRouted: 4,
      chunksCount: 30,
      envDrift: [docsDrift],
    },
  ],
};

function printer(json: boolean): { out: string[]; printer: IndexRunReportPrinter } {
  const out: string[] = [];
  return {
    out,
    printer: new IndexRunReportPrinter({
      out: (s) => out.push(s),
      colors: plain,
      jsonRenderer: json ? new JsonProgressRenderer() : null,
      projectName: "proj",
      path: "/p",
    }),
  };
}

describe("IndexRunReportPrinter — a child's identity drift (bp46g.2)", () => {
  it("prints the drift line, with its scoped remedy, under the child's outcome line", () => {
    const { out, printer: p } = printer(false);
    p.printStatus(projectRun, 0);
    expect(out.slice(1)).toEqual([
      "main: completed · 120 files · 900 chunks",
      "docs: completed · 4 files · 30 chunks",
      "docs: [config] declared EMBEDDING_MODEL=model-docs-next (collections.yml), index built with model-docs" +
        " — Run: tea-rags index-codebase --project proj --collection docs --force",
    ]);
  });

  it("--json carries the drift on the child's outcome", () => {
    const { out, printer: p } = printer(true);
    p.printStatus(projectRun, 0);
    const parsed = JSON.parse(out[0]) as { collections: { collection: string; envDrift?: unknown }[] };
    expect(parsed.collections.find((c) => c.collection === "docs")?.envDrift).toEqual([docsDrift]);
  });
});

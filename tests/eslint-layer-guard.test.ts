/**
 * Layer-guard fixture test.
 *
 * The foundation eslint zones (`contracts`, `primitives`, `adapters`) were dead for
 * months: their globs were anchored at "core/", while every import
 * inside `src/core` is relative (`../domains/ingest/...`) and so never contains
 * the `core/` segment. Nothing matched, nothing was ever reported.
 *
 * A config-only fix is unverifiable by inspection, so this test lints fixture
 * sources at virtual paths inside each zone and asserts the expected message.
 *
 * The fixtures never touch disk (bd tea-rags-mcp-bbo1h.7). Writing them into
 * `src/` raced every parallel test that lists and then reads the source tree
 * (ENOENT on a fixture listed and then deleted), exposed their deliberate
 * violations to scanners, and left violating files behind on a crash.
 *
 * `lintText` with a virtual path cannot use the project's typed parsing: the
 * path is in no tsconfig program, so the parser rejects it before any rule runs.
 * The guard rules do not need type information, so this instance parses without
 * a project and runs them alone — the type-aware rules would refuse to run
 * without one.
 *
 * Two rules guard the layers: `tea-rags/boundaries`, generated from
 * `.tea-rags/boundaries.yml`, judges imports between the repository's files;
 * `@typescript-eslint/no-restricted-imports` keeps the package bans of
 * `primitives`, which a layer declaration cannot express.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";

import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");

/** Import target that survives the whole infra-tidy plan (never relocated). */
const STABLE_DOMAIN_MODULE = "domains/explore/reranker.js";

/** A domain file that is not a script: a layer owns it all the same. */
const DOMAIN_DATA_MODULE = "domains/language/swift/vocabulary/sdk-vocabulary.generated.json";

interface Fixture {
  /** Repo-relative path; its directory decides which zone applies. */
  path: string;
  source: string;
}

const FIXTURES = {
  adaptersToApi: {
    path: "src/core/adapters/__layer_guard_adapters_to_api__.ts",
    source: 'import "../api/public/index.js";\n',
  },
  adaptersToDomainData: {
    path: "src/core/adapters/__layer_guard_adapters_to_domain_data__.ts",
    source: `import v from "../${DOMAIN_DATA_MODULE}" with { type: "json" };\n\nexport const data: unknown = v;\n`,
  },
  adaptersToDomains: {
    path: "src/core/adapters/__layer_guard_adapters_to_domains__.ts",
    source: `import "../${STABLE_DOMAIN_MODULE}";\n`,
  },
  primitivesToDomains: {
    path: "src/core/primitives/math/__layer_guard_primitives_to_domains__.ts",
    source: `import "../../${STABLE_DOMAIN_MODULE}";\n`,
  },
  primitivesToAdapters: {
    path: "src/core/primitives/math/__layer_guard_primitives_to_adapters__.ts",
    source: 'import "../../adapters/qdrant/client.js";\n',
  },
  primitivesToNodeFs: {
    path: "src/core/primitives/math/__layer_guard_primitives_to_node_fs__.ts",
    source: 'import { readFileSync } from "node:fs";\n\nexport const read = readFileSync;\n',
  },
  primitivesToQdrantClient: {
    path: "src/core/primitives/math/__layer_guard_primitives_to_qdrant_client__.ts",
    source: 'import { QdrantClient } from "@qdrant/js-client-rest";\n\nexport const Client = QdrantClient;\n',
  },
  primitivesToContractsType: {
    path: "src/core/primitives/math/__layer_guard_primitives_to_contracts_type__.ts",
    source: 'import type { AstNode } from "../../contracts/types/ast.js";\n\nexport type Fixture = AstNode;\n',
  },
  contractsToPrimitives: {
    path: "src/core/contracts/__layer_guard_contracts_to_primitives__.ts",
    source: 'import "../primitives/graph/index.js";\n',
  },
  exploreToIngest: {
    path: "src/core/domains/explore/__layer_guard_explore_to_ingest__.ts",
    source: 'import "../ingest/index.js";\n',
  },
  exploreToLanguage: {
    path: "src/core/domains/explore/queries/__layer_guard_explore_to_language__.ts",
    source: 'import "../../language/index.js";\n',
  },
  exploreToOwnSubdir: {
    path: "src/core/domains/explore/__layer_guard_explore_to_own_subdir__.ts",
    source: 'import "./queries/index.js";\n',
  },
  trajectoryToExplore: {
    path: "src/core/domains/trajectory/__layer_guard_trajectory_to_explore__.ts",
    source: 'import "../explore/index.js";\n',
  },
  ingestToTrajectory: {
    path: "src/core/domains/ingest/__layer_guard_ingest_to_trajectory__.ts",
    source: 'import "../trajectory/index.js";\n',
  },
  ingestToExplore: {
    path: "src/core/domains/ingest/__layer_guard_ingest_to_explore__.ts",
    source: 'import "../explore/index.js";\n',
  },
  bootstrapToDomains: {
    path: "src/bootstrap/__layer_guard_bootstrap_to_domains__.ts",
    source: `import "../core/${STABLE_DOMAIN_MODULE}";\n`,
  },
  cliToAdaptersDynamically: {
    path: "src/cli/commands/__layer_guard_cli_to_adapters_dynamically__.ts",
    source: 'export const load = async () => import("../../core/adapters/qdrant/client.js");\n',
  },
} satisfies Record<string, Fixture>;

/** Generated from `.tea-rags/boundaries.yml`: which layer may import which. */
const LAYER_RULE_ID = "tea-rags/boundaries";
/** Hand-written: the I/O packages banned in `primitives`. */
const PACKAGE_RULE_ID = "@typescript-eslint/no-restricted-imports";

const messagesByFixture = new Map<string, string>();

beforeAll(async () => {
  const eslint = new ESLint({
    cwd: ROOT,
    // Virtual paths belong to no tsconfig program: parse without one.
    overrideConfig: { languageOptions: { parserOptions: { project: null, projectService: false } } },
    ruleFilter: ({ ruleId }) => ruleId === LAYER_RULE_ID || ruleId === PACKAGE_RULE_ID,
  });

  for (const fixture of Object.values(FIXTURES)) {
    const [result] = await eslint.lintText(fixture.source, { filePath: join(ROOT, fixture.path) });
    if (result === undefined) throw new Error(`no lint result for ${fixture.path}`);
    messagesByFixture.set(fixture.path, result.messages.map((m) => `${m.ruleId ?? "parse"}: ${m.message}`).join("\n"));
  }
});

function reportFor(fixture: Fixture): string {
  const report = messagesByFixture.get(fixture.path);
  if (report === undefined) throw new Error(`fixture was not linted: ${fixture.path}`);
  return report;
}

describe("eslint layer guard — foundation zones", () => {
  it("lints every fixture without a file at its path under src/", () => {
    for (const fixture of Object.values(FIXTURES)) {
      expect(existsSync(join(ROOT, fixture.path)), fixture.path).toBe(false);
    }
  });

  // Without this, a parse failure or an ignored path would make every
  // "allows" case pass vacuously: those reports carry a null ruleId.
  it("reports only the layer rule — every fixture parsed and reached it", () => {
    for (const fixture of Object.values(FIXTURES)) {
      for (const line of reportFor(fixture).split("\n").filter(Boolean)) {
        expect(line, fixture.path).toMatch(new RegExp(`^(?:${LAYER_RULE_ID}|${PACKAGE_RULE_ID}): `));
      }
    }
    expect(reportFor(FIXTURES.contractsToPrimitives)).toMatch(new RegExp(`^${LAYER_RULE_ID}: `));
  });

  it("rejects a relative adapters -> api import", () => {
    expect(reportFor(FIXTURES.adaptersToApi)).toContain("adapters may not depend on api-public");
  });

  it("rejects a relative adapters -> domains import", () => {
    expect(reportFor(FIXTURES.adaptersToDomains)).toContain("adapters may not depend on domains");
  });

  it("rejects an adapters -> domains import of a JSON module", () => {
    expect(reportFor(FIXTURES.adaptersToDomainData)).toContain("adapters may not depend on language");
  });

  it("rejects a relative primitives -> domains import", () => {
    expect(reportFor(FIXTURES.primitivesToDomains)).toContain("primitives may not depend on domains");
  });

  it("rejects a relative primitives -> adapters import", () => {
    expect(reportFor(FIXTURES.primitivesToAdapters)).toContain("primitives may not depend on adapters");
  });

  it("rejects a primitives -> node:fs import", () => {
    expect(reportFor(FIXTURES.primitivesToNodeFs)).toContain("primitives are I/O-free");
  });

  it("rejects a primitives -> I/O client package import", () => {
    expect(reportFor(FIXTURES.primitivesToQdrantClient)).toContain("primitives are I/O-free");
  });

  it("allows a primitives -> contracts type-only import", () => {
    expect(reportFor(FIXTURES.primitivesToContractsType)).toBe("");
  });

  it("rejects a relative contracts -> primitives import", () => {
    expect(reportFor(FIXTURES.contractsToPrimitives)).toContain("contracts may not depend on primitives");
  });

  it("rejects a relative explore -> ingest import", () => {
    expect(reportFor(FIXTURES.exploreToIngest)).toContain('slice "explore" may not depend on slice "ingest"');
  });

  it("rejects a relative explore -> language import", () => {
    expect(reportFor(FIXTURES.exploreToLanguage)).toContain("domains may not depend on language");
  });

  it("allows an explore import of its own subdirectory", () => {
    expect(reportFor(FIXTURES.exploreToOwnSubdir)).toBe("");
  });

  it("rejects a relative trajectory -> explore import", () => {
    expect(reportFor(FIXTURES.trajectoryToExplore)).toContain('slice "trajectory" may not depend on slice "explore"');
  });

  it("rejects a relative ingest -> trajectory import", () => {
    expect(reportFor(FIXTURES.ingestToTrajectory)).toContain('slice "ingest" may not depend on slice "trajectory"');
  });

  it("rejects a relative ingest -> explore import", () => {
    expect(reportFor(FIXTURES.ingestToExplore)).toContain('slice "ingest" may not depend on slice "explore"');
  });

  it("rejects a bootstrap -> domains import", () => {
    expect(reportFor(FIXTURES.bootstrapToDomains)).toContain("bootstrap may not depend on domains");
  });

  it("rejects a cli -> adapters import through import()", () => {
    expect(reportFor(FIXTURES.cliToAdaptersDynamically)).toContain("cli may not depend on adapters");
  });
});

/**
 * The project scan of a sub-collection run (bd tea-rags-mcp-fl2q.2.7): one walk
 * with the scanner the facade's own index run builds — its env's ingest config
 * plus the run's `extensions` / `ignorePatterns` overrides — and the digest of
 * those admission inputs. A facade built from a project env that adds an
 * extension admits files the process facade would drop.
 */

import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  cleanupTempDir,
  createTempTestDir,
  defaultTestConfig,
  defaultTrajectoryConfig,
  MockEmbeddingProvider,
  MockQdrantManager,
} from "../__helpers__/test-helpers.js";
import { IngestFacade } from "../../../../../src/core/api/index.js";

vi.mock("tree-sitter", () => ({
  default: class MockParser {
    setLanguage() {}
    parse() {
      return { rootNode: { type: "program", children: [], namedChildren: [], text: "" } };
    }
  },
}));
vi.mock("tree-sitter-bash", () => ({ default: {} }));
vi.mock("tree-sitter-go", () => ({ default: {} }));
vi.mock("tree-sitter-java", () => ({ default: {} }));
vi.mock("tree-sitter-javascript", () => ({ default: {} }));
vi.mock("tree-sitter-python", () => ({ default: {} }));
vi.mock("tree-sitter-rust", () => ({ default: {} }));
vi.mock("tree-sitter-typescript", () => ({ default: { typescript: {}, tsx: {} } }));

const noBlobReads = async (): Promise<never> => {
  throw new Error("blob reads are not expected");
};

describe("IngestFacade#scanProject (fl2q.2.7)", () => {
  let tempDir: string;
  let codebaseDir: string;

  const write = (relativePath: string, content = "export const x = 1;\n"): void => {
    const target = join(codebaseDir, relativePath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  };

  const facade = (supportedExtensions: string[]): IngestFacade =>
    new IngestFacade({
      qdrant: new MockQdrantManager() as any,
      embeddings: new MockEmbeddingProvider(),
      config: { ...defaultTestConfig(), supportedExtensions },
      trajectoryConfig: defaultTrajectoryConfig(),
      blobReaderFactory: noBlobReads,
    });

  const relative = (files: string[]): string[] => files.map((f) => f.slice(codebaseDir.length + 1)).sort();

  beforeEach(async () => {
    ({ tempDir, codebaseDir } = await createTempTestDir());
    codebaseDir = realpathSync(codebaseDir);
    write("src/a.ts");
    write("docs/guide.md", "# Guide\n");
    write("generated/skip.ts");
    write(".contextignore", "generated/\n");
  });

  afterEach(async () => {
    await cleanupTempDir(tempDir);
  });

  it("admits by the facade's own ingest config, ignore files included", async () => {
    const scan = await facade([".ts", ".md"]).scanProject(codebaseDir);
    expect(relative(scan.files)).toEqual(["docs/guide.md", "src/a.ts"]);
    expect(scan.admissionDigest).toMatch(/^[0-9a-f]{64}$/);
  });

  it("a facade whose env lacks an extension drops those files and digests differently", async () => {
    const withMd = await facade([".ts", ".md"]).scanProject(codebaseDir);
    const tsOnly = await facade([".ts"]).scanProject(codebaseDir);
    expect(relative(tsOnly.files)).toEqual(["src/a.ts"]);
    expect(tsOnly.admissionDigest).not.toBe(withMd.admissionDigest);
  });

  it("honours the run's extensions and ignorePatterns overrides, like the index run's scanner", async () => {
    const scan = await facade([".ts"]).scanProject(codebaseDir, {
      extensions: [".ts", ".md"],
      ignorePatterns: ["src/**"],
    });
    expect(relative(scan.files)).toEqual(["docs/guide.md"]);
  });
});

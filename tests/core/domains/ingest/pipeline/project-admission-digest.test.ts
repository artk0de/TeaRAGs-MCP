/**
 * The admission digest without a walk (bd tea-rags-mcp-fl2q.2.9): status
 * recomputes the routing fingerprint from the same scanner inputs an index run
 * folds in, and must never walk the tree to do it.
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
import { FileScanner } from "../../../../../src/core/domains/ingest/pipeline/scanner.js";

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

describe("IngestFacade#admissionDigest (fl2q.2.9)", () => {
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

  beforeEach(async () => {
    ({ tempDir, codebaseDir } = await createTempTestDir());
    codebaseDir = realpathSync(codebaseDir);
    write("src/a.ts");
    write(".contextignore", "generated/\n");
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanupTempDir(tempDir);
  });

  it("equals the walking scan's digest without walking the tree", async () => {
    const ingest = facade([".ts", ".md"]);
    const { admissionDigest: walked } = await ingest.scanProject(codebaseDir);
    const walk = vi.spyOn(FileScanner.prototype, "scanDirectory");
    expect(await ingest.admissionDigest(codebaseDir)).toBe(walked);
    expect(walk).not.toHaveBeenCalled();
  });

  it("changes when an ignore file changes", async () => {
    const ingest = facade([".ts"]);
    const before = await ingest.admissionDigest(codebaseDir);
    write(".contextignore", "generated/\nother/\n");
    expect(await ingest.admissionDigest(codebaseDir)).not.toBe(before);
  });
});

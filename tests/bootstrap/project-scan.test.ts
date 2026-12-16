import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createProjectScan } from "../../src/bootstrap/factory.js";

const ingestCode = {
  chunkSize: 2500,
  chunkOverlap: 300,
  supportedExtensions: [".rs", ".py"],
  ignorePatterns: [],
  enableHybridSearch: false,
  quantizationScalar: false,
  turboQuant: false,
};

/**
 * The project scan of a sub-collection run (bd tea-rags-mcp-fl2q.2.7) walks
 * with the scanner an index run builds: same admission, ignore contributions
 * included, plus the digest of those admission inputs.
 */
describe("createProjectScan", () => {
  let root: string;

  const write = (relativePath: string, content = "fn main() {}\n"): void => {
    const target = join(root, relativePath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "project-scan-"));
    write("src/main.py", "print(1)\n");
    write("docs/readme.txt", "not admitted\n");
    write("vendor/serde/.cargo-checksum.json", '{"files":{}}\n');
    write("vendor/serde/src/lib.rs");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("returns the admitted files only and a sha256 admission digest", async () => {
    const scan = await createProjectScan(ingestCode)(root);
    expect(scan.files.map((f) => f.slice(root.length + 1)).sort()).toEqual(["src/main.py"]);
    expect(scan.admissionDigest).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes the digest when the admission inputs change", async () => {
    const a = await createProjectScan(ingestCode)(root);
    const b = await createProjectScan({ ...ingestCode, supportedExtensions: [".py"] })(root);
    expect(b.admissionDigest).not.toBe(a.admissionDigest);
  });
});

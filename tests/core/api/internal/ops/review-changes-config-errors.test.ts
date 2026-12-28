/**
 * A broken `.tea-rags/` file never fails `review_changes` (bd tea-rags-mcp-15kmz):
 * the sections answer, and `review.configErrors` says what to fix — only for a
 * file one of the requested sections reads.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { copyGitRepoTemplate } from "../../../__helpers__/git-repo-template.js";
import { readBoundaryPolicy } from "../../../../../src/bootstrap/boundary-policy-lookup.js";
import { ProjectConfigDir } from "../../../../../src/core/adapters/filesystem/project-config-dir.js";
import {
  ReviewChangesOps,
  type ReviewChangesOpsDeps,
} from "../../../../../src/core/api/internal/ops/review-changes-ops.js";
import type { ReviewSectionId } from "../../../../../src/core/api/public/dto/review.js";
import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";

const VALID_BOUNDARIES = "version: 1\nlayers:\n  core:\n    paths: [src/**]\n    mayDependOn: []\n";
const VALID_COLLECTIONS = "collections:\n  docs:\n    description: Docs\n    type: docs\n    include: ['docs/**']\n";
const BROKEN_BOUNDARIES = "version: 1\nlayers: 7\n";
const BROKEN_COLLECTIONS =
  "collections:\n  docs:\n    description: Docs\n    type: no-such-type\n    include: ['docs/**']\n";

function writeUnder(root: string, relPath: string, text: string): void {
  mkdirSync(dirname(join(root, relPath)), { recursive: true });
  writeFileSync(join(root, relPath), text);
}

describe("ReviewChangesOps — broken project config", () => {
  let repo: string;

  const write = (relPath: string, text: string): void => {
    writeUnder(repo, relPath, text);
  };

  beforeEach(() => {
    const copy = copyGitRepoTemplate("review-config-errors", (root) => {
      const git = (...args: string[]) =>
        execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root });
      git("init", "-q", "-b", "main");
      writeUnder(root, "src/a.ts", "export const a = 1;\n");
      writeUnder(root, ".tea-rags/boundaries.yml", VALID_BOUNDARIES);
      writeUnder(root, ".tea-rags/collections.yml", VALID_COLLECTIONS);
      git("add", "-A");
      git("commit", "-q", "-m", "base");
    });
    repo = realpathSync(copy.root);
    write("src/a.ts", "export const a = 2;\n");
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  async function review(sections: ReviewSectionId[], deps: Partial<ReviewChangesOpsDeps> = {}) {
    const parent = { collectionName: "code_main", path: repo, name: "proj" } as CollectionEntry;
    const child = { ...parent, collectionName: "code_docs", name: null, parent: "code_main", childName: "docs" };
    const entries = [parent, child as unknown as CollectionEntry];
    // Answers every graph read as an index that built no doc reference.
    const graphReads: Record<string, () => Promise<unknown>> = {
      docReferenceSummary: async () => ({ docFiles: 0 }),
    };
    const graphDb = new Proxy(graphReads, {
      get: (reads, name) => (name === "then" ? undefined : (reads[String(name)] ?? (async () => []))),
    });
    const { review: answer } = await new ReviewChangesOps({
      pool: {
        acquireReader: async () => ({ graphDb, symbolTable: {} }),
        hasDatabase: () => true,
      } as unknown as ReviewChangesOpsDeps["pool"],
      collectionRegistry: {
        get: (name) => entries.find((entry) => entry.collectionName === name) ?? null,
        list: () => entries,
        findByName: (name) => (name === "proj" ? parent : null),
        findByPath: () => null,
      },
      lexiconOps: {
        getNamingLexicon: vi.fn(async () => ({ scope: "", byType: [], names: [], review: { findings: [] } }) as never),
      },
      windowMonths: 6,
      readBoundaryPolicy,
      docDriftIgnoreLookup: () => new ProjectConfigDir(repo).readDocDriftIgnoreScopes(),
      ...deps,
    }).reviewChanges({ project: "proj", path: repo, sections });
    return answer;
  }

  it("lists no config error while every file is valid", async () => {
    expect(await review(["naming", "architecture", "docReferences"])).not.toHaveProperty("configErrors");
  });

  describe("boundaries.yml", () => {
    beforeEach(() => {
      write(".tea-rags/boundaries.yml", BROKEN_BOUNDARIES);
    });

    it("answers the review and says which file to fix and that the user must be told", async () => {
      const answer = await review(["naming", "architecture"]);

      expect(Object.keys(answer.sections)).toEqual(["naming", "architecture"]);
      expect(answer.configErrors).toEqual([
        {
          section: "architecture",
          message: expect.stringContaining(join(repo, ".tea-rags", "boundaries.yml")),
          hint: expect.stringMatching(/tell the user.*tea-rags boundaries check/isu),
        },
      ]);
    });

    it("says nothing when the architecture section was not requested", async () => {
      expect(await review(["naming", "docReferences"])).not.toHaveProperty("configErrors");
    });
  });

  describe("collections.yml", () => {
    beforeEach(() => {
      write(".tea-rags/collections.yml", BROKEN_COLLECTIONS);
    });

    it("answers every section and reports the file its docReferences section could not read", async () => {
      const answer = await review(["naming", "docReferences"]);

      expect(answer.sections.naming).toMatchObject({ built: true });
      expect(answer.sections.docReferences).toMatchObject({ built: true });
      expect(answer.configErrors).toEqual([
        {
          section: "docReferences",
          message: expect.stringContaining(join(repo, ".tea-rags", "collections.yml")),
          hint: expect.stringMatching(/tell the user/iu),
        },
      ]);
    });

    it("says nothing when no requested section reads the file", async () => {
      const answer = await review(["naming"]);

      expect(answer.sections.naming).toMatchObject({ built: true });
      expect(answer).not.toHaveProperty("configErrors");
    });
  });

  it("reports each broken file once on a review split by collection", async () => {
    write(".tea-rags/boundaries.yml", BROKEN_BOUNDARIES);
    write(".tea-rags/collections.yml", BROKEN_COLLECTIONS);
    write("docs/a.md", "# A\n");

    const answer = await review(["naming", "architecture", "docReferences"], {
      collectionRoute: (name) => (relPath) => relPath.startsWith("docs/") === (name === "code_docs"),
    });

    expect(answer.collections).toHaveLength(2);
    expect(answer.configErrors?.map(({ section }) => section)).toEqual(["architecture", "docReferences"]);
  });
});

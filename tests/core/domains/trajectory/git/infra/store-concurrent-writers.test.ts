/**
 * The git stores are machine-wide: two index runs of one repository (a worktree
 * beside its main checkout) save the same target at the same time. A store must
 * therefore never write into, or publish, the staging file of another process.
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { GitCommitDiscoveryStore } from "../../../../../../src/core/domains/trajectory/git/history/commit-discovery-store.js";
import { GitBlameStore } from "../../../../../../src/core/domains/trajectory/git/infra/blame-store.js";
import { FileChurnDiscoveryStore } from "../../../../../../src/core/domains/trajectory/git/infra/file-churn-discovery-store.js";
import { GitFileLifetimeStore } from "../../../../../../src/core/domains/trajectory/git/infra/file-lifetime-store.js";

const REPO_ROOT = "/some/repo";
const HEAD = "a".repeat(40);
const SINCE_ISO = "2026-01-04T00:00:00.000Z";
const FOREIGN_STAGING = "half of another process's snap";

const LINE = { lineNumber: 1, sha: HEAD, author: "Alice", authorEmail: "alice@example.com", timestamp: 1700000001 };
const STAMPS = { lastModifiedAt: 500, firstCreatedAt: 100, lastCommitHash: "s3" };

const STORES: { name: string; file: string; save: (baseDir: string) => void; loads: (baseDir: string) => boolean }[] = [
  {
    name: "GitCommitDiscoveryStore",
    file: `${HEAD}.json`,
    save: (dir) => {
      new GitCommitDiscoveryStore(dir).save(REPO_ROOT, HEAD, SINCE_ISO, []);
    },
    loads: (dir) => new GitCommitDiscoveryStore(dir).load(REPO_ROOT, HEAD) !== null,
  },
  {
    name: "FileChurnDiscoveryStore",
    file: `${HEAD}.json`,
    save: (dir) => {
      new FileChurnDiscoveryStore(dir).save(REPO_ROOT, HEAD, SINCE_ISO, []);
    },
    loads: (dir) => new FileChurnDiscoveryStore(dir).load(REPO_ROOT, HEAD) !== null,
  },
  {
    name: "GitBlameStore",
    file: "blame.json",
    save: (dir) => {
      new GitBlameStore(dir).save(REPO_ROOT, new Map([["src/a.ts", { oid: "1".repeat(40), lines: [LINE] }]]));
    },
    loads: (dir) => new GitBlameStore(dir).load(REPO_ROOT) !== null,
  },
  {
    name: "GitFileLifetimeStore",
    file: "lifetime.json",
    save: (dir) => {
      new GitFileLifetimeStore(dir).save(REPO_ROOT, HEAD, new Map([["src/a.ts", STAMPS]]));
    },
    loads: (dir) => new GitFileLifetimeStore(dir).load(REPO_ROOT) !== null,
  },
];

describe("git stores written by two processes at once", () => {
  let baseDir: string;

  beforeEach(() => {
    baseDir = mkdtempSync(join(tmpdir(), "git-store-writers-"));
  });
  afterEach(() => {
    rmSync(baseDir, { recursive: true, force: true });
  });

  it.each(STORES)("$name saves beside a staging file another writer holds open", ({ file, save, loads }) => {
    const dir = join(baseDir, createHash("sha256").update(REPO_ROOT).digest("hex").slice(0, 16));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${file}.tmp`), FOREIGN_STAGING);

    save(baseDir);

    expect(loads(baseDir)).toBe(true);
    expect(readdirSync(dir).sort()).toEqual([file, `${file}.tmp`]);
    expect(readFileSync(join(dir, `${file}.tmp`), "utf8")).toBe(FOREIGN_STAGING);
  });
});

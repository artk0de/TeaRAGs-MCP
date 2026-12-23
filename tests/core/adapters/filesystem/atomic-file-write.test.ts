/**
 * A file another process may be reading is replaced whole, never rewritten in
 * place (bd tea-rags-mcp-2y9wk).
 */
import {
  chmodSync,
  closeSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { writeFileAtomicSync } from "../../../../src/core/adapters/filesystem/atomic-file-write.js";
import { CollectionsYamlEditor } from "../../../../src/core/adapters/filesystem/collections-yaml-editor.js";
import { StatsCache } from "../../../../src/core/adapters/filesystem/stats-cache.js";
import { attachDaemonRef } from "../../../../src/core/adapters/qdrant/embedded/daemon-refs.js";
import type { CollectionSignalStats } from "../../../../src/core/contracts/types/trajectory.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "atomic-write-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** What a reader that opened `path` before `write` ran gets once it reads. */
function readAcross(path: string, write: () => void): string {
  const fd = openSync(path, "r");
  try {
    write();
    return readFileSync(fd, "utf-8");
  } finally {
    closeSync(fd);
  }
}

describe("a reader that opened the file before a write still gets the old file whole", () => {
  function stats(computedAt: number): CollectionSignalStats {
    return {
      perSignal: new Map(),
      perLanguage: new Map(),
      distributions: {} as CollectionSignalStats["distributions"],
      computedAt,
    };
  }

  it("StatsCache#save", () => {
    const cache = new StatsCache(dir);
    cache.save("col", stats(1));
    const path = join(dir, "col.stats.json");
    const before = readFileSync(path, "utf-8");

    expect(
      readAcross(path, () => {
        cache.save("col", stats(2));
      }),
    ).toBe(before);
    expect(cache.load("col")?.computedAt).toBe(2);
  });

  it("StatsCache#clone", () => {
    const cache = new StatsCache(dir);
    cache.save("source", stats(2));
    cache.save("target", stats(1));
    const path = join(dir, "target.stats.json");
    const before = readFileSync(path, "utf-8");

    expect(
      readAcross(path, () => {
        cache.clone("source", "target");
      }),
    ).toBe(before);
    expect(cache.load("target")?.computedAt).toBe(2);
  });

  it("CollectionsYamlEditor#add", () => {
    mkdirSync(join(dir, ".tea-rags"));
    const path = join(dir, ".tea-rags", "collections.yml");
    const before = "collections:\n  docs:\n    description: Docs\n    type: docs\n    include: [docs/**]\n";
    writeFileSync(path, before);

    const add = (): void => {
      new CollectionsYamlEditor(dir).add({ name: "specs", description: "Specs", type: "docs", include: ["specs/**"] });
    };

    expect(readAcross(path, add)).toBe(before);
    expect(readFileSync(path, "utf-8")).toContain("specs:");
  });

  it("the daemon refs file", () => {
    const path = join(dir, "daemon.refs");
    attachDaemonRef(path, 4242, () => true);

    expect(readAcross(path, () => attachDaemonRef(path, 5151, () => true))).toBe("1\n4242");
    expect(readFileSync(path, "utf-8")).toBe("2\n4242\n5151");
  });
});

describe("writeFileAtomicSync", () => {
  it("creates a file that did not exist and leaves nothing beside it", () => {
    writeFileAtomicSync(join(dir, "new.json"), "{}");

    expect(readFileSync(join(dir, "new.json"), "utf-8")).toBe("{}");
    expect(readdirSync(dir)).toEqual(["new.json"]);
  });

  it("removes its temp file and rejects when the target cannot be replaced", () => {
    mkdirSync(join(dir, "occupied", "child"), { recursive: true });

    expect(() => {
      writeFileAtomicSync(join(dir, "occupied"), "x");
    }).toThrow();
    expect(readdirSync(dir)).toEqual(["occupied"]);
  });

  it("refuses a read-only file as a write in place does", () => {
    const path = join(dir, "locked");
    writeFileSync(path, "old");
    chmodSync(path, 0o444);

    expect(() => {
      writeFileAtomicSync(path, "new");
    }).toThrow(/EACCES/);
    expect(readFileSync(path, "utf-8")).toBe("old");
  });

  it("keeps the permissions of the file it replaces", () => {
    const path = join(dir, "private");
    writeFileSync(path, "old");
    chmodSync(path, 0o600);

    writeFileAtomicSync(path, "new");

    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("writes through a symlink instead of replacing it", () => {
    const real = join(dir, "real.yml");
    const link = join(dir, "link.yml");
    writeFileSync(real, "old");
    symlinkSync(real, link);

    writeFileAtomicSync(link, "new");

    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(real, "utf-8")).toBe("new");
  });
});

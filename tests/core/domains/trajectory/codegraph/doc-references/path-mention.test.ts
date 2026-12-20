/**
 * `isBrokenPathMention` (bd tea-rags-mcp-ze483): a dead inline path mention is
 * broken only when it is path-shaped, carries no placeholder syntax, and git
 * history once tracked one of its readings.
 */
import { describe, expect, it } from "vitest";

import {
  everTrackedPaths,
  isBrokenPathMention,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";

const TRACKED = new Set([
  "src/core/api/errors.ts",
  "tests/core/domains/ingest/enrichment",
  "tests/core/domains/ingest",
  "tests/core/domains",
  "tests/core",
  "tests",
  "src/core/api",
  "src/core",
  "src",
  "docs/old-guide.md",
  "docs",
]);
const everTracked = (relPath: string): boolean => TRACKED.has(relPath);

describe("isBrokenPathMention", () => {
  it("keeps a once-tracked, now deleted file broken", () => {
    expect(isBrokenPathMention("docs/a.md", "src/core/api/errors.ts", "src/core/api/errors.ts", everTracked)).toBe(
      true,
    );
  });

  it("keeps a once-tracked, now deleted directory broken", () => {
    const dir = "tests/core/domains/ingest/enrichment/";
    expect(isBrokenPathMention("docs/a.md", dir, dir, everTracked)).toBe(true);
  });

  it("reads the mention relative to the doc's directory as well as the root", () => {
    expect(isBrokenPathMention("docs/a.md", "./old-guide.md", "./old-guide.md", everTracked)).toBe(true);
  });

  it("drops a never-tracked placeholder whose parent exists", () => {
    expect(isBrokenPathMention("docs/a.md", "src/auth/", "src/auth/", everTracked)).toBe(false);
    expect(isBrokenPathMention("README.md", "docs/billing.md", "docs/billing.md", everTracked)).toBe(false);
  });

  it("drops a dotted field path: no directory part and no file extension", () => {
    expect(isBrokenPathMention("docs/a.md", "workingTree.project", "workingTree.project", undefined)).toBe(false);
    expect(isBrokenPathMention("docs/a.md", "drillDown.files", "drillDown.files", undefined)).toBe(false);
  });

  it("drops a mention carrying glob or template syntax", () => {
    expect(isBrokenPathMention("docs/a.md", "x.y.z", "<x.y.z>", undefined)).toBe(false);
    expect(isBrokenPathMention("docs/a.md", "src/**/x.ts", "src/**/x.ts", undefined)).toBe(false);
    expect(isBrokenPathMention("docs/a.md", "src/{a,b}/x.ts", "src/{a,b}/x.ts", undefined)).toBe(false);
    expect(isBrokenPathMention("docs/a.md", "src/.../x.ts", "src/.../x.ts", undefined)).toBe(false);
  });

  it("keeps a path-shaped mention broken when history is unavailable", () => {
    expect(isBrokenPathMention("docs/a.md", "src/auth/", "src/auth/", undefined)).toBe(true);
    expect(isBrokenPathMention("README.md", "docs/billing.md", "docs/billing.md", undefined)).toBe(true);
  });
});

describe("everTrackedPaths", () => {
  it("answers every path the history names and every directory above one", () => {
    const tracked = everTrackedPaths(new Map([["src/core/api/errors.ts", { sha: "a1", time: 1 }]]));
    const probes = ["src/core/api/errors.ts", "src/core/api", "src", "src/core/x.ts", "lib"];
    expect(probes.map((path) => tracked?.(path))).toEqual([true, true, true, false, false]);
  });

  it("is unavailable when the pass holds no committed path", () => {
    expect(everTrackedPaths(new Map())).toBeUndefined();
    expect(everTrackedPaths(new Map([["new.ts", { sha: null, time: Number.POSITIVE_INFINITY }]]))).toBeUndefined();
  });
});

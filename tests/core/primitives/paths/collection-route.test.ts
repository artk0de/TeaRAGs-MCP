import { describe, expect, it } from "vitest";

import {
  collectionMembership,
  collectionRoutingFingerprint,
  compileCollectionRoute,
  compileCollectionScope,
} from "../../../../src/core/primitives/paths/collection-route.js";

describe("compileCollectionScope", () => {
  it("matches a root and nested file with a **/ glob", () => {
    const match = compileCollectionScope({ include: ["**/CLAUDE.md"], exclude: [] });
    expect(match("CLAUDE.md")).toBe(true);
    expect(match("a/b/CLAUDE.md")).toBe(true);
    expect(match("a/b/README.md")).toBe(false);
  });

  it("expands brace alternatives", () => {
    const match = compileCollectionScope({ include: ["client/**/*.{ts,vue}"], exclude: [] });
    expect(match("client/src/a.ts")).toBe(true);
    expect(match("client/src/b.vue")).toBe(true);
    expect(match("client/src/c.css")).toBe(false);
  });

  it("removes excluded paths from the included set", () => {
    const match = compileCollectionScope({ include: ["**/CLAUDE.md"], exclude: ["node_modules/**"] });
    expect(match("a/CLAUDE.md")).toBe(true);
    expect(match("node_modules/x/CLAUDE.md")).toBe(false);
  });

  it("matches files under dot directories", () => {
    const match = compileCollectionScope({ include: ["**/*.md"], exclude: [] });
    expect(match(".claude/x.md")).toBe(true);
  });
});

describe("collectionMembership", () => {
  it("returns every matching collection name in declaration order", () => {
    const scopes = [
      { name: "markdown", scope: { include: ["**/*.md"], exclude: [] } },
      { name: "code", scope: { include: ["src/**"], exclude: [] } },
      { name: "specs", scope: { include: ["docs/specs/**"], exclude: [] } },
    ];
    expect(collectionMembership("docs/specs/a.md", scopes)).toEqual(["markdown", "specs"]);
    expect(collectionMembership("src/a.ts", scopes)).toEqual(["code"]);
    expect(collectionMembership("other/a.txt", scopes)).toEqual([]);
  });
});

describe("compileCollectionRoute", () => {
  it("child route answers by its own scope", () => {
    const match = compileCollectionRoute({ kind: "child", scope: { include: ["docs/**"], exclude: [] } });
    expect(match("docs/a.md")).toBe(true);
    expect(match("src/a.ts")).toBe(false);
  });

  it("remainder excludes files any child scope routes", () => {
    const match = compileCollectionRoute({
      kind: "remainder",
      childScopes: [
        { include: ["docs/**"], exclude: [] },
        { include: ["**/CLAUDE.md"], exclude: [] },
      ],
    });
    expect(match("docs/a.md")).toBe(false);
    expect(match("pkg/CLAUDE.md")).toBe(false);
    expect(match("src/a.ts")).toBe(true);
  });

  it("remainder with zero children takes everything", () => {
    const match = compileCollectionRoute({ kind: "remainder", childScopes: [] });
    expect(match("anything/at/all.ts")).toBe(true);
  });
});

describe("collectionRoutingFingerprint", () => {
  const child = (include: string[]) => ({ kind: "child" as const, scope: { include, exclude: [] } });

  it("marks only an opted-in child as changed when enabling ignored files", () => {
    const fingerprint = (includeIgnored?: boolean) =>
      collectionRoutingFingerprint({ own: { ...child(["notes/**"]), includeIgnored }, admissionDigest: "d" });
    expect(fingerprint(true)).not.toBe(fingerprint());
    expect(fingerprint(false)).toBe(fingerprint());
  });

  it("is stable under glob reordering", () => {
    const a = collectionRoutingFingerprint({ own: child(["a/**", "b/**"]), admissionDigest: "d" });
    const b = collectionRoutingFingerprint({ own: child(["b/**", "a/**"]), admissionDigest: "d" });
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes when another child's glob changes (remainder)", () => {
    const remainder = (glob: string) => ({
      kind: "remainder" as const,
      childScopes: [{ include: [glob], exclude: [] }],
    });
    const a = collectionRoutingFingerprint({ own: remainder("docs/**"), admissionDigest: "d" });
    const b = collectionRoutingFingerprint({ own: remainder("docs2/**"), admissionDigest: "d" });
    expect(a).not.toBe(b);
  });

  it("changes when admissionDigest changes", () => {
    const a = collectionRoutingFingerprint({ own: child(["a/**"]), admissionDigest: "d1" });
    const b = collectionRoutingFingerprint({ own: child(["a/**"]), admissionDigest: "d2" });
    expect(a).not.toBe(b);
  });
});

/**
 * Files a recipes collection claims belong to it alone (hyp8y.1.2): every
 * sibling of another type yields them, and only then does its routing
 * fingerprint move.
 */
import { describe, expect, it } from "vitest";

import type { CollectionRouteSpec } from "../../../../src/core/contracts/types/collection-route.js";
import type { TypedCollectionScope } from "../../../../src/core/contracts/types/project-config.js";
import {
  childScopeAmong,
  collectionRoutingFingerprint,
  compileCollectionRoute,
} from "../../../../src/core/primitives/paths/index.js";

const docs: TypedCollectionScope = { type: "docs", include: ["docs/**", "**/*.md"], exclude: ["x/**"] };
const tests: TypedCollectionScope = { type: "tests", include: ["tests/**"], exclude: [] };
const rules: TypedCollectionScope = { type: "recipes", include: ["**/recipes/**/*.md"], exclude: ["**/drafts/**"] };
const teamRules: TypedCollectionScope = { type: "recipes", include: ["team/recipes/**"], exclude: [] };

const routeOf = (own: TypedCollectionScope, siblings: TypedCollectionScope[]): CollectionRouteSpec => ({
  kind: "child",
  scope: childScopeAmong(own, siblings),
});
const fingerprintOf = (own: TypedCollectionScope, siblings: TypedCollectionScope[]): string =>
  collectionRoutingFingerprint({ own: routeOf(own, siblings), admissionDigest: "digest" });

describe("a child route beside a recipes collection", () => {
  it("yields the recipe files and keeps the rest of its own scope", () => {
    const admits = compileCollectionRoute(routeOf(docs, [docs, rules]));

    expect(admits("docs/recipes/retry.md")).toBe(false);
    expect(admits("docs/guide.md")).toBe(true);
  });

  it("keeps a file the recipes collection excludes", () => {
    expect(compileCollectionRoute(routeOf(docs, [docs, rules]))("docs/recipes/drafts/wip.md")).toBe(true);
  });

  it("a recipes collection yields nothing, not even to another recipes collection", () => {
    const admits = compileCollectionRoute(routeOf(rules, [docs, rules, teamRules]));

    expect(admits("team/recipes/retry.md")).toBe(true);
  });

  it("overlapping siblings of other types still share a file", () => {
    const all = compileCollectionRoute(routeOf(docs, [docs, tests]));

    expect(all("tests/README.md")).toBe(true);
    expect(compileCollectionRoute(routeOf(tests, [docs, tests]))("tests/README.md")).toBe(true);
  });
});

describe("the routing fingerprint beside a recipes collection", () => {
  it("is the one stamped before the type existed when the project declares none", () => {
    expect(fingerprintOf(docs, [docs, tests])).toBe("0459dd22d93e24eddb3d3dfff6acd8e1a884b753d125252c877cc241f5fa161b");
  });

  it("changes for a sibling when a recipes collection is added, or its globs change", () => {
    const before = fingerprintOf(docs, [docs]);
    const added = fingerprintOf(docs, [docs, rules]);

    expect(added).not.toBe(before);
    expect(fingerprintOf(docs, [docs, { ...rules, exclude: [] }])).not.toBe(added);
  });

  it("does not depend on the order recipes collections are declared in", () => {
    expect(fingerprintOf(docs, [rules, teamRules])).toBe(fingerprintOf(docs, [teamRules, rules]));
  });

  it("does not move for the recipes collection itself", () => {
    expect(fingerprintOf(rules, [docs, rules, teamRules])).toBe(fingerprintOf(rules, [rules]));
  });
});

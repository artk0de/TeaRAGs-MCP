/**
 * Collection routing — which collection(s) a project-relative path belongs to,
 * and the fingerprint that tells a collection its routing changed
 * (sub-collections, bd tea-rags-mcp-fl2q.2). Pure and I/O-free: scopes are
 * picomatch globs compiled through the same configuration as `pathPattern`.
 */

import { createHash } from "node:crypto";

import type { CollectionRouteSpec, CollectionScope } from "../../contracts/types/collection-route.js";
import { compileGlobMatcher } from "./path-pattern.js";

/** True iff a project-relative POSIX path is routed to the compiled collection. */
export type CollectionRouteMatcher = (relativePosixPath: string) => boolean;

/** `include` globs OR'd, then `exclude` globs OR'd remove from that set. */
export function compileCollectionScope(scope: CollectionScope): CollectionRouteMatcher {
  const included = scope.include.map(compileGlobMatcher);
  const excluded = scope.exclude.map(compileGlobMatcher);
  return (relativePosixPath) =>
    included.some((matches) => matches(relativePosixPath)) && !excluded.some((matches) => matches(relativePosixPath));
}

/** A child answers by its own scope; the remainder takes what no child scope matches. */
export function compileCollectionRoute(spec: CollectionRouteSpec): CollectionRouteMatcher {
  if (spec.kind === "child") return compileCollectionScope(spec.scope);
  const childMatchers = spec.childScopes.map(compileCollectionScope);
  return (relativePosixPath) => !childMatchers.some((matches) => matches(relativePosixPath));
}

/** Names of every scope matching the path, in declaration order — a file may belong to several. */
export function collectionMembership(
  relPath: string,
  scopes: readonly { name: string; scope: CollectionScope }[],
): string[] {
  return scopes.filter(({ scope }) => compileCollectionScope(scope)(relPath)).map(({ name }) => name);
}

/**
 * sha256 hex of the canonical routing JSON: own route plus the admission digest.
 * Globs are sorted inside each scope (and child scopes by their canonical form),
 * so declaration order never changes the fingerprint.
 */
export function collectionRoutingFingerprint(input: { own: CollectionRouteSpec; admissionDigest: string }): string {
  const canonical = JSON.stringify({ own: canonicalRoute(input.own), admissionDigest: input.admissionDigest });
  return createHash("sha256").update(canonical).digest("hex");
}

function canonicalScope(scope: CollectionScope): CollectionScope {
  return { include: [...scope.include].sort(), exclude: [...scope.exclude].sort() };
}

function canonicalRoute(spec: CollectionRouteSpec): unknown {
  if (spec.kind === "child") return { kind: "child", scope: canonicalScope(spec.scope) };
  const childScopes = spec.childScopes.map(canonicalScope).sort((a, b) => cmp(JSON.stringify(a), JSON.stringify(b)));
  return { kind: "remainder", childScopes };
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

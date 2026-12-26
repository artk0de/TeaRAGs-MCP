/**
 * Collection routing — which collection(s) a project-relative path belongs to,
 * and the fingerprint that tells a collection its routing changed
 * (sub-collections, bd tea-rags-mcp-fl2q.2). Pure and I/O-free: scopes are
 * picomatch globs compiled through the same configuration as `pathPattern`.
 */

import { createHash } from "node:crypto";

import type { CollectionRouteSpec, CollectionScope } from "../../contracts/types/collection-route.js";
import type { TypedCollectionScope } from "../../contracts/types/project-config.js";
import { compileGlobMatcher } from "./path-pattern.js";

/** True iff a project-relative POSIX path is routed to the compiled collection. */
export type CollectionRouteMatcher = (relativePosixPath: string) => boolean;

/** `include` globs OR'd, then `exclude` globs OR'd and every `yieldsTo` scope remove from that set. */
export function compileCollectionScope(scope: CollectionScope): CollectionRouteMatcher {
  const included = scope.include.map(compileGlobMatcher);
  const excluded = scope.exclude.map(compileGlobMatcher);
  const yielded = (scope.yieldsTo ?? []).map(compileCollectionScope);
  return (relativePosixPath) =>
    included.some((matches) => matches(relativePosixPath)) &&
    ![...excluded, ...yielded].some((matches) => matches(relativePosixPath));
}

/**
 * The scope a sub-collection routes by among its project's `siblings` (itself
 * may be listed). Membership is shared between siblings, except that a file a
 * `recipes` collection claims is that collection's alone: any other sibling
 * indexing it would hand recipes to general search (hyp8y.1.2).
 */
export function childScopeAmong(
  scope: TypedCollectionScope,
  siblings: readonly TypedCollectionScope[],
): CollectionScope {
  const yieldsTo = scope.type === "recipes" ? [] : siblings.filter(({ type }) => type === "recipes").map(globsOf);
  return { ...globsOf(scope), ...(yieldsTo.length > 0 ? { yieldsTo } : {}) };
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
 * so declaration order never changes the fingerprint. `yieldsTo` enters it only
 * when a sibling wins files, so no other project's stamp moved with the field.
 */
export function collectionRoutingFingerprint(input: { own: CollectionRouteSpec; admissionDigest: string }): string {
  const canonical = JSON.stringify({ own: canonicalRoute(input.own), admissionDigest: input.admissionDigest });
  return createHash("sha256").update(canonical).digest("hex");
}

function globsOf({ include, exclude }: CollectionScope): CollectionScope {
  return { include, exclude };
}

function canonicalScope(scope: CollectionScope): CollectionScope {
  return {
    include: [...scope.include].sort(),
    exclude: [...scope.exclude].sort(),
    ...(scope.yieldsTo?.length ? { yieldsTo: canonicalScopes(scope.yieldsTo) } : {}),
  };
}

function canonicalScopes(scopes: readonly CollectionScope[]): CollectionScope[] {
  return scopes.map(canonicalScope).sort((a, b) => cmp(JSON.stringify(a), JSON.stringify(b)));
}

function canonicalRoute(spec: CollectionRouteSpec): unknown {
  if (spec.kind === "child") {
    return {
      kind: "child",
      scope: canonicalScope(spec.scope),
      ...(spec.includeIgnored ? { includeIgnored: true } : {}),
    };
  }
  return { kind: "remainder", childScopes: canonicalScopes(spec.childScopes) };
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

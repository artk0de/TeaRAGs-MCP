/**
 * Acceptance gates for doc→code references (bd tea-rags-mcp-kv08a): which
 * resolved mentions the production primitive stores as edges. Each rule was cut
 * against the labelled kv08a.1 samples; `research/kv08a-spike-2026-12-18/GATES.md`
 * holds the counts. Pure.
 */
import { posix } from "node:path";

import type { DocReferenceKind, DocReferenceResolution } from "../../../../contracts/types/codegraph-storage.js";
import { isBuiltinTypeName, type SymbolMentionShape } from "./mention-extraction.js";
import type { LinkTargetKind } from "./mention-resolution.js";

/** What the gates need to know about the repo beyond the reference itself. */
export interface DocReferenceContext {
  /** True when at least one code file lies under `dir` (repo-relative, no trailing slash). */
  hasCodeUnder: (dir: string) => boolean;
}

/** One resolved mention, as the gates judge it. */
export interface DocReferenceGateInput {
  kind: DocReferenceKind;
  /** The doc the mention was read from. */
  sourcePath: string;
  mention: string;
  targetKind: LinkTargetKind | "symbol";
  /** The chosen target: a symbol id, or a path (`#anchor` allowed) for a link. */
  target: string;
  /** The chosen target's file. */
  targetPath?: string;
  resolution: DocReferenceResolution;
  /** Symbol mentions: the mention's shape. */
  shape?: SymbolMentionShape;
  /** Symbol mentions: `owner` when only the owner of `Owner.member` resolved. */
  matchedPart?: "full" | "owner";
  /**
   * The file of EVERY candidate of an ambiguous resolution. Given, the
   * ambiguous locality gates require the chosen candidate to be the ONLY one
   * under the doc's locality root; absent (a spike edge record, which carries
   * only the count), they judge the chosen candidate alone.
   */
  candidatePaths?: readonly string[];
}

export interface DocReferenceVerdict {
  accepted: boolean;
  /** The gate that decided, `<kind>:<rule>`. */
  rule: string;
}

/** Directory names that hold prose about the code around them, never the code itself. */
const DOC_CONTAINER_SEGMENTS = new Set(["docs", "doc", ".claude", "artifacts", "references"]);
const FIXTURE_SEGMENTS = new Set(["fixtures", "fixture", "__fixtures__", ".benchmarks", "testdata"]);
const TEST_SEGMENTS = new Set(["test", "tests", "spec", "__tests__"]);
const TEST_FILE = /\.(?:test|spec)\.[A-Za-z]+$|_(?:spec|test)\.[A-Za-z]+$|(?:^|\/)test_[^/]+\.py$/u;
const BARE_SHAPES = new Set<string>(["camel", "lowerCamel", "snake"]);
const SEPARATORS = /::|\.|#/u;

const isUnder = (path: string, root: string): boolean => path === root || path.startsWith(`${root}/`);
const segmentsOf = (path: string): string[] => path.split("/").filter(Boolean);

/**
 * The code tree a doc is embedded in: its directory cut at the first
 * doc-container segment (`app/services/billing/docs/glossary/x.md` →
 * `app/services/billing`). Null when nothing is left (a top-level `docs/`
 * tree, a root README) or no code lives under it (`plugins/x/rules/`): such a
 * doc speaks about the whole repo, not about a neighbourhood.
 */
export function docLocalityRoot(docRelPath: string, context: DocReferenceContext): string | null {
  const dirs = segmentsOf(posix.dirname(docRelPath)).filter((s) => s !== ".");
  const cut = dirs.findIndex((segment) => DOC_CONTAINER_SEGMENTS.has(segment));
  const kept = cut === -1 ? dirs : dirs.slice(0, cut);
  // A single top-level directory (`website/`, `app/`) is the repo, not a neighbourhood.
  if (kept.length < 2) return null;
  const root = kept.join("/");
  return context.hasCodeUnder(root) ? root : null;
}

const domainToken = (segment: string): string => segment.toLowerCase().replace(/[-_]/gu, "");

/**
 * A target outside the doc's locality root that still sits in the same DOMAIN:
 * past the path prefix the two share, the target's directories carry one of the
 * root's own segments (layers skipped — the root's first two segments are
 * `app/services`, `src/core`-style layer names). `app/services/billing/gateway`
 * → `app/models/billing/charge.rb` shares `billing`; a sibling fork
 * `…/gallery/dash` → `…/gallery/dash-2/x.ts` shares nothing past `gallery`.
 */
function sharesDomainSegment(root: string, targetPath: string): boolean {
  const rootSegments = segmentsOf(root);
  const targetDirs = segmentsOf(posix.dirname(targetPath));
  let common = 0;
  while (common < rootSegments.length && common < targetDirs.length && rootSegments[common] === targetDirs[common]) {
    common++;
  }
  const domain = new Set(rootSegments.slice(Math.max(common, 2)).map(domainToken));
  return targetDirs.slice(common).some((segment) => domain.has(domainToken(segment)));
}

const isFixturePath = (path: string): boolean =>
  segmentsOf(path).some((s) => FIXTURE_SEGMENTS.has(s)) || /(?:^|\/)(?:spec|test)\/dummy\//u.test(path);
const isTestPath = (path: string): boolean =>
  segmentsOf(path).some((s) => TEST_SEGMENTS.has(s)) || TEST_FILE.test(path);

/** `A::B#m` → `A::B`; `foo` → null. */
function ownerOf(symbolId: string): string | null {
  const at = Math.max(symbolId.lastIndexOf("#"), symbolId.lastIndexOf("."), symbolId.lastIndexOf("::"));
  return at <= 0 ? null : symbolId.slice(0, at);
}

const lastSegment = (name: string): string => name.split(SEPARATORS).pop() ?? name;
const normalizedName = (name: string): string => name.toLowerCase().replace(/_/gu, "");

/** `order.paid?` against `Order#paid?`: the lowercase receiver must name the owner (plural allowed). */
function receiverNamesOwner(mention: string, target: string): boolean {
  const receiver = normalizedName(mention.split(SEPARATORS)[0] ?? "");
  const owner = ownerOf(target);
  if (owner === null || receiver === "") return false;
  const ownerName = normalizedName(lastSegment(owner));
  return ownerName === receiver || `${ownerName}s` === receiver;
}

/**
 * Decide whether a doc→code reference is kept. Order matters: the target-path
 * gates fire before the mention-shape gates.
 *
 * Links (doc→doc links pass untouched — they are not doc→code references):
 * - `link:fixture-target` ✗ target under a fixture / benchmark / dummy-app tree
 * - `link:resolved` ✓ exact or unique-suffix path
 * - `link:ambiguous-local` ✓ / `link:ambiguous-remote` ✗ — ambiguous suffix,
 *   kept only when the chosen file is the one candidate under the doc's
 *   locality root (uniqueness checked when `candidatePaths` is given; the same
 *   holds for `symbol:bare-ambiguous-local`)
 *
 * Symbols:
 * - `symbol:fixture-target` ✗, `symbol:test-target` ✗ (a test doc may name tests)
 * - `symbol:local-binding` ✗ target owned by a function (`enrichRow.fileLines`)
 * - `symbol:qualified` ✓ `A::B` / `Class#m` / `Class.m` whose full name resolved
 * - `symbol:owner-only` ✓ / `symbol:owner-only-ambiguous` ✗ — only `Owner` of
 *   `Owner.member` resolved
 * - `symbol:receiver-match` ✓ / `symbol:receiver-mismatch` ✗ — `recv.member`
 *   kept only when `recv` names the target's owner
 * - `symbol:schema-vocabulary` ✗ bare snake_case without `?`/`!` (columns,
 *   tables, enum values, event and tool names)
 * - `symbol:builtin-type-local` ✓ / `symbol:builtin-type-remote` ✗ — a bare
 *   builtin type word (`String`, `Error`; resolved only by its exact id) kept
 *   only when the target is the one candidate under the doc's locality root
 * - `symbol:bare-ambiguous-local` ✓ / `symbol:bare-ambiguous` ✗ (an id defined
 *   in several files is ambiguous too)
 * - `symbol:bare-embedded-domain` ✓ / `symbol:bare-embedded-remote` ✗ — a bare
 *   name in a doc embedded in a code tree that resolves outside that tree, kept
 *   only when the target shares the tree's domain segment
 * - `symbol:bare` ✓ the rest: exact / unique bare names
 */
export function acceptDocReference(edge: DocReferenceGateInput, context: DocReferenceContext): DocReferenceVerdict {
  const verdict = (accepted: boolean, rule: string): DocReferenceVerdict => ({
    accepted,
    rule: `${edge.kind}:${rule}`,
  });
  const targetPath = edge.targetPath ?? "";
  const localRoot = (): string | null => docLocalityRoot(edge.sourcePath, context);
  const targetIsLocal = (): boolean => {
    const root = localRoot();
    return root !== null && isUnder(targetPath, root);
  };
  /** Ambiguous: the chosen candidate is local AND no other candidate is. */
  const targetIsUniquelyLocal = (): boolean => {
    const root = localRoot();
    if (root === null || !isUnder(targetPath, root)) return false;
    return edge.candidatePaths === undefined || edge.candidatePaths.filter((path) => isUnder(path, root)).length === 1;
  };

  if (edge.kind === "link") {
    if (edge.targetKind === "doc") return verdict(true, "doc-target");
    if (isFixturePath(targetPath)) return verdict(false, "fixture-target");
    if (edge.resolution !== "ambiguous") return verdict(true, "resolved");
    return targetIsUniquelyLocal() ? verdict(true, "ambiguous-local") : verdict(false, "ambiguous-remote");
  }

  if (isFixturePath(targetPath)) return verdict(false, "fixture-target");
  if (isTestPath(targetPath) && !isTestPath(edge.sourcePath)) return verdict(false, "test-target");
  const shape = edge.shape ?? "";
  const owner = ownerOf(edge.target);
  if (shape !== "qualified" && shape !== "member" && owner !== null && /^[a-z_]/u.test(lastSegment(owner))) {
    return verdict(false, "local-binding");
  }
  if (shape === "qualified" || shape === "member") {
    if (edge.matchedPart !== "owner") return verdict(true, "qualified");
    return edge.resolution === "ambiguous" ? verdict(false, "owner-only-ambiguous") : verdict(true, "owner-only");
  }
  if (shape === "dotted-tail") {
    return receiverNamesOwner(edge.mention, edge.target)
      ? verdict(true, "receiver-match")
      : verdict(false, "receiver-mismatch");
  }
  if (!BARE_SHAPES.has(shape)) return verdict(true, "bare");
  if (shape === "snake" && !/[?!]$/u.test(edge.mention)) return verdict(false, "schema-vocabulary");
  if (isBuiltinTypeName(edge.mention)) {
    return targetIsUniquelyLocal() ? verdict(true, "builtin-type-local") : verdict(false, "builtin-type-remote");
  }
  if (edge.resolution === "ambiguous") {
    return targetIsUniquelyLocal() ? verdict(true, "bare-ambiguous-local") : verdict(false, "bare-ambiguous");
  }
  const root = localRoot();
  if (root !== null && !targetIsLocal()) {
    return sharesDomainSegment(root, targetPath)
      ? verdict(true, "bare-embedded-domain")
      : verdict(false, "bare-embedded-remote");
  }
  return verdict(true, "bare");
}

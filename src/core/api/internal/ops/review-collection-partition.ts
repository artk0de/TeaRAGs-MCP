/**
 * Which collection judges which changed file (bd tea-rags-mcp-bp46g.1). On a
 * project with sub-collections a changed file is reviewed against the
 * collection that owns it — the route the working-tree overlay and the
 * contains drill attribute files with — never against whichever collection
 * the request addressed. A whole-project review runs one review per owning
 * collection and merges them here; the merged rows name their collection.
 */
import { MAIN_COLLECTION_NAME } from "../../../contracts/types/project-config.js";
import type { RegistryLookup } from "../../../contracts/types/registry.js";
import { childEntriesOf } from "../../../domains/maintenance/registry/index.js";
import type { CollectionRouteMatcher } from "../../../primitives/paths/index.js";
import type {
  ReviewChangesResult,
  ReviewChangesReviewBlock,
  ReviewSectionId,
  ReviewSectionResult,
} from "../../public/dto/review.js";
import { orphanPredicateOf, type DeclaredCollectionsReader } from "../search-target-resolver.js";
import type { DiffScopeRead } from "./diff-scope-reader.js";

/** One collection of a project's family and the changed files it owns. */
export interface ReviewCollectionOwner {
  /** The registry name the review reads the collection by. */
  collectionName: string;
  /** The name a caller addresses it by: `main` for the parent, the child's declared name otherwise. */
  label: string;
  admits: (relPath: string) => boolean;
  /** A docs-type child: its files join the parent graph's doc references. */
  isDocsChild: boolean;
}

/**
 * The files a doc link resolves to in `graphCollectionName`'s graph (bd
 * tea-rags-mcp-qlyqw, ymf05): its own, and for the parent's graph every docs
 * child's too — the link-target set `DocReferenceBuilder` indexes with.
 * Undefined when the graph belongs to none of the owners.
 */
export function docLinkTargetAdmission(
  owners: readonly ReviewCollectionOwner[],
  graphCollectionName: string,
): ((relPath: string) => boolean) | undefined {
  const graphOwner = owners.find((owner) => owner.collectionName === graphCollectionName);
  if (graphOwner === undefined) return undefined;
  if (graphOwner !== owners[0]) return graphOwner.admits;
  const docsChildren = owners.filter((owner) => owner.isDocsChild);
  return (relPath) => graphOwner.admits(relPath) || docsChildren.some((child) => child.admits(relPath));
}

/**
 * The family of the addressed collection — its parent first, then the
 * children in the catalog's order — each admitting exactly the files it owns:
 * a file goes to the first child whose route admits it, every other file to
 * the parent. Undefined when the family has no children: the review is then
 * the single-collection review it always was.
 *
 * A child the project's collections.yml no longer declares (an orphan) owns
 * nothing (bd tea-rags-mcp-8q6st B3): indexing routes its files to main, so
 * the review does too — the same rule `orphanCollections` reports by, judged
 * by the reviewed tree's own declarations (`treeRoot`, bd tea-rags-mcp-duzh1).
 */
export function reviewCollectionOwners(
  registry: RegistryLookup,
  collectionRoute: (collectionName: string) => CollectionRouteMatcher | undefined,
  addressedCollectionName: string,
  declaredCollectionsOf?: DeclaredCollectionsReader,
  treeRoot?: string,
): ReviewCollectionOwner[] | undefined {
  const entry = registry.get(addressedCollectionName);
  if (!entry) return undefined;
  const parentName = entry.parent ?? addressedCollectionName;
  const parent = entry.parent === undefined ? entry : registry.get(parentName);
  const isOrphan = parent ? orphanPredicateOf(parent, declaredCollectionsOf, treeRoot) : () => false;
  const children = childEntriesOf(registry.list(), parentName).filter((child) => !isOrphan(child));
  if (children.length === 0) return undefined;
  const childRoutes = children.flatMap((child) => {
    const route = collectionRoute(child.collectionName);
    return route
      ? [
          {
            collectionName: child.collectionName,
            label: child.childName ?? child.collectionName,
            isDocsChild: child.collectionType === "docs",
            route,
          },
        ]
      : [];
  });
  const firstClaim = (relPath: string) => childRoutes.findIndex(({ route }) => route(relPath));
  return [
    {
      collectionName: parentName,
      label: MAIN_COLLECTION_NAME,
      admits: (relPath) => firstClaim(relPath) === -1,
      isDocsChild: false,
    },
    ...childRoutes.map(({ collectionName, label, isDocsChild }, index) => ({
      collectionName,
      label,
      isDocsChild,
      admits: (relPath: string) => firstClaim(relPath) === index,
    })),
  ];
}

/**
 * One owner's review whose `sectionId` was judged against another collection's
 * graph (bd tea-rags-mcp-8q6st B2): `own` with that section taken from
 * `donor`, the sections in the requested `order`, and both reviews' `notJudged`
 * files kept. Every other field is `own`'s — the donor read the same scope.
 */
export function withSectionFromReview(
  own: ReviewChangesResult,
  donor: ReviewChangesResult,
  sectionId: ReviewSectionId,
  order: readonly ReviewSectionId[],
): ReviewChangesResult {
  const sections: Partial<Record<ReviewSectionId, ReviewSectionResult>> = {};
  for (const id of order) {
    const section = id === sectionId ? donor.review.sections[id] : own.review.sections[id];
    if (section) sections[id] = section;
  }
  const notJudged = [...(own.review.notJudged ?? []), ...(donor.review.notJudged ?? [])];
  const { notJudged: _own, ...review } = own.review;
  return { ...own, review: { ...review, ...(notJudged.length > 0 ? { notJudged } : {}), sections } };
}

/** One owning collection's review. */
export interface CollectionReviewPart {
  label: string;
  result: ReviewChangesResult;
}

/**
 * Scalars that describe one collection's corpus rather than count its findings
 * — summing them across collections would be meaningless, so the first
 * collection's value stands (each row still names the collection it came from).
 */
const NON_ADDITIVE_KEYS = new Set(["strengthThreshold", "strengthSeparability", "q"]);
/** Booleans that hold for the merge only when they hold for every collection. */
const CONJUNCTIVE_KEYS = new Set(["bundleCommitsAvailable"]);

/**
 * The per-collection reviews of one change as ONE review: the envelope is the
 * whole read's (`scope`), each section merges its collections' answers — row
 * lists concatenated with every row tagged `collection`, counts summed, nested
 * blocks merged the same way. A section one collection could not build keeps
 * the others' answer and names the gap in `reason`.
 */
export function mergeCollectionReviews(
  parts: readonly CollectionReviewPart[],
  scope: DiffScopeRead,
): ReviewChangesResult {
  const sectionIds = [
    ...new Set(parts.flatMap((part) => Object.keys(part.result.review.sections))),
  ] as ReviewSectionId[];
  const sections: Partial<Record<ReviewSectionId, ReviewSectionResult>> = {};
  for (const id of sectionIds) {
    const answers = parts.flatMap((part) => {
      const section = part.result.review.sections[id];
      return section ? [{ label: part.label, section }] : [];
    });
    sections[id] = mergeSection(answers);
  }
  const notJudged = parts.flatMap((part) =>
    (part.result.review.notJudged ?? []).map((entry) => ({ ...entry, collection: part.label })),
  );
  const indexLag = parts.find((part) => part.result.review.indexLag !== undefined)?.result.review.indexLag;
  const review: ReviewChangesReviewBlock = {
    workTree: scope.workTree,
    base: scope.base,
    mergeBase: scope.mergeBase,
    changedFiles: scope.changedFiles,
    ...(indexLag !== undefined ? { indexLag } : {}),
    ...(scope.notices.length > 0 ? { notices: [...scope.notices] } : {}),
    ...(notJudged.length > 0 ? { notJudged } : {}),
    collections: parts.map((part) => ({ collection: part.label, changedFiles: part.result.review.changedFiles })),
    sections,
  };
  return { review };
}

function mergeSection(answers: readonly { label: string; section: ReviewSectionResult }[]): ReviewSectionResult {
  const built = answers.filter(({ section }) => section.built);
  const notBuilt = answers.filter(({ section }) => !section.built);
  const gaps = notBuilt.map(({ label, section }) => `${label}: ${section.reason ?? "not built"}`);
  if (built.length === 0) return { built: false, reason: gaps.join("; ") };
  const payloads = built.map(({ section }) => {
    const { built: _built, ...payload } = section;
    return payload;
  });
  const merged = mergeValues(
    payloads,
    built.map(({ label }) => label),
    undefined,
  ) as Record<string, unknown>;
  return {
    ...merged,
    built: true,
    ...(gaps.length > 0 ? { reason: `not built for ${gaps.join("; ")}` } : {}),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mergeValues(values: readonly unknown[], labels: readonly string[], key: string | undefined): unknown {
  const [first] = values;
  if (values.every((value) => Array.isArray(value))) {
    return values.flatMap((value, index) =>
      (value as unknown[]).map((row) => (isPlainObject(row) ? { ...row, collection: labels[index] } : row)),
    );
  }
  if (values.every(isPlainObject)) {
    const keys = [...new Set(values.flatMap((value) => Object.keys(value)))];
    const merged: Record<string, unknown> = {};
    for (const field of keys) {
      const present = values.flatMap((value, index) => (field in value ? [{ value: value[field], index }] : []));
      merged[field] = mergeValues(
        present.map(({ value }) => value),
        present.map(({ index }) => labels[index]),
        field,
      );
    }
    return merged;
  }
  if (values.every((value) => typeof value === "number")) {
    return key !== undefined && NON_ADDITIVE_KEYS.has(key)
      ? first
      : (values as number[]).reduce((sum, value) => sum + value, 0);
  }
  if (values.every((value) => typeof value === "boolean")) {
    return key !== undefined && CONJUNCTIVE_KEYS.has(key) ? values.every(Boolean) : values.some(Boolean);
  }
  return first;
}

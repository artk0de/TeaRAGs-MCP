/**
 * The `.tea-rags/` files a review could not read (bd tea-rags-mcp-15kmz). A
 * broken file costs only the part of one section that reads it: the review
 * answers, and each failure becomes a row the agent must pass on to the user.
 * A file no requested section reads is not read here, so its state is not told.
 */

import type { BoundaryPolicyLookup } from "../../../contracts/types/boundary-policy.js";
import type { CollectionScope } from "../../../contracts/types/collection-route.js";
import type { DocDriftIgnoreLookup } from "../../../contracts/types/project-config.js";
import { TeaRagsError } from "../../../primitives/errors/index.js";
import type { ReviewConfigError, ReviewSectionId } from "../../public/dto/review.js";

interface ReviewConfigReaders {
  readBoundaryPolicy?: BoundaryPolicyLookup;
  docDriftIgnoreLookup?: DocDriftIgnoreLookup;
}

/** One row per file a requested section reads and cannot, in the order of `sectionIds`. */
export function readReviewConfigErrors(
  sectionIds: readonly ReviewSectionId[],
  { readBoundaryPolicy, docDriftIgnoreLookup }: ReviewConfigReaders,
  { workTree, collectionName }: { workTree: string | undefined; collectionName: string },
): ReviewConfigError[] {
  return sectionIds.flatMap((section): ReviewConfigError[] => {
    if (section === "architecture") {
      const read = workTree === undefined ? undefined : readBoundaryPolicy?.(workTree);
      return read?.state === "invalid" ? [{ section, message: read.message, hint: BOUNDARIES_HINT }] : [];
    }
    if (section === "docReferences") {
      const { failure } = readDocDriftIgnore(docDriftIgnoreLookup, collectionName);
      return failure === undefined ? [] : [{ section, message: messageOf(failure), hint: docDriftHint(failure) }];
    }
    return [];
  });
}

/** The project's docDrift.ignore scopes; none, with the `failure`, when its config cannot be read. Never throws. */
export function readDocDriftIgnore(
  lookup: DocDriftIgnoreLookup | undefined,
  collectionName: string,
): { scopes: readonly CollectionScope[]; failure?: unknown } {
  try {
    return { scopes: lookup?.(collectionName) ?? [] };
  } catch (failure) {
    return { scopes: [], failure };
  }
}

const BOUNDARIES_HINT =
  "Tell the user: no declared boundary was judged in this review; the other results stand. " +
  "The file the message names has to be fixed; its rules are the owner's, so agree the edit with the user, " +
  "then run `tea-rags boundaries check`.";

function docDriftHint(failure: unknown): string {
  const told =
    "Tell the user: docDrift.ignore was not applied, so docReferences may list ignored docs; the other results stand.";
  return failure instanceof TeaRagsError ? `${told} ${failure.hint}` : `${told} Fix the file the message names.`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

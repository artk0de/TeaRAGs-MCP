/**
 * The review-section registry (bd tea-rags-mcp-89k7k.1.4, F3):
 * `review_changes`' sections as independent providers behind one port.
 * `REVIEW_SECTION_PROVIDERS` is the live registry — the MCP `sections` enum
 * (`reviewSectionIds`) and the orchestration's default-all derive from it, so
 * a new section appears in the schema with no hand-edited union, and an id
 * with no provider fails loud at the boundary.
 */

import type { ReviewSectionId } from "../../../public/dto/review.js";
import { architectureSectionProvider, readReviewChangeEdges } from "./architecture-section.js";
import { cohesionSectionProvider } from "./cohesion-section.js";
import { docReferencesSectionProvider } from "./doc-references-section.js";
import { incompleteChangeSectionProvider } from "./incomplete-change-section.js";
import { namingSectionProvider } from "./naming-section.js";
import { normsSectionProvider } from "./norms-section.js";
import { recipeReviewSectionProvider } from "./recipe-review-section.js";
import { recipeTriggersSectionProvider } from "./recipe-triggers-section.js";
import { shareRecipeReads } from "./review-recipes-read.js";
import type {
  ReviewChangeEdges,
  ReviewDocReferenceGraphDb,
  ReviewGraphDb,
  ReviewNamingLexicon,
  ReviewRecipeCollection,
  ReviewRecipeSource,
  ReviewSectionBuildContext,
  ReviewSectionContext,
  ReviewSectionProvider,
  ReviewTreeChunkReader,
  ReviewTreeChunkRow,
} from "./review-section-provider.js";

export type { IndexedRecipe } from "../../infra/payload-recipe-reader.js";
export type {
  ReviewChangeEdges,
  ReviewDocReferenceGraphDb,
  ReviewGraphDb,
  ReviewNamingLexicon,
  ReviewRecipeCollection,
  ReviewRecipeSource,
  ReviewSectionBuildContext,
  ReviewSectionContext,
  ReviewSectionProvider,
  ReviewTreeChunkReader,
  ReviewTreeChunkRow,
};
export {
  architectureSectionProvider,
  readReviewChangeEdges,
  cohesionSectionProvider,
  docReferencesSectionProvider,
  incompleteChangeSectionProvider,
  namingSectionProvider,
  normsSectionProvider,
  recipeReviewSectionProvider,
  recipeTriggersSectionProvider,
  shareRecipeReads,
};

/** Every registered section, in the order a default-all review lists them (they run concurrently). */
export const REVIEW_SECTION_PROVIDERS: readonly ReviewSectionProvider[] = [
  namingSectionProvider,
  incompleteChangeSectionProvider,
  cohesionSectionProvider,
  architectureSectionProvider,
  normsSectionProvider,
  docReferencesSectionProvider,
  recipeTriggersSectionProvider,
  recipeReviewSectionProvider,
];

/**
 * The ids the live registry ships, as the non-empty tuple `z.enum` needs. The
 * cast only elides "a literal array of providers is non-empty" — an empty
 * registry is a programming error, not a state to model.
 */
export const reviewSectionIds = REVIEW_SECTION_PROVIDERS.map((provider) => provider.id) as [
  ReviewSectionId,
  ...ReviewSectionId[],
];

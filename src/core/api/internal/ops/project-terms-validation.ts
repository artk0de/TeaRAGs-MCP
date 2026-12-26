import { ProjectTermsError } from "../../../adapters/filesystem/project-config-errors.js";
import { parseProjectTerms } from "../../../adapters/filesystem/project-terms-file.js";
import type { ProjectTermCategory } from "../../../contracts/types/project-terms.js";

export type ProjectTermsValidationResult =
  | { ok: true; counts: Record<ProjectTermCategory, number> }
  | { ok: false; field: string; reason: string };

/** Judges a terms file by the parser its readers use (`tea-rags terms validate`). */
export function validateProjectTermsSource(source: string, path: string): ProjectTermsValidationResult {
  try {
    const counts: Record<ProjectTermCategory, number> = { business: 0, technical: 0, misc: 0 };
    for (const { category } of parseProjectTerms(source, path)) counts[category]++;
    return { ok: true, counts };
  } catch (error) {
    if (!(error instanceof ProjectTermsError)) throw error;
    return { ok: false, field: error.field, reason: error.reason };
  }
}

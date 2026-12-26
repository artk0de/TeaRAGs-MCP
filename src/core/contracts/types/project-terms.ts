/**
 * The owner-declared vocabulary of a project, `<root>/.tea-rags/terms.yml`
 * (bd tea-rags-mcp-in1yu.1).
 */

/** The section of the file, which decides what naming does with a term. */
export type ProjectTermCategory = "business" | "technical" | "misc";

export interface ProjectTerm {
  category: ProjectTermCategory;
  /** The word the project uses, 1–4 words. */
  term: string;
  /** What it denotes, one line. */
  means: string;
  /** Other ways people say it; never criticised. */
  aliases: string[];
  /** Names the owner rejected for this meaning. */
  avoid: string[];
  /** Globs where `avoid` applies; empty = the whole project. */
  paths: string[];
}

/** A tree's declared terms as ops receive them by injection. */
export interface ProjectTermsReading {
  /** Empty when the file is absent or refused. */
  terms: readonly ProjectTerm[];
  /** Why the file was refused; absent when it was read or does not exist. */
  refusal?: string;
}

/**
 * The port through which a declared boundary policy reaches a project's own
 * linter (bd tea-rags-mcp-r8hme.55.7). One adapter per linter; nothing outside
 * an adapter knows which linter it serves. Every `root` is absolute, every
 * other path repo-relative POSIX.
 */

import type { BoundaryPolicy, BoundaryRuleSet } from "./boundary-policy.js";

/**
 * Whether a declared layer owns the file. A monorepo adapter leaves out a config
 * that governs no owned file, so that a stray one does not count; an adapter
 * without such configs ignores it. Not passed when there is no declaration.
 */
export type BoundaryFileOwnership = (relPath: string) => boolean;

export type BoundaryLinterDetection =
  | { state: "absent" }
  | { state: "supported"; configPath: string }
  /** The linter is configured, but in a form the adapter cannot serve. */
  | { state: "unsupported"; configPath: string; reason: string };

/** A whole file the linter reads its rules from. */
export interface BoundaryLinterFile {
  relPath: string;
  content: string;
}

/** Everything `render` needs to know about the project beside the policy. */
export interface BoundaryLinterRenderFacts {
  /** How import text maps to repo paths, where the two differ. */
  pathAliases: readonly { pattern: string; targets: readonly string[] }[];
  /**
   * Files that rules are rendered into and users also edit, as they are on disk
   * now, sorted by `relPath`. Empty for an adapter whose output goes to a
   * separate generated file.
   */
  configFiles: readonly BoundaryLinterFile[];
  /**
   * The configs that may have to load the rendered files, for `wiringHint`:
   * import paths in them differ by directory. Absent when none is known.
   */
  linterConfigPaths?: readonly string[];
}

export interface BoundaryLinterRendering {
  /** Sorted by `relPath`; each replaces the file on disk as a whole. */
  files: readonly BoundaryLinterFile[];
  /**
   * One entry per declared rule the linter cannot express, naming that rule, and
   * one per path alias it cannot map.
   */
  inexpressible: readonly string[];
  /** The change the user makes so the linter loads the files. */
  wiringHint: string;
}

/** The project's existing linter rules, read as a draft declaration. */
export interface BoundaryLinterImport {
  ruleSet: BoundaryRuleSet;
  /** Existing rules that have no counterpart in a rule set. */
  untranslated: readonly string[];
}

/**
 * One state, the first that holds: `notWired`, then `stale`, then `overridden`.
 * An unloaded file's content does not matter yet, and an override is only
 * meaningful against current rules.
 */
export type BoundaryLinterVerification =
  | { state: "inSync" }
  /**
   * `relPaths` is never empty and is sorted. `notWired`: the linter configs that
   * do not load the rules. `stale`: the files whose bytes differ from what
   * `render` returns, missing ones included. `overridden`: the paths the
   * project's config turns the rules off for.
   */
  | { state: "stale" | "notWired" | "overridden"; relPaths: readonly string[] };

/** Every operation but `detect` expects a root whose detection is `supported`. */
export interface BoundaryLinterAdapter {
  readonly id: string;
  /** Runs no project code. */
  detect: (root: string, ownsFile?: BoundaryFileOwnership) => BoundaryLinterDetection;
  /** The only disk read behind `render`. Runs no project code. */
  readRenderFacts: (root: string, ownsFile?: BoundaryFileOwnership) => BoundaryLinterRenderFacts;
  /**
   * A pure function of its arguments: no disk, clock or environment. Callers
   * detect a stale file by comparing its bytes with this output.
   *
   * An adapter that renders into `facts.configFiles` keeps everything in them it
   * does not own, and returns the same bytes when given its own output. A file
   * holding rules the policy no longer needs is returned with the generated part
   * removed: left out, it would keep enforcing them.
   */
  render: (policy: BoundaryPolicy, facts: BoundaryLinterRenderFacts) => BoundaryLinterRendering;
  /** May run project code. */
  importRules: (root: string) => Promise<BoundaryLinterImport>;
  /** May run project code. */
  verify: (root: string, policy: BoundaryPolicy) => Promise<BoundaryLinterVerification>;
}

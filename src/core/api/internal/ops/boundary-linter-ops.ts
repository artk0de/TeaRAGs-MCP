/**
 * The use cases of `tea-rags boundaries` that concern the project's own linters
 * (bd tea-rags-mcp-r8hme.55.9). `importDraft`, `sync` and `checkLinters` run the
 * linter's config, which is the project's code, so only the CLI may call them.
 * `staleGeneratedFiles` runs none and is safe behind an MCP tool.
 */

import { lstatSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

import type { BoundaryLinterRegistry } from "../../../adapters/boundary-linters/index.js";
import { writeFileAtomicSync } from "../../../adapters/filesystem/atomic-file-write.js";
import { ProjectConfigDir } from "../../../adapters/filesystem/project-config-dir.js";
import type {
  BoundaryFileOwnership,
  BoundaryLinterAdapter,
  BoundaryLinterFile,
  BoundaryLinterRendering,
  BoundaryLinterVerification,
} from "../../../contracts/types/boundary-linter.js";
import type { BoundaryPolicy, BoundaryRuleSet } from "../../../contracts/types/boundary-policy.js";
import type { BoundaryPermissionUse } from "../../../domains/trajectory/codegraph/symbols/index.js";
import { compileBoundaryPolicy } from "../../../primitives/boundaries/index.js";
import { TeaRagsError } from "../../../primitives/errors/index.js";
import {
  BoundaryDraftExistsError,
  BoundaryFileIsLinkError,
  BoundaryFileOutsideRootError,
  BoundaryLinterUnavailableError,
} from "../../public/errors.js";
import { renderBoundaryDraft } from "./boundary-draft-yml.js";

export const BOUNDARY_DRAFT_FILE = ".tea-rags/boundaries.draft.yml";

/** The linter could not be asked: it is not installed, or its config does not load. */
export interface BoundaryLinterFailure {
  state: "failed";
  reason: string;
  remedy: string;
}

export interface UnsupportedBoundaryLinter {
  linterId: string;
  state: "unsupported";
  configPath: string;
  reason: string;
}

export interface RenderedBoundaryLinter {
  linterId: string;
  state: "rendered";
  /** The files whose bytes differed; empty when all were current. */
  writtenRelPaths: readonly string[];
  inexpressible: readonly string[];
  /** Taken after the write. */
  verification: BoundaryLinterVerification | BoundaryLinterFailure;
  wiringHint: string;
}

export type BoundaryLinterSync = UnsupportedBoundaryLinter | RenderedBoundaryLinter;

export type BoundaryLinterCheck =
  | UnsupportedBoundaryLinter
  /** `inexpressibleCount` is absent when the linter expresses every rule. */
  | { linterId: string; state: "inSync"; inexpressibleCount?: number }
  | { linterId: string; state: "stale" | "notWired" | "overridden"; relPaths: readonly string[]; remedy: string }
  | ({ linterId: string } & BoundaryLinterFailure);

export interface BoundaryDraftOptions {
  /** Replace an existing draft. */
  force?: boolean;
  /** Answers `undefined` when there is no index to count in. */
  countPermissionUses?: (ruleSet: BoundaryRuleSet) => Promise<readonly BoundaryPermissionUse[] | undefined>;
}

export interface BoundaryDraft {
  linterId: string;
  draftRelPath: string;
  layerCount: number;
  untranslated: readonly string[];
  usageKnown: boolean;
}

/** The adapters are loaded on first use: every other command loads this module too. */
async function loadBoundaryLinters(): Promise<BoundaryLinterRegistry> {
  const linters = await import("../../../adapters/boundary-linters/index.js");
  return new linters.BoundaryLinterRegistry([new linters.EslintBoundaryLinterAdapter()]);
}

export class BoundaryLinterOps {
  constructor(private readonly loadLinters: () => Promise<BoundaryLinterRegistry> = loadBoundaryLinters) {}

  /** Writes the linter's rules as a draft; `boundaries.yml` is never touched. Runs project code. */
  async importDraft(
    root: string,
    linterId?: string,
    { force = false, countPermissionUses }: BoundaryDraftOptions = {},
  ): Promise<BoundaryDraft> {
    const path = writablePathOf(root, BOUNDARY_DRAFT_FILE);
    if (!force && readBytes(path) !== undefined) throw new BoundaryDraftExistsError(BOUNDARY_DRAFT_FILE);

    const adapter = importableLinterOf(await this.loadLinters(), root, linterId);
    const imported = await adapter.importRules(root);
    const uses = await countPermissionUses?.(imported.ruleSet);
    writeFileAt(path, renderBoundaryDraft(adapter.id, imported, uses));
    return {
      linterId: adapter.id,
      draftRelPath: BOUNDARY_DRAFT_FILE,
      layerCount: imported.ruleSet.layers.length,
      untranslated: imported.untranslated,
      usageKnown: uses !== undefined,
    };
  }

  /** `undefined` when the project declares no boundaries. Runs project code, after the files are written. */
  async sync(root: string): Promise<readonly BoundaryLinterSync[] | undefined> {
    const policy = new ProjectConfigDir(root).readBoundaries();
    if (policy === undefined) return undefined;

    const ownsFile = ownershipOf(policy);
    const detected = (await this.loadLinters()).detected(root, ownsFile);
    // Every path is checked before the first write, so a refusal leaves the tree as it was.
    const renderings = new Map(
      detected
        .filter(({ detection }) => detection.state === "supported")
        .map(({ adapter }) => {
          const rendering = renderFor(adapter, root, policy);
          const stale = staleFilesOf(root, rendering).map((file) => ({
            ...file,
            path: writablePathOf(root, file.relPath),
          }));
          return [adapter.id, { rendering, stale }];
        }),
    );

    const synced: BoundaryLinterSync[] = [];
    for (const { adapter, detection } of detected) {
      const rendered = renderings.get(adapter.id);
      if (detection.state === "unsupported") synced.push({ linterId: adapter.id, ...detection });
      if (rendered === undefined) continue;
      const { rendering, stale } = rendered;
      for (const { path, content } of stale) writeFileAt(path, content);
      synced.push({
        linterId: adapter.id,
        state: "rendered",
        writtenRelPaths: stale.map(({ relPath }) => relPath),
        inexpressible: rendering.inexpressible,
        verification: await verifyLinter(adapter, root, policy),
        wiringHint: rendering.wiringHint,
      });
    }
    return synced;
  }

  /** `undefined` when the project declares no boundaries. Throws on an invalid declaration. Runs project code. */
  async checkLinters(root: string): Promise<readonly BoundaryLinterCheck[] | undefined> {
    const policy = new ProjectConfigDir(root).readBoundaries();
    if (policy === undefined) return undefined;

    const checks: BoundaryLinterCheck[] = [];
    for (const { adapter, detection } of (await this.loadLinters()).detected(root, ownershipOf(policy))) {
      const linterId = adapter.id;
      if (detection.state === "unsupported") checks.push({ linterId, ...detection });
      if (detection.state !== "supported") continue;
      const verification = await verifyLinter(adapter, root, policy);
      if (verification.state === "inSync") {
        const inexpressibleCount = renderFor(adapter, root, policy).inexpressible.length;
        checks.push({ linterId, ...verification, ...(inexpressibleCount > 0 ? { inexpressibleCount } : {}) });
      } else if (verification.state === "failed") {
        checks.push({ linterId, ...verification });
      } else {
        const remedy = remedyFor(verification.state, () => renderFor(adapter, root, policy).wiringHint);
        checks.push({ linterId, ...verification, remedy });
      }
    }
    return checks;
  }

  /**
   * The generated files whose bytes differ from what `policy` renders. A file
   * that is not there is one of them, and is named in `missingRelPaths` too.
   * Runs no project code.
   */
  async staleGeneratedFiles(root: string, policy: BoundaryPolicy): Promise<readonly StaleBoundaryLinterFiles[]> {
    return (await this.loadLinters())
      .detected(root, ownershipOf(policy))
      .filter(({ detection }) => detection.state === "supported")
      .map(({ adapter }) => {
        const relPaths = staleFilesOf(root, renderFor(adapter, root, policy)).map(({ relPath }) => relPath);
        const missingRelPaths = relPaths.filter((relPath) => readBytes(resolve(root, relPath)) === undefined);
        return { linterId: adapter.id, relPaths, ...(missingRelPaths.length > 0 ? { missingRelPaths } : {}) };
      })
      .filter(({ relPaths }) => relPaths.length > 0);
  }
}

/** One linter's generated files that do not match the declaration. */
export interface StaleBoundaryLinterFiles {
  linterId: string;
  relPaths: readonly string[];
  /** Those of `relPaths` that do not exist; absent when all do. */
  missingRelPaths?: readonly string[];
}

function remedyFor(state: "stale" | "notWired" | "overridden", wiringHint: () => string): string {
  if (state === "notWired") return wiringHint();
  return state === "stale"
    ? "Run `tea-rags boundaries sync`"
    : "Remove the part of the linter's config that turns the generated rules off for these paths";
}

/** The named linter, or the only one the project configures. */
function importableLinterOf(
  linters: BoundaryLinterRegistry,
  root: string,
  linterId: string | undefined,
): BoundaryLinterAdapter {
  const detected = linters.detected(root);
  const candidates = linterId === undefined ? detected : detected.filter(({ adapter }) => adapter.id === linterId);
  const supported = candidates.filter(({ detection }) => detection.state === "supported");
  if (supported.length === 1) return supported[0].adapter;
  if (supported.length > 1) {
    const ids = supported.map(({ adapter }) => adapter.id).join(", ");
    throw new BoundaryLinterUnavailableError(
      `The project configures several linters: ${ids}`,
      "Name one with --linter",
    );
  }
  for (const { adapter, detection } of candidates) {
    if (detection.state !== "unsupported") continue;
    throw new BoundaryLinterUnavailableError(
      `${adapter.id} (${detection.configPath}) cannot be imported: ${detection.reason}`,
      "Write .tea-rags/boundaries.yml by hand, or change the linter's config as the reason says",
    );
  }
  if (linterId === undefined) {
    throw new BoundaryLinterUnavailableError(
      `No supported linter is configured in ${root}`,
      "Write .tea-rags/boundaries.yml by hand: a declaration does not need a linter",
    );
  }
  throw new BoundaryLinterUnavailableError(
    linters.get(linterId) ? `"${linterId}" is not configured in ${root}` : `Unknown linter "${linterId}"`,
    detected.length === 0
      ? "No supported linter is configured in this project"
      : `Configured here: ${detected.map(({ adapter }) => adapter.id).join(", ")}`,
  );
}

function renderFor(adapter: BoundaryLinterAdapter, root: string, policy: BoundaryPolicy): BoundaryLinterRendering {
  return adapter.render(policy, adapter.readRenderFacts(root, ownershipOf(policy)));
}

/** A file is owned when any rule set, a domain's included, puts it in a layer. */
function ownershipOf(policy: BoundaryPolicy): BoundaryFileOwnership {
  const { judge } = compileBoundaryPolicy(policy);
  return (relPath) => judge({ source: relPath, target: relPath }).kind !== "unassigned";
}

function staleFilesOf(root: string, { files }: BoundaryLinterRendering): BoundaryLinterFile[] {
  return files.filter(
    ({ relPath, content }) => readBytes(resolve(root, relPath))?.equals(Buffer.from(content, "utf8")) !== true,
  );
}

/** One linter that cannot run must not hide what the others say, so its failure is an answer. */
async function verifyLinter(
  adapter: BoundaryLinterAdapter,
  root: string,
  policy: BoundaryPolicy,
): Promise<BoundaryLinterVerification | BoundaryLinterFailure> {
  try {
    return await adapter.verify(root, policy);
  } catch (error) {
    return {
      state: "failed",
      reason: error instanceof Error ? error.message : String(error),
      remedy:
        error instanceof TeaRagsError
          ? error.hint
          : `Run ${adapter.id} in the project and fix what stops its config from loading, then retry`,
    };
  }
}

/** Throws unless a write to `relPath` lands inside `root`, symbolic links included. */
function writablePathOf(root: string, relPath: string): string {
  const path = resolve(root, relPath);
  if (isAbsolute(relPath) || !isInside(root, path)) throw new BoundaryFileOutsideRootError(relPath, root);
  let existing = path;
  while (lstatSync(existing, { throwIfNoEntry: false }) === undefined) existing = dirname(existing);
  if (!isInside(realpathSync(root), realPathOrUndefined(existing))) {
    throw new BoundaryFileOutsideRootError(relPath, root);
  }
  // A link inside the project could still make the write land on a file of the user's.
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new BoundaryFileIsLinkError(relPath);
  return path;
}

/** `undefined` for a dangling link, which a write would follow to wherever it points. */
function realPathOrUndefined(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

function isInside(directory: string, path: string | undefined): boolean {
  if (path === undefined) return false;
  const fromDirectory = relative(directory, path);
  return !isAbsolute(fromDirectory) && fromDirectory.split(sep)[0] !== "..";
}

function readBytes(path: string): Buffer | undefined {
  return realPathOrUndefined(path) === undefined ? undefined : readFileSync(path);
}

function writeFileAt(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileAtomicSync(path, content);
}

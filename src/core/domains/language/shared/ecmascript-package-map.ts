/**
 * The packages one repository declares, and the project file a specifier names
 * through them (bd tea-rags-mcp-js2s9): `#name` through the importer's own
 * `package.json` `imports`, `@acme/b` through the workspace member of that name.
 *
 * Built from the manifests an injected `ManifestFilesReader` found; no disk
 * here. It knows package.json rules only. Which files exist, and what an
 * extensionless path may mean, is the calling language's
 * {@link EcmascriptModuleFileLookup}, so TypeScript can adopt the map with its
 * own candidate order (bd tea-rags-mcp-ukju2).
 *
 * A miss is better than a false edge: a target that names no project file (an
 * unbuilt `dist/`) and conditions that name two different files give no answer.
 */

import { posix } from "node:path";

import { parse } from "yaml";

import type { ImportFileTarget, ManifestFile } from "../../../contracts/types/language.js";
import { compileGlobMatcher } from "../../../primitives/paths/index.js";
import { selectSpecifierPattern } from "./ecmascript-specifier-patterns.js";

export const PACKAGE_MANIFEST_FILE = "package.json";
export const PNPM_WORKSPACE_FILE = "pnpm-workspace.yaml";

/** What the project holds, asked in the calling language's terms. */
export interface EcmascriptModuleFileLookup {
  /** The path itself, when it is a project file. */
  exactFile: (path: string) => string | undefined;
  /** The project file a path names as a module: extension and `index` rules apply. */
  moduleFile: (path: string) => string | undefined;
}

interface PackageManifest {
  dir: string;
  fields: Record<string, unknown>;
}

const EXTERNAL: ImportFileTarget = { kind: "external" };
/** The specifier names something of this project, but no single file of it. */
const UNKNOWN: ImportFileTarget = { kind: "unknown" };

const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;

/** `name/subpath` or `@scope/name/subpath`. */
const PACKAGE_SPECIFIER = /^(@[^/]+\/[^/]+|[^@./#][^/]*)(?:\/(.+))?$/;

/** A dependency range that fetches another package, whatever the workspace holds under the name. */
const REMOTE_DEPENDENCY_RANGE = /^(?:npm|git[^:]*|https?|bitbucket):/;

/** Conditions that name a declaration file, which running JavaScript never loads. */
const TYPES_CONDITION = /^types(?:@|$)/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function parseOrUndefined(parseContent: (content: string) => unknown, content: string): unknown {
  try {
    return parseContent(content);
  } catch {
    return undefined;
  }
}

/** The directory of `relPath` and every one above it, nearest first; the root is `""`. */
export function ancestorDirs(relPath: string): string[] {
  const dirs: string[] = [];
  let dir = posix.dirname(relPath);
  while (dir !== "." && dir !== "/") {
    dirs.push(dir);
    dir = posix.dirname(dir);
  }
  return [...dirs, ""];
}

/** `exports` as a subpath table: a bare target or a condition object stands for `"."`. */
function exportsTable(exportsField: unknown): Record<string, unknown> {
  const isTable = isRecord(exportsField) && Object.keys(exportsField).some((key) => key.startsWith("."));
  return isTable ? exportsField : { ".": exportsField };
}

export class EcmascriptPackageMap {
  private readonly manifestsByDir = new Map<string, PackageManifest>();
  /** Workspace root directory → the globs that name its members. */
  private readonly workspaceGlobs = new Map<string, string[]>();
  /** Workspace root directory → members by name; `undefined` for a name two members carry. */
  private readonly membersByRoot = new Map<string, Map<string, PackageManifest | undefined>>();

  constructor(manifestFiles: readonly ManifestFile[]) {
    for (const { relDir, fileName, content } of manifestFiles) {
      if (fileName === PACKAGE_MANIFEST_FILE) {
        const fields = parseOrUndefined(JSON.parse, content);
        if (!isRecord(fields)) continue;
        this.manifestsByDir.set(relDir, { dir: relDir, fields });
        const { workspaces } = fields;
        this.addWorkspaceGlobs(relDir, stringsOf(isRecord(workspaces) ? workspaces.packages : workspaces));
      } else if (fileName === PNPM_WORKSPACE_FILE) {
        const workspace = parseOrUndefined(parse, content);
        if (isRecord(workspace)) this.addWorkspaceGlobs(relDir, stringsOf(workspace.packages));
      }
    }
  }

  /** Whether `specifier`'s package is a declared dependency of the importer or of a package around it. */
  isDependency(specifier: string, fromFile: string): boolean {
    const name = PACKAGE_SPECIFIER.exec(specifier)?.[1];
    return name !== undefined && this.dependencyRange(name, fromFile) !== undefined;
  }

  /**
   * `#name` through the `imports` of the NEAREST package.json: Node stops at
   * the first one it meets, whether or not it declares the name.
   */
  resolvePackageImport(specifier: string, fromFile: string, lookup: EcmascriptModuleFileLookup): ImportFileTarget {
    const owner = ancestorDirs(fromFile)
      .map((dir) => this.manifestsByDir.get(dir))
      .find((manifest) => manifest !== undefined);
    if (owner === undefined || !isRecord(owner.fields.imports)) return UNKNOWN;
    const match = selectSpecifierPattern(specifier, owner.fields.imports);
    if (match === null) return UNKNOWN;
    const files = this.targetFiles(match.value, match.captured, owner.dir, lookup, (packageSpecifier) => {
      const target = this.resolveWorkspacePackage(packageSpecifier, fromFile, lookup);
      return target.kind === "project" ? target.relPath : undefined;
    });
    return soleFile(files);
  }

  /** A package specifier through the workspace member it names; `external` when no member has the name. */
  resolveWorkspacePackage(specifier: string, fromFile: string, lookup: EcmascriptModuleFileLookup): ImportFileTarget {
    const [, name, subpath] = PACKAGE_SPECIFIER.exec(specifier) ?? [];
    if (name === undefined) return EXTERNAL;
    const root = ancestorDirs(fromFile).find((dir) => this.workspaceGlobs.has(dir));
    if (root === undefined) return EXTERNAL;
    const members = this.membersOf(root);
    if (!members.has(name) || REMOTE_DEPENDENCY_RANGE.test(this.dependencyRange(name, fromFile) ?? "")) return EXTERNAL;
    const member = members.get(name);
    return member === undefined ? UNKNOWN : this.resolveInPackage(member, subpath, lookup);
  }

  /**
   * `exports` decides when it is declared: a subpath it does not list is
   * private. `module` and `main` still answer for the package itself when its
   * `exports` entry names only files the project does not hold. `index` is the
   * default of a package that declares none of the three.
   */
  private resolveInPackage(
    { dir, fields }: PackageManifest,
    subpath: string | undefined,
    lookup: EcmascriptModuleFileLookup,
  ): ImportFileTarget {
    const declaresExports = fields.exports !== undefined && fields.exports !== null;
    if (declaresExports) {
      const entry = selectSpecifierPattern(subpath === undefined ? "." : `./${subpath}`, exportsTable(fields.exports));
      if (entry === null || entry.value === null) return UNKNOWN;
      const files = this.targetFiles(entry.value, entry.captured, dir, lookup);
      if (files.size > 0 || subpath !== undefined) return soleFile(files);
    }
    if (subpath !== undefined) return targetOf(lookup.moduleFile(posix.join(dir, subpath)));

    const entryPaths = stringsOf([fields.module, fields.main]);
    if (entryPaths.length === 0 && !declaresExports) entryPaths.push("./index");
    for (const entryPath of entryPaths) {
      const file = lookup.moduleFile(posix.join(dir, entryPath));
      if (file !== undefined) return targetOf(file);
    }
    return UNKNOWN;
  }

  /**
   * The project files one `exports` / `imports` value can name. Every runtime
   * condition counts, since which ones are active depends on the tool that
   * loads the code; an array is a fallback list, so its first hit answers. A
   * relative target names its file exactly, without extension rules, and never
   * leaves its package.
   */
  private targetFiles(
    value: unknown,
    captured: string,
    dir: string,
    lookup: EcmascriptModuleFileLookup,
    resolvePackage?: (specifier: string) => string | undefined,
  ): Set<string> {
    if (typeof value === "string") {
      const target = value.replaceAll("*", () => captured);
      const file = target.startsWith("./")
        ? target.split("/").includes("..")
          ? undefined
          : lookup.exactFile(posix.join(dir, target))
        : resolvePackage?.(target);
      return new Set(file === undefined ? [] : [file]);
    }
    if (Array.isArray(value)) {
      for (const alternative of value) {
        const files = this.targetFiles(alternative, captured, dir, lookup, resolvePackage);
        if (files.size > 0) return files;
      }
      return new Set();
    }
    const files = new Set<string>();
    if (!isRecord(value)) return files;
    for (const [condition, target] of Object.entries(value)) {
      if (TYPES_CONDITION.test(condition)) continue;
      for (const file of this.targetFiles(target, captured, dir, lookup, resolvePackage)) files.add(file);
    }
    return files;
  }

  /** The range the nearest package.json that lists `name` gives it. */
  private dependencyRange(name: string, fromFile: string): string | undefined {
    for (const dir of ancestorDirs(fromFile)) {
      const fields = this.manifestsByDir.get(dir)?.fields;
      if (fields === undefined) continue;
      for (const field of DEPENDENCY_FIELDS) {
        const dependencies = fields[field];
        if (isRecord(dependencies) && Object.hasOwn(dependencies, name)) return String(dependencies[name]);
      }
    }
    return undefined;
  }

  private addWorkspaceGlobs(rootDir: string, globs: readonly string[]): void {
    if (globs.length === 0) return;
    this.workspaceGlobs.set(rootDir, [...(this.workspaceGlobs.get(rootDir) ?? []), ...globs]);
  }

  /** Members of one workspace root. A negated glob excludes, whatever its position. */
  private membersOf(rootDir: string): Map<string, PackageManifest | undefined> {
    const known = this.membersByRoot.get(rootDir);
    if (known !== undefined) return known;
    const globs = this.workspaceGlobs.get(rootDir) ?? [];
    const matcherOf = (glob: string) => compileGlobMatcher(glob.replace(/^\.\//, "").replace(/\/+$/, ""));
    const included = globs.filter((glob) => !glob.startsWith("!")).map(matcherOf);
    const excluded = globs.filter((glob) => glob.startsWith("!")).map((glob) => matcherOf(glob.slice(1)));

    const members = new Map<string, PackageManifest | undefined>();
    for (const manifest of this.manifestsByDir.values()) {
      const { name } = manifest.fields;
      const dir = posix.relative(rootDir, manifest.dir);
      if (typeof name !== "string" || dir === "" || dir.startsWith("..")) continue;
      if (!included.some((matches) => matches(dir)) || excluded.some((matches) => matches(dir))) continue;
      members.set(name, members.has(name) ? undefined : manifest);
    }
    this.membersByRoot.set(rootDir, members);
    return members;
  }
}

function targetOf(relPath: string | undefined): ImportFileTarget {
  return relPath === undefined ? UNKNOWN : { kind: "project", relPath };
}

/** The file when the conditions agree on one; two files fit equally well, so neither is the answer. */
function soleFile(files: ReadonlySet<string>): ImportFileTarget {
  const [file] = files;
  return targetOf(files.size === 1 ? file : undefined);
}

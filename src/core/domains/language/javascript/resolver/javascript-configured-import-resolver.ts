/**
 * Specifiers only project configuration can place (bd tea-rags-mcp-js2s9):
 * jsconfig aliases, package.json `#imports`, workspace packages.
 *
 * The configuration is read through the injected `ManifestFilesReader`, one
 * walk per root and again at every pass start, as Go reads its go.mod files.
 * Without a root or a reader every such specifier is external.
 */

import { isBuiltin } from "node:module";

import type { ImportFileTarget, ManifestFilesReader } from "../../../../contracts/types/language.js";
import {
  EcmascriptPackageMap,
  PACKAGE_MANIFEST_FILE,
  PNPM_WORKSPACE_FILE,
  type EcmascriptModuleFileLookup,
} from "../../shared/ecmascript-package-map.js";
import { isJavascriptPathConfigFile, JavascriptPathAliasMap } from "./javascript-path-aliases.js";

const EXTERNAL: ImportFileTarget = { kind: "external" };
const UNKNOWN: ImportFileTarget = { kind: "unknown" };

export class JavascriptConfiguredImportResolver {
  private bound: { root: string; aliases: JavascriptPathAliasMap; packages: EcmascriptPackageMap } | undefined;

  constructor(private readonly manifestFilesReader?: ManifestFilesReader) {}

  /** Read the root's configuration as it is now; a long-lived process must not keep an earlier run's. */
  reload(root: string | undefined): void {
    const reader = this.manifestFilesReader;
    if (root === undefined || reader === undefined) return;
    const files = reader(
      root,
      (name) => name === PACKAGE_MANIFEST_FILE || name === PNPM_WORKSPACE_FILE || isJavascriptPathConfigFile(name),
    );
    this.bound = {
      root,
      aliases: new JavascriptPathAliasMap(
        files.filter(({ fileName }) => isJavascriptPathConfigFile(fileName)),
        (wanted) => reader(root, (name) => name === wanted),
      ),
      packages: new EcmascriptPackageMap(files),
    };
  }

  /**
   * An alias the author wrote comes first, as in `tsc`. `baseUrl` and a bare
   * `"*"` match every name, so there a Node builtin or a declared dependency
   * wins, and a workspace package that names another file leaves no answer.
   */
  resolve(
    specifier: string,
    fromFile: string,
    root: string | undefined,
    lookup: EcmascriptModuleFileLookup,
  ): ImportFileTarget {
    if (root !== undefined && this.bound?.root !== root) this.reload(root);
    if (root === undefined || this.bound === undefined) return EXTERNAL;
    const { aliases, packages } = this.bound;

    const alias = aliases.resolve(specifier, fromFile, lookup);
    if (alias?.explicit && alias.relPath !== undefined) return { kind: "project", relPath: alias.relPath };
    if (isBuiltin(specifier)) return EXTERNAL;

    const target = specifier.startsWith("#")
      ? packages.resolvePackageImport(specifier, fromFile, lookup)
      : packages.resolveWorkspacePackage(specifier, fromFile, lookup);
    // The project declared the name, so a miss is not proof of a library.
    if (alias?.explicit && target.kind === "external") return UNKNOWN;
    if (alias?.relPath === undefined || packages.isDependency(specifier, fromFile)) return target;
    if (target.kind === "project" && target.relPath !== alias.relPath) return UNKNOWN;
    return { kind: "project", relPath: alias.relPath };
  }
}

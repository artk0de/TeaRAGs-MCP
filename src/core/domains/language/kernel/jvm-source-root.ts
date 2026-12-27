/**
 * Which copy of a JVM declaration an importing file means when several source
 * roots declare it (bd tea-rags-mcp-d9z2r.2): the `expect` / `actual` files of a
 * Kotlin multiplatform module, or one class kept in two Gradle modules.
 */

import type { RelPath } from "../../../contracts/types/codegraph.js";

/** `<module>/src/<set>/<java|kotlin>/...`: the layout Gradle and Maven share. */
const SOURCE_SET_LAYOUT = /^(?:(.*)\/)?src\/([^/]+)\/(?:java|kotlin)\//;

interface JvmSourceRoot {
  readonly path: string;
  /** The source set and its module, when the path follows the Gradle layout. */
  readonly sourceSet?: string;
  readonly module?: string;
}

/**
 * A source set's Java and Kotlin directories are one root. Outside the Gradle
 * layout the root is the directory without the part that spells the package.
 */
function jvmSourceRootOf(relPath: RelPath, packageName: string): JvmSourceRoot {
  const layout = SOURCE_SET_LAYOUT.exec(relPath);
  if (layout !== null) {
    const [, module = "", sourceSet] = layout;
    return { path: `${module}/src/${sourceSet}`, sourceSet, module };
  }
  const directory = relPath.split("/").slice(0, -1);
  const packageSegments = packageName.split(".");
  let spelled = Math.min(directory.length, packageSegments.length);
  while (spelled > 0 && directory.slice(-spelled).join(".") !== packageSegments.slice(-spelled).join(".")) spelled--;
  return { path: directory.slice(0, directory.length - spelled).join("/") };
}

function isCommon(root: JvmSourceRoot): boolean {
  return root.sourceSet?.startsWith("common") === true;
}

/** A file: its path and the package it declares. */
export interface JvmPackageFile {
  readonly relPath: RelPath;
  readonly packageName: string;
}

/** Common code compiles without the platform source sets, so it never reads one. */
export function isVisibleToJvmFile(target: JvmPackageFile, importer: JvmPackageFile): boolean {
  const from = jvmSourceRootOf(importer.relPath, importer.packageName);
  const to = jvmSourceRootOf(target.relPath, target.packageName);
  return !isCommon(from) || to.sourceSet === undefined || isCommon(to);
}

/** The files among `files` that share the source root of `anchor`. */
export function inSameJvmSourceRoot(files: readonly JvmPackageFile[], anchor: JvmPackageFile): JvmPackageFile[] {
  const { path } = jvmSourceRootOf(anchor.relPath, anchor.packageName);
  return files.filter((file) => jvmSourceRootOf(file.relPath, file.packageName).path === path);
}

/**
 * The declaring files `importer` reads: those of its own source root, else those
 * of the one common root (its module's first), else those of the only root there
 * is. Two roots that fit equally well answer nothing.
 */
export function chooseJvmSourceRoot(files: readonly JvmPackageFile[], importer: JvmPackageFile): JvmPackageFile[] {
  const visible = files.filter((file) => isVisibleToJvmFile(file, importer));
  const own = inSameJvmSourceRoot(visible, importer);
  if (own.length > 0) return own;
  const { module } = jvmSourceRootOf(importer.relPath, importer.packageName);
  const rootOf = (file: JvmPackageFile): JvmSourceRoot => jvmSourceRootOf(file.relPath, file.packageName);
  const common = visible.filter((file) => isCommon(rootOf(file)));
  const commonOfModule = common.filter((file) => rootOf(file).module === module);
  const candidates = [commonOfModule, common, visible].find((tier) => tier.length > 0) ?? [];
  return new Set(candidates.map((file) => rootOf(file).path)).size === 1 ? candidates : [];
}

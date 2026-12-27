/**
 * Which copy of a JVM declaration an importing file means when several source
 * roots declare it (bd tea-rags-mcp-d9z2r.2): the `expect` / `actual` files of a
 * Kotlin multiplatform module, or one class kept in two Gradle modules.
 */

import type { RelPath } from "../../../contracts/types/codegraph.js";

/** `<module>/src/<set>/<java|kotlin>/...`: the layout Gradle and Maven share. */
const SOURCE_SET_LAYOUT = /^(?:(.*)\/)?src\/([^/]+)\/(?:java|kotlin)\//;

/**
 * `<module>/<platform>/<src|test>/...`: the short multiplatform layout of kotlinx.coroutines. A source set under
 * `src/` (`common/src/main/gen`) makes the directory a Gradle module that is only named like a platform.
 */
const PLATFORM_LAYOUT =
  /^(?:(.*)\/)?((?:common|concurrent|jvm|js|native|wasm)(?:[A-Z][A-Za-z]*)?)\/(src(?!\/(?:main|test|[^/]+(?:Main|Test))\/)|test)\//;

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
  const platformLayout = PLATFORM_LAYOUT.exec(relPath);
  if (platformLayout !== null) {
    const [, module = "", platform, purpose] = platformLayout;
    const sourceSet = `${platform}${purpose === "test" ? "Test" : "Main"}`;
    return { path: `${module}/${platform}/${purpose}`, sourceSet, module };
  }
  const directory = relPath.split("/").slice(0, -1);
  const packageSegments = packageName.split(".");
  let spelled = Math.min(directory.length, packageSegments.length);
  while (spelled > 0 && directory.slice(-spelled).join(".") !== packageSegments.slice(-spelled).join(".")) spelled--;
  return { path: directory.slice(0, directory.length - spelled).join("/") };
}

function isTestSet(sourceSet: string | undefined): boolean {
  return sourceSet !== undefined && /^test|Test/.test(sourceSet);
}

/** The common tests are common to test source sets only. */
function isCommonFor(importer: JvmSourceRoot, { sourceSet }: JvmSourceRoot): boolean {
  return sourceSet === "commonMain" || (sourceSet === "commonTest" && isTestSet(importer.sourceSet));
}

/** Common code compiles without the platform source sets, and only a test compiles against the common tests. */
function isVisibleFrom(importer: JvmSourceRoot, target: JvmSourceRoot): boolean {
  if (target.sourceSet === undefined || isCommonFor(importer, target)) return true;
  const isCommonImporter = importer.sourceSet === "commonMain" || importer.sourceSet === "commonTest";
  return !isCommonImporter && target.sourceSet !== "commonTest";
}

/** `jvm` of `jvmMain` and `jvmTest`; the plain `main` and `test` name no platform. */
function platformOf({ sourceSet }: JvmSourceRoot): string | undefined {
  return sourceSet === undefined ? undefined : /^(.+)(?:Main|Test)$/.exec(sourceSet)?.[1];
}

/** Visible, and not in the source set of another platform than the importer's. */
function isReadableFrom(importer: JvmSourceRoot, target: JvmSourceRoot): boolean {
  if (!isVisibleFrom(importer, target)) return false;
  const [from, to] = [platformOf(importer), platformOf(target)];
  return isCommonFor(importer, target) || from === undefined || to === undefined || from === to;
}

/** Whether `importer` is the test source set of the code in `target`: `test` of `main`, `jvmTest` of `jvmMain`. */
function isTestOf(importer: JvmSourceRoot, target: JvmSourceRoot): boolean {
  if (importer.module !== target.module || !isTestSet(importer.sourceSet)) return false;
  return target.sourceSet === "main" || target.sourceSet === importer.sourceSet?.replace(/Test$/, "Main");
}

/** A file: its path and the package it declares. */
export interface JvmPackageFile {
  readonly relPath: RelPath;
  readonly packageName: string;
}

/** Whether `importer` can compile against `file`, as far as the names of their source sets tell. */
export function isJvmFileReadableFrom(importer: JvmPackageFile, file: JvmPackageFile): boolean {
  return isReadableFrom(
    jvmSourceRootOf(importer.relPath, importer.packageName),
    jvmSourceRootOf(file.relPath, file.packageName),
  );
}

/**
 * The declaring files `importer` reads: those of its own source root, else those
 * of the code it tests, else those of the one common root (its module's first),
 * else those of the only root there is. Between two roots that fit equally well
 * `mappedPath`, the file whose path spells the import, decides if the importer
 * can read it; without one they answer nothing.
 */
export function chooseJvmSourceRoot<F extends JvmPackageFile>(
  files: readonly F[],
  importer: JvmPackageFile,
  mappedPath?: RelPath,
): F[] {
  const from = jvmSourceRootOf(importer.relPath, importer.packageName);
  const visible = files
    .map((file) => ({ file, root: jvmSourceRootOf(file.relPath, file.packageName) }))
    .filter(({ root }) => isVisibleFrom(from, root));
  const common = visible.filter(({ root }) => isCommonFor(from, root));
  const tiers = [
    visible.filter(({ root }) => root.path === from.path),
    visible.filter(({ root }) => isTestOf(from, root)),
    common.filter(({ root }) => root.module === from.module),
    common,
    visible,
  ];
  const candidates = tiers.find((tier) => tier.length > 0) ?? [];
  const isOneRoot = new Set(candidates.map(({ root }) => root.path)).size === 1;
  if (isOneRoot) return candidates.map(({ file }) => file);
  return visible
    .filter(({ file, root }) => file.relPath === mappedPath && isReadableFrom(from, root))
    .map(({ file }) => file);
}

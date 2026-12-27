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
  /^(?:(.*)\/)?((?:common|concurrent|jvm|js|native|wasm)(?:[A-Z][A-Za-z]*)?)\/(src(?!\/(?:main|test|testFixtures|jmh|it|[^/]+(?:Main|Test))\/)|test)\//;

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
  return sourceSet !== undefined && /^(?:test|jmh$|it$)|Test/.test(sourceSet);
}

/** The common tests are common to test source sets only. */
function isCommonFor(importer: JvmSourceRoot, { sourceSet }: JvmSourceRoot): boolean {
  return sourceSet === "commonMain" || (sourceSet === "commonTest" && isTestSet(importer.sourceSet));
}

/** `jvm` of `jvmMain` and `jvmTest`; `main` and `test` stay as they are. */
function baseNameOf({ sourceSet = "" }: JvmSourceRoot): string {
  return sourceSet.replace(/(?<=.)(?:Main|Test)$/, "");
}

/** The platform families of the default Kotlin hierarchy that are built on another one. */
const PARENT_PLATFORM: ReadonlyMap<string, string> = new Map([
  ["ios", "apple"],
  ["macos", "apple"],
  ["tvos", "apple"],
  ["watchos", "apple"],
  ["apple", "native"],
  ["linux", "native"],
  ["mingw", "native"],
]);

/** Families whose targets are source sets of their own: `iosArm64`, `wasmJs`. */
const TARGET_FAMILY = /^(?:wasm|ios|macos|linux|mingw|tvos|watchos|apple)(?=[A-Z]|$)/;
const PLATFORM = /^(?:jvm|js|native|android)$/;
/** `androidUnitTest`, `jvmIntegrationTest`; the `androidNative` targets are not Android's. */
const DERIVED_TEST_PLATFORM = /^(?:jvm|js|native|android(?!Native))(?=[A-Z])/;

/**
 * The known platform families a source set is compiled for. `commonJvm` holds what the JVM targets share, so it is the
 * JVM's; `jsAndWasm` is compiled for both it names. A set with any other name in it is compiled for no known platform.
 */
function platformsOf(root: JvmSourceRoot): string[] {
  const names = baseNameOf(root)
    .replace(/^common(?=[A-Z])/, "")
    .split(/And(?=[A-Z])/)
    .map((name) => name.charAt(0).toLowerCase() + name.slice(1));
  const platforms = names.map((name) => {
    const known = TARGET_FAMILY.exec(name) ?? PLATFORM.exec(name);
    return (known ?? (isTestSet(root.sourceSet) ? DERIVED_TEST_PLATFORM.exec(name) : null))?.[0];
  });
  return platforms.every((platform) => platform !== undefined) ? platforms : [];
}

/** The platform and those it is built on, nearest first: `ios`, `apple`, `native`. */
function platformLineageOf(platform: string): string[] {
  const parent = PARENT_PLATFORM.get(platform);
  return [platform, ...(parent === undefined ? [] : platformLineageOf(parent))];
}

/** One platform is built on the other. Android and JVM code read each other. */
function isRelatedPlatform(from: string, to: string): boolean {
  const isJvm = (platform: string): boolean => platform === "jvm" || platform === "android";
  if (isJvm(from) && isJvm(to)) return true;
  return platformLineageOf(from).includes(to) || platformLineageOf(to).includes(from);
}

/** Both sets are for known platforms, and no platform of one is related to a platform of the other. */
function isSiblingPlatform(from: JvmSourceRoot, to: JvmSourceRoot): boolean {
  const [fromPlatforms, toPlatforms] = [platformsOf(from), platformsOf(to)];
  if (fromPlatforms.length === 0 || toPlatforms.length === 0) return false;
  return !fromPlatforms.some((platform) => toPlatforms.some((other) => isRelatedPlatform(platform, other)));
}

/**
 * Refused are only the pairs the source sets rule out: the common tests for production code, a known platform for
 * common code, and two sibling platforms. A name that is no known platform proves nothing.
 */
function isVisibleFrom(importer: JvmSourceRoot, target: JvmSourceRoot): boolean {
  if (target.sourceSet === "commonTest") return isTestSet(importer.sourceSet);
  if (baseNameOf(importer) === "common") return platformsOf(target).length === 0;
  return !isSiblingPlatform(importer, target);
}

/** The base names of the sets a source set is built on, itself first: `iosArm64`, `ios`, `apple`, `native`, `common`. */
function sourceSetLineageOf(root: JvmSourceRoot): string[] {
  const base = baseNameOf(root);
  // `commonJvm` is below `jvm`, not built on it; a set two platforms share is built on neither.
  const [platform, second] = platformsOf(root);
  const isBuiltOnPlatform = platform !== undefined && second === undefined && !base.startsWith("common");
  const platforms = isBuiltOnPlatform ? platformLineageOf(platform) : [];
  return [base, ...platforms, ...(isTestSet(root.sourceSet) ? ["main"] : []), "common"];
}

/** Another set of the importer's module, unless that set is built on the importer's or holds tests of it. */
function isReadInModule(importer: JvmSourceRoot, target: JvmSourceRoot): boolean {
  if (importer.module === undefined || importer.module !== target.module) return false;
  if (isTestSet(target.sourceSet) && !isTestSet(importer.sourceSet)) return false;
  return sourceSetLineageOf(target).indexOf(baseNameOf(importer)) <= 0;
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
export function isJvmFileVisibleFrom(importer: JvmPackageFile, file: JvmPackageFile): boolean {
  return isVisibleFrom(
    jvmSourceRootOf(importer.relPath, importer.packageName),
    jvmSourceRootOf(file.relPath, file.packageName),
  );
}

interface RootedFile<F> {
  readonly file: F;
  readonly root: JvmSourceRoot;
}

function visibleFilesFrom<F extends JvmPackageFile>(from: JvmSourceRoot, files: readonly F[]): RootedFile<F>[] {
  return files
    .map((file) => ({ file, root: jvmSourceRootOf(file.relPath, file.packageName) }))
    .filter(({ root }) => isVisibleFrom(from, root));
}

/** The files when they share one root; of several roots the file at `mappedPath`, else none. */
function filesOfOneRoot<F extends JvmPackageFile>(rooted: readonly RootedFile<F>[], mappedPath?: RelPath): F[] {
  const isOneRoot = new Set(rooted.map(({ root }) => root.path)).size === 1;
  return rooted.map(({ file }) => file).filter(({ relPath }) => isOneRoot || relPath === mappedPath);
}

/** The files of the sets nearest to the importer's; a set outside its lineage comes last. */
function nearestInModule<F>(from: JvmSourceRoot, rooted: readonly RootedFile<F>[]): RootedFile<F>[] {
  const lineage = sourceSetLineageOf(from);
  const distanceTo = (root: JvmSourceRoot): number => {
    const at = lineage.indexOf(baseNameOf(root));
    return at < 0 ? lineage.length : at;
  };
  const inModule = rooted.filter(({ root }) => isReadInModule(from, root));
  const nearest = Math.min(...inModule.map(({ root }) => distanceTo(root)));
  return inModule.filter(({ root }) => distanceTo(root) === nearest);
}

/** The module of a root; a directory beside the common one is a set of the module under any name (`nonJvm/src`). */
function moduleOf(root: JvmSourceRoot): string | undefined {
  if (root.module !== undefined) return root.module;
  const unknownSet = /^(?:(.*)\/)?[^/]+\/src$/.exec(root.path);
  return unknownSet === null ? undefined : (unknownSet[1] ?? "");
}

/** Whether the module of `root` declares the type in its common set too: `root` then holds an `actual`. */
function hasCommonCounterpart<F>(from: JvmSourceRoot, root: JvmSourceRoot, rooted: readonly RootedFile<F>[]): boolean {
  if (isCommonFor(from, root)) return false;
  return rooted.some((other) => isCommonFor(from, other.root) && other.root.module === moduleOf(root));
}

/**
 * The files a named type import means, out of `files` declaring the type. The first step with a candidate decides:
 *
 * 1. the importer's own source root;
 * 2. the nearest other set of its module; of two equally near ones the file at `mappedPath`, else none;
 * 3. the file at `mappedPath`, whose path spells the import; for common code only when its module has no common copy;
 * 4. the only root left, where a module's common set stands for its other sets.
 */
export function chooseImportedTypeRoot<F extends JvmPackageFile>(
  files: readonly F[],
  importer: JvmPackageFile,
  mappedPath?: RelPath,
): F[] {
  const from = jvmSourceRootOf(importer.relPath, importer.packageName);
  const visible = visibleFilesFrom(from, files);

  const ownRoot = visible.filter(({ root }) => root.path === from.path);
  if (ownRoot.length > 0) return filesOfOneRoot(ownRoot);

  const ownModule = nearestInModule(from, visible);
  if (ownModule.length > 0) return filesOfOneRoot(ownModule, mappedPath);

  const withoutActuals = visible.filter(({ root }) => !hasCommonCounterpart(from, root, visible));
  const readable = baseNameOf(from) === "common" ? withoutActuals : visible;
  const mapped = readable.filter(({ file }) => file.relPath === mappedPath);
  if (mapped.length > 0) return filesOfOneRoot(mapped);

  return filesOfOneRoot(withoutActuals);
}

/**
 * The declaring files `importer` reads through a wildcard, or by the name of a function or a property: those of its own
 * source root, else those of the code it tests, else those of the one common root (its module's first), else those of
 * the only root there is. Between two roots that fit equally well the file at `mappedPath` decides, else none.
 */
export function chooseJvmSourceRoot<F extends JvmPackageFile>(
  files: readonly F[],
  importer: JvmPackageFile,
  mappedPath?: RelPath,
): F[] {
  const from = jvmSourceRootOf(importer.relPath, importer.packageName);
  const visible = visibleFilesFrom(from, files);
  const common = visible.filter(({ root }) => isCommonFor(from, root));
  const tiers = [
    visible.filter(({ root }) => root.path === from.path),
    visible.filter(({ root }) => isTestOf(from, root)),
    common.filter(({ root }) => root.module === from.module),
    common,
    visible,
  ];
  const chosen = filesOfOneRoot(tiers.find((tier) => tier.length > 0) ?? []);
  return chosen.length > 0 ? chosen : visible.map(({ file }) => file).filter(({ relPath }) => relPath === mappedPath);
}

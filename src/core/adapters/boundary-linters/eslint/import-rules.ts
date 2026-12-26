/**
 * Reads the project's import restrictions as a draft of layers. Executes the
 * project's config: only for an explicit CLI command.
 *
 * A restriction judges import text, a layer judges files. The two meet on the
 * relative specifier between two files, so every pair of script files is judged
 * by it, and the layers are drawn around files that all others treat alike.
 */

import type { BoundaryLinterImport } from "../../../contracts/types/boundary-linter.js";
import { detectEslintConfig } from "./detect.js";
import { directoryOf, draftLayers, isUnder } from "./layer-draft.js";
import {
  listProjectFiles,
  loadProjectEslint,
  type ProjectEslint,
  type ResolvedEslintConfig,
} from "./project-eslint.js";
import {
  IMPORT_VERDICT,
  readRestrictedImports,
  restrictedImportsKey,
  type IgnoreFactory,
  type ImportRestriction,
  type ImportVerdict,
  type RestrictedImports,
} from "./restricted-imports.js";
import { isScriptFile } from "./script-files.js";

/** Files that share their restrictions. */
interface RestrictedZone {
  id: number;
  /** The deepest directory holding all of them. */
  home: string;
  /** Directories of the files; each writes its own specifiers. */
  directories: Set<string>;
  imports: RestrictedImports;
}

/** The import texts that name one file from another. */
interface TargetSpecifiers {
  /** With the extension TypeScript and Node expect. */
  written: string;
  extensionless: string;
  /** Of an index file: its directory alone. */
  directory?: string;
}

/** Restrictions the draft does not reproduce: reason by rule text, with the zones it was seen in. */
class UntranslatedRestrictions {
  private readonly homesByReason = new Map<string, { text: string; reason: string; homes: Set<string> }>();

  add({ home }: RestrictedZone, text: string, reason: string): void {
    const key = JSON.stringify([text, reason]);
    const known = this.homesByReason.get(key) ?? { text, reason, homes: new Set<string>() };
    known.homes.add(home === "" ? "." : home);
    this.homesByReason.set(key, known);
  }

  toLines(): string[] {
    return [...this.homesByReason.values()].map(
      ({ text, reason, homes }) => `${text} (in ${[...homes].sort().join(", ")}): ${reason}`,
    );
  }
}

export async function importEslintRestrictions(root: string): Promise<BoundaryLinterImport> {
  const eslint = await loadProjectEslint(root);
  const { relPaths, zones, zoneOf, otherZones } = await readZones(eslint, listProjectFiles(eslint.root));
  const untranslated = new UntranslatedRestrictions();
  for (const zone of otherZones) {
    for (const { text } of [...zone.imports.restrictions, ...zone.imports.untranslated]) {
      untranslated.add(zone, text, "TeaRAGs draws layers from script files");
    }
  }
  for (const zone of zones) {
    for (const { text, reason } of zone.imports.untranslated) untranslated.add(zone, text, reason);
  }

  const judge = createPairJudge();
  const roots = findDraftRoots(zones, relPaths, judge, untranslated);
  const isDrafted = (relPath: string): boolean => roots.some((draftRoot) => isUnder(relPath, draftRoot));
  reportFarTargets(
    zones,
    relPaths.filter((relPath) => !isDrafted(relPath)),
    roots,
    judge,
    untranslated,
  );

  const drafted = relPaths.filter(isDrafted);
  const layers = draftLayers(
    drafted.map((relPath) => ({ relPath, restrictionsId: zoneOf.get(relPath)?.id })),
    roots,
    (source, target) => {
      const zone = zoneOf.get(drafted[source]);
      return zone === undefined
        ? IMPORT_VERDICT.allowed
        : judge(zone, specifiersBetween(directoryOf(drafted[source]), drafted[target]));
    },
  );
  const detection = detectEslintConfig(root);
  return {
    ruleSet: {
      source: detection.state === "absent" ? "eslint.config.js" : detection.configPath,
      layers,
      exceptions: [],
    },
    untranslated: untranslated.toLines(),
  };
}

/** What the project's ESLint does with the project's files. */
interface ProjectImportZones {
  /** The script files ESLint does not ignore: what an import can name and a layer can hold. */
  relPaths: readonly string[];
  zones: readonly RestrictedZone[];
  zoneOf: ReadonlyMap<string, RestrictedZone>;
  /** Restricted files of other kinds, which no layer is drawn from. */
  otherZones: readonly RestrictedZone[];
}

/** Every file is asked for, not a sample: a config entry may single out one file or one suffix. */
async function readZones(eslint: ProjectEslint, projectFiles: readonly string[]): Promise<ProjectImportZones> {
  const createIgnore = eslint.requireOwnDependency("ignore") as IgnoreFactory;
  const importsByKey = new Map<string, RestrictedImports>();
  // ESLint returns one object for all files that the same entries match.
  const importsByConfig = new Map<ResolvedEslintConfig, RestrictedImports>();
  const relPaths: string[] = [];
  const zoneByImports = new Map<RestrictedImports, RestrictedZone>();
  const zoneOf = new Map<string, RestrictedZone>();
  const otherZoneByImports = new Map<RestrictedImports, RestrictedZone>();

  for (const relPath of projectFiles) {
    const isScript = isScriptFile(relPath);
    const config = await eslint.resolveConfig(relPath);
    // A script file that no entry matches is still the project's; an ignored one, build output, is not.
    if (isScript && (config !== undefined || (await eslint.isUnmatched(relPath)))) relPaths.push(relPath);
    if (config === undefined) continue;
    let imports = importsByConfig.get(config);
    if (imports === undefined) {
      const key = restrictedImportsKey(config);
      imports = importsByKey.get(key) ?? readRestrictedImports(config, createIgnore);
      importsByKey.set(key, imports);
      importsByConfig.set(config, imports);
    }
    if (imports.restrictions.length === 0 && imports.untranslated.length === 0) continue;
    const zone = addToZone(isScript ? zoneByImports : otherZoneByImports, imports, directoryOf(relPath));
    if (isScript) zoneOf.set(relPath, zone);
  }
  return { relPaths, zones: [...zoneByImports.values()], zoneOf, otherZones: [...otherZoneByImports.values()] };
}

function addToZone(
  zoneByImports: Map<RestrictedImports, RestrictedZone>,
  imports: RestrictedImports,
  directory: string,
): RestrictedZone {
  const zone = zoneByImports.get(imports) ?? {
    id: zoneByImports.size,
    home: directory,
    directories: new Set<string>(),
    imports,
  };
  zone.home = commonDirectory(zone.home, directory);
  zone.directories.add(directory);
  zoneByImports.set(imports, zone);
  return zone;
}

type PairJudge = (zone: RestrictedZone, specifiers: TargetSpecifiers) => ImportVerdict;

/** Where the spellings of an import disagree, the laxer verdict counts; `findDraftRoots` lists the rule. */
function createPairJudge(): PairJudge {
  const verdictsByZone = new Map<RestrictedZone, Map<string, ImportVerdict>>();
  return (zone, { written, extensionless }) => {
    const verdicts = verdictsByZone.get(zone) ?? new Map<string, ImportVerdict>();
    verdictsByZone.set(zone, verdicts);
    let verdict = verdicts.get(written);
    if (verdict === undefined) {
      verdict = Math.min(zone.imports.judge(written), zone.imports.judge(extensionless)) as ImportVerdict;
      verdicts.set(written, verdict);
    }
    return verdict;
  };
}

/**
 * The directories to draw layers in. A text pattern for `api` directories also
 * matches lookalikes far away (`tests/api`), so each restriction counts up to the
 * nearest directory that holds both the restricted files and a match that is
 * not among them. Lists, along the way, the rules that depend on how an import is spelled
 * and the patterns that no import between the project's files matches.
 */
function findDraftRoots(
  zones: readonly RestrictedZone[],
  relPaths: readonly string[],
  judge: PairJudge,
  untranslated: UntranslatedRestrictions,
): string[] {
  const roots = new Set<string>();
  for (const zone of zones) {
    const seen = new Set<string>();
    const reachByRestriction = new Map<ImportRestriction, string>();
    const matchedPatterns = new Set<object>();
    const scanned = zone.imports.restrictions.filter(({ canMatchRelative }) => canMatchRelative);
    // Scanning every pair of files is for nothing when no restriction can match one.
    const targets = (scanned.length === 0 ? [] : relPaths).map((relPath) => ({
      relPath,
      isAmongRestricted: isAmongRestricted(zone, relPath),
      reach: commonDirectory(zone.home, directoryOf(relPath)),
    }));
    // Nearest first, but matches among the restricted files only for want of others.
    targets.sort(
      (a, b) => Number(a.isAmongRestricted) - Number(b.isAmongRestricted) || b.reach.length - a.reach.length,
    );
    for (const { relPath, reach } of targets) {
      for (const directory of zone.directories) {
        const specifiers = specifiersBetween(directory, relPath);
        if (seen.has(specifiers.written)) continue;
        seen.add(specifiers.written);
        for (const restriction of scanned) {
          const { text, patterns } = restriction;
          const isSpellingBound =
            restriction.matches(specifiers.written) !== restriction.matches(specifiers.extensionless);
          if (isSpellingBound && differsBySpelling(zone.imports, specifiers)) {
            const reason =
              "judges the same import differently with and without an extension; the draft follows the laxer reading";
            untranslated.add(zone, text, reason);
          }
          reportDirectoryImport(zone, restriction, specifiers, judge, untranslated);
          if (!restriction.matches(specifiers.written) && !restriction.matches(specifiers.extensionless)) continue;
          if (!reachByRestriction.has(restriction)) reachByRestriction.set(restriction, reach);
          for (const pattern of patterns) {
            if (matchedPatterns.has(pattern)) continue;
            if (pattern.matches(specifiers.written) || pattern.matches(specifiers.extensionless)) {
              matchedPatterns.add(pattern);
            }
          }
        }
      }
    }
    for (const reach of reachByRestriction.values()) roots.add(reach);
    for (const { text, patterns } of zone.imports.restrictions) {
      const idle = patterns.filter((pattern) => !matchedPatterns.has(pattern));
      if (idle.length === 0) continue;
      const named = idle.length === patterns.length ? "it" : idle.map((pattern) => pattern.text).join(", ");
      untranslated.add(zone, text, `no import between the project's files matches ${named}`);
    }
  }
  return [...roots].filter((root) => ![...roots].some((other) => other !== root && isUnder(root, other))).sort();
}

/** Whether the file lies in the zone's home, in a part of it that the zone's restrictions cover. */
function isAmongRestricted({ home, directories }: RestrictedZone, relPath: string): boolean {
  if (!isUnder(relPath, home)) return false;
  const end = relPath.indexOf("/", home === "" ? 0 : home.length + 1);
  if (end === -1) return directories.has(home);
  const part = relPath.slice(0, end);
  return [...directories].some((directory) => directory === part || isUnder(directory, part));
}

function differsBySpelling(imports: RestrictedImports, { written, extensionless }: TargetSpecifiers): boolean {
  return imports.judge(written) !== imports.judge(extensionless);
}

/** `../b` loads `../b/index.js`, but a pattern such as `../b/**` matches only the second. */
function reportDirectoryImport(
  zone: RestrictedZone,
  { text, matches }: ImportRestriction,
  specifiers: TargetSpecifiers,
  judge: PairJudge,
  untranslated: UntranslatedRestrictions,
): void {
  const { written, directory } = specifiers;
  if (directory === undefined || !matches(written) || matches(directory)) return;
  if (zone.imports.judge(directory) >= judge(zone, specifiers)) return;
  untranslated.add(zone, text, DIRECTORY_IMPORT_REASON);
}

const DIRECTORY_IMPORT_REASON =
  'does not match an import of a directory ("../b" for "../b/index.js"); the draft forbids it like the index file';

function reportFarTargets(
  zones: readonly RestrictedZone[],
  farRelPaths: readonly string[],
  roots: readonly string[],
  judge: PairJudge,
  untranslated: UntranslatedRestrictions,
): void {
  for (const zone of zones) {
    if (!zone.imports.restrictions.some(({ canMatchRelative }) => canMatchRelative)) continue;
    const placesByText = new Map<string, Set<string>>();
    for (const directory of zone.directories) {
      for (const relPath of farRelPaths) {
        const specifiers = specifiersBetween(directory, relPath);
        if (judge(zone, specifiers) === IMPORT_VERDICT.allowed) continue;
        for (const { text, matches } of zone.imports.restrictions) {
          if (!matches(specifiers.written)) continue;
          const places = placesByText.get(text) ?? new Set<string>();
          places.add(divergence(relPath, roots));
          placesByText.set(text, places);
        }
      }
    }
    for (const [text, places] of placesByText) {
      const reason = `also matches files in ${[...places].sort().join(", ")}, far from the restricted ones; they get no layer`;
      untranslated.add(zone, text, reason);
    }
  }
}

/** The topmost directory that holds `relPath` and none of `roots`, or the file itself. */
function divergence(relPath: string, roots: readonly string[]): string {
  const shared = roots
    .map((root) => commonDirectory(root, directoryOf(relPath)))
    .reduce((longest, candidate) => (candidate.length > longest.length ? candidate : longest), "");
  const end = relPath.indexOf("/", shared === "" ? 0 : shared.length + 1);
  return end === -1 ? relPath : relPath.slice(0, end + 1);
}

const EXTENSION = /(?:\.d)?\.([cm]?)[jt]s(x?)$/;

function specifiersBetween(directory: string, target: string): TargetSpecifiers {
  const path = relativeSpecifier(directory, target);
  const extensionless = path.replace(EXTENSION, "");
  const written = path.endsWith(".jsx") ? path : path.replace(EXTENSION, ".$1js");
  if (!extensionless.endsWith("/index")) return { written, extensionless };
  const holder = extensionless.slice(0, -"/index".length);
  // From inside the directory it would be "." or "..", which no pattern is written for.
  return holder.endsWith(".") ? { written, extensionless } : { written, extensionless, directory: holder };
}

/** `posix.relative` for normalized paths, which is too slow for every pair of files. */
function relativeSpecifier(directory: string, target: string): string {
  if (isUnder(target, directory)) return `./${directory === "" ? target : target.slice(directory.length + 1)}`;
  let ancestor = directory;
  let climb = "";
  while (!isUnder(target, ancestor)) {
    ancestor = directoryOf(ancestor);
    climb += "../";
  }
  return climb + (ancestor === "" ? target : target.slice(ancestor.length + 1));
}

function commonDirectory(a: string, b: string): string {
  const others = b.split("/");
  const segments = a.split("/");
  const end = segments.findIndex((segment, index) => segment !== others[index]);
  return (end === -1 ? segments : segments.slice(0, end)).join("/");
}

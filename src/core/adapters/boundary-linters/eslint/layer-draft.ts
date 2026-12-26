/**
 * Turns verdicts on pairs of files into declared layers. Two files share a class
 * when every other file sees them, and is seen by them, alike; that is an
 * equivalence, and between two classes every pair has one verdict. Each layer
 * holds files of one class, so the layers reproduce the verdicts exactly.
 */

import type { BoundaryLayer, BoundaryPermission } from "../../../contracts/types/boundary-policy.js";
import { IMPORT_VERDICT, type ImportVerdict } from "./restricted-imports.js";

export interface DraftFile {
  relPath: string;
  /** Files with the same restrictions share it; `undefined` for a file without any. */
  restrictionsId: number | undefined;
}

/** `directory` with the files below it whose name ends in `suffix`, or exactly `relPaths`. */
interface DraftGlob {
  directory: string;
  suffix: string;
  relPaths?: readonly string[];
  classId: number;
}

interface DraftLayer {
  glob: DraftGlob;
  /** A file the layer owns; any other of its files gives the same verdicts. */
  representative: number;
}

/**
 * `roots` are disjoint directories that hold every file, "" being the
 * repository. `judge` takes indexes into `files`. Layers whose files are
 * neither restricted nor off limits to anyone are left out.
 */
export function draftLayers(
  files: readonly DraftFile[],
  roots: readonly string[],
  judge: (source: number, target: number) => ImportVerdict,
): BoundaryLayer[] {
  const { classIds, isNeutral } = classifyFiles(files, judge);
  const members = files.map(({ relPath, restrictionsId }, index) => ({
    relPath,
    restrictionsId,
    classId: classIds[index],
  }));
  const suffixes = findSeparateSuffixes(files);
  const globs = [...suffixes, ""].flatMap((suffix) => {
    const ofSuffix = members.filter(({ relPath }) => separateSuffixOf(relPath, suffixes) === suffix);
    return roots.flatMap((root) => {
      const under = ofSuffix.filter(({ relPath }) => isUnder(relPath, root));
      // Directories without such a file must not come under the suffix glob.
      const start = suffix === "" ? root : sharedDirectory(under.map(({ relPath }) => relPath));
      return coverDirectory(start, suffix, under, undefined);
    });
  });
  // The first matching layer owns a file, so the narrower glob comes first.
  globs.sort(
    (a, b) =>
      Number(b.suffix !== "") - Number(a.suffix !== "") ||
      globDepth(b) - globDepth(a) ||
      compareText(a.directory, b.directory) ||
      compareText(a.relPaths?.[0] ?? "", b.relPaths?.[0] ?? ""),
  );

  const ownerOf = (relPath: string, among: readonly DraftGlob[]): DraftGlob | undefined =>
    among.find((glob) => isInGlob(glob, relPath));
  const restricting = globs.filter(({ classId }) => !isNeutral(classId));
  // A neutral glob stays only where a restricting one would otherwise own its files.
  const needed = new Set(restricting);
  for (const { relPath, classId } of members) {
    const owner = ownerOf(relPath, globs);
    if (owner !== undefined && isNeutral(classId) && ownerOf(relPath, restricting) !== undefined) needed.add(owner);
  }
  const layers = globs
    .filter((glob) => needed.has(glob))
    .map(
      (glob): DraftLayer => ({
        glob,
        representative: members.findIndex(({ relPath }) => ownerOf(relPath, globs) === glob),
      }),
    );

  const names = nameLayers(layers.map(({ glob }) => glob));
  return layers.map(({ glob, representative }, index) => ({
    name: names[index],
    paths: globPaths(glob),
    mayDependOn: layers.flatMap((target, targetIndex): BoundaryPermission[] => {
      if (targetIndex === index) return [];
      const verdict = judge(representative, target.representative);
      if (verdict === IMPORT_VERDICT.forbidden) return [];
      const layer = names[targetIndex];
      return [verdict === IMPORT_VERDICT.typeOnly ? { layer, typeOnly: true } : { layer }];
    }),
  }));
}

function classifyFiles(
  files: readonly DraftFile[],
  judge: (source: number, target: number) => ImportVerdict,
): { classIds: number[]; isNeutral: (classId: number) => boolean } {
  // Files of one directory with the same restrictions write the same specifiers, so one of them speaks for all.
  const sourceGroups = groupBy(
    files.map((_file, index) => index),
    (index) => `${String(files[index].restrictionsId)}:${directoryOf(files[index].relPath)}`,
  );
  const rows = [...sourceGroups.values()]
    .filter(([first]) => files[first].restrictionsId !== undefined)
    .map((sources) => ({ sources, verdicts: files.map((_file, target) => judge(sources[0], target)) }));
  const rowOf = new Map(rows.flatMap(({ sources, verdicts }) => sources.map((source) => [source, verdicts])));

  const ids = new Map<string, number>();
  const neutralIds = new Set<number>();
  // A file has no verdict on itself, so its own place in either list always reads "allowed".
  const classIds = files.map((_file, index) => {
    const seen = rowOf.get(index)?.map((verdict, target) => (target === index ? IMPORT_VERDICT.allowed : verdict));
    const outgoing = seen?.some((verdict) => verdict !== IMPORT_VERDICT.allowed) ? seen.join("") : "";
    const incoming = rows
      .map(({ sources, verdicts }) =>
        sources.length === 1 && sources[0] === index ? IMPORT_VERDICT.allowed : verdicts[index],
      )
      .join("");
    const key = `${outgoing}:${incoming}`;
    const id = ids.get(key) ?? ids.size;
    ids.set(key, id);
    if (outgoing === "" && !/[12]/.test(incoming)) neutralIds.add(id);
    return id;
  });
  return { classIds, isNeutral: (classId) => neutralIds.has(classId) };
}

type DraftMember = DraftFile & { classId: number };

/** Globs that give every file its class, provided the narrower one wins. `inherited` is the enclosing glob's class. */
function coverDirectory(
  directory: string,
  suffix: string,
  members: readonly DraftMember[],
  inherited: number | undefined,
): DraftGlob[] {
  if (members.length === 0) return [];
  const direct = members.filter(({ relPath }) => directoryOf(relPath) === directory);
  const isUniform = members.every(({ classId }) => classId === members[0].classId);
  const covering = isUniform ? members[0].classId : findDirectoryClass(members, direct);
  const current = covering ?? inherited;
  const globs: DraftGlob[] =
    current !== undefined && current !== inherited ? [{ directory, suffix, classId: current }] : [];
  if (isUniform) return globs;

  const exceptional = groupBy(
    direct.filter(({ classId }) => classId !== current),
    ({ classId }) => classId,
  );
  for (const [classId, listed] of exceptional) {
    globs.push({ directory, suffix, classId, relPaths: listed.map(({ relPath }) => relPath) });
  }
  const byChild = groupBy(
    members.filter((member) => !direct.includes(member)),
    ({ relPath }) => relPath.slice(0, relPath.indexOf("/", directory === "" ? 0 : directory.length + 1)),
  );
  for (const [child, below] of byChild) globs.push(...coverDirectory(child, suffix, below, current));
  return globs;
}

/**
 * The class of a directory of mixed files, when one set of restrictions is
 * evidently declared on the directory: on everything in it, or on most of the
 * files directly in it. Anything less would claim unrelated subdirectories.
 */
function findDirectoryClass(members: readonly DraftMember[], direct: readonly DraftMember[]): number | undefined {
  const [{ restrictionsId: sharedId }] = members;
  const isShared = members.every(({ restrictionsId }) => restrictionsId === sharedId);
  const [prevailingId, holders] = mostCommon(direct.map(({ restrictionsId }) => restrictionsId));
  const prevails = holders > 1 && holders * 2 > direct.length;
  const declaredId = isShared ? sharedId : prevails ? prevailingId : undefined;
  if (declaredId === undefined) return undefined;
  const declared = members.filter(({ restrictionsId }) => restrictionsId === declaredId);
  return mostCommon(declared.map(({ classId }) => classId))[0];
}

/** Of equally common values, the first. */
function mostCommon<T>(values: readonly T[]): [T | undefined, number] {
  let best: [T | undefined, number] = [undefined, 0];
  for (const [value, equal] of groupBy(values, (item) => item)) {
    if (equal.length > best[1]) best = [value, equal.length];
  }
  return best;
}

/**
 * Name endings such as `.test.ts` whose files are restricted differently from
 * their neighbours. They get globs of their own; else each such file would
 * have to be listed.
 */
function findSeparateSuffixes(files: readonly DraftFile[]): string[] {
  const separate = new Set<string>();
  for (const neighbours of groupBy(files, ({ relPath }) => directoryOf(relPath)).values()) {
    for (const { relPath, restrictionsId } of neighbours) {
      const suffix = dottedSuffixOf(relPath);
      const differs = neighbours.some(
        (other) => other.restrictionsId !== restrictionsId && dottedSuffixOf(other.relPath) !== suffix,
      );
      if (suffix !== "" && differs) separate.add(suffix);
    }
  }
  return [...separate].sort();
}

function dottedSuffixOf(relPath: string): string {
  return /[^/](\.[^./]+\.[^./]+)$/.exec(relPath)?.[1] ?? "";
}

function separateSuffixOf(relPath: string, suffixes: readonly string[]): string {
  const suffix = dottedSuffixOf(relPath);
  return suffixes.includes(suffix) ? suffix : "";
}

export function directoryOf(relPath: string): string {
  return relPath.slice(0, Math.max(0, relPath.lastIndexOf("/")));
}

export function isUnder(relPath: string, directory: string): boolean {
  return directory === "" || relPath.startsWith(`${directory}/`);
}

/** The deepest directory that holds all the files. */
export function sharedDirectory(relPaths: readonly string[]): string {
  const [first = "", ...others] = relPaths;
  let directory = directoryOf(first);
  while (!others.every((relPath) => isUnder(relPath, directory))) directory = directoryOf(directory);
  return directory;
}

function groupBy<K, V>(values: readonly V[], keyOf: (value: V) => K): Map<K, V[]> {
  const groups = new Map<K, V[]>();
  for (const value of values) {
    const key = keyOf(value);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [value]);
    else group.push(value);
  }
  return groups;
}

function isInGlob({ directory, suffix, relPaths }: DraftGlob, relPath: string): boolean {
  return relPaths?.includes(relPath) ?? (isUnder(relPath, directory) && relPath.endsWith(suffix));
}

function globDepth({ directory, relPaths }: DraftGlob): number {
  return (directory === "" ? 0 : directory.split("/").length) + (relPaths === undefined ? 0 : 1);
}

function globPaths({ directory, suffix, relPaths }: DraftGlob): string[] {
  if (relPaths !== undefined) return relPaths.map(quoteGlobCharacters);
  const prefix = directory === "" ? "" : `${quoteGlobCharacters(directory)}/`;
  return [suffix === "" ? `${prefix}**` : `${prefix}**/*${quoteGlobCharacters(suffix)}`];
}

function quoteGlobCharacters(path: string): string {
  return path.replace(/[\\*?{}()[\]!+@|^$]/g, "\\$&");
}

/** Each name is the shortest tail of the layer's path that no other layer has; digits alone are no valid name. */
function nameLayers(globs: readonly DraftGlob[]): string[] {
  const tails = globs.map(({ directory, suffix, relPaths }) => {
    const segments = directory === "" ? [] : directory.split("/");
    if (relPaths !== undefined) {
      const fileName = relPaths[0].slice(relPaths[0].lastIndexOf("/") + 1);
      segments.push(relPaths.length === 1 ? fileName : `${fileName} +${relPaths.length - 1}`);
    }
    if (suffix !== "" && relPaths === undefined) segments.push(`*${suffix}`);
    return { segments, length: Math.min(suffix === "" ? 1 : 2, segments.length) };
  });
  const nameOf = ({ segments, length }: (typeof tails)[number]): string =>
    segments.slice(segments.length - length).join("/") || "(root)";
  for (;;) {
    const sharing = groupBy(tails, nameOf);
    const ambiguous = tails.filter(
      (tail) =>
        tail.length < tail.segments.length &&
        ((sharing.get(nameOf(tail))?.length ?? 0) > 1 || /^\d+$/.test(nameOf(tail))),
    );
    if (ambiguous.length === 0) break;
    for (const tail of ambiguous) tail.length += 1;
  }
  return tails.map((tail) => nameOf(tail).replace(/^\d+$/, "$&/"));
}

function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

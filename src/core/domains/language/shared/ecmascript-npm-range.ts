/**
 * Whether a package.json dependency range admits a version (bd
 * tea-rags-mcp-js2s9). It reads what a workspace manifest usually writes: exact
 * versions, `^`, `~`, `x` / `*`, comparators, and `||`. Everything else (a tag,
 * a url, `link:`, `catalog:`, a hyphen range) admits nothing, because a miss is
 * better than an edge into a package the importer does not load.
 */

type VersionTriple = readonly [number, number, number];

interface NpmVersion {
  triple: VersionTriple;
  /** Dot-separated prerelease identifiers; empty for a release. */
  prerelease: readonly string[];
}

interface NpmVersionBound {
  operator: ">" | ">=" | "<" | "<=";
  version: NpmVersion;
}

const PRERELEASE_AND_BUILD = String.raw`(?:-([\w.-]+))?(?:\+[\w.-]+)?`;
const VERSION = new RegExp(String.raw`^v?(\d+)\.(\d+)\.(\d+)${PRERELEASE_AND_BUILD}$`);
const COMPARATOR = new RegExp(
  String.raw`^(\^|~|>=|<=|>|<|=)?v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?${PRERELEASE_AND_BUILD}$`,
);
const SPACE_AFTER_OPERATOR = /([\^~<>=])\s+/g;

function identifiersOf(prerelease: string | undefined): string[] {
  return prerelease === undefined ? [] : prerelease.split(".");
}

function parseVersion(text: string | undefined): NpmVersion | null {
  const match = text === undefined ? null : VERSION.exec(text);
  if (match === null) return null;
  return { triple: [Number(match[1]), Number(match[2]), Number(match[3])], prerelease: identifiersOf(match[4]) };
}

function compareTriples(a: VersionTriple, b: VersionTriple): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** Numeric identifiers sort as numbers and below words. */
function compareIdentifiers(a: string, b: string): number {
  if (a === b) return 0;
  const [aIsNumber, bIsNumber] = [/^\d+$/.test(a), /^\d+$/.test(b)];
  if (aIsNumber && bIsNumber) return Number(a) - Number(b);
  if (aIsNumber !== bIsNumber) return aIsNumber ? -1 : 1;
  return a < b ? -1 : 1;
}

function compareVersions(a: NpmVersion, b: NpmVersion): number {
  const byTriple = compareTriples(a.triple, b.triple);
  if (byTriple !== 0) return byTriple;
  // A prerelease comes before its release.
  if (a.prerelease.length === 0 || b.prerelease.length === 0) return b.prerelease.length - a.prerelease.length;
  for (const [index, identifier] of a.prerelease.entries()) {
    const other = b.prerelease[index];
    if (other === undefined) return 1;
    const order = compareIdentifiers(identifier, other);
    if (order !== 0) return order;
  }
  return a.prerelease.length - b.prerelease.length;
}

/** The first version after every one that shares `triple` up to and including `position`. */
function releaseAfter([major, minor, patch]: VersionTriple, position: number): NpmVersion {
  const triple: VersionTriple =
    position === 0 ? [major + 1, 0, 0] : position === 1 ? [major, minor + 1, 0] : [major, minor, patch + 1];
  return { triple, prerelease: [] };
}

/** The bounds one comparator stands for, all of which must hold; `null` when it cannot be read. */
function boundsOf(comparator: string): NpmVersionBound[] | null {
  const match = COMPARATOR.exec(comparator);
  if (match === null) return null;
  const [, operator = "", ...rest] = match;
  const parts = rest.slice(0, 3);
  const wildcardAt = parts.findIndex((part) => part === undefined || !/^\d+$/.test(part));
  const writtenParts = wildcardAt < 0 ? 3 : wildcardAt;
  const numberAt = (position: number) => (position < writtenParts ? Number(parts[position]) : 0);
  const triple: VersionTriple = [numberAt(0), numberAt(1), numberAt(2)];
  const version: NpmVersion = { triple, prerelease: identifiersOf(rest[3]) };
  if (version.prerelease.length > 0 && writtenParts < 3) return null;
  // `>*` and `<*` hold for no version; every other operator on `*` for any.
  if (writtenParts === 0) return operator === ">" || operator === "<" ? null : [];

  const from: NpmVersionBound = { operator: ">=", version };
  const upTo = (position: number): NpmVersionBound => ({ operator: "<", version: releaseAfter(triple, position) });
  const lastWritten = writtenParts - 1;
  switch (operator) {
    case "^": {
      const firstNonZero = triple.findIndex((part) => part !== 0);
      return [from, upTo(firstNonZero < 0 ? lastWritten : firstNonZero)];
    }
    case "~":
      return [from, upTo(Math.min(lastWritten, 1))];
    case ">=":
    case "<":
      return [{ operator, version }];
    case ">":
      return [writtenParts === 3 ? { operator, version } : { ...upTo(lastWritten), operator: ">=" }];
    case "<=":
      return [writtenParts === 3 ? { operator, version } : upTo(lastWritten)];
    default:
      return writtenParts === 3 ? [from, { operator: "<=", version }] : [from, upTo(lastWritten)];
  }
}

function boundHolds({ operator, version: bound }: NpmVersionBound, version: NpmVersion): boolean {
  const order = compareVersions(version, bound);
  if (order === 0) return operator === ">=" || operator === "<=";
  return order > 0 === operator.startsWith(">");
}

/** npm admits a prerelease only where the range names a prerelease of the same release. */
function namesPrereleaseOf(bounds: readonly NpmVersionBound[], version: NpmVersion): boolean {
  return bounds.some(
    ({ version: bound }) => bound.prerelease.length > 0 && compareTriples(bound.triple, version.triple) === 0,
  );
}

/** A package without a readable `version` is admitted by `*` alone. One unreadable part spoils the whole range. */
export function npmRangeAdmitsVersion(range: string, versionText: string | undefined): boolean {
  const alternatives: NpmVersionBound[][] = [];
  for (const alternative of range.split("||")) {
    const comparators = alternative.trim().replace(SPACE_AFTER_OPERATOR, "$1").split(/\s+/).filter(Boolean);
    const bounds: NpmVersionBound[] = [];
    for (const comparator of comparators) {
      const comparatorBounds = boundsOf(comparator);
      if (comparatorBounds === null) return false;
      bounds.push(...comparatorBounds);
    }
    alternatives.push(bounds);
  }
  if (alternatives.some((bounds) => bounds.length === 0)) return true;
  const version = parseVersion(versionText);
  if (version === null) return false;
  return alternatives.some(
    (bounds) =>
      bounds.every((bound) => boundHolds(bound, version)) &&
      (version.prerelease.length === 0 || namesPrereleaseOf(bounds, version)),
  );
}

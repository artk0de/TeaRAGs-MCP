/**
 * Line anchors (bd tea-rags-mcp-bwilt.2): a link `file.ts#L40-58` cites a line
 * range of the file, not the whole file. Its lines target is stamped against
 * the bodies of the innermost definitions the range intersects, and against the
 * file's content hash when nothing covers it (spec §5).
 *
 * Pure: the caller hands in the link's anchor and the definitions of the ONE
 * file the link resolved to. The covering set is computed at hash time from the
 * current ranges, never frozen at extraction.
 */
import type { SymbolDefinition } from "../../../../contracts/types/codegraph.js";

/** A 1-based, inclusive line range a doc link cites. */
export interface DocLineRange {
  startLine: number;
  endLine: number;
}

/**
 * GitHub's line-anchor forms: `L40`, `L40-58`, `L40-L58`. Case-sensitive, no
 * leading zero, no column suffix; a leading `#` is tolerated.
 */
const LINE_ANCHOR = /^#?L([1-9]\d*)(?:-L?([1-9]\d*))?$/u;

/** The line range a link anchor names; `undefined` for any other anchor, or none. */
export function parseLineAnchor(anchor: string | null | undefined): DocLineRange | undefined {
  if (anchor === null || anchor === undefined) return undefined;
  const match = LINE_ANCHOR.exec(anchor);
  if (match === null) return undefined;
  const startLine = Number(match[1]);
  const endLine = match[2] === undefined ? startLine : Number(match[2]);
  return endLine < startLine ? undefined : { startLine, endLine };
}

type LinedDefinition = SymbolDefinition & DocLineRange;

function hasLines(def: SymbolDefinition): def is LinedDefinition {
  return def.startLine !== undefined && def.endLine !== undefined;
}

/** `inner` lies within `outer` and is not the same span. */
function strictlyWithin(inner: DocLineRange, outer: DocLineRange): boolean {
  return (
    inner.startLine >= outer.startLine &&
    inner.endLine <= outer.endLine &&
    (inner.startLine !== outer.startLine || inner.endLine !== outer.endLine)
  );
}

function compareDefinitions(a: LinedDefinition, b: LinedDefinition): number {
  if (a.startLine !== b.startLine) return a.startLine - b.startLine;
  if (a.endLine !== b.endLine) return a.endLine - b.endLine;
  if (a.symbolId < b.symbolId) return -1;
  return a.symbolId > b.symbolId ? 1 : 0;
}

/**
 * The innermost definitions whose range intersects `range`: an intersecting
 * definition is dropped when another intersecting one lies strictly within it,
 * so a method wins over its class and a class gap falls to the class. Sorted by
 * start line. `[]` — the file-hash fallback — when nothing intersects, which
 * includes a range past every definition. Definitions without a line range
 * cannot cover anything and are skipped.
 */
export function coveringSymbolsOf(definitions: readonly SymbolDefinition[], range: DocLineRange): SymbolDefinition[] {
  const intersecting = definitions
    .filter(hasLines)
    .filter((def) => def.startLine <= range.endLine && def.endLine >= range.startLine);
  return intersecting
    .filter((outer) => !intersecting.some((inner) => strictlyWithin(inner, outer)))
    .sort(compareDefinitions);
}

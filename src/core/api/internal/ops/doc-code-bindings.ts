/**
 * The code a markdown page declares it describes (bd tea-rags-mcp-ltqx3.7):
 *
 *   covers:                     # the whole page; `[]` = describes no code
 *     - src/core/presets/**
 *   sections:                   # one heading's text, subsections included
 *     "Hotspots": HotspotsPreset
 *
 * A section key is a heading's text or its explicit `{#id}`. What the entries
 * name is resolved by the doc-reference extraction, not here. Another tool may
 * own a `sections` key, so a value that is not a mapping of entries is not
 * ours; a `covers` value we cannot read is reported. Unparsable frontmatter
 * declares nothing.
 */
import { parse } from "yaml";

import type { DocCodeBinding } from "../../../contracts/types/doc-section-splitter.js";

/** A binding and the 1-based inclusive body lines it is about. */
export interface PlacedDocCodeBinding {
  headingPath: string[];
  startLine: number;
  endLine: number;
  binding: DocCodeBinding;
  /** The declaration binds these lines: their own mentions are no longer drift targets. */
  replacesMentions: boolean;
}

/** Heads every binding's heading path, so it never equals a heading's own. */
const BINDING_HEADING = "@covers";
const HEADING_LINE = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/u;
const EXPLICIT_ID = /\s*\{#([^}\s]+)\}$/u;

/**
 * The bindings `lines` declares, the page's first. `fencedLines` are the
 * 1-based lines inside code fences, where `#` opens no heading.
 */
export function readDocCodeBindings(
  lines: readonly string[],
  fencedLines: ReadonlySet<number>,
): PlacedDocCodeBinding[] {
  const frontmatterEnd =
    lines[0]?.trimEnd() === "---" ? lines.findIndex((l, at) => at > 0 && l.trimEnd() === "---") : -1;
  if (frontmatterEnd === -1) return [];
  const declared = parseFrontmatter(lines.slice(1, frontmatterEnd).join("\n"));
  const body = trimBlankLines(lines, frontmatterEnd + 2, lines.length);
  if (declared === undefined || body === undefined) return [];

  const placed: PlacedDocCodeBinding[] = [];
  if (declared.covers !== undefined && declared.covers !== null) {
    const binding = entriesOf(declared.covers);
    placed.push({
      headingPath: [BINDING_HEADING],
      ...body,
      binding: binding ?? { targets: [], invalid: ["covers"] },
      replacesMentions: binding !== undefined,
    });
  }
  if (!isMapping(declared.sections)) return placed;
  const headings = headingRanges(lines, body, fencedLines);
  for (const [key, value] of Object.entries(declared.sections)) {
    const binding = entriesOf(value);
    if (binding === undefined) continue;
    const named = headings.filter((heading) => heading.id === key || heading.text === key);
    const [only] = named;
    const found = named.length === 1 && only !== undefined;
    placed.push({
      headingPath: [BINDING_HEADING, key],
      startLine: found ? only.startLine : body.startLine,
      endLine: found ? only.endLine : body.endLine,
      binding: found ? binding : { targets: [], invalid: [key] },
      replacesMentions: found,
    });
  }
  return placed;
}

const isMapping = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parseFrontmatter(yaml: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = parse(yaml);
    return isMapping(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** A string or a list of entries; `undefined` for any other shape. An entry that is no string is invalid. */
function entriesOf(value: unknown): DocCodeBinding | undefined {
  if (typeof value === "string") return { targets: [value.trim()], invalid: [] };
  if (!Array.isArray(value)) return undefined;
  const binding: DocCodeBinding = { targets: [], invalid: [] };
  for (const entry of value as unknown[]) {
    if (typeof entry === "string" && entry.trim() !== "") binding.targets.push(entry.trim());
    else binding.invalid.push(JSON.stringify(entry));
  }
  return binding;
}

interface LineSpan {
  startLine: number;
  endLine: number;
}

/** The span without its leading and trailing blank lines; `undefined` when nothing else is left. */
function trimBlankLines(lines: readonly string[], startLine: number, endLine: number): LineSpan | undefined {
  const blank = (line: number): boolean => (lines[line - 1] ?? "").trim() === "";
  let [start, end] = [startLine, endLine];
  while (start <= end && blank(start)) start++;
  while (end >= start && blank(end)) end--;
  return start > end ? undefined : { startLine: start, endLine: end };
}

/** Every heading with the span up to the next one of its level or higher. */
function headingRanges(
  lines: readonly string[],
  body: LineSpan,
  fencedLines: ReadonlySet<number>,
): (LineSpan & { text: string; id: string | undefined })[] {
  const headings: { line: number; depth: number; text: string; id: string | undefined }[] = [];
  for (let line = body.startLine; line <= body.endLine; line++) {
    const match = fencedLines.has(line) ? null : HEADING_LINE.exec(lines[line - 1] ?? "");
    if (match === null) continue;
    const [, marks = "", title = ""] = match;
    headings.push({
      line,
      depth: marks.length,
      text: title.replace(EXPLICIT_ID, ""),
      id: EXPLICIT_ID.exec(title)?.[1],
    });
  }
  return headings.map(({ line, depth, text, id }, at) => {
    const next = headings.slice(at + 1).find((heading) => heading.depth <= depth);
    const span = trimBlankLines(lines, line, next === undefined ? body.endLine : next.line - 1);
    return { startLine: line, endLine: span?.endLine ?? line, text, id };
  });
}

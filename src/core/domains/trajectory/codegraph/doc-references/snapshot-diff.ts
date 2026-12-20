/**
 * The `review_docs` diff of a directory or surface target (bd
 * tea-rags-mcp-bwilt.2, spec §3): what moved between the snapshot of the hash
 * a section was stamped against and the snapshot of the current hash.
 *
 * - Directory (`DirectoryMembershipIndex#linesOf`): a membership line on one
 *   side only is an added or removed name — `a.ts`, `sub/`, or a declaration
 *   as `Foo (a.ts)`. Nothing is `changed`.
 * - Surface (`MemberSurfaceIndex`): `m` lines are matched by `memberKey`; a key
 *   on one side only is added or removed, a key on both with another header is
 *   changed. `r` lines are diffed as a sequence in their recorded order (LCS):
 *   an insert is added, a delete removed, and inserts and deletes between the
 *   same two kept lines pair up as changed.
 *
 * Each list is capped at {@link DOC_TARGET_DIFF_CAP}; `truncated` says one was
 * cut. Pure.
 */
import type { DocTargetSnapshotDiff } from "../../../../contracts/types/codegraph-storage.js";

const SEPARATOR = "\u0000";

/** Entries per diff list. */
export const DOC_TARGET_DIFF_CAP = 20;

/** The diff of `stamped` → `current`, both a snapshot's stored lines. */
export function diffDocTargetSnapshots(
  stamped: readonly string[],
  current: readonly string[],
  kind: "directory" | "surface",
): DocTargetSnapshotDiff {
  const edits = kind === "directory" ? membershipEdits(stamped, current) : surfaceEdits(stamped, current);
  const lists = [edits.added, edits.removed, edits.changed];
  const truncated = lists.some((list) => list.length > DOC_TARGET_DIFF_CAP);
  return {
    added: edits.added.slice(0, DOC_TARGET_DIFF_CAP),
    removed: edits.removed.slice(0, DOC_TARGET_DIFF_CAP),
    changed: edits.changed.slice(0, DOC_TARGET_DIFF_CAP),
    ...(truncated ? { truncated: true as const } : {}),
  };
}

interface SnapshotEdits {
  added: string[];
  removed: string[];
  changed: string[];
}

function membershipEdits(stamped: readonly string[], current: readonly string[]): SnapshotEdits {
  const before = new Set(stamped);
  const after = new Set(current);
  return {
    added: current.filter((line) => !before.has(line)).map(membershipName),
    removed: stamped.filter((line) => !after.has(line)).map(membershipName),
    changed: [],
  };
}

/** `f\0a.ts` → `a.ts`, `d\0sub` → `sub/`, `e\0a.ts\0Foo` → `Foo (a.ts)`. */
function membershipName(line: string): string {
  const [tag, name = "", fqName = ""] = line.split(SEPARATOR);
  if (tag === "d") return `${name}/`;
  if (tag === "e") return `${fqName} (${name})`;
  return name;
}

function surfaceEdits(stamped: readonly string[], current: readonly string[]): SnapshotEdits {
  const before = parseSurface(stamped);
  const after = parseSurface(current);
  const edits: SnapshotEdits = { added: [], removed: [], changed: [] };
  for (const [memberKey, header] of before.members) {
    const next = after.members.get(memberKey);
    if (next === undefined) edits.removed.push(header || memberKey);
    else if (next !== header) edits.changed.push(`${header || memberKey} → ${next || memberKey}`);
  }
  for (const [memberKey, header] of after.members) {
    if (!before.members.has(memberKey)) edits.added.push(header || memberKey);
  }
  const residual = sequenceEdits(before.residual, after.residual);
  edits.added.push(...residual.added);
  edits.removed.push(...residual.removed);
  edits.changed.push(...residual.changed);
  return edits;
}

/** A surface snapshot's members by key and its residual lines in recorded order. */
function parseSurface(lines: readonly string[]): { members: Map<string, string>; residual: string[] } {
  const members = new Map<string, string>();
  const ordered: { order: number; text: string }[] = [];
  for (const line of lines) {
    const [tag, key = "", ...rest] = line.split(SEPARATOR);
    const text = rest.join(SEPARATOR);
    if (tag === "m") members.set(key, text);
    else if (tag === "r") ordered.push({ order: Number(key), text });
  }
  ordered.sort((a, b) => a.order - b.order);
  return { members, residual: ordered.map((line) => line.text) };
}

/** LCS edit script of `a` → `b`; each run of deletes and inserts between kept lines pairs up as changed. */
function sequenceEdits(a: readonly string[], b: readonly string[]): SnapshotEdits {
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }
  const left = a.slice(prefix, a.length - suffix);
  const right = b.slice(prefix, b.length - suffix);

  // lcs[i][j] = LCS length of left[i..] and right[j..].
  const lcs = Array.from({ length: left.length + 1 }, () => new Array<number>(right.length + 1).fill(0));
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      lcs[i][j] = left[i] === right[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }

  const edits: SnapshotEdits = { added: [], removed: [], changed: [] };
  let deleted: string[] = [];
  let inserted: string[] = [];
  const flush = (): void => {
    const paired = Math.min(deleted.length, inserted.length);
    for (let k = 0; k < paired; k++) edits.changed.push(`${deleted[k]} → ${inserted[k]}`);
    edits.removed.push(...deleted.slice(paired));
    edits.added.push(...inserted.slice(paired));
    deleted = [];
    inserted = [];
  };
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    if (i < left.length && j < right.length && left[i] === right[j]) {
      flush();
      i++;
      j++;
    } else if (j >= right.length || (i < left.length && lcs[i + 1][j] >= lcs[i][j + 1])) {
      deleted.push(left[i++]);
    } else {
      inserted.push(right[j++]);
    }
  }
  flush();
  return edits;
}

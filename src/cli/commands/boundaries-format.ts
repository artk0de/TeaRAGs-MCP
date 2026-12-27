/** Human output of `tea-rags boundaries`. */

import {
  BOUNDARY_DRAFT_FILE,
  type BoundaryDraft,
  type BoundaryLinterCheck,
  type BoundaryLinterSync,
} from "../../core/api/index.js";
import type { BoundaryCheck, BoundaryCodeCheck } from "./boundaries-check.js";

/** How many directories without a layer the text names; `--json` has them all. */
const UNASSIGNED_DIRECTORIES_SHOWN = 5;

export function formatNothingDeclared(root: string): string {
  return `No ${root}/.tea-rags/boundaries.yml: nothing is declared, so there was nothing to do\n`;
}

export function formatBoundaryCheck({ root, draft, linters, code }: BoundaryCheck): string {
  if (draft) {
    const lines = [
      `Draft boundaries of ${root}, from ${BOUNDARY_DRAFT_FILE}`,
      ...formatCodeCheck(code),
      "Linters: not checked, --draft judges only the code",
    ];
    return `${lines.join("\n")}\n`;
  }
  const linterLines =
    linters.length === 0
      ? ["No supported linter is configured, so no linter was checked"]
      : linters.flatMap(formatLinterCheck);
  return `${[`Declared boundaries of ${root}`, ...formatCodeCheck(code), ...linterLines].join("\n")}\n`;
}

function formatCodeCheck(code: BoundaryCodeCheck): string[] {
  if (code.state === "skipped") return ["Code: not checked (--linters-only)"];
  if (code.state === "failed") {
    return [`Code: NOT checked. ${code.reason}`, ...(code.remedy === undefined ? [] : [`  ${code.remedy}`])];
  }
  const { violations, languages, unassigned, staleExceptions } = code;
  const directories = unassigned.topDirectories
    .slice(0, UNASSIGNED_DIRECTORIES_SHOWN)
    .map(({ directory, fileCount }) => `${directory || "."} (${fileCount})`);
  return [
    ...(code.incomplete.length > 0 ? ["Code: NOT fully checked"] : []),
    ...code.incomplete.flatMap(({ reason, remedy }) => [
      `  ${reason}`,
      ...(remedy === undefined ? [] : indented(remedy)),
    ]),
    `Code: ${plural(violations.length, "violation")} in ${plural(code.judgedEdgeCount, "judged import")}`,
    ...violations.flatMap(({ kind, sourceLayer, targetLayer, ruleSource, evidence }) => [
      `  ${sourceLayer} -> ${targetLayer} ${kind}, ${plural(evidence.fileEdgeCount, "import")} (${ruleSource})`,
      ...evidence.fileEdges.map(
        ({ sourceRelPath, targetRelPath, importText }) => `    ${sourceRelPath} -> ${targetRelPath} "${importText}"`,
      ),
    ]),
    `  Judged: ${languages.judged.join(", ") || "no language"}`,
    ...(languages.notJudged.length > 0 ? [`  NOT judged: ${languages.notJudged.join(", ")}`] : []),
    ...(unassigned.fileCount > 0
      ? [`  Not judged, in no layer: ${plural(unassigned.fileCount, "file")}, most in ${directories.join(", ")}`]
      : []),
    ...(code.exceptedEdgeCount > 0 ? [`  Accepted by an exception: ${plural(code.exceptedEdgeCount, "import")}`] : []),
    ...staleExceptions.map(({ from, to }) => `  Exception no import needs: ${from} -> ${to}`),
    ...(code.unparsed.length > 0 ? [`  Changed files that could not be parsed: ${code.unparsed.join(", ")}`] : []),
    ...(code.treeNotice === undefined ? [] : [`  ${code.treeNotice}`]),
  ];
}

function formatLinterCheck(check: BoundaryLinterCheck): string[] {
  switch (check.state) {
    case "inSync": {
      const count = check.inexpressibleCount;
      return [
        count === undefined
          ? `${check.linterId}: in sync`
          : `${check.linterId}: in sync; ${plural(count, "rule")} it cannot enforce, listed by \`tea-rags boundaries sync\``,
      ];
    }
    case "unsupported":
      return [formatUnsupported(check)];
    case "failed":
      return [`${check.linterId}: NOT checked. ${check.reason}`, ...indented(check.remedy)];
    case "stale":
    case "notWired":
    case "overridden": {
      const state = { stale: "stale", notWired: "does not load the generated rules", overridden: "overridden" };
      return [
        `${check.linterId}: ${state[check.state]}`,
        ...check.relPaths.map((relPath) => `  ${relPath}`),
        ...indented(check.remedy),
      ];
    }
  }
}

export function formatBoundarySync(synced: readonly BoundaryLinterSync[]): string {
  if (synced.length === 0) return "No supported linter is configured, so nothing was written\n";
  return `${synced.flatMap(formatLinterSync).join("\n")}\n`;
}

function formatLinterSync(sync: BoundaryLinterSync): string[] {
  if (sync.state === "unsupported") return [formatUnsupported(sync)];
  const { linterId, writtenRelPaths, inexpressible, verification, wiringHint } = sync;
  const lines =
    writtenRelPaths.length === 0
      ? [`${linterId}: up to date`]
      : [`${linterId}:`, ...writtenRelPaths.map((relPath) => `  written ${relPath}`)];
  if (inexpressible.length > 0) {
    lines.push(`  ${linterId} cannot enforce:`, ...inexpressible.map((rule) => `    ${rule}`));
  }
  if (verification.state === "notWired") {
    lines.push(`  ${linterId} does not load the generated rules yet:`, ...indented(wiringHint));
  } else if (verification.state === "failed") {
    lines.push(`  Could not tell whether ${linterId} loads the rules. ${verification.reason}`);
    lines.push(...indented(verification.remedy), "  If it does not load them yet:", ...indented(wiringHint));
  } else if (verification.state === "overridden") {
    lines.push(`  The project's config turns the rules off for: ${verification.relPaths.join(", ")}`);
  }
  return lines;
}

export function formatBoundaryDraft({
  linterId,
  draftRelPath,
  layerCount,
  untranslated,
  usageKnown,
}: BoundaryDraft): string {
  // One layer has nothing to be forbidden from.
  const isNearlyEmpty = layerCount < 2;
  const lines = [
    `written ${draftRelPath}: ${plural(layerCount, "layer")} from ${linterId}`,
    `  ${plural(untranslated.length, "rule")} without a counterpart, listed in the draft as comments`,
    ...(usageKnown ? [] : ["  The usage of each permission is unknown: there is no index with a codegraph"]),
    "Not imported:",
    "  - config entries whose file patterns match no existing file",
    "  - restrictions written for path aliases such as @/billing/**; they are only listed",
  ];
  if (isNearlyEmpty) {
    lines.push(
      untranslated.length === 0
        ? "The draft is nearly empty: no restriction between the project's own files was found."
        : "The draft is nearly empty: the restrictions that were found could only be listed. " +
            "That is what happens in a project that writes them for path aliases.",
    );
  }
  lines.push(
    layerCount === 0
      ? "Add at least one layer to the draft, then save it as .tea-rags/boundaries.yml"
      : "Review the draft, then save it as .tea-rags/boundaries.yml",
  );
  return `${lines.join("\n")}\n`;
}

function formatUnsupported({ linterId, configPath, reason }: { linterId: string; configPath: string; reason: string }) {
  return `${linterId}: not supported (${configPath}). ${reason}`;
}

function indented(text: string): string[] {
  return text.split("\n").map((line) => `    ${line}`);
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

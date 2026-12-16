/**
 * upsert-upstream-issue.ts (bd tea-rags-mcp-kle2m)
 *
 * Turns the report of `scripts/check-upstream-versions.ts` into the open
 * "Upstream updates" GitHub issue. One open issue at a time:
 *
 * - updates, no open issue → create `Upstream updates (<today>)`;
 * - updates, the open issue already lists every `dep@latest` of the report
 *   (same set, or we bumped some pins since) → edit it in place;
 * - updates, the report has a `dep@latest` the open issue lacks (a newer
 *   upstream release, a newly behind dependency, or a legacy issue without the
 *   version marker) → create a new issue, close the old one "Superseded by #<new>";
 * - only failed lookups → refresh an open issue, never create or close;
 * - everything current → close every open upstream issue.
 * Duplicate open issues keep the newest; the others are closed as superseded.
 *
 *   HAS_UPDATES=true HAS_FAILURES=false npx tsx scripts/upsert-upstream-issue.ts upstream-report.md [--dry-run]
 *
 * `--dry-run` performs only the read-only `gh issue list` and prints the plan.
 */

import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { promisify } from "node:util";

import { parseUpstreamVersionMarker } from "./check-upstream-versions.js";

export interface UpstreamIssue {
  number: number;
  title: string;
  body: string;
}

export type UpstreamIssueAction =
  | { kind: "create"; title: string; body: string }
  | { kind: "edit"; number: number; body: string }
  | { kind: "close"; number: number; comment: string };

export interface UpstreamIssuePlanInput {
  openIssues: readonly UpstreamIssue[];
  report: string;
  hasUpdates: boolean;
  hasFailures: boolean;
  /** `YYYY-MM-DD`. */
  today: string;
}

const UPSTREAM_LABEL = "upstream";
const UPSTREAM_TITLE_PREFIX = "Upstream updates";
/** Stands for the number of the issue a `create` action makes; the executor substitutes it. */
export const CREATED_ISSUE_REF = "#<new>";

function supersededBy(ref: string): string {
  return `Superseded by ${ref}`;
}

/** Every `dep@latest` of `current` is already listed by `previous` (an issue without a marker lists nothing). */
function coversVersions(previous: readonly string[] | undefined, current: readonly string[]): boolean {
  if (previous === undefined) return false;
  const known = new Set(previous);
  return current.every((entry) => known.has(entry));
}

/** The ordered gh actions that leave exactly the right open upstream issue behind. */
export function planUpstreamIssueActions(input: UpstreamIssuePlanInput): UpstreamIssueAction[] {
  const { report, hasUpdates, hasFailures, today } = input;
  const open = input.openIssues
    .filter((issue) => issue.title.startsWith(UPSTREAM_TITLE_PREFIX))
    .sort((a, b) => b.number - a.number);
  const [newest, ...duplicates] = open;

  if (hasUpdates) {
    const current = parseUpstreamVersionMarker(report);
    if (current === undefined) throw new Error("Upstream report has updates but no upstream-versions marker");
    if (newest !== undefined && coversVersions(parseUpstreamVersionMarker(newest.body), current)) {
      return [
        { kind: "edit", number: newest.number, body: report },
        ...duplicates.map((issue) => close(issue, supersededBy(`#${newest.number}`))),
      ];
    }
    return [
      { kind: "create", title: `${UPSTREAM_TITLE_PREFIX} (${today})`, body: report },
      ...open.map((issue) => close(issue, supersededBy(CREATED_ISSUE_REF))),
    ];
  }
  if (hasFailures) return newest === undefined ? [] : [{ kind: "edit", number: newest.number, body: report }];
  const comment = `Every pinned upstream dependency is current as of ${today}.\n\n${report}`;
  return open.map((issue) => close(issue, comment));
}

function close(issue: UpstreamIssue, comment: string): UpstreamIssueAction {
  return { kind: "close", number: issue.number, comment };
}

/** The issue number from the URL `gh issue create` prints (`…/issues/<n>`). */
export function parseCreatedIssueNumber(output: string): number {
  const match = /\/issues\/(\d+)/.exec(output);
  if (match === null) throw new Error(`gh issue create printed no issue number: ${output.trim()}`);
  return Number(match[1]);
}

function describeAction(action: UpstreamIssueAction): string {
  switch (action.kind) {
    case "create":
      return `create "${action.title}"`;
    case "edit":
      return `edit #${action.number}`;
    case "close":
      return `close #${action.number}: ${action.comment.split("\n")[0]}`;
  }
}

export interface UpstreamIssueUpsertIo {
  report: string;
  hasUpdates: boolean;
  hasFailures: boolean;
  today: string;
  dryRun: boolean;
  /** Runs `gh <args>` and resolves to its stdout. */
  runGh: (args: readonly string[]) => Promise<string>;
  /** Writes an issue body to a file and returns its path (for `--body-file`). */
  writeBodyFile: (body: string) => string;
  write: (text: string) => void;
}

const LIST_ARGS = [
  "issue",
  "list",
  "--state",
  "open",
  "--label",
  UPSTREAM_LABEL,
  "--limit",
  "100",
  "--json",
  "number,title,body",
];

export async function upsertUpstreamIssue(io: UpstreamIssueUpsertIo): Promise<void> {
  if (!io.dryRun) {
    await io.runGh([
      "label",
      "create",
      UPSTREAM_LABEL,
      "--color",
      "0e8a16",
      "--description",
      "New upstream release of a pinned external dependency",
      "--force",
    ]);
  }
  const openIssues = JSON.parse(await io.runGh(LIST_ARGS)) as UpstreamIssue[];
  const actions = planUpstreamIssueActions({
    openIssues,
    report: io.report,
    hasUpdates: io.hasUpdates,
    hasFailures: io.hasFailures,
    today: io.today,
  });
  if (io.dryRun) {
    io.write(
      `Open upstream issues: ${openIssues.map((issue) => `#${issue.number} "${issue.title}"`).join(", ") || "none"}\n`,
    );
    io.write(
      actions.length === 0
        ? "Planned actions: none\n"
        : `Planned actions:\n${actions.map((a) => `  ${describeAction(a)}\n`).join("")}`,
    );
    return;
  }
  let created: number | undefined;
  for (const action of actions) {
    switch (action.kind) {
      case "create":
        created = parseCreatedIssueNumber(
          await io.runGh([
            "issue",
            "create",
            "--title",
            action.title,
            "--label",
            UPSTREAM_LABEL,
            "--body-file",
            io.writeBodyFile(action.body),
          ]),
        );
        break;
      case "edit":
        await io.runGh(["issue", "edit", String(action.number), "--body-file", io.writeBodyFile(action.body)]);
        break;
      case "close": {
        const comment =
          created === undefined ? action.comment : action.comment.replaceAll(CREATED_ISSUE_REF, `#${created}`);
        await io.runGh(["issue", "close", String(action.number), "--comment", comment]);
        break;
      }
    }
    io.write(`${describeAction(action)}${action.kind === "create" ? ` → #${created}` : ""}\n`);
  }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split(sep).pop() ?? "")) {
  const args = process.argv.slice(2);
  const reportPath = args.find((arg) => !arg.startsWith("--"));
  if (reportPath === undefined) {
    process.stderr.write("usage: upsert-upstream-issue.ts <report.md> [--dry-run]\n");
    process.exit(2);
  }
  const execFileAsync = promisify(execFile);
  const bodyDir = mkdtempSync(join(tmpdir(), "upstream-issue-"));
  let bodyFiles = 0;
  upsertUpstreamIssue({
    report: readFileSync(reportPath, "utf8"),
    hasUpdates: process.env.HAS_UPDATES === "true",
    hasFailures: process.env.HAS_FAILURES === "true",
    today: new Date().toISOString().slice(0, 10),
    dryRun: args.includes("--dry-run"),
    runGh: async (ghArgs) => (await execFileAsync("gh", [...ghArgs], { maxBuffer: 16 * 1024 * 1024 })).stdout,
    writeBodyFile: (body) => {
      bodyFiles += 1;
      const path = join(bodyDir, `body-${bodyFiles}.md`);
      writeFileSync(path, body);
      return path;
    },
    write: (text) => process.stdout.write(text),
  }).catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}

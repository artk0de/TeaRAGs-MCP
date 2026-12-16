import { describe, expect, it } from "vitest";

import { renderUpstreamReport, type UpstreamReportRow } from "../../scripts/check-upstream-versions.js";
import {
  parseCreatedIssueNumber,
  planUpstreamIssueActions,
  upsertUpstreamIssue,
  type UpstreamIssue,
} from "../../scripts/upsert-upstream-issue.js";

const TODAY = "2026-12-16";

function row(dependency: string, pinned: string, latest: string): UpstreamReportRow {
  return {
    dependency,
    pinned,
    latest,
    releasedAt: "2026-12-01",
    update: pinned === latest ? "none" : "minor",
    breakingRisk: "x",
  };
}

/** Report with Qdrant behind at `qdrantLatest`, plus llama.cpp behind when given. */
function report(qdrantLatest: string, llamaLatest?: string): string {
  const rows = [row("Qdrant server", "1.18.2", qdrantLatest)];
  if (llamaLatest !== undefined) rows.push(row("llama.cpp", "b12032", llamaLatest));
  return renderUpstreamReport(rows);
}

const CURRENT_REPORT = renderUpstreamReport([row("Qdrant server", "1.18.2", "1.18.2")]);

function issue(number: number, body: string, title = "Upstream updates (2026-12-01)"): UpstreamIssue {
  return { number, title, body };
}

const SUPERSEDED_BY_NEW = "Superseded by #<new>";

describe("planUpstreamIssueActions", () => {
  it("a: updates and no open issue → create a dated issue", () => {
    const body = report("1.19.0");
    expect(
      planUpstreamIssueActions({ openIssues: [], report: body, hasUpdates: true, hasFailures: false, today: TODAY }),
    ).toEqual([{ kind: "create", title: "Upstream updates (2026-12-16)", body }]);
  });

  it("b: open issue with the same version set → edit it in place", () => {
    const body = report("1.19.0", "b12100");
    expect(
      planUpstreamIssueActions({
        openIssues: [issue(7, report("1.19.0", "b12100"))],
        report: body,
        hasUpdates: true,
        hasFailures: false,
        today: TODAY,
      }),
    ).toEqual([{ kind: "edit", number: 7, body }]);
  });

  it("c: a newer upstream version appeared → create new, close the old as superseded", () => {
    const body = report("1.20.0");
    expect(
      planUpstreamIssueActions({
        openIssues: [issue(7, report("1.19.0"))],
        report: body,
        hasUpdates: true,
        hasFailures: false,
        today: TODAY,
      }),
    ).toEqual([
      { kind: "create", title: "Upstream updates (2026-12-16)", body },
      { kind: "close", number: 7, comment: SUPERSEDED_BY_NEW },
    ]);
  });

  it("c: a new dependency got an update → create new, close the old", () => {
    const body = report("1.19.0", "b12100");
    const actions = planUpstreamIssueActions({
      openIssues: [issue(7, report("1.19.0"))],
      report: body,
      hasUpdates: true,
      hasFailures: false,
      today: TODAY,
    });
    expect(actions.map((a) => a.kind)).toEqual(["create", "close"]);
  });

  it("d: the new set is a strict subset of the old (we bumped some pins) → edit in place", () => {
    const body = report("1.19.0");
    expect(
      planUpstreamIssueActions({
        openIssues: [issue(7, report("1.19.0", "b12100"))],
        report: body,
        hasUpdates: true,
        hasFailures: false,
        today: TODAY,
      }),
    ).toEqual([{ kind: "edit", number: 7, body }]);
  });

  it("e: only lookup failures → edit an open issue, never create or close", () => {
    expect(
      planUpstreamIssueActions({
        openIssues: [issue(7, report("1.19.0"))],
        report: CURRENT_REPORT,
        hasUpdates: false,
        hasFailures: true,
        today: TODAY,
      }),
    ).toEqual([{ kind: "edit", number: 7, body: CURRENT_REPORT }]);
    expect(
      planUpstreamIssueActions({
        openIssues: [],
        report: CURRENT_REPORT,
        hasUpdates: false,
        hasFailures: true,
        today: TODAY,
      }),
    ).toEqual([]);
  });

  it("f: everything current → close every open upstream issue with the current-as-of comment", () => {
    const comment = `Every pinned upstream dependency is current as of ${TODAY}.\n\n${CURRENT_REPORT}`;
    expect(
      planUpstreamIssueActions({
        openIssues: [issue(7, report("1.19.0")), issue(9, report("1.19.0"))],
        report: CURRENT_REPORT,
        hasUpdates: false,
        hasFailures: false,
        today: TODAY,
      }),
    ).toEqual([
      { kind: "close", number: 9, comment },
      { kind: "close", number: 7, comment },
    ]);
  });

  it("g: legacy duplicates → edit the newest, close the others as superseded by it", () => {
    const body = report("1.19.0");
    expect(
      planUpstreamIssueActions({
        openIssues: [issue(3, report("1.19.0")), issue(9, report("1.19.0")), issue(5, report("1.19.0"))],
        report: body,
        hasUpdates: true,
        hasFailures: false,
        today: TODAY,
      }),
    ).toEqual([
      { kind: "edit", number: 9, body },
      { kind: "close", number: 5, comment: "Superseded by #9" },
      { kind: "close", number: 3, comment: "Superseded by #9" },
    ]);
  });

  it("g: duplicates and a newer version → create new, close all old as superseded by the new", () => {
    const body = report("1.20.0");
    expect(
      planUpstreamIssueActions({
        openIssues: [issue(3, report("1.19.0")), issue(9, report("1.19.0"))],
        report: body,
        hasUpdates: true,
        hasFailures: false,
        today: TODAY,
      }),
    ).toEqual([
      { kind: "create", title: "Upstream updates (2026-12-16)", body },
      { kind: "close", number: 9, comment: SUPERSEDED_BY_NEW },
      { kind: "close", number: 3, comment: SUPERSEDED_BY_NEW },
    ]);
  });

  it("h: an open issue without a marker (legacy bash step) is older → create new, close it", () => {
    const body = report("1.19.0");
    expect(
      planUpstreamIssueActions({
        openIssues: [issue(4, "# Upstream updates\n\n| Qdrant server | 1.18.2 | 1.19.0 |\n", "Upstream updates")],
        report: body,
        hasUpdates: true,
        hasFailures: false,
        today: TODAY,
      }),
    ).toEqual([
      { kind: "create", title: "Upstream updates (2026-12-16)", body },
      { kind: "close", number: 4, comment: SUPERSEDED_BY_NEW },
    ]);
  });

  it("ignores label-matched issues whose title is not an upstream report", () => {
    const body = report("1.19.0");
    expect(
      planUpstreamIssueActions({
        openIssues: [issue(8, report("1.18.0"), "Bump Qdrant manually")],
        report: body,
        hasUpdates: true,
        hasFailures: false,
        today: TODAY,
      }),
    ).toEqual([{ kind: "create", title: "Upstream updates (2026-12-16)", body }]);
  });

  it("refuses a report with updates but no version marker", () => {
    expect(() =>
      planUpstreamIssueActions({
        openIssues: [],
        report: "# Upstream updates\n",
        hasUpdates: true,
        hasFailures: false,
        today: TODAY,
      }),
    ).toThrow(/marker/);
  });
});

describe("parseCreatedIssueNumber", () => {
  it("reads the number from the issue URL gh prints", () => {
    expect(parseCreatedIssueNumber("https://github.com/artk0de/tea-rags-mcp/issues/123\n")).toBe(123);
  });

  it("throws when the output has no issue URL", () => {
    expect(() => parseCreatedIssueNumber("something went wrong")).toThrow(/issue number/);
  });
});

interface FakeGh {
  calls: string[][];
  run: (args: readonly string[]) => Promise<string>;
}

function fakeGh(openIssues: UpstreamIssue[], createdUrl = "https://github.com/o/r/issues/42\n"): FakeGh {
  const calls: string[][] = [];
  return {
    calls,
    run: async (args) => {
      calls.push([...args]);
      if (args[0] === "issue" && args[1] === "list") return JSON.stringify(openIssues);
      if (args[0] === "issue" && args[1] === "create") return createdUrl;
      return "";
    },
  };
}

const LABEL_CALL = [
  "label",
  "create",
  "upstream",
  "--color",
  "0e8a16",
  "--description",
  "New upstream release of a pinned external dependency",
  "--force",
];
const LIST_CALL = [
  "issue",
  "list",
  "--state",
  "open",
  "--label",
  "upstream",
  "--limit",
  "100",
  "--json",
  "number,title,body",
];

describe("upsertUpstreamIssue", () => {
  it("creates the label, lists open issues, creates the new issue, then closes the old one citing the created number", async () => {
    const gh = fakeGh([issue(7, report("1.19.0"))]);
    const output: string[] = [];
    await upsertUpstreamIssue({
      report: report("1.20.0"),
      hasUpdates: true,
      hasFailures: false,
      today: TODAY,
      dryRun: false,
      runGh: gh.run,
      writeBodyFile: () => "/tmp/body.md",
      write: (text) => output.push(text),
    });
    expect(gh.calls).toEqual([
      LABEL_CALL,
      LIST_CALL,
      [
        "issue",
        "create",
        "--title",
        "Upstream updates (2026-12-16)",
        "--label",
        "upstream",
        "--body-file",
        "/tmp/body.md",
      ],
      ["issue", "close", "7", "--comment", "Superseded by #42"],
    ]);
  });

  it("edits through --body-file", async () => {
    const gh = fakeGh([issue(7, report("1.19.0"))]);
    await upsertUpstreamIssue({
      report: report("1.19.0"),
      hasUpdates: true,
      hasFailures: false,
      today: TODAY,
      dryRun: false,
      runGh: gh.run,
      writeBodyFile: () => "/tmp/body.md",
      write: () => undefined,
    });
    expect(gh.calls.slice(2)).toEqual([["issue", "edit", "7", "--body-file", "/tmp/body.md"]]);
  });

  it("dry run performs only the read-only list and prints the plan", async () => {
    const gh = fakeGh([issue(7, report("1.19.0"))]);
    const output: string[] = [];
    let bodyFiles = 0;
    await upsertUpstreamIssue({
      report: report("1.20.0"),
      hasUpdates: true,
      hasFailures: false,
      today: TODAY,
      dryRun: true,
      runGh: gh.run,
      writeBodyFile: () => {
        bodyFiles += 1;
        return "/tmp/body.md";
      },
      write: (text) => output.push(text),
    });
    expect(gh.calls).toEqual([LIST_CALL]);
    expect(bodyFiles).toBe(0);
    const text = output.join("");
    expect(text).toContain('create "Upstream updates (2026-12-16)"');
    expect(text).toContain("close #7: Superseded by #<new>");
  });
});

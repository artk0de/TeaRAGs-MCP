/**
 * The caller-parameter pass counts the call SITES it observed (bd
 * tea-rags-mcp-snfen).
 *
 * A cone site is one observation per arm (bd tea-rags-mcp-m99j1.2.1), and the
 * pass counted observations — so the one site `item.report(Widget.new)` with two
 * arms read as two call sites. Each arm carries the site's arm count instead,
 * fresh from `observeCallerArgs` and persisted with the observation.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { PersistedCallerArgObservation } from "../../../../../../src/core/contracts/types/codegraph.js";
import type { RubyTypeRef } from "../../../../../../src/core/contracts/types/language.js";
import { runCallerParamPass } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/caller-param-pass.js";
import { CodegraphRunState } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/run-state.js";
import { InMemoryGlobalSymbolTable } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A spill holding one file with no call: every caller the pass folds is persisted. */
function spillOfOneQuietFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "cg-caller-param-pass-"));
  dirs.push(dir);
  const spillPath = join(dir, "spill.ndjson");
  const quiet = { relPath: "app/quiet.rb", language: "ruby", fileScope: [], imports: [], chunks: [] };
  writeFileSync(spillPath, `${JSON.stringify(quiet)}\n`);
  return spillPath;
}

const widget: RubyTypeRef = { form: "instance", name: "Widget" };
const observed = (sourceRelPath: string, target: string, arms?: number): PersistedCallerArgObservation => ({
  sourceRelPath,
  language: "ruby",
  observation: { target, positional: [widget], ...(arms === undefined ? {} : { arms }) },
});

async function sitesObserved(persisted: PersistedCallerArgObservation[]): Promise<number> {
  const runState = new CodegraphRunState();
  await runCallerParamPass(
    spillOfOneQuietFile(),
    { observeCallerArgs: () => [] },
    runState,
    new InMemoryGlobalSymbolTable(),
    { persisted },
  );
  return runState.stats.callerParamTyping.observedSites;
}

describe("runCallerParamPass — call sites observed (bd tea-rags-mcp-snfen)", () => {
  it("counts a cone site once, whatever its arms", async () => {
    expect(
      await sitesObserved([
        observed("app/site.rb", "A#report", 2),
        observed("app/site.rb", "B#report", 2),
        observed("app/other.rb", "A#run"),
      ]),
    ).toBe(2);
  });

  it("counts three sites with three arms as three, not nine", async () => {
    expect(
      await sitesObserved([
        observed("app/one.rb", "A#report", 3),
        observed("app/one.rb", "B#report", 3),
        observed("app/one.rb", "C#report", 3),
        observed("app/two.rb", "A#visit", 3),
        observed("app/two.rb", "B#visit", 3),
        observed("app/two.rb", "C#visit", 3),
        observed("app/three.rb", "A#call", 3),
        observed("app/three.rb", "B#call", 3),
        observed("app/three.rb", "C#call", 3),
      ]),
    ).toBe(3);
  });

  it("a row persisted before arm counts were recorded is the one site it is", async () => {
    expect(await sitesObserved([observed("app/one.rb", "A#run"), observed("app/two.rb", "A#run")])).toBe(2);
  });
});

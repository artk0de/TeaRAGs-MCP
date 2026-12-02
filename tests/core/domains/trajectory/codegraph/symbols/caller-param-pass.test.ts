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

/**
 * bd tea-rags-mcp-k7l81 — `@ivar = <param>` copies whose parameter only the
 * callers typed. The barrier joins the links against its positional fold; the
 * pass joins them against the callers' agreed types, under whatever the walker
 * typed or the barrier derived.
 */
describe("runCallerParamPass — field types derived from the callers' parameters (k7l81)", () => {
  const account: RubyTypeRef = { form: "instance", name: "Account" };
  const initObserved = (relPath: string): PersistedCallerArgObservation => ({
    sourceRelPath: relPath,
    language: "ruby",
    observation: { target: "Service#initialize", positional: [], keyword: { account } },
  });

  /** The run's symbols: the constructor's keyword parameter is what an observation is read against. */
  function symbols(): InMemoryGlobalSymbolTable {
    const table = new InMemoryGlobalSymbolTable();
    table.upsertFile("app/service.rb", [
      {
        symbolId: "Service#initialize",
        fqName: "Service#initialize",
        shortName: "initialize",
        relPath: "app/service.rb",
        scope: ["Service"],
        arity: { minRequired: 0, maxPositional: 0, hasSplat: false },
        kwargs: { required: ["account"], optional: [], hasSplat: false },
      },
    ]);
    return table;
  }

  function stateWithLink(): CodegraphRunState {
    const runState = new CodegraphRunState();
    runState.classFieldParamLinks["Service"] = { "@account": { method: "initialize", param: "account" } };
    return runState;
  }

  it("rebuilds barrier unions when the same state is sealed with new evidence (58rsl)", async () => {
    const runState = stateWithLink();
    const union: RubyTypeRef = { form: "union", members: [account, { form: "instance", name: "Other" }] };
    runState.paramNames["Service#initialize"] = ["account"];
    runState.knownTargetCallArgs.set("site", { targets: ["Service#initialize"], argTypes: [union] });
    await runState.seal(async () => symbols());
    expect(runState.barrierDerivedFieldUnions()).toEqual({ Service: { "@account": union } });
    runState.knownTargetCallArgs.set("site", { targets: ["Service#initialize"], argTypes: [account] });
    await runState.seal(async () => symbols());
    expect(runState.barrierDerivedFieldUnions()).toEqual({});
    expect(runState.derivedClassFieldUnionTypes).toEqual({});
    expect(runState.derivedClassFieldTypes).toEqual({ Service: { "@account": "Account" } });
  });

  it("a caller's keyword argument types the parameter, and the parameter the ivar copied from it", async () => {
    const runState = stateWithLink();
    await runCallerParamPass(spillOfOneQuietFile(), { observeCallerArgs: () => [] }, runState, symbols(), {
      persisted: [initObserved("app/caller.rb")],
    });
    expect(runState.callerParamTypes["Service#initialize"]?.account).toEqual(account);
    expect(runState.derivedClassFieldTypes["Service"]?.["@account"]).toBe("Account");
  });

  it("a field the walker typed itself is left to the walker", async () => {
    const runState = stateWithLink();
    runState.typedClassFields.add("Service|@account");
    await runCallerParamPass(spillOfOneQuietFile(), { observeCallerArgs: () => [] }, runState, symbols(), {
      persisted: [initObserved("app/caller.rb")],
    });
    expect(runState.derivedClassFieldTypes["Service"]).toBeUndefined();
  });

  it("callers that disagree on the parameter leave the ivar untyped", async () => {
    const runState = stateWithLink();
    const other: RubyTypeRef = { form: "instance", name: "Firm" };
    await runCallerParamPass(spillOfOneQuietFile(), { observeCallerArgs: () => [] }, runState, symbols(), {
      persisted: [
        initObserved("app/caller.rb"),
        {
          sourceRelPath: "app/other.rb",
          language: "ruby",
          observation: { target: "Service#initialize", positional: [], keyword: { account: other } },
        },
      ],
    });
    expect(runState.derivedClassFieldTypes["Service"]).toBeUndefined();
  });

  it("merges barrier and caller fields in one class, recomputes unions, and resets every seam (58rsl)", async () => {
    for (const reset of ["clearForNextRun", "clearAll", "drainMetrics"] as const) {
      const runState = stateWithLink();
      runState.classFieldParamLinks.Service["@barrier"] = { method: "initialize", param: "barrier" };
      runState.paramNames["Service#initialize"] = ["barrier", "account"];
      runState.knownTargetCallArgs.set("site", { targets: ["Service#initialize"], argTypes: [account] });
      await runState.seal(async () => symbols());
      const other: RubyTypeRef = { form: "instance", name: "Other" };
      const persisted = [
        initObserved("app/one.rb"),
        {
          sourceRelPath: "app/two.rb",
          language: "ruby",
          observation: { target: "Service#initialize", positional: [], keyword: { account: other } },
        },
      ];
      await runCallerParamPass(spillOfOneQuietFile(), { observeCallerArgs: () => [] }, runState, symbols(), {
        persisted,
      });
      expect(runState.derivedClassFieldTypes.Service).toEqual({ "@barrier": "Account" });
      expect(runState.derivedClassFieldUnionTypes.Service?.["@account"]).toEqual({
        form: "union",
        members: [account, other],
      });
      await runCallerParamPass(spillOfOneQuietFile(), { observeCallerArgs: () => [] }, runState, symbols(), {
        persisted: [initObserved("app/one.rb")],
      });
      expect(runState.derivedClassFieldTypes.Service).toEqual({ "@barrier": "Account", "@account": "Account" });
      expect(runState.derivedClassFieldUnionTypes).toEqual({});
      await runCallerParamPass(spillOfOneQuietFile(), { observeCallerArgs: () => [] }, runState, symbols(), {
        persisted,
      });
      expect(runState.derivedClassFieldUnionTypes.Service?.["@account"]).toBeDefined();
      runState[reset]();
      expect(runState.derivedClassFieldUnionTypes).toEqual({});
      expect(runState.barrierDerivedFieldUnions()).toEqual({});
      expect(runState.derivedClassFieldTypes).toEqual({});
    }
  });

  it("keeps barrier unions when the caller fold contributes none, then resets them (58rsl)", async () => {
    for (const reset of ["clearForNextRun", "clearAll", "drainMetrics"] as const) {
      const runState = stateWithLink();
      const union: RubyTypeRef = { form: "union", members: [account, { form: "instance", name: "Other" }] };
      runState.paramNames["Service#initialize"] = ["account"];
      runState.knownTargetCallArgs.set("site", { targets: ["Service#initialize"], argTypes: [union] });
      await runState.seal(async () => symbols());
      expect(runState.barrierDerivedFieldUnions()).toEqual({ Service: { "@account": union } });
      await runCallerParamPass(spillOfOneQuietFile(), { observeCallerArgs: () => [] }, runState, symbols());
      expect(runState.derivedClassFieldUnionTypes).toEqual({ Service: { "@account": union } });
      runState[reset]();
      expect(runState.derivedClassFieldUnionTypes).toEqual({});
      expect(runState.barrierDerivedFieldUnions()).toEqual({});
    }
  });
});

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

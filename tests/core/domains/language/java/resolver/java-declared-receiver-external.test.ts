/**
 * Java — an unresolved call on a receiver a DECLARATION types to a class the
 * project does not declare leaves the project (bd tea-rags-mcp-h7xrd).
 *
 * `AtomicSafeInitializer` holds `AtomicReference<T> reference`; `reference.get()`
 * is the JDK's. The exact chain drops the call (`importReceiver`, terminal), and
 * the miss used to be a plain one: the residual closure then constrained the
 * receiver by its members, `get` ∩ `set` left the one project class answering
 * both — `FluentBitSet` — and production wrote `reference.get() -> FluentBitSet#get`
 * as an exact edge. A miss whose receiver's declared type is outside the project
 * is `externalSkipped`: no residual row, and no constraint for the closure.
 */
import { describe, expect, it } from "vitest";

import type { CallContext, CallRef, SymbolDefinition } from "../../../../../../src/core/contracts/types/codegraph.js";
import { JavaCallResolver } from "../../../../../../src/core/domains/language/java/resolver/java-resolver.js";
import { classifyResolveMiss } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/resolution-runner.js";
import { InMemoryGlobalSymbolTable } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";
import { buildTestCodegraphDeps } from "../../../trajectory/codegraph/__helpers__/language-factory.js";

function sym(symbolId: string, relPath: string): SymbolDefinition {
  const cut = Math.max(symbolId.lastIndexOf("#"), symbolId.lastIndexOf("."));
  return {
    symbolId,
    fqName: symbolId,
    shortName: cut === -1 ? symbolId : symbolId.slice(cut + 1),
    relPath,
    scope: cut === -1 ? [] : symbolId.slice(0, cut).split("."),
  };
}

const OWNER = "AtomicSafeInitializer";
const table = new InMemoryGlobalSymbolTable();
table.upsertFile("a/AtomicSafeInitializer.java", [sym(OWNER, "a/AtomicSafeInitializer.java")]);
table.upsertFile("b/FluentBitSet.java", [
  sym("FluentBitSet", "b/FluentBitSet.java"),
  sym("FluentBitSet#get", "b/FluentBitSet.java"),
  sym("FluentBitSet#set", "b/FluentBitSet.java"),
]);

const call = (receiver: string, member: string): CallRef => ({
  callText: `${receiver}.${member}()`,
  receiver,
  member,
  startLine: 3,
});

/** Inside `AtomicSafeInitializer`, whose field `reference` the walker typed `AtomicReference`. */
const inInitializer = (localBindings?: CallContext["localBindings"]): CallContext => ({
  callerFile: "a/AtomicSafeInitializer.java",
  callerScope: [OWNER],
  imports: [],
  symbolTable: table,
  classFieldTypes: { [OWNER]: { reference: "AtomicReference", splits: "List<Split>" } },
  ...(localBindings === undefined ? {} : { localBindings }),
});

describe("JavaCallResolver.targetsExternalImport — a receiver declared to a class outside the project", () => {
  const resolver = new JavaCallResolver();
  /** The miss classifier asks the language's descriptor, not the bare chain. */
  const descriptor = buildTestCodegraphDeps().languageFactory.create("java").resolver;
  if (descriptor === undefined) throw new Error("no Java language descriptor");

  it("claims the field's call: reference.get() is the JDK's, though FluentBitSet#get exists", () => {
    const ctx = inInitializer();
    expect(resolver.resolve(call("reference", "get"), ctx)).toBeNull();
    expect(resolver.targetsExternalImport(call("reference", "get"), ctx)).toBe(true);
    expect(classifyResolveMiss(call("reference", "get"), ctx, descriptor, table)).toBe("externalSkipped");
  });

  it("reads a declared generic by its erasure: a List<Split> field is the JDK's List", () => {
    expect(resolver.targetsExternalImport(call("splits", "size"), inInitializer())).toBe(true);
  });

  it("reads a parameter or local the same way: String line is outside, FluentBitSet bits is not", () => {
    expect(
      resolver.targetsExternalImport(call("line", "length"), inInitializer({ line: [{ line: 1, type: "String" }] })),
    ).toBe(true);
    expect(
      resolver.targetsExternalImport(call("bits", "set"), inInitializer({ bits: [{ line: 1, type: "FluentBitSet" }] })),
    ).toBe(false);
  });

  it("a local shadows the field of the same name: FluentBitSet reference is in-project", () => {
    expect(
      resolver.targetsExternalImport(
        call("reference", "get"),
        inInitializer({ reference: [{ line: 1, type: "FluentBitSet" }] }),
      ),
    ).toBe(false);
  });

  it("claims nothing for a bare name no declaration types, nor outside a class body", () => {
    expect(resolver.targetsExternalImport(call("other", "get"), inInitializer())).toBe(false);
    expect(resolver.targetsExternalImport(call("reference", "get"), { ...inInitializer(), callerScope: [] })).toBe(
      false,
    );
  });
});

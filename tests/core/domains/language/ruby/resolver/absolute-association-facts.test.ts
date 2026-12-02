import { describe, expect, it } from "vitest";

import { fromCgPass1Row, toCgPass1Row } from "../../../../../../src/core/adapters/duckdb/cg-pass1-aggregates-row.js";
import type { CallContext, CallRef, FileExtraction } from "../../../../../../src/core/contracts/types/codegraph.js";
import type { RubyTypeRef } from "../../../../../../src/core/contracts/types/language.js";
import { RubyCallResolver } from "../../../../../../src/core/domains/language/ruby/resolver/index.js";
import { buildPass1Aggregates } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/pass1-aggregates.js";
import { CodegraphRunState } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/run-state.js";
import { InMemoryGlobalSymbolTable } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

const rootRef = { form: "instance", name: "Hub", rootAnchored: true } as RubyTypeRef;
const declaration = (type: RubyTypeRef = rootRef): FileExtraction => ({
  relPath: "app/models/nested/reader.rb",
  language: "ruby",
  fileScope: [],
  imports: [],
  chunks: [],
  structuredReturnTypes: { "Nested::Reader#hub": type },
});
const tableWith = (root: boolean, foreign = false) => {
  const table = new InMemoryGlobalSymbolTable();
  for (const [name, path] of [
    ["Nested::Reader", "app/models/nested/reader.rb"],
    ["Nested::Hub", "app/models/nested/hub.rb"],
    ...(root ? [["Hub", foreign ? "hub.py" : "app/models/hub.rb"]] : []),
  ]) {
    const scope = name.split("::");
    table.upsertFile(path, [
      {
        symbolId: name,
        fqName: name,
        shortName: scope.at(-1)!,
        relPath: path,
        scope: scope.slice(0, -1),
        symbolKind: "class",
      },
      {
        symbolId: `${name}#ping`,
        fqName: `${name}#ping`,
        shortName: "ping",
        relPath: path,
        scope,
        symbolKind: "method",
      },
    ]);
  }
  return table;
};
const context = (state: CodegraphRunState, table: InMemoryGlobalSymbolTable): CallContext => ({
  callerFile: "app/services/nested/caller.rb",
  callerScope: ["Nested", "Caller"],
  imports: [],
  symbolTable: table,
  localBindings: { record: [{ line: 1, type: "Nested::Reader", valueKind: "instance" }] },
  structuredReturnTypes: state.structuredReturnTypesFor("ruby"),
});
const read: CallRef = { callText: "record.hub.ping", receiver: "record.hub", member: "ping", startLine: 8 };
const modelRef = {
  callText: "belongs_to :hub, class_name: '::Hub'",
  receiver: "Hub",
  member: "Hub",
  startLine: 2,
  absoluteConstant: true,
} as CallRef;

describe("absolute association facts materialize only at the barrier (rseza)", () => {
  it("B1: an absent root produces no fact and preserves the baseline dynamic candidates", async () => {
    const state = new CodegraphRunState();
    const table = tableWith(false);
    state.absorb(declaration(), []);
    await state.seal(async () => table);
    expect(state.structuredReturnTypesFor("ruby")["Nested::Reader#hub"]).toBeUndefined();
    const resolver = new RubyCallResolver();
    expect(resolver.resolve(read, context(state, table))).toBeNull();
    expect(resolver.resolveDispatch(read, context(state, table))).toEqual(
      resolver.resolveDispatch(read, { ...context(state, table), structuredReturnTypes: {} }),
    );
    expect(resolver.resolve(modelRef, context(state, table))).toBeNull();
    expect(resolver.resolveDispatch(modelRef, context(state, table))).toEqual({ kind: "edges", edges: [] });
  });

  it("B2: a declared root wins over the nested namesake for a caller inside that namespace", async () => {
    const state = new CodegraphRunState();
    const table = tableWith(true);
    state.absorb(declaration(), []);
    await state.seal(async () => table);
    expect(state.structuredReturnTypesFor("ruby")["Nested::Reader#hub"]).toEqual({ form: "instance", name: "Hub" });
    const resolver = new RubyCallResolver();
    expect(resolver.resolve(read, context(state, table))).toEqual({
      targetRelPath: "app/models/hub.rb",
      targetSymbolId: "Hub#ping",
    });
    expect(resolver.resolve(modelRef, context(state, table))).toEqual({
      targetRelPath: "app/models/hub.rb",
      targetSymbolId: null,
    });
  });

  it("B3: a rooted collection with no root constant has no type fact", async () => {
    const state = new CodegraphRunState();
    state.absorb(declaration({ form: "container", element: rootRef }), []);
    await state.seal(async () => tableWith(false));
    expect(state.structuredReturnTypesFor("ruby")).toEqual({});
  });

  it("a foreign-language namesake cannot satisfy the absolute Ruby declaration", async () => {
    const state = new CodegraphRunState();
    state.absorb(declaration(), []);
    await state.seal(async () => tableWith(true, true));
    expect(state.structuredReturnTypesFor("ruby")).toEqual({});
  });

  it("persists the raw marker and recomputes it after hydration and after a second seal", async () => {
    const slice = buildPass1Aggregates(declaration(), [])!;
    const [relPath, language, json] = toCgPass1Row(slice) as [string, string, string];
    const persisted = fromCgPass1Row({ rel_path: relPath, language, aggregates_json: json });
    expect(persisted.structuredReturnTypes).toEqual(declaration().structuredReturnTypes);
    const state = new CodegraphRunState();
    state.absorb({ relPath: "app/caller.rb", language: "ruby", fileScope: [], imports: [], chunks: [] }, []);
    await state.seal(
      async () => tableWith(true),
      async () => [persisted],
    );
    expect(state.structuredReturnTypesFor("ruby")["Nested::Reader#hub"]).toEqual({ form: "instance", name: "Hub" });
    await state.seal(async () => tableWith(false));
    expect(state.structuredReturnTypesFor("ruby")["Nested::Reader#hub"]).toBeUndefined();
  });

  it.each(["clearForNextRun", "clearAll", "drainMetrics"] as const)(
    "%s clears raw and materialized root facts",
    async (reset) => {
      const state = new CodegraphRunState();
      state.absorb(declaration(), []);
      await state.seal(async () => tableWith(true));
      state[reset]();
      await state.seal(async () => tableWith(true));
      expect(state.structuredReturnTypesFor("ruby")).toEqual({});
    },
  );

  it("a bare return fact keeps its existing behavior", async () => {
    const state = new CodegraphRunState();
    const bare: RubyTypeRef = { form: "instance", name: "Hub" };
    state.absorb(declaration(bare), []);
    await state.seal(async () => tableWith(false));
    expect(state.structuredReturnTypesFor("ruby")["Nested::Reader#hub"]).toEqual(bare);
  });
});

describe("rooted association replacements do not retain an older ready fact (rseza)", () => {
  it.each([true, false])("replaces a bare fact before the barrier, root declared=%s", async (exists) => {
    const state = new CodegraphRunState();
    state.absorb(declaration({ form: "instance", name: "Nested::Hub" }), []);
    state.absorb(declaration(), []);
    await state.seal(async () => tableWith(exists));
    expect(state.structuredReturnTypesFor("ruby")["Nested::Reader#hub"]).toEqual(
      exists ? { form: "instance", name: "Hub" } : undefined,
    );
  });
  it("an explicit ready overwrite remains authoritative after a rooted fact was materialized", async () => {
    const state = new CodegraphRunState();
    state.absorb(declaration(), []);
    await state.seal(async () => tableWith(true));
    state.absorb(declaration({ form: "instance", name: "Nested::Hub" }), []);
    await state.seal(async () => tableWith(true));
    expect(state.structuredReturnTypesFor("ruby")["Nested::Reader#hub"]).toEqual({
      form: "instance",
      name: "Nested::Hub",
    });
  });
});

describe("bare association declarations retain their owner before materialization (nlgnr)", () => {
  const source = (type: RubyTypeRef = { form: "instance", name: "Hub" }): FileExtraction => ({
    ...declaration(type),
    associationDeclarationScopes: { "Nested::Reader#hub": "Nested::Reader" },
    associationTypes: { "Nested::Reader": { hub: "Hub" } },
  });
  it("projects source provenance into a copy, preserving the walker's type objects", async () => {
    const extraction = source();
    const slice = buildPass1Aggregates(extraction, [])!;
    expect(extraction.structuredReturnTypes?.["Nested::Reader#hub"]).toEqual({ form: "instance", name: "Hub" });
    expect(slice.structuredReturnTypes?.["Nested::Reader#hub"]).toEqual({
      form: "instance",
      name: "Hub",
      associationScope: "Nested::Reader",
    });
    const state = new CodegraphRunState();
    state.absorb(extraction, []);
    await state.seal(async () => tableWith(true));
    expect(state.structuredReturnTypesFor("ruby")["Nested::Reader#hub"]).toEqual({
      form: "instance",
      name: "Nested::Hub",
    });
    expect(new RubyCallResolver().resolve(read, context(state, tableWith(true)))).toEqual({
      targetRelPath: "app/models/nested/hub.rb",
      targetSymbolId: "Nested::Hub#ping",
    });
  });
  it("hydrates the association scope and recomputes its declaration on reseal", async () => {
    const [relPath, language, json] = toCgPass1Row(buildPass1Aggregates(source(), [])!) as [string, string, string];
    const persisted = fromCgPass1Row({ rel_path: relPath, language, aggregates_json: json });
    const state = new CodegraphRunState();
    state.absorb({ relPath: "app/caller.rb", language: "ruby", fileScope: [], imports: [], chunks: [] }, []);
    await state.seal(
      async () => tableWith(true),
      async () => [persisted],
    );
    expect(state.structuredReturnTypesFor("ruby")["Nested::Reader#hub"]).toEqual({
      form: "instance",
      name: "Nested::Hub",
    });
    const onlyRoot = tableWith(true);
    onlyRoot.upsertFile("app/models/nested/hub.rb", []);
    await state.seal(async () => onlyRoot);
    expect(state.structuredReturnTypesFor("ruby")["Nested::Reader#hub"]).toEqual({ form: "instance", name: "Hub" });
  });
  it("does not replace a differing higher-priority return type with association provenance", async () => {
    const state = new CodegraphRunState();
    state.absorb(source({ form: "instance", name: "Other" }), []);
    await state.seal(async () => tableWith(true));
    expect(state.structuredReturnTypesFor("ruby")["Nested::Reader#hub"]).toEqual({ form: "instance", name: "Other" });
  });
  it("a bare collection carries its canonical declaration inside the container", async () => {
    const state = new CodegraphRunState();
    state.absorb(source({ form: "container", element: { form: "instance", name: "Hub" } }), []);
    await state.seal(async () => tableWith(true));
    expect(state.structuredReturnTypesFor("ruby")["Nested::Reader#hub"]).toEqual({
      form: "container",
      element: { form: "instance", name: "Nested::Hub" },
    });
  });
  it("an unresolved bare association retains its pre-existing bare fact", async () => {
    const state = new CodegraphRunState();
    state.absorb(
      {
        ...declaration({ form: "instance", name: "Missing" }),
        associationTypes: { "Nested::Reader": { hub: "Missing" } },
      },
      [],
    );
    await state.seal(async () => tableWith(false));
    expect(state.structuredReturnTypesFor("ruby")["Nested::Reader#hub"]).toEqual({ form: "instance", name: "Missing" });
  });
});

it("a bare association can name a constant nested directly in a top-level owner (nlgnr)", async () => {
  const state = new CodegraphRunState();
  const table = tableWith(true);
  table.upsertFile("app/reader_hub.rb", [
    {
      symbolId: "Reader::Hub",
      fqName: "Reader::Hub",
      shortName: "Hub",
      relPath: "app/reader_hub.rb",
      scope: ["Reader"],
      symbolKind: "class",
    },
  ]);
  state.absorb(
    {
      ...declaration(),
      structuredReturnTypes: { "Reader#hub": { form: "instance", name: "Hub" } },
      associationTypes: { Reader: { hub: "Hub" } },
      associationDeclarationScopes: { "Reader#hub": "Reader" },
    },
    [],
  );
  await state.seal(async () => table);
  expect(state.structuredReturnTypesFor("ruby")["Reader#hub"]).toEqual({ form: "instance", name: "Reader::Hub" });
});

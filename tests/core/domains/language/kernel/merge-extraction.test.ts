/**
 * The append-only extraction merge (E1 seam 0, bd tea-rags-mcp-qns77). One case
 * per rulebook line in `kernel/merge-extraction.ts`, because the rulebook is the
 * contract: a channel that merges the wrong way corrupts the codegraph payload
 * silently — the spill still parses, the edges are just wrong.
 */
import { describe, expect, it } from "vitest";

import type { ChunkExtraction, FileExtraction } from "../../../../../src/core/contracts/types/codegraph.js";
import {
  mergeExtraction,
  type ExtractionMergeRulebook,
} from "../../../../../src/core/domains/language/kernel/merge-extraction.js";

function baseExtraction(overrides: Partial<FileExtraction> = {}): FileExtraction {
  return {
    relPath: "app/models/user.rb",
    language: "ruby",
    imports: [{ importText: "zeitwerk:Account", startLine: 1 }],
    chunks: [],
    fileScope: ["User"],
    ...overrides,
  };
}

function chunk(symbolId: string, overrides: Partial<ChunkExtraction> = {}): ChunkExtraction {
  return { symbolId, scope: ["User"], calls: [], ...overrides };
}

function call(member: string, startLine: number) {
  return { callText: `${member}()`, receiver: null, member, startLine };
}

describe("mergeExtraction — file identity", () => {
  it("keeps the base's relPath and language, ignoring an agreeing partial", () => {
    const merged = mergeExtraction(baseExtraction(), {
      relPath: "app/models/user.rb",
      language: "ruby",
    });
    expect(merged.relPath).toBe("app/models/user.rb");
    expect(merged.language).toBe("ruby");
  });

  it("throws when a pass claims a different relPath", () => {
    expect(() => mergeExtraction(baseExtraction(), { relPath: "app/models/account.rb" })).toThrow(
      /relPath "app\/models\/account\.rb"/,
    );
  });

  it("throws when a pass claims a different language", () => {
    expect(() => mergeExtraction(baseExtraction(), { language: "python" })).toThrow(/language "python"/);
  });
});

describe("mergeExtraction — absent stays absent", () => {
  it("returns a value deep-equal to the base for an empty partial", () => {
    const base = baseExtraction();
    expect(mergeExtraction(base, {})).toEqual(base);
  });

  it("does not materialise an optional channel the base never carried", () => {
    const merged = mergeExtraction(baseExtraction(), {});
    expect("classExtends" in merged).toBe(false);
    expect("dispatchTables" in merged).toBe(false);
    expect("classAncestors" in merged).toBe(false);
  });

  it("treats an EMPTY incoming channel as a no-op rather than materialising it", () => {
    const merged = mergeExtraction(baseExtraction(), {
      classExtends: {},
      instantiatedTypes: [],
      inheritanceEdges: [],
    });
    expect("classExtends" in merged).toBe(false);
    expect("instantiatedTypes" in merged).toBe(false);
    expect("inheritanceEdges" in merged).toBe(false);
  });

  it("adopts a channel the base lacks when the pass actually carries one", () => {
    const merged = mergeExtraction(baseExtraction(), {
      classExtends: { User: "ApplicationRecord" },
    });
    expect(merged.classExtends).toEqual({ User: "ApplicationRecord" });
  });
});

describe("mergeExtraction — arrays concat, base first", () => {
  it("concatenates imports and fileScope", () => {
    const merged = mergeExtraction(baseExtraction(), {
      imports: [{ importText: "zeitwerk:Post", startLine: 4 }],
      fileScope: ["Admin::User"],
    });
    expect(merged.imports.map((i) => i.importText)).toEqual(["zeitwerk:Account", "zeitwerk:Post"]);
    expect(merged.fileScope).toEqual(["User", "Admin::User"]);
  });

  it("concatenates inheritanceEdges and knownTargetCallArgs onto an absent base channel", () => {
    const merged = mergeExtraction(baseExtraction(), {
      inheritanceEdges: [{ source: "User", ancestor: "Base", kind: "super", ordinal: 0 }],
      knownTargetCallArgs: [{ targets: ["User#initialize"], argTypes: [null] }],
    });
    expect(merged.inheritanceEdges).toHaveLength(1);
    expect(merged.knownTargetCallArgs).toHaveLength(1);
  });

  it("concatenates identifierDeclarations base-first", () => {
    const decl = (name: string, line: number) => ({ name, kind: "local" as const, line, ownerSymbolId: "f" });
    const base = baseExtraction({ identifierDeclarations: [decl("a", 1)] });
    const merged = mergeExtraction(base, {
      identifierDeclarations: [decl("b", 2)],
    });
    expect(merged.identifierDeclarations?.map((d) => d.name)).toEqual(["a", "b"]);
  });

  it("concatenates rustMacroUseCrates base-first, source order kept (bd tea-rags-mcp-s3i8m.4 B2)", () => {
    const base = baseExtraction({ rustMacroUseCrates: [{ crateName: "tikv_util", line: 2 }] });
    const merged = mergeExtraction(base, { rustMacroUseCrates: [{ crateName: "log", line: 4 }] });
    expect(merged.rustMacroUseCrates?.map((c) => c.crateName)).toEqual(["tikv_util", "log"]);
  });

  it("concatenates rustNestedImports base-first (bd tea-rags-mcp-d9z2r.1)", () => {
    const inline = (importText: string) => ({ importText, startLine: 1, modulePath: ["inner"] });
    const base = baseExtraction({ rustNestedImports: [inline("super::a")] });
    const merged = mergeExtraction(base, { rustNestedImports: [inline("super::b")] });
    expect(merged.rustNestedImports).toEqual([inline("super::a"), inline("super::b")]);
  });

  it("unions packageQualifiedNames, each name once and sorted (bd anc5i)", () => {
    const base = baseExtraction({ packageQualifiedNames: ["b.T", "c.T"] });
    const merged = mergeExtraction(base, { packageQualifiedNames: ["a.T", "b.T"] });
    expect(merged.packageQualifiedNames).toEqual(["a.T", "b.T", "c.T"]);
  });

  it("unions sourcedScriptPaths, the base's reading of a statement kept (bd d9z2r.3)", () => {
    const base = baseExtraction({ sourcedScriptPaths: { "./a.sh": { origin: "unstated", path: "a.sh" } } });
    const merged = mergeExtraction(base, {
      sourcedScriptPaths: {
        "./a.sh": { origin: "unstated", path: "WRONG" },
        "$DIR/b.sh": { origin: "scriptDirectory", path: "b.sh" },
      },
    });
    expect(merged.sourcedScriptPaths).toEqual({
      "./a.sh": { origin: "unstated", path: "a.sh" },
      "$DIR/b.sh": { origin: "scriptDirectory", path: "b.sh" },
    });
  });

  it("unions mentionedTypeNames, each name once and sorted (bd d9z2r.2)", () => {
    const base = baseExtraction({ mentionedTypeNames: ["Flow", "Sink"] });
    const merged = mergeExtraction(base, { mentionedTypeNames: ["Entry", "Flow"] });
    expect(merged.mentionedTypeNames).toEqual(["Entry", "Flow", "Sink"]);
  });

  it("keeps the first packageDeclaration: a file has one package clause (bd d9z2r.2)", () => {
    const declared = { packageName: "lib", names: [{ name: "Repo" }] };
    const base = baseExtraction({ packageDeclaration: declared });
    expect(mergeExtraction(base, { packageDeclaration: { packageName: "x", names: [] } }).packageDeclaration).toBe(
      declared,
    );
    expect(mergeExtraction(baseExtraction({}), { packageDeclaration: declared }).packageDeclaration).toBe(declared);
  });

  it("concatenates rustUseImports base-first, source order kept (bd s3i8m letCall S4a)", () => {
    const base = baseExtraction({ rustUseImports: ["use std::fmt;"] });
    const merged = mergeExtraction(base, { rustUseImports: ["use crate::a::b;"] });
    expect(merged.rustUseImports).toEqual(["use std::fmt;", "use crate::a::b;"]);
  });

  it("concatenates fieldAccesses base-first, and a pass's empty list leaves the channel absent (bd tea-rags-mcp-zy6hx)", () => {
    const fact = (fieldName: string, line: number) => ({
      symbolId: "A#m",
      ownerKind: "self" as const,
      fieldName,
      accessKind: "read" as const,
      line,
    });
    const merged = mergeExtraction(baseExtraction({ fieldAccesses: [fact("#a", 1)] }), {
      fieldAccesses: [fact("#b", 2)],
    });
    expect(merged.fieldAccesses?.map((f) => f.fieldName)).toEqual(["#a", "#b"]);
    expect("fieldAccesses" in mergeExtraction(baseExtraction({}), { fieldAccesses: [] })).toBe(false);
  });
});

describe("mergeExtraction — set-like arrays dedupe on the FIRST occurrence", () => {
  it("keeps base order and drops a repeat the pass re-declares", () => {
    const base = baseExtraction({
      compactDeclaredClasses: ["A::B", "C"],
      instantiatedTypes: ["User"],
    });
    const merged = mergeExtraction(base, {
      compactDeclaredClasses: ["C", "D"],
      instantiatedTypes: ["User", "Post"],
    });
    expect(merged.compactDeclaredClasses).toEqual(["A::B", "C", "D"]);
    expect(merged.instantiatedTypes).toEqual(["User", "Post"]);
  });
});

describe("mergeExtraction — Records union, base wins on a conflicting key", () => {
  it("keeps the base's value and adds the pass's new keys", () => {
    const base = baseExtraction({
      classExtends: { User: "ApplicationRecord" },
      classSchemaTables: { Firm: "companies" },
      functionReturnTypes: { build: "Widget" },
      structuredReturnTypes: {
        "User#profile": { form: "instance", name: "Profile" },
      },
      dispatchTables: { HANDLERS: { entries: { a: "handleA" } } },
    });
    const merged = mergeExtraction(base, {
      classExtends: { User: "WRONG", Post: "ApplicationRecord" },
      classSchemaTables: { Firm: "WRONG", Deal: "deals" },
      functionReturnTypes: { build: "WRONG", make: "Gadget" },
      structuredReturnTypes: {
        "User#profile": { form: "nil" },
        "User#posts": {
          form: "container",
          element: { form: "instance", name: "Post" },
        },
      },
      dispatchTables: {
        HANDLERS: { entries: { z: "WRONG" } },
        ROUTES: { entries: { b: "handleB" } },
      },
    });
    expect(merged.classExtends).toEqual({
      User: "ApplicationRecord",
      Post: "ApplicationRecord",
    });
    expect(merged.classSchemaTables).toEqual({
      Firm: "companies",
      Deal: "deals",
    });
    expect(merged.functionReturnTypes).toEqual({
      build: "Widget",
      make: "Gadget",
    });
    expect(merged.structuredReturnTypes?.["User#profile"]).toEqual({
      form: "instance",
      name: "Profile",
    });
    expect(merged.structuredReturnTypes?.["User#posts"]).toEqual({
      form: "container",
      element: { form: "instance", name: "Post" },
    });
    expect(merged.dispatchTables?.HANDLERS).toEqual({
      entries: { a: "handleA" },
    });
    expect(merged.dispatchTables?.ROUTES).toEqual({
      entries: { b: "handleB" },
    });
  });
});

describe("mergeExtraction — nested Records union per outer THEN inner key", () => {
  it("keeps prototype-named outer and inner keys as own data without changing the prototype", () => {
    const base = baseExtraction({
      classFieldTypes: JSON.parse('{"constructor":{"toString":"Base"},"__proto__":{"constructor":"BaseProto"}}'),
    });
    const partial = {
      classFieldTypes: JSON.parse(
        '{"constructor":{"toString":"WRONG","__proto__":"Pass"},"toString":{"constructor":"PassOnly"},"__proto__":{"constructor":"PassProto","hasOwnProperty":"Pass"}}',
      ),
    };
    const merged = mergeExtraction(base, partial);
    expect(merged.classFieldTypes).toEqual({
      constructor: { toString: "Base", ["__proto__"]: "Pass" },
      toString: { constructor: "PassOnly" },
      ["__proto__"]: { constructor: "BaseProto", hasOwnProperty: "Pass" },
    });
    expect(Object.keys(merged.classFieldTypes ?? {}).sort()).toEqual(["__proto__", "constructor", "toString"]);
    expect([null, Object.prototype]).toContain(Object.getPrototypeOf(merged.classFieldTypes));
    expect(mergeExtraction(merged, partial).classFieldTypes).toEqual(merged.classFieldTypes);
    expect(base.classFieldTypes).toEqual(
      JSON.parse('{"constructor":{"toString":"Base"},"__proto__":{"constructor":"BaseProto"}}'),
    );
    expect(partial.classFieldTypes.constructor.toString).toBe("WRONG");
  });

  it("merges inner maps and keeps the base's value on an inner conflict", () => {
    const base = baseExtraction({
      classFieldTypes: { User: { account: "Account" } },
      associationTypes: { User: { posts: "Post" } },
      ivarTypes: { User: { "@account": "Account" } },
      classFieldParamLinks: {
        User: { "@firm": { method: "initialize", param: "firm" } },
      },
    });
    const merged = mergeExtraction(base, {
      classFieldTypes: {
        User: { account: "WRONG", firm: "Firm" },
        Post: { author: "User" },
      },
      associationTypes: { User: { posts: "WRONG", agents: "Agent" } },
      ivarTypes: { User: { "@account": "WRONG", "@firm": "Firm" } },
      classFieldParamLinks: {
        User: {
          "@firm": { method: "WRONG", param: "WRONG" },
          "@deal": { method: "initialize", param: "deal" },
        },
      },
    });
    expect(merged.classFieldTypes).toEqual({
      User: { account: "Account", firm: "Firm" },
      Post: { author: "User" },
    });
    expect(merged.associationTypes).toEqual({
      User: { posts: "Post", agents: "Agent" },
    });
    expect(merged.ivarTypes).toEqual({
      User: { "@account": "Account", "@firm": "Firm" },
    });
    expect(merged.classFieldParamLinks?.User["@firm"]).toEqual({
      method: "initialize",
      param: "firm",
    });
    expect(merged.classFieldParamLinks?.User["@deal"]).toEqual({
      method: "initialize",
      param: "deal",
    });
  });
});

describe("mergeExtraction — Record-of-arrays unions KEYS, never concatenates arrays", () => {
  it("keeps the base's array untouched for a key both sides declare", () => {
    const base = baseExtraction({
      classAncestors: { User: ["ApplicationRecord"] },
      classPrependedAncestors: { User: ["Auditable"] },
      callbackParams: { "User#each": [0] },
    });
    const merged = mergeExtraction(base, {
      classAncestors: { User: ["WRONG"], Post: ["ApplicationRecord"] },
      classPrependedAncestors: { User: ["WRONG"], Post: ["Auditable"] },
      callbackParams: { "User#each": [1], "Post#map": [0] },
    });
    expect(merged.classAncestors).toEqual({
      User: ["ApplicationRecord"],
      Post: ["ApplicationRecord"],
    });
    expect(merged.classPrependedAncestors).toEqual({
      User: ["Auditable"],
      Post: ["Auditable"],
    });
    expect(merged.callbackParams).toEqual({
      "User#each": [0],
      "Post#map": [0],
    });
  });
});

describe("mergeExtraction — chunks merge by symbolId", () => {
  it("concatenates calls on the matching chunk, base first", () => {
    const base = baseExtraction({
      chunks: [chunk("User#save", { calls: [call("persist", 3)] })],
    });
    const merged = mergeExtraction(base, {
      chunks: [chunk("User#save", { calls: [call("audit", 5)] })],
    });
    expect(merged.chunks).toHaveLength(1);
    expect(merged.chunks[0].calls.map((c) => c.member)).toEqual(["persist", "audit"]);
  });

  it("retains prototype-named local bindings as own sorted timelines through repeated merges", () => {
    const base = baseExtraction({
      chunks: [
        chunk("User#save", {
          localBindings: JSON.parse('{"toString":[{"line":10,"type":"BaseType"}]}'),
          callResultBindings: JSON.parse('{"constructor":[{"line":10,"callee":"BaseCall"}]}'),
        }),
      ],
    });
    const partial = {
      chunks: [
        chunk("User#save", {
          localBindings: JSON.parse(
            '{"constructor":[{"line":4,"type":"PassType"}],"toString":[{"line":2,"type":"Earlier"}],"__proto__":[{"line":7,"type":"ProtoType"}]}',
          ),
          callResultBindings: JSON.parse(
            '{"constructor":[{"line":2,"callee":"EarlierCall"}],"__proto__":[{"line":6,"callee":"ProtoCall"}]}',
          ),
        }),
      ],
    };
    const merged = mergeExtraction(base, partial);
    const [bindings] = merged.chunks;
    expect(bindings.localBindings?.constructor).toEqual([{ line: 4, type: "PassType" }]);
    expect(bindings.localBindings?.toString).toEqual([
      { line: 2, type: "Earlier" },
      { line: 10, type: "BaseType" },
    ]);
    expect(bindings.localBindings?.["__proto__"]).toEqual([{ line: 7, type: "ProtoType" }]);
    expect(bindings.callResultBindings?.constructor).toEqual([
      { line: 2, callee: "EarlierCall" },
      { line: 10, callee: "BaseCall" },
    ]);
    expect(bindings.callResultBindings?.["__proto__"]).toEqual([{ line: 6, callee: "ProtoCall" }]);
    expect(Object.keys(bindings.localBindings ?? {}).sort()).toEqual(["__proto__", "constructor", "toString"]);
    expect([null, Object.prototype]).toContain(Object.getPrototypeOf(bindings.localBindings));
    expect([null, Object.prototype]).toContain(Object.getPrototypeOf(bindings.callResultBindings));
    expect(base.chunks[0].localBindings?.toString).toEqual([{ line: 10, type: "BaseType" }]);
    expect(base.chunks[0].callResultBindings?.constructor).toEqual([{ line: 10, callee: "BaseCall" }]);
    expect(partial.chunks[0].localBindings?.toString).toEqual([{ line: 2, type: "Earlier" }]);
    expect(mergeExtraction(merged, partial).chunks[0].localBindings?.constructor).toEqual([
      { line: 4, type: "PassType" },
      { line: 4, type: "PassType" },
    ]);
  });

  it("unions localBindings per variable and re-sorts a shared variable by line", () => {
    const base = baseExtraction({
      chunks: [
        chunk("User#save", {
          localBindings: { acct: [{ line: 10, type: "Account" }] },
        }),
      ],
    });
    const merged = mergeExtraction(base, {
      chunks: [
        chunk("User#save", {
          localBindings: {
            acct: [{ line: 2, type: "Draft" }],
            firm: [{ line: 4, type: "Firm" }],
          },
        }),
      ],
    });
    expect(merged.chunks[0].localBindings?.acct).toEqual([
      { line: 2, type: "Draft" },
      { line: 10, type: "Account" },
    ]);
    expect(merged.chunks[0].localBindings?.firm).toEqual([{ line: 4, type: "Firm" }]);
  });

  it("keeps the base's binding for a localCallBindings key both sides declare", () => {
    const base = baseExtraction({
      chunks: [chunk("User#save", { localCallBindings: { engine: "New" } })],
    });
    const merged = mergeExtraction(base, {
      chunks: [
        chunk("User#save", {
          localCallBindings: { engine: "WRONG", other: "Build" },
        }),
      ],
    });
    expect(merged.chunks[0].localCallBindings).toEqual({
      engine: "New",
      other: "Build",
    });
  });

  it("unions assignedLocals as a set, base order first (bd tea-rags-mcp-m99j1.1.57)", () => {
    const base = baseExtraction({ chunks: [chunk("User#save", { assignedLocals: ["client", "loader"] })] });
    const merged = mergeExtraction(base, { chunks: [chunk("User#save", { assignedLocals: ["loader", "factor"] })] });
    expect(merged.chunks[0].assignedLocals).toEqual(["client", "loader", "factor"]);
  });

  it("unions localAssignmentLines per name, ascending (bd tea-rags-mcp-2m83f.43)", () => {
    const base = baseExtraction({ chunks: [chunk("User#save", { localAssignmentLines: { r: [3, 7], a: [4] } })] });
    const merged = mergeExtraction(base, {
      chunks: [chunk("User#save", { localAssignmentLines: { r: [5, 7], b: [6] } })],
    });
    expect(merged.chunks[0].localAssignmentLines).toEqual({ r: [3, 5, 7], a: [4], b: [6] });
  });

  it("keeps the base's chunk scalars and lets a pass FILL one the base left absent", () => {
    const base = baseExtraction({
      chunks: [
        chunk("User#save", {
          startLine: 3,
          endLine: 9,
          visibility: "private",
          acceptsBlock: false,
        }),
      ],
    });
    const merged = mergeExtraction(base, {
      chunks: [
        chunk("User#save", {
          scope: ["WRONG"],
          startLine: 99,
          endLine: 99,
          visibility: "public",
          acceptsBlock: true,
          arity: { minRequired: 1, maxPositional: 2, hasSplat: false },
          kwargs: { required: ["id"], optional: [], hasSplat: false },
          paramNames: ["id"],
          isAbstractStub: true,
        }),
      ],
    });
    const [only] = merged.chunks;
    expect(only.scope).toEqual(["User"]);
    expect(only.startLine).toBe(3);
    expect(only.endLine).toBe(9);
    expect(only.visibility).toBe("private");
    expect(only.acceptsBlock).toBe(false);
    expect(only.arity).toEqual({
      minRequired: 1,
      maxPositional: 2,
      hasSplat: false,
    });
    expect(only.kwargs).toEqual({
      required: ["id"],
      optional: [],
      hasSplat: false,
    });
    expect(only.paramNames).toEqual(["id"]);
    expect(only.isAbstractStub).toBe(true);
  });

  it("keeps the walker's symbol kind and lets a pass fill one the walker left absent (bd tea-rags-mcp-vi0wx)", () => {
    const base = baseExtraction({
      chunks: [chunk("User", { symbolKind: "class" }), chunk("User#save")],
    });
    const merged = mergeExtraction(base, {
      chunks: [chunk("User", { symbolKind: "module" }), chunk("User#save", { symbolKind: "method" })],
    });
    expect(merged.chunks.map((c) => c.symbolKind)).toEqual(["class", "method"]);
  });

  it("appends a synthesized chunk whose symbolId the base does not carry, after the base chunks", () => {
    const base = baseExtraction({ chunks: [chunk("User#save")] });
    const merged = mergeExtraction(base, {
      chunks: [chunk("User#posts"), chunk("User#agents")],
    });
    expect(merged.chunks.map((c) => c.symbolId)).toEqual(["User#save", "User#posts", "User#agents"]);
  });
});

describe("mergeExtraction — purity", () => {
  it("returns a NEW object and leaves the base untouched", () => {
    const base = baseExtraction({
      chunks: [chunk("User#save", { calls: [call("persist", 3)] })],
    });
    const snapshot = JSON.stringify(base);
    const merged = mergeExtraction(base, {
      imports: [{ importText: "zeitwerk:Post", startLine: 4 }],
      chunks: [chunk("User#save", { calls: [call("audit", 5)] })],
    });
    expect(merged).not.toBe(base);
    expect(JSON.stringify(base)).toBe(snapshot);
  });
});

describe("mergeExtraction — the rulebook is exhaustive by construction", () => {
  it("rejects a rulebook that omits a channel", () => {
    // @ts-expect-error — a rulebook missing every channel but relPath is incomplete
    const incomplete: ExtractionMergeRulebook<FileExtraction> = {
      relPath: (base) => base,
    };
    expect(incomplete).toBeDefined();
  });

  it("rejects a partial carrying a channel FileExtraction does not declare", () => {
    expect(() =>
      // @ts-expect-error — `bogusChannel` is not a FileExtraction channel
      mergeExtraction(baseExtraction(), { bogusChannel: 1 }),
    ).not.toThrow();
  });
});

it("merges cast-only return facts from a facet without replacing the base declaration (m99j1.2.7)", () => {
  const base = baseExtraction({ attributeCastReturnTypes: { "A#field": { form: "instance", name: "Original" } } });
  const merged = mergeExtraction(base, {
    attributeCastReturnTypes: {
      "A#field": { form: "instance", name: "Replacement" },
      "B#field": { form: "instance", name: "Additional" },
    },
  });
  expect(merged.attributeCastReturnTypes).toEqual({
    "A#field": { form: "instance", name: "Original" },
    "B#field": { form: "instance", name: "Additional" },
  });
});

it("preserves association declaration scopes across extraction passes with base priority (nlgnr)", () => {
  const merged = mergeExtraction(baseExtraction({ associationDeclarationScopes: { "Reader#hub": "Reader" } }), {
    associationDeclarationScopes: { "Reader#hub": "Wrong", "Nested::Reader#hub": "Nested::Reader" },
  });
  expect(merged.associationDeclarationScopes).toEqual({
    "Reader#hub": "Reader",
    "Nested::Reader#hub": "Nested::Reader",
  });
  expect(mergeExtraction(baseExtraction(), {}).associationDeclarationScopes).toBeUndefined();
});

describe("spei3: delegation evidence survives extraction composition", () => {
  it.each([null, "perform"])("preserves the base fact %s against a conflicting pass", (delegatedSelfMember) => {
    const base = baseExtraction({ chunks: [chunk("Entry#call", { delegatedSelfMember })] });
    expect(
      mergeExtraction(base, { chunks: [chunk("Entry#call", { delegatedSelfMember: "other" })] }).chunks[0]
        .delegatedSelfMember,
    ).toBe(delegatedSelfMember);
  });
});

it.each([null, "perform"])("spei3: a pass fills absent delegation evidence with %s", (delegatedSelfMember) => {
  const base = baseExtraction({ chunks: [chunk("Entry#call")] });
  expect(
    mergeExtraction(base, { chunks: [chunk("Entry#call", { delegatedSelfMember })] }).chunks[0].delegatedSelfMember,
  ).toBe(delegatedSelfMember);
});

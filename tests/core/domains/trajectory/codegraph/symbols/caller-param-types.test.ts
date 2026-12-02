/**
 * bd tea-rags-mcp-2m83f.44 — binding caller arguments to callee parameters and
 * the agreement rule that types a parameter from its callers.
 */
import { describe, expect, it } from "vitest";

import type { TypeRef } from "../../../../../../src/core/contracts/types/language.js";
import {
  agreedCallerParamTypes,
  bindCallArgsToParams,
  changedCallerParamTargets,
  foldCallerParamTypes,
} from "../../../../../../src/core/domains/trajectory/codegraph/symbols/caller-param-types.js";

const invoice: TypeRef = { form: "instance", name: "Invoice" };
const client: TypeRef = { form: "instance", name: "Client" };

describe("bindCallArgsToParams (2m83f.44)", () => {
  it("binds positions to the leading required names and keywords by name", () => {
    const bound = bindCallArgsToParams(
      { target: "W#perform", positional: [invoice], argCount: 1, keyword: { firm: client } },
      { positional: ["record"], maxPositional: 1, keywords: ["firm"] },
    );
    expect(bound).toEqual(
      new Map([
        ["record", invoice],
        ["firm", client],
      ]),
    );
  });

  it("an untypeable argument binds its parameter to null — an untyped caller", () => {
    const bound = bindCallArgsToParams({ target: "W#p", positional: [], argCount: 1 }, { positional: ["record"] });
    expect(bound).toEqual(new Map([["record", null]]));
  });

  it("a positional splat binds no positional parameter", () => {
    const bound = bindCallArgsToParams({ target: "W#p", positional: [] }, { positional: ["record"], keywords: [] });
    expect(bound?.size).toBe(0);
  });

  it("a `**opts` binds no keyword parameter", () => {
    const bound = bindCallArgsToParams(
      { target: "W#p", positional: [], argCount: 0, keyword: { record: invoice }, hasKwargSplat: true },
      { positional: [], keywords: ["record"] },
    );
    expect(bound?.size).toBe(0);
  });

  it("a declared keyword the site does not pass is an untyped caller (its default)", () => {
    const bound = bindCallArgsToParams(
      { target: "W#p", positional: [], argCount: 0 },
      { positional: [], keywords: ["record"] },
    );
    expect(bound).toEqual(new Map([["record", null]]));
  });

  it("a keyword the callee does not declare binds nothing", () => {
    const bound = bindCallArgsToParams(
      { target: "W#p", positional: [], argCount: 0, keyword: { other: invoice } },
      { positional: [], keywords: [] },
    );
    expect(bound?.size).toBe(0);
  });

  it("refuses the whole site when its argument count exceeds the callee's capacity", () => {
    const bound = bindCallArgsToParams(
      { target: "W#p", positional: [invoice, client], argCount: 2 },
      { positional: ["record"], maxPositional: 1, hasRestPositional: false },
    );
    expect(bound).toBeNull();
  });
});

describe("foldCallerParamTypes (2m83f.44)", () => {
  const site = (target: string, type: TypeRef | null) => ({
    target,
    params: new Map<string, TypeRef | null>([["record", type]]),
  });

  it("agreeing typed callers type the parameter", () => {
    const evidence = foldCallerParamTypes([site("W#p", invoice), site("W#p", invoice)]);
    expect(agreedCallerParamTypes(evidence)).toEqual({ "W#p": { record: invoice } });
    expect(evidence["W#p"].record).toMatchObject({ typedCallers: 2, untypedCallers: 0 });
  });

  // bd tea-rags-mcp-m99j1.2.1 — typed callers that disagree used to type
  // nothing. With no untyped caller among them the parameter is their union and
  // dispatches as a cone; one untyped caller may pass a class outside the set,
  // so beside one there is no union to type (no partial unions), and only a
  // class or an instance is an arm.
  it("disagreeing typed callers type the parameter as their union; beside an untyped caller, or with a non-class type, nothing", () => {
    const evidence = foldCallerParamTypes([site("W#p", invoice), site("W#p", client)]);
    expect(agreedCallerParamTypes(evidence)).toEqual({
      "W#p": { record: { form: "union", members: [invoice, client] } },
    });
    expect(evidence["W#p"].record).toMatchObject({ types: [invoice, client], typedCallers: 2, untypedCallers: 0 });

    const partial = foldCallerParamTypes([site("W#p", invoice), site("W#p", client), site("W#p", null)]);
    expect(agreedCallerParamTypes(partial)).toEqual({});
    expect(partial["W#p"].record).toMatchObject({ typedCallers: 2, untypedCallers: 1 });

    const batch: TypeRef = { form: "container", element: invoice };
    const mixed = foldCallerParamTypes([site("W#p", invoice), site("W#p", batch)]);
    expect(agreedCallerParamTypes(mixed)).toEqual({});
    expect(mixed["W#p"].record.types).toEqual([invoice, batch]);
  });

  it("untyped callers do not veto while they do not outnumber the typed ones", () => {
    const evidence = foldCallerParamTypes([site("W#p", invoice), site("W#p", null)]);
    expect(agreedCallerParamTypes(evidence)).toEqual({ "W#p": { record: invoice } });
  });

  // bd tea-rags-mcp-m99j1.2.1 (monolith, 2026-12-01) — callers agreeing on `Object` agree on
  // nothing: every argument is one. Typed, such a parameter sent `result.all_types` into a
  // file-only edge on the project's reopen of Object.
  it("callers that agree on Object type nothing", () => {
    const object: TypeRef = { form: "instance", name: "Object" };
    expect(agreedCallerParamTypes(foldCallerParamTypes([site("W#p", object), site("W#p", object)]))).toEqual({});
    // Beside a caller with a type, an `Object` caller is simply an untyped one.
    expect(agreedCallerParamTypes(foldCallerParamTypes([site("W#p", object), site("W#p", invoice)]))).toEqual({
      "W#p": { record: invoice },
    });
  });

  it("one typed caller among more untyped ones types nothing, and reports them", () => {
    const evidence = foldCallerParamTypes([site("W#p", invoice), site("W#p", null), site("W#p", null)]);
    expect(agreedCallerParamTypes(evidence)).toEqual({});
    expect(evidence["W#p"].record).toMatchObject({ typedCallers: 1, untypedCallers: 2 });
  });

  // bd tea-rags-mcp-1rxqg — a caller forwards a parameter it holds as a union: `filtered_tax_returns(form)`
  // passes on its own `IndexForm | BatchActionForm`. The argument says the callee receives EITHER arm, so
  // it is evidence for each of them and that caller counts once. A union with an arm that is neither a
  // class nor an instance still types nothing, like any non-class type.
  it("a union-typed argument is evidence for each of its arms, from one caller; an open union types nothing", () => {
    const union: TypeRef = { form: "union", members: [invoice, client] };
    const evidence = foldCallerParamTypes([
      { target: "W#p", params: new Map<string, TypeRef | null>([["record", union]]) },
    ]);
    expect(agreedCallerParamTypes(evidence)).toEqual({
      "W#p": { record: { form: "union", members: [invoice, client] } },
    });
    expect(evidence["W#p"].record).toMatchObject({ types: [invoice, client], typedCallers: 1, untypedCallers: 0 });

    // The forwarded union beside a direct caller: every arm, the forwarder once.
    const forwarded = foldCallerParamTypes([
      { target: "W#p", params: new Map<string, TypeRef | null>([["record", union]]) },
      site("W#p", invoice),
    ]);
    expect(agreedCallerParamTypes(forwarded)).toEqual({
      "W#p": { record: { form: "union", members: [invoice, client] } },
    });
    expect(forwarded["W#p"].record).toMatchObject({ types: [invoice, client], typedCallers: 2, untypedCallers: 0 });

    const open: TypeRef = { form: "union", members: [invoice, { form: "container", element: client }] };
    const mixed = foldCallerParamTypes([
      { target: "W#p", params: new Map<string, TypeRef | null>([["record", open]]) },
    ]);
    expect(agreedCallerParamTypes(mixed)).toEqual({});
  });
});

describe("changedCallerParamTargets (2m83f.44)", () => {
  it("names callees whose typed parameters were added, removed or retyped, sorted", () => {
    expect(
      changedCallerParamTargets(
        { "B#p": { record: invoice }, "C#p": { record: invoice }, "D#p": { record: invoice } },
        { "A#p": { record: invoice }, "C#p": { record: client }, "D#p": { record: invoice } },
      ),
    ).toEqual(["A#p", "B#p", "C#p"]);
  });
});

describe("redundant caller votes only with incomplete evidence (58rsl)", () => {
  const base: TypeRef = { form: "instance", name: "Base" };
  const child: TypeRef = { form: "instance", name: "Child" };
  const site = (type: TypeRef | null) => ({
    target: "Reader#perform",
    params: new Map<string, TypeRef | null>([["record", type]]),
  });
  const covers = (_target: string, type: TypeRef, member: TypeRef) => type === base && member === child;

  it("drops a covered vote only for agreement beside an untyped caller, keeping raw evidence", () => {
    const evidence = foldCallerParamTypes([site(base), site(child), site(null)], covers);
    expect(evidence["Reader#perform"]?.record).toEqual({
      types: [base, child],
      typedCallers: 2,
      untypedCallers: 1,
      agreed: base,
    });
  });
  it("all callers typed keeps ALL votes, covered or not", () => {
    expect(foldCallerParamTypes([site(base), site(child)], covers)["Reader#perform"]?.record.agreed).toEqual({
      form: "union",
      members: [base, child],
    });
  });
  it("without coverage, including Python, the incomplete union remains unagreed", () => {
    expect(
      foldCallerParamTypes([site(base), site(child), site(null)])["Reader#perform"]?.record.agreed,
    ).toBeUndefined();
  });
  it("covered votes do not bypass the existing untyped-caller bound", () => {
    expect(
      foldCallerParamTypes([site(base), site(child), site(null), site(null), site(null)], covers)["Reader#perform"]
        ?.record.agreed,
    ).toBeUndefined();
  });
});

describe("declaration identity at the vote boundary (nlgnr)", () => {
  const site = (name: string | null) => ({
    target: "Reader#initialize",
    params: new Map<string, TypeRef | null>([["record", name === null ? null : { form: "instance", name }]]),
  });
  it.each([
    ["Firm", 4],
    ["User", 5],
  ] as const)("canonical %s declarations count callers without splitting their one vote", (name, count) => {
    const evidence = foldCallerParamTypes([...Array.from({ length: count }, () => site(name)), site(null)]);
    expect(evidence["Reader#initialize"].record).toEqual({
      types: [{ form: "instance", name }],
      agreed: { form: "instance", name },
      typedCallers: count,
      untypedCallers: 1,
    });
  });
  it("C3: a root declaration and a nested namesake remain two distinct votes", () => {
    const evidence = foldCallerParamTypes([site("Firm"), site("Nested::Firm"), site(null)]);
    expect(evidence["Reader#initialize"].record.types).toEqual([
      { form: "instance", name: "Firm" },
      { form: "instance", name: "Nested::Firm" },
    ]);
    expect(evidence["Reader#initialize"].record.agreed).toBeUndefined();
  });
});

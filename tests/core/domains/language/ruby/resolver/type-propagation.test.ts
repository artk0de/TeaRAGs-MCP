import { describe, expect, it } from "vitest";

import type { CallContext } from "../../../../../../src/core/contracts/types/codegraph.js";
import { gemfileGemNames } from "../../../../../../src/core/domains/language/ruby/gemfile.js";
import {
  boundCallReturnType,
  returnTypeOf,
  typeOfReceiver,
} from "../../../../../../src/core/domains/language/ruby/resolver/strategies/type-propagation.js";
import { InMemoryGlobalSymbolTable } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

const emptyCtx = (over: Partial<CallContext> = {}): CallContext => ({
  callerFile: "app/caller.rb",
  callerScope: [],
  imports: [],
  symbolTable: new InMemoryGlobalSymbolTable(),
  ...over,
});

it("keeps declared and inferred single ivar types ahead of caller unions (58rsl)", () => {
  const context = emptyCtx({
    callerScope: ["Reader"],
    classFieldUnionTypes: {
      Reader: {
        "@item": {
          form: "union",
          members: [
            { form: "instance", name: "A" },
            { form: "instance", name: "B" },
          ],
        },
      },
    },
    classFieldTypes: { Reader: { "@item": "Inferred" } },
  });
  expect(typeOfReceiver("@item", 5, context)).toEqual({ form: "instance", name: "Inferred" });
  context.ivarTypes = { Reader: { "@item": "Declared" } };
  expect(typeOfReceiver("@item", 5, context)).toEqual({ form: "instance", name: "Declared" });
});

// ── Local-binding resolution ────────────────────────────────────────────────

describe("typeOfReceiver — local var instance binding", () => {
  it("returns instance form when var=ClassName.new binding exists at or before atLine", () => {
    const ctx = emptyCtx({
      localBindings: {
        user: [{ line: 5, type: "User", valueKind: "instance" }],
      },
    });
    expect(typeOfReceiver("user", 10, ctx)).toEqual({ form: "instance", name: "User" });
  });

  it("defaults valueKind to instance when absent", () => {
    const ctx = emptyCtx({
      localBindings: {
        post: [{ line: 3, type: "Post" }],
      },
    });
    expect(typeOfReceiver("post", 5, ctx)).toEqual({ form: "instance", name: "Post" });
  });

  it("returns class form when var=ClassName binding has valueKind=class", () => {
    const ctx = emptyCtx({
      localBindings: {
        klass: [{ line: 2, type: "User", valueKind: "class" }],
      },
    });
    expect(typeOfReceiver("klass", 4, ctx)).toEqual({ form: "class", name: "User" });
  });

  it("returns undefined when binding exists only AFTER atLine", () => {
    const ctx = emptyCtx({
      localBindings: {
        user: [{ line: 20, type: "User" }],
      },
    });
    expect(typeOfReceiver("user", 10, ctx)).toBeUndefined();
  });

  it("returns undefined when receiver has no binding", () => {
    const ctx = emptyCtx({ localBindings: {} });
    expect(typeOfReceiver("unbound", 10, ctx)).toBeUndefined();
  });
});

// ── Nullary self-call receiver (bd tea-rags-mcp-pr7fu) ──────────────────────
//
// Ruby has no implicit local declaration, so an identifier in receiver position
// that the walker never bound cannot be a variable — `current_client.foo` is a
// zero-arg method call on self or an ancestor, and its return fact types the
// receiver exactly as a local binding would.

describe("typeOfReceiver — nullary self-call receiver (pr7fu)", () => {
  // bd tea-rags-mcp-qbc8x — `current(id).client_access_right`: the receiver is the same
  // self-call WITH an argument; the argument cannot change the declared return type.
  it("types a self-call WITH arguments from the same fact (qbc8x)", () => {
    const ctx = emptyCtx({
      callerScope: ["TaxPreparation::Directories", "SafeUpdate"],
      structuredReturnTypes: {
        "TaxPreparation::Directories::SafeUpdate#current": { form: "instance", name: "DocDir" },
      },
    });
    expect(typeOfReceiver("current(id)", 75, ctx)).toEqual({ form: "instance", name: "DocDir" });
    expect(typeOfReceiver("current(id)", 75, ctx)).toEqual(typeOfReceiver("current", 75, ctx));
  });

  it("leaves a self-call with arguments untyped where no fact and no namesake class answer (qbc8x)", () => {
    const ctx = emptyCtx({ callerScope: ["TaxPreparation::Directories", "SafeUpdate"] });
    expect(typeOfReceiver("fetch_somewhere(id)", 75, ctx)).toBeUndefined();
  });

  it("types an unbound receiver from the fact on the caller's own class", () => {
    const ctx = emptyCtx({
      callerScope: ["Firm", "Panel"],
      structuredReturnTypes: { "Firm::Panel#current_client": { form: "instance", name: "Client" } },
    });
    expect(typeOfReceiver("current_client", 12, ctx)).toEqual({ form: "instance", name: "Client" });
  });

  it("inherits the fact from an ancestor when the caller's class declares none", () => {
    const ctx = emptyCtx({
      callerScope: ["Firm::Panel"],
      classAncestors: { "Firm::Panel": ["Authenticated"] },
      structuredReturnTypes: { "Authenticated#current_client": { form: "instance", name: "Client" } },
    });
    expect(typeOfReceiver("current_client", 12, ctx)).toEqual({ form: "instance", name: "Client" });
  });

  it("picks the MRO-NEAREST fact when two ancestors declare different return types", () => {
    // bd tea-rags-mcp-uuux9 — this used to resolve to SILENCE, because the flat
    // `classAncestors` list gave no defensible way to rank the two. The
    // linearization does: `include Authenticated; include Impersonatable` puts
    // Impersonatable NEARER, so its fact is the one the call actually reaches.
    const ctx = emptyCtx({
      callerScope: ["Firm::Panel"],
      classAncestors: { "Firm::Panel": ["Authenticated", "Impersonatable"] },
      structuredReturnTypes: {
        "Authenticated#current_client": { form: "instance", name: "Client" },
        "Impersonatable#current_client": { form: "instance", name: "Employee" },
      },
    });
    expect(typeOfReceiver("current_client", 12, ctx)).toEqual({ form: "instance", name: "Employee" });
  });

  it("prefers an INCLUDED module's fact over the superclass's (uuux9)", () => {
    const ctx = emptyCtx({
      callerScope: ["Firm::Panel"],
      classAncestors: { "Firm::Panel": ["BasePanel", "Impersonatable"] },
      classExtends: { "Firm::Panel": "BasePanel" },
      structuredReturnTypes: {
        "BasePanel#current_client": { form: "instance", name: "Client" },
        "Impersonatable#current_client": { form: "instance", name: "Employee" },
      },
    });
    expect(typeOfReceiver("current_client", 12, ctx)).toEqual({ form: "instance", name: "Employee" });
  });

  it("reaches a TRANSITIVE ancestor's fact (uuux9)", () => {
    // module Impersonatable; include Sessioned — the fact two hops up was
    // invisible while only the DIRECT ancestor list was consulted.
    const ctx = emptyCtx({
      callerScope: ["Firm::Panel"],
      classAncestors: { "Firm::Panel": ["Impersonatable"], Impersonatable: ["Sessioned"] },
      structuredReturnTypes: { "Sessioned#current_client": { form: "instance", name: "Client" } },
    });
    expect(typeOfReceiver("current_client", 12, ctx)).toEqual({ form: "instance", name: "Client" });
  });

  it("lets a PREPENDED module shadow the caller's own class (uuux9)", () => {
    // `prepend Impersonatable` inserts BEFORE the class in Ruby's MRO, so its
    // definition is the one that runs.
    const ctx = emptyCtx({
      callerScope: ["Firm::Panel"],
      classPrependedAncestors: { "Firm::Panel": ["Impersonatable"] },
      structuredReturnTypes: {
        "Firm::Panel#current_client": { form: "instance", name: "Client" },
        "Impersonatable#current_client": { form: "instance", name: "Employee" },
      },
    });
    expect(typeOfReceiver("current_client", 12, ctx)).toEqual({ form: "instance", name: "Employee" });
  });

  it("the caller's OWN class shadows a disagreeing ancestor (Ruby's rule)", () => {
    const ctx = emptyCtx({
      callerScope: ["Firm::Panel"],
      classAncestors: { "Firm::Panel": ["Authenticated"] },
      structuredReturnTypes: {
        "Firm::Panel#current_client": { form: "instance", name: "Owner" },
        "Authenticated#current_client": { form: "instance", name: "Client" },
      },
    });
    expect(typeOfReceiver("current_client", 12, ctx)).toEqual({ form: "instance", name: "Owner" });
  });

  it("a real local binding still wins — the nullary path is the FALLBACK", () => {
    const ctx = emptyCtx({
      callerScope: ["Firm::Panel"],
      localBindings: { current_client: [{ line: 3, type: "Employee" }] },
      structuredReturnTypes: { "Firm::Panel#current_client": { form: "instance", name: "Client" } },
    });
    expect(typeOfReceiver("current_client", 12, ctx)).toEqual({ form: "instance", name: "Employee" });
  });

  it("threads a CHAIN whose head is a nullary receiver", () => {
    const ctx = emptyCtx({
      callerScope: ["Firm::Panel"],
      structuredReturnTypes: { "Firm::Panel#current_client": { form: "instance", name: "Client" } },
      associationTypes: { Client: { firm: "Firm" } },
    });
    expect(typeOfReceiver("current_client.firm", 12, ctx)).toEqual({ form: "instance", name: "Firm" });
  });

  it("keeps `self` and `super` unanswered — they are keywords, not members", () => {
    const ctx = emptyCtx({
      callerScope: ["Firm::Panel"],
      structuredReturnTypes: {
        "Firm::Panel#self": { form: "instance", name: "Bogus" },
        "Firm::Panel#super": { form: "instance", name: "Bogus" },
      },
    });
    expect(typeOfReceiver("self", 12, ctx)).toBeUndefined();
    expect(typeOfReceiver("super", 12, ctx)).toBeUndefined();
  });

  it("stays silent for an unbound receiver no owner declares", () => {
    const ctx = emptyCtx({ callerScope: ["Firm::Panel"] });
    expect(typeOfReceiver("whatever", 12, ctx)).toBeUndefined();
  });

  it("stays silent at a call site with no enclosing class", () => {
    const ctx = emptyCtx({
      structuredReturnTypes: { "#current_client": { form: "instance", name: "Client" } },
    });
    expect(typeOfReceiver("current_client", 12, ctx)).toBeUndefined();
  });
});

// ── Devise scoped receiver (bd tea-rags-mcp-adx5p.9) ────────────────────────
//
// Devise defines `current_<scope>` per declared scope, and the scope names its
// model — `current_user` is a `User`. Nothing in the file declares the method,
// so the fact channels above are all empty; the catalogue's gem-gated receiver
// prefix supplies the convention, and the symbol table gates it on the model
// actually existing in the project.

describe("typeOfReceiver — devise scoped receiver (adx5p.9)", () => {
  const gemfile = 'gem "rails"\ngem "devise"\n';

  /** A symbol table holding class definitions for `names`. */
  const tableWith = (...names: string[]): InMemoryGlobalSymbolTable => {
    const table = new InMemoryGlobalSymbolTable();
    for (const name of names) {
      table.upsertFile(`app/models/${name.toLowerCase()}.rb`, [
        { symbolId: name, fqName: name, shortName: name, relPath: `app/models/${name.toLowerCase()}.rb`, scope: [] },
      ]);
    }
    return table;
  };

  it("types `current_user` as an instance of the scope's model", () => {
    const ctx = emptyCtx({
      callerScope: ["PostsController"],
      declaredDependencies: gemfileGemNames(gemfile),
      symbolTable: tableWith("User"),
    });
    expect(typeOfReceiver("current_user", 12, ctx)).toEqual({ form: "instance", name: "User" });
  });

  it("camelizes a multi-word scope (`current_admin_user` → AdminUser)", () => {
    const ctx = emptyCtx({
      callerScope: ["Admin::BaseController"],
      declaredDependencies: gemfileGemNames(gemfile),
      symbolTable: tableWith("AdminUser"),
    });
    expect(typeOfReceiver("current_admin_user", 3, ctx)).toEqual({ form: "instance", name: "AdminUser" });
  });

  it("stays SILENT when the derived model is not a class the project defines", () => {
    const ctx = emptyCtx({
      callerScope: ["PostsController"],
      declaredDependencies: gemfileGemNames(gemfile),
      symbolTable: tableWith("User"),
    });
    expect(typeOfReceiver("current_tenant", 12, ctx)).toBeUndefined();
  });

  it("stays SILENT when the project does not declare devise (no misfire on a same-named method)", () => {
    const ctx = emptyCtx({
      callerScope: ["PostsController"],
      declaredDependencies: gemfileGemNames('gem "rails"\n'),
      symbolTable: tableWith("User"),
    });
    expect(typeOfReceiver("current_user", 12, ctx)).toBeUndefined();
  });

  it("a DECLARED fact on the caller's own class wins over the convention", () => {
    const ctx = emptyCtx({
      callerScope: ["PostsController"],
      declaredDependencies: gemfileGemNames(gemfile),
      symbolTable: tableWith("User", "Impersonation"),
      structuredReturnTypes: { "PostsController#current_user": { form: "instance", name: "Impersonation" } },
    });
    expect(typeOfReceiver("current_user", 12, ctx)).toEqual({ form: "instance", name: "Impersonation" });
  });

  it("threads a CHAIN whose head is a devise scoped receiver", () => {
    const ctx = emptyCtx({
      callerScope: ["PostsController"],
      declaredDependencies: gemfileGemNames(gemfile),
      symbolTable: tableWith("User"),
      associationTypes: { User: { account: "Account" } },
    });
    expect(typeOfReceiver("current_user.account", 12, ctx)).toEqual({ form: "instance", name: "Account" });
  });

  it("a real local binding still wins — the convention is the LAST fallback", () => {
    const ctx = emptyCtx({
      callerScope: ["PostsController"],
      declaredDependencies: gemfileGemNames(gemfile),
      symbolTable: tableWith("User", "Employee"),
      localBindings: { current_user: [{ line: 3, type: "Employee" }] },
    });
    expect(typeOfReceiver("current_user", 12, ctx)).toEqual({ form: "instance", name: "Employee" });
  });
});

// ── Const.new-chain head seed (rvw34 gap b) ──────────────────────────────────

describe("typeOfReceiver — Const.new-chain head seed (rvw34 gap b)", () => {
  it("seeds Const.new as an instance of Const", () => {
    expect(typeOfReceiver("PostStatusService.new", 1, emptyCtx())).toEqual({
      form: "instance",
      name: "PostStatusService",
    });
  });

  it("seeds Const.new(args) (strips trailing arg list)", () => {
    expect(typeOfReceiver("PostStatusService.new(post)", 1, emptyCtx())).toEqual({
      form: "instance",
      name: "PostStatusService",
    });
  });

  it("threads a member after the new-seed via structuredReturnTypes", () => {
    const ctx = emptyCtx({ structuredReturnTypes: { "PostStatusService#call": { form: "instance", name: "Status" } } });
    expect(typeOfReceiver("PostStatusService.new.call", 1, ctx)).toEqual({ form: "instance", name: "Status" });
  });

  it("does NOT type a bare-const head with a non-instance-returning first link", () => {
    expect(typeOfReceiver("Config.value", 1, emptyCtx())).toBeUndefined();
  });

  it("seeds a scoped const head (A::B.new) as instance of A::B", () => {
    expect(typeOfReceiver("Mod::Svc.new", 1, emptyCtx())).toEqual({ form: "instance", name: "Mod::Svc" });
  });
});

// ── Const.instance on a class that includes Singleton ────────────────────────
//
// The stdlib's `Singleton` makes a class answer `instance` with its one instance, as it
// answers `new` with a fresh one. Unread, `ActivityPub::TagManager.instance` typed
// nothing and `uri_for` on it fanned out to `OStatus::TagManager#uri_for` beside the right
// one — three of the 120 `dynamic` edges the probe of the live mastodon graph labelled.

describe("typeOfReceiver — Const.instance on a class that includes Singleton", () => {
  const singleton = { "ActivityPub::TagManager": ["Singleton", "JsonLdHelper", "RoutingHelper"] };

  it("seeds Const.instance as an instance of Const", () => {
    expect(typeOfReceiver("ActivityPub::TagManager.instance", 19, emptyCtx({ classAncestors: singleton }))).toEqual({
      form: "instance",
      name: "ActivityPub::TagManager",
    });
  });

  it("strips an argument list and threads a member after the seed", () => {
    const ctx = emptyCtx({
      classAncestors: singleton,
      structuredReturnTypes: { "ActivityPub::TagManager#url_for": { form: "instance", name: "String" } },
    });
    expect(typeOfReceiver("ActivityPub::TagManager.instance.url_for(target)", 3, ctx)).toEqual({
      form: "instance",
      name: "String",
    });
  });

  it("reads the module through a superclass", () => {
    const ctx = emptyCtx({
      classAncestors: { "OStatus::TagManager": ["BaseTagManager"], BaseTagManager: ["Singleton"] },
    });
    expect(typeOfReceiver("OStatus::TagManager.instance", 1, ctx)).toEqual({
      form: "instance",
      name: "OStatus::TagManager",
    });
  });

  it("leaves Const.instance untyped where the class does not include it", () => {
    expect(
      typeOfReceiver("Config.instance", 1, emptyCtx({ classAncestors: { Config: ["Callable"] } })),
    ).toBeUndefined();
    expect(typeOfReceiver("Config.instance", 1, emptyCtx())).toBeUndefined();
  });

  it("a declared return of the class's own `instance` still wins", () => {
    const ctx = emptyCtx({
      classAncestors: { Registry: ["Singleton"] },
      structuredReturnTypes: { "Registry.instance": { form: "instance", name: "Client" } },
    });
    expect(typeOfReceiver("Registry.instance", 1, ctx)).toEqual({ form: "instance", name: "Client" });
  });
});

// ── Const-rooted CUSTOM-scope chains (bd tea-rags-mcp-6zpds) ─────────────────
//
// `scope :without_deleted` is NOT in the generic AR query vocabulary, so the
// const-head seed can only type `Owner.without_deleted.find(id)` by consulting
// the DECLARED fact the association type source already emits for the scope
// (`structuredReturnTypes["Owner#without_deleted"] → container(Owner)`).
// Declared facts are consulted FIRST; the vocabulary seed stays the fallback.

describe("typeOfReceiver — const head typed by a DECLARED fact (bd tea-rags-mcp-6zpds)", () => {
  const scopeFact = {
    "Owner#without_deleted": { form: "container" as const, element: { form: "instance" as const, name: "Owner" } },
  };

  it("types a chain through a declared custom scope on the root constant", () => {
    const ctx = emptyCtx({ structuredReturnTypes: scopeFact });
    expect(typeOfReceiver("Owner.without_deleted.find(id)", 1, ctx)).toEqual({ form: "instance", name: "Owner" });
  });

  it("types the scope call itself as the declared relation (no terminal finder)", () => {
    const ctx = emptyCtx({ structuredReturnTypes: scopeFact });
    expect(typeOfReceiver("Owner.without_deleted", 1, ctx)).toEqual({
      form: "container",
      element: { form: "instance", name: "Owner" },
    });
  });

  it("reaches a scope declared on an ANCESTOR of the root constant (MRO, no duplication)", () => {
    const ctx = emptyCtx({
      classAncestors: { Owner: ["SoftDeletable"] },
      structuredReturnTypes: {
        "SoftDeletable#without_deleted": { form: "container", element: { form: "instance", name: "Owner" } },
      },
    });
    expect(typeOfReceiver("Owner.without_deleted.find", 1, ctx)).toEqual({ form: "instance", name: "Owner" });
  });

  it("prefers the CLASS-form coordinate for a class receiver, falling back to the instance one", () => {
    // `Svc.call` and `Svc#call` are different methods (bd tea-rags-mcp-8ypeu):
    // a `@!method self.call` fact lands on `Svc.call` and must win for the class
    // receiver without disturbing the instance coordinate.
    const ctx = emptyCtx({
      structuredReturnTypes: {
        "Svc.call": { form: "instance", name: "ServiceResult" },
        "Svc#call": { form: "instance", name: "InstanceOnly" },
      },
    });
    expect(typeOfReceiver("Svc.call(x)", 1, ctx)).toEqual({ form: "instance", name: "ServiceResult" });
  });

  it("still returns undefined for an UNDECLARED method on a constant (no heuristic)", () => {
    const ctx = emptyCtx({ structuredReturnTypes: scopeFact });
    expect(typeOfReceiver("Owner.mystery_scope.find(id)", 1, ctx)).toBeUndefined();
  });

  it("leaves the generic vocabulary seed unchanged when no fact is declared", () => {
    expect(typeOfReceiver("PostStatusService.new.call", 1, emptyCtx())).toBeUndefined();
    expect(typeOfReceiver("PostStatusService.new", 1, emptyCtx())).toEqual({
      form: "instance",
      name: "PostStatusService",
    });
  });
});

// ── @ivar resolution ─────────────────────────────────────────────────────────

describe("typeOfReceiver — @ivar via classFieldTypes", () => {
  it("resolves @ivar from classFieldTypes when ivarTypes is absent", () => {
    const ctx = emptyCtx({
      callerScope: ["AccountsController"],
      classFieldTypes: {
        AccountsController: { "@account": "Account" },
      },
    });
    expect(typeOfReceiver("@account", 10, ctx)).toEqual({ form: "instance", name: "Account" });
  });

  it("returns undefined when callerScope is empty (no enclosing class key)", () => {
    const ctx = emptyCtx({
      callerScope: [],
      classFieldTypes: {
        AccountsController: { "@account": "Account" },
      },
    });
    expect(typeOfReceiver("@account", 10, ctx)).toBeUndefined();
  });

  it("returns undefined when ivar not recorded in classFieldTypes", () => {
    const ctx = emptyCtx({
      callerScope: ["SomeClass"],
      classFieldTypes: { SomeClass: { "@other": "Other" } },
    });
    expect(typeOfReceiver("@missing", 10, ctx)).toBeUndefined();
  });
});

describe("typeOfReceiver — @ivar with ivarTypes wins over classFieldTypes", () => {
  it("prefers ivarTypes over classFieldTypes when both present", () => {
    const ctx = emptyCtx({
      callerScope: ["PostsController"],
      classFieldTypes: {
        PostsController: { "@post": "OldPost" },
      },
      ivarTypes: {
        PostsController: { "@post": "NewPost" },
      },
    });
    expect(typeOfReceiver("@post", 10, ctx)).toEqual({ form: "instance", name: "NewPost" });
  });

  it("falls back to classFieldTypes when ivarTypes has no entry for the ivar", () => {
    const ctx = emptyCtx({
      callerScope: ["PostsController"],
      classFieldTypes: {
        PostsController: { "@post": "Post" },
      },
      ivarTypes: {
        PostsController: { "@other": "Other" },
      },
    });
    expect(typeOfReceiver("@post", 10, ctx)).toEqual({ form: "instance", name: "Post" });
  });
});

// ── Dotted chain receiver ────────────────────────────────────────────────────

describe("typeOfReceiver — dotted chain receiver deferred to Task 1.4", () => {
  it("returns undefined for a.b (Task 1.4 adds threading)", () => {
    const ctx = emptyCtx();
    expect(typeOfReceiver("a.b", 10, ctx)).toBeUndefined();
  });

  it("returns undefined for deeply chained receiver", () => {
    const ctx = emptyCtx();
    expect(typeOfReceiver("a.b.c", 10, ctx)).toBeUndefined();
  });
});

// ── Constants / self / super / unknown ───────────────────────────────────────

describe("typeOfReceiver — non-propagatable receiver forms", () => {
  it("returns undefined for a capitalized constant", () => {
    expect(typeOfReceiver("User", 10, emptyCtx())).toBeUndefined();
  });

  it("returns undefined for self", () => {
    expect(typeOfReceiver("self", 10, emptyCtx())).toBeUndefined();
  });

  it("returns undefined for super", () => {
    expect(typeOfReceiver("super", 10, emptyCtx())).toBeUndefined();
  });

  it("returns undefined for index-access receiver arr[0]", () => {
    expect(typeOfReceiver("arr[0]", 10, emptyCtx())).toBeUndefined();
  });
});

// ── returnTypeOf — the ONE return-type authority (j9xpf) ─────────────────────

describe("returnTypeOf — channel precedence and receiver-form scoping", () => {
  it("the structured fact at the exact coordinate wins", () => {
    const ctx = emptyCtx({ structuredReturnTypes: { "Svc#call": { form: "instance", name: "Result" } } });
    expect(returnTypeOf({ form: "class", name: "Svc" }, "call", ctx)).toEqual({ form: "instance", name: "Result" });
  });

  it("falls back to an inherited fact through the ancestor MRO", () => {
    const ctx = emptyCtx({
      classAncestors: { Svc: ["KindOfService"] },
      structuredReturnTypes: { "KindOfService#call": { form: "instance", name: "Result" } },
    });
    expect(returnTypeOf({ form: "class", name: "Svc" }, "call", ctx)).toEqual({ form: "instance", name: "Result" });
  });

  it("a Rails association accessor types an INSTANCE receiver", () => {
    const ctx = emptyCtx({ associationTypes: { Client: { firm: "Firm" } } });
    expect(returnTypeOf({ form: "instance", name: "Client" }, "firm", ctx)).toEqual({ form: "instance", name: "Firm" });
  });

  it("a Rails association accessor does NOT type a CLASS receiver — `belongs_to` defines an instance method", () => {
    const ctx = emptyCtx({
      associationTypes: { Client: { firm: "Firm" } },
      functionReturnTypes: { firm: "FirmScope" },
    });
    // Must fall through to the flat channel, not borrow the instance accessor.
    expect(returnTypeOf({ form: "class", name: "Client" }, "firm", ctx)).toEqual({
      form: "instance",
      name: "FirmScope",
    });
  });

  it("returns undefined when no channel knows the member", () => {
    expect(returnTypeOf({ form: "class", name: "Svc" }, "call", emptyCtx())).toBeUndefined();
  });
});

describe("boundCallReturnType — the localCallBindings channel (j9xpf)", () => {
  it("SCOPE-QUALIFIED binding resolves through the scoped channels", () => {
    const ctx = emptyCtx({
      localCallBindings: { result: "Billing::Create.call" },
      classAncestors: { "Billing::Create": ["KindOfService"] },
      structuredReturnTypes: { "KindOfService#call": { form: "instance", name: "Result" } },
    });
    expect(boundCallReturnType("result", ctx)).toEqual({ form: "instance", name: "Result" });
  });

  it("BARE binding still reads the flat, project-wide map (unchanged)", () => {
    const ctx = emptyCtx({ localCallBindings: { x: "fetch" }, functionReturnTypes: { fetch: "HttpResponse" } });
    expect(boundCallReturnType("x", ctx)).toEqual({ form: "instance", name: "HttpResponse" });
  });

  it("returns undefined for a receiver with no call binding", () => {
    expect(boundCallReturnType("x", emptyCtx())).toBeUndefined();
  });
});

// ── The flat map's ambiguity gate (bd tea-rags-mcp-h4hxh) ────────────────────
//
// `functionReturnTypes` is keyed by BARE method name with no owning class, so a
// single `# @return [Response]` on one helper types every same-named method in
// the corpus. On taxdome the map's most collided keys are the ones every Rails
// codebase reuses — `data` (244 defs), `client` (219), `authorize`, `call`.
// The fact is only trustworthy when the corpus cannot disagree about which
// method it describes: at most ONE definition of that short name.

/** Symbol table declaring `defs` definitions that all share `shortName`. */
const tableWithDefs = (shortName: string, defs: number): InMemoryGlobalSymbolTable => {
  const table = new InMemoryGlobalSymbolTable();
  for (let i = 0; i < defs; i++) {
    const relPath = `app/models/owner_${i}.rb`;
    table.upsertFile(relPath, [
      {
        symbolId: `Owner${i}#${shortName}`,
        fqName: `Owner${i}#${shortName}`,
        shortName,
        relPath,
        scope: [`Owner${i}`],
      },
    ]);
  }
  return table;
};

describe("returnTypeOf — the flat map answers only for an unambiguous member (h4hxh)", () => {
  it("SKIPS the flat fact when the corpus defines the member on more than one class", () => {
    const ctx = emptyCtx({
      functionReturnTypes: { authorize: "Response" },
      symbolTable: tableWithDefs("authorize", 5),
    });
    expect(returnTypeOf({ form: "class", name: "ClientPolicy" }, "authorize", ctx)).toBeUndefined();
  });

  it("APPLIES the flat fact when the member has exactly one definition corpus-wide", () => {
    const ctx = emptyCtx({
      functionReturnTypes: { build_widget: "Widget" },
      symbolTable: tableWithDefs("build_widget", 1),
    });
    expect(returnTypeOf({ form: "class", name: "Factory" }, "build_widget", ctx)).toEqual({
      form: "instance",
      name: "Widget",
    });
  });

  it("APPLIES the flat fact when the symbol table knows of no definition at all", () => {
    const ctx = emptyCtx({ functionReturnTypes: { fetch: "HttpResponse" } });
    expect(returnTypeOf({ form: "class", name: "Client" }, "fetch", ctx)).toEqual({
      form: "instance",
      name: "HttpResponse",
    });
  });

  it("an ambiguous member does not block the SCOPED channels above it", () => {
    const ctx = emptyCtx({
      structuredReturnTypes: { "ClientPolicy#authorize": { form: "instance", name: "Verdict" } },
      functionReturnTypes: { authorize: "Response" },
      symbolTable: tableWithDefs("authorize", 5),
    });
    expect(returnTypeOf({ form: "instance", name: "ClientPolicy" }, "authorize", ctx)).toEqual({
      form: "instance",
      name: "Verdict",
    });
  });
});

describe("boundCallReturnType — the bare branch is deliberately NOT gated (h4hxh scope)", () => {
  // The gate exists to stop an owner-less fact from overriding a receiver whose
  // class is already known. A BARE binding has no receiver type at all, so the
  // flat map is not overriding better knowledge — it is the only knowledge, and
  // silencing it there cost 758 edges on taxdome that no oracle can convict
  // one by one. The scope boundary is a measured decision, so it is pinned.
  it("still answers for a bare binding even when the method name is multiply defined", () => {
    const ctx = emptyCtx({
      localCallBindings: { row: "data" },
      functionReturnTypes: { data: "Data" },
      symbolTable: tableWithDefs("data", 244),
    });
    expect(boundCallReturnType("row", ctx)).toEqual({ form: "instance", name: "Data" });
  });

  it("a SCOPE-QUALIFIED binding does obey the gate — its receiver class is known", () => {
    const ctx = emptyCtx({
      localCallBindings: { verdict: "ClientPolicy.authorize" },
      functionReturnTypes: { authorize: "Response" },
      symbolTable: tableWithDefs("authorize", 5),
    });
    expect(boundCallReturnType("verdict", ctx)).toBeUndefined();
  });
});

// ── A written receiver typed with a MODULE (bd tea-rags-mcp-82c5q) ───────────────────────
//
// Once the caller pass typed the parameter, `@actor` was an `Actor` — the concern — whose own
// chain declares no `firm`; the typed receiver decided "nothing" and `firm = @actor.firm` lost
// `Firm#clients`. A module's members live on its includers; where they agree, that is the type.

describe("boundCallReturnType — a written receiver typed with a MODULE reads its includers", () => {
  const firm = { form: "instance", name: "Firm" } as const;
  const table = new InMemoryGlobalSymbolTable();
  table.upsertFile("lib/concerns/actor.rb", [
    {
      symbolId: "Actor",
      fqName: "Actor",
      shortName: "Actor",
      relPath: "lib/concerns/actor.rb",
      scope: [],
      symbolKind: "module",
    },
  ]);
  // `firm` is multiply defined, so the flat map's `firm` may not answer for a known receiver.
  table.upsertFile("app/models/user.rb", [
    { symbolId: "User#firm", fqName: "User#firm", shortName: "firm", relPath: "app/models/user.rb", scope: ["User"] },
    {
      symbolId: "Employee#firm",
      fqName: "Employee#firm",
      shortName: "firm",
      relPath: "app/models/user.rb",
      scope: ["Employee"],
    },
  ]);
  const ctxWith = (facts: Record<string, { form: "instance"; name: string }>, flat?: string): CallContext =>
    emptyCtx({
      callerScope: ["Crm::Clients::GetAvailable"],
      localCallBindings: { firm: "firm" },
      callResultBindings: { firm: [{ line: 28, callee: "@actor.firm" }] },
      ivarTypes: { "Crm::Clients::GetAvailable": { "@actor": "Actor" } },
      symbolTable: table,
      includedBy: { Actor: Object.keys(facts).map((key) => key.split("#")[0] ?? "") },
      structuredReturnTypes: facts,
      functionReturnTypes: flat === undefined ? {} : { firm: flat },
    });

  it("every includer declaring the member agrees — that type", () => {
    expect(boundCallReturnType("firm", ctxWith({ "User#firm": firm, "Employee#firm": firm }))).toEqual(firm);
  });

  it("an includer that declares nothing is no disagreement", () => {
    expect(
      boundCallReturnType(
        "firm",
        emptyCtx({
          callerScope: ["Crm::Clients::GetAvailable"],
          localCallBindings: { firm: "firm" },
          callResultBindings: { firm: [{ line: 28, callee: "@actor.firm" }] },
          ivarTypes: { "Crm::Clients::GetAvailable": { "@actor": "Actor" } },
          symbolTable: table,
          includedBy: { Actor: ["User", "Owner"] },
          structuredReturnTypes: { "User#firm": firm },
        }),
      ),
    ).toEqual(firm);
  });

  it("includers that disagree type nothing, and the flat map does not step in", () => {
    const facts = {
      "User#firm": firm,
      "Employee#firm": { form: "instance" as const, name: "Employee" },
    };
    expect(boundCallReturnType("firm", ctxWith(facts, "Firm"))).toBeUndefined();
  });

  it("the flat map stays out even where the includers agree", () => {
    const facts = { "User#firm": firm, "Employee#firm": { form: "instance" as const, name: "Employee" } };
    expect(boundCallReturnType("firm", ctxWith(facts, "Firm"))).toBeUndefined();
    expect(boundCallReturnType("firm", ctxWith({ "Employee#firm": facts["Employee#firm"] }, "Firm"))).toEqual(
      facts["Employee#firm"],
    );
  });
});

// ── Owner-qualified facts narrow the bare branch (bd tea-rags-mcp-rwv3o) ─────
//
// A BARE binding (`row = data(…)`) has no receiver, but it is not context-free:
// the call dispatches on `self`, so the CALLER's own class and its ancestors are
// the only definitions that can answer it. When one of those coordinates carries
// a return fact, it describes THIS `data`, while the flat map describes whichever
// same-named method the corpus happened to annotate. Owner-qualified first, flat
// map unchanged behind it — the h4hxh close stays intact because nothing is taken
// away when no owner fact exists.

describe("boundCallReturnType — owner-qualified facts win over the flat map (rwv3o)", () => {
  it("reads the fact declared on the CALLER's own class", () => {
    const ctx = emptyCtx({
      callerScope: ["Reports", "Builder"],
      localCallBindings: { row: "data" },
      structuredReturnTypes: { "Reports::Builder#data": { form: "instance", name: "ReportRow" } },
      functionReturnTypes: { data: "Data" },
      symbolTable: tableWithDefs("data", 244),
    });
    expect(boundCallReturnType("row", ctx)).toEqual({ form: "instance", name: "ReportRow" });
  });

  it("inherits the fact from an ancestor when the caller's own class declares none", () => {
    const ctx = emptyCtx({
      callerScope: ["Reports", "Builder"],
      localCallBindings: { row: "data" },
      classAncestors: { "Reports::Builder": ["BaseBuilder"] },
      structuredReturnTypes: { "BaseBuilder#data": { form: "instance", name: "ReportRow" } },
      functionReturnTypes: { data: "Data" },
      symbolTable: tableWithDefs("data", 244),
    });
    expect(boundCallReturnType("row", ctx)).toEqual({ form: "instance", name: "ReportRow" });
  });

  it("answers where the flat map is SILENT — a new receiver type, not a correction", () => {
    const ctx = emptyCtx({
      callerScope: ["Reports", "Builder"],
      localCallBindings: { row: "data" },
      structuredReturnTypes: { "Reports::Builder#data": { form: "instance", name: "ReportRow" } },
    });
    expect(boundCallReturnType("row", ctx)).toEqual({ form: "instance", name: "ReportRow" });
  });

  it("falls back to the flat map when no owner-qualified fact matches", () => {
    const ctx = emptyCtx({
      callerScope: ["Reports", "Builder"],
      localCallBindings: { x: "fetch" },
      structuredReturnTypes: { "Other::Class#fetch": { form: "instance", name: "Wrong" } },
      functionReturnTypes: { fetch: "HttpResponse" },
    });
    expect(boundCallReturnType("x", ctx)).toEqual({ form: "instance", name: "HttpResponse" });
  });

  it("does not read the CLASS-form ('.') coordinate — a bare call dispatches on self", () => {
    const ctx = emptyCtx({
      callerScope: ["Reports", "Builder"],
      localCallBindings: { row: "data" },
      structuredReturnTypes: { "Reports::Builder.data": { form: "instance", name: "DirectiveFiction" } },
      functionReturnTypes: { data: "Data" },
    });
    expect(boundCallReturnType("row", ctx)).toEqual({ form: "instance", name: "Data" });
  });

  it("preserves container / union refs verbatim instead of flattening to a name", () => {
    const ctx = emptyCtx({
      callerScope: ["Reports::Builder"],
      localCallBindings: { rows: "data" },
      structuredReturnTypes: {
        "Reports::Builder#data": { form: "container", element: { form: "instance", name: "ReportRow" } },
      },
      functionReturnTypes: { data: "Data" },
    });
    expect(boundCallReturnType("rows", ctx)).toEqual({
      form: "container",
      element: { form: "instance", name: "ReportRow" },
    });
  });
});

// ── Owner-scoped qualification of an unqualified return fact (bd 7fn5f) ──────
//
// `@return [Payment]` written inside `GettingPaid::RefundHelper` names
// `GettingPaid::Payment` in Ruby — the constant is looked up from the scope the
// annotation was WRITTEN in, not from the top level. The engine stores the name
// verbatim, so a fact whose literal text names nothing the project declares
// derives a fictional receiver type and the call dies there. Qualification runs
// ONLY in that dead case, and only when exactly one nesting prefix survives.

/** Symbol table declaring each fully-qualified name as a class definition. */
const tableWithClasses = (...fqNames: readonly string[]): InMemoryGlobalSymbolTable => {
  const table = new InMemoryGlobalSymbolTable();
  fqNames.forEach((fqName, i) => {
    const relPath = `app/models/klass_${i}.rb`;
    const segments = fqName.split("::");
    table.upsertFile(relPath, [
      {
        symbolId: fqName,
        fqName,
        shortName: segments[segments.length - 1],
        relPath,
        scope: segments.slice(0, -1),
      },
    ]);
  });
  return table;
};

describe("boundCallReturnType — owner-scoped qualification of an unqualified fact (7fn5f)", () => {
  it("qualifies through the SCOPE-QUALIFIED binding's own constant", () => {
    const ctx = emptyCtx({
      localCallBindings: { payment: "GettingPaid::RefundHelper.load" },
      structuredReturnTypes: { "GettingPaid::RefundHelper.load": { form: "instance", name: "Payment" } },
      symbolTable: tableWithClasses("GettingPaid::Payment"),
    });
    expect(boundCallReturnType("payment", ctx)).toEqual({ form: "instance", name: "GettingPaid::Payment" });
  });

  it("qualifies a BARE binding through the CALLER's own scope", () => {
    const ctx = emptyCtx({
      callerScope: ["GettingPaid", "RefundHelper"],
      localCallBindings: { payment: "load_payment" },
      structuredReturnTypes: { "GettingPaid::RefundHelper#load_payment": { form: "instance", name: "Payment" } },
      symbolTable: tableWithClasses("GettingPaid::Payment"),
    });
    expect(boundCallReturnType("payment", ctx)).toEqual({ form: "instance", name: "GettingPaid::Payment" });
  });

  it("qualifies a fact reaching the bare branch through the FLAT map", () => {
    const ctx = emptyCtx({
      callerScope: ["GettingPaid", "RefundHelper"],
      localCallBindings: { payment: "load_payment" },
      functionReturnTypes: { load_payment: "Payment" },
      symbolTable: tableWithClasses("GettingPaid::Payment"),
    });
    expect(boundCallReturnType("payment", ctx)).toEqual({ form: "instance", name: "GettingPaid::Payment" });
  });

  it("walks OUTER nesting prefixes, not just the owner itself", () => {
    const ctx = emptyCtx({
      callerScope: ["GettingPaid", "Proposals", "UpdateBill"],
      localCallBindings: { bill: "load_bill" },
      structuredReturnTypes: {
        "GettingPaid::Proposals::UpdateBill#load_bill": { form: "instance", name: "Bill" },
      },
      symbolTable: tableWithClasses("GettingPaid::Bill"),
    });
    expect(boundCallReturnType("bill", ctx)).toEqual({ form: "instance", name: "GettingPaid::Bill" });
  });

  it("preserves CLASS form on the qualified ref", () => {
    const ctx = emptyCtx({
      callerScope: ["GettingPaid", "RefundHelper"],
      localCallBindings: { klass: "payment_class" },
      structuredReturnTypes: { "GettingPaid::RefundHelper#payment_class": { form: "class", name: "Payment" } },
      symbolTable: tableWithClasses("GettingPaid::Payment"),
    });
    expect(boundCallReturnType("klass", ctx)).toEqual({ form: "class", name: "GettingPaid::Payment" });
  });

  it("leaves a fact whose LITERAL name the project declares untouched", () => {
    const ctx = emptyCtx({
      callerScope: ["GettingPaid", "RefundHelper"],
      localCallBindings: { payment: "load_payment" },
      structuredReturnTypes: { "GettingPaid::RefundHelper#load_payment": { form: "instance", name: "Payment" } },
      symbolTable: tableWithClasses("Payment", "GettingPaid::Payment"),
    });
    expect(boundCallReturnType("payment", ctx)).toEqual({ form: "instance", name: "Payment" });
  });

  it("keeps the literal when TWO nesting prefixes declare the name — never guesses", () => {
    const ctx = emptyCtx({
      callerScope: ["GettingPaid", "Proposals", "UpdateBill"],
      localCallBindings: { result: "run" },
      structuredReturnTypes: { "GettingPaid::Proposals::UpdateBill#run": { form: "instance", name: "Result" } },
      symbolTable: tableWithClasses("GettingPaid::Result", "GettingPaid::Proposals::Result"),
    });
    expect(boundCallReturnType("result", ctx)).toEqual({ form: "instance", name: "Result" });
  });

  it("keeps the literal when NO nesting prefix declares the name", () => {
    const ctx = emptyCtx({
      callerScope: ["Bookkeeping", "QBO", "ApiHelper"],
      localCallBindings: { response: "post" },
      structuredReturnTypes: { "Bookkeeping::QBO::ApiHelper#post": { form: "instance", name: "Faraday::Response" } },
      symbolTable: tableWithClasses("Bookkeeping::Invoice"),
    });
    expect(boundCallReturnType("response", ctx)).toEqual({ form: "instance", name: "Faraday::Response" });
  });

  // Re-pinned (bd tea-rags-mcp-kd3te): a RELATIVE qualified name used to be left as written —
  // a fiction naming nothing — because only unqualified names were read from the scope.
  // `Api::Payment` inside `GettingPaid::RefundHelper` is `GettingPaid::Api::Payment`, as Ruby
  // resolves it, when exactly one nesting prefix declares it.
  it("reads a relative `::`-qualified name from the declaring scope when one prefix declares it", () => {
    const ctx = emptyCtx({
      callerScope: ["GettingPaid", "RefundHelper"],
      localCallBindings: { payment: "load_payment" },
      structuredReturnTypes: { "GettingPaid::RefundHelper#load_payment": { form: "instance", name: "Api::Payment" } },
      symbolTable: tableWithClasses("GettingPaid::Api::Payment"),
    });
    expect(boundCallReturnType("payment", ctx)).toEqual({ form: "instance", name: "GettingPaid::Api::Payment" });
    // No prefix declares it: the fiction is left as written.
    const nowhere = emptyCtx({
      callerScope: ["GettingPaid", "RefundHelper"],
      localCallBindings: { payment: "load_payment" },
      structuredReturnTypes: { "GettingPaid::RefundHelper#load_payment": { form: "instance", name: "Api::Payment" } },
    });
    expect(boundCallReturnType("payment", nowhere)).toEqual({ form: "instance", name: "Api::Payment" });
  });

  it("accepts a class the run knows only through its ANCESTOR map", () => {
    const ctx = emptyCtx({
      callerScope: ["GettingPaid", "RefundHelper"],
      localCallBindings: { payment: "load_payment" },
      structuredReturnTypes: { "GettingPaid::RefundHelper#load_payment": { form: "instance", name: "Payment" } },
      classAncestors: { "GettingPaid::Payment": ["ApplicationRecord"] },
    });
    expect(boundCallReturnType("payment", ctx)).toEqual({ form: "instance", name: "GettingPaid::Payment" });
  });

  it("qualifies nothing when the caller has no enclosing scope", () => {
    const ctx = emptyCtx({
      localCallBindings: { payment: "load_payment" },
      functionReturnTypes: { load_payment: "Payment" },
      symbolTable: tableWithClasses("GettingPaid::Payment"),
    });
    expect(boundCallReturnType("payment", ctx)).toEqual({ form: "instance", name: "Payment" });
  });

  it("leaves a container ref alone — it names no single constant", () => {
    const ctx = emptyCtx({
      callerScope: ["GettingPaid", "RefundHelper"],
      localCallBindings: { payments: "load_payments" },
      structuredReturnTypes: {
        "GettingPaid::RefundHelper#load_payments": {
          form: "container",
          element: { form: "instance", name: "Payment" },
        },
      },
      symbolTable: tableWithClasses("GettingPaid::Payment"),
    });
    expect(boundCallReturnType("payments", ctx)).toEqual({
      form: "container",
      element: { form: "instance", name: "Payment" },
    });
  });
});

// ── Caller-form-aware self-member lookup (bd z5gqv) ──────────────────────────
//
// A bare call binds `self`, and WHICH `self` that is depends on the caller:
// inside `Klass.build` it is the class object, inside `Klass#render` an
// instance. The caller's own symbolId already says which, so a class-method
// caller may read the `.` coordinate an `@!method self.x` directive (or the
// service-entry fold) claims, and an instance-method caller must not. Both keep
// the `#` fallback — that is where every declared fact is keyed today, and the
// 439 live class-method reads on taxdome all land there.

describe("selfMemberReturnType — the caller's form picks the coordinate (z5gqv)", () => {
  it("a CLASS-method caller reads the `.` coordinate first", () => {
    const ctx = emptyCtx({
      callerScope: ["Reports", "Builder"],
      callerSymbolId: "Reports::Builder.build",
      localCallBindings: { row: "data" },
      structuredReturnTypes: {
        "Reports::Builder.data": { form: "instance", name: "ClassLevelRow" },
        "Reports::Builder#data": { form: "instance", name: "InstanceRow" },
      },
    });
    expect(boundCallReturnType("row", ctx)).toEqual({ form: "instance", name: "ClassLevelRow" });
  });

  it("a CLASS-method caller still falls back to `#` when no `.` twin exists", () => {
    const ctx = emptyCtx({
      callerScope: ["Reports", "Builder"],
      callerSymbolId: "Reports::Builder.build",
      localCallBindings: { row: "data" },
      structuredReturnTypes: { "Reports::Builder#data": { form: "instance", name: "InstanceRow" } },
    });
    expect(boundCallReturnType("row", ctx)).toEqual({ form: "instance", name: "InstanceRow" });
  });

  it("an INSTANCE-method caller never reads the `.` coordinate", () => {
    const ctx = emptyCtx({
      callerScope: ["Reports", "Builder"],
      callerSymbolId: "Reports::Builder#render",
      localCallBindings: { row: "data" },
      structuredReturnTypes: { "Reports::Builder.data": { form: "instance", name: "ClassLevelRow" } },
    });
    expect(boundCallReturnType("row", ctx)).toBeUndefined();
  });

  it("a CLASS/MODULE-BODY caller keeps the instance coordinate (no method separator)", () => {
    const ctx = emptyCtx({
      callerScope: ["Reports", "Builder"],
      callerSymbolId: "Reports::Builder",
      localCallBindings: { row: "data" },
      structuredReturnTypes: { "Reports::Builder.data": { form: "instance", name: "ClassLevelRow" } },
    });
    expect(boundCallReturnType("row", ctx)).toBeUndefined();
  });

  it("the `.` coordinate answers from an ANCESTOR for a class-method caller", () => {
    const ctx = emptyCtx({
      callerScope: ["Reports", "Builder"],
      callerSymbolId: "Reports::Builder.build",
      localCallBindings: { row: "data" },
      classAncestors: { "Reports::Builder": ["Reports::BaseBuilder"] },
      structuredReturnTypes: { "Reports::BaseBuilder.data": { form: "instance", name: "ClassLevelRow" } },
    });
    expect(boundCallReturnType("row", ctx)).toEqual({ form: "instance", name: "ClassLevelRow" });
  });

  it("the NEAREST coordinate still wins — an own `#` fact beats an ancestor's `.` one", () => {
    const ctx = emptyCtx({
      callerScope: ["Reports", "Builder"],
      callerSymbolId: "Reports::Builder.build",
      localCallBindings: { row: "data" },
      classAncestors: { "Reports::Builder": ["Reports::BaseBuilder"] },
      structuredReturnTypes: {
        "Reports::Builder#data": { form: "instance", name: "OwnRow" },
        "Reports::BaseBuilder.data": { form: "instance", name: "AncestorRow" },
      },
    });
    expect(boundCallReturnType("row", ctx)).toEqual({ form: "instance", name: "OwnRow" });
  });
});

// ── Call-result locals (bd tea-rags-mcp-m99j1.1.62) ─────────────────────────
//
// A local assigned from a call the walker cannot type carries the callee
// SPELLING in `callResultBindings`; the resolver folds that spelling through the
// same receiver-type chain a written receiver goes through, from the line the
// assignment sits on.

describe("typeOfReceiver — call-result local (m99j1.1.62)", () => {
  it("types a local from the chain its right-hand side spells", () => {
    const ctx = emptyCtx({
      callerScope: ["BulkImportRowService"],
      classFieldTypes: { BulkImportRowService: { "@account": "Account" } },
      associationTypes: { Account: { custom_filters: "CustomFilter" } },
      classAncestors: { CustomFilter: [] },
      callResultBindings: { filter: [{ line: 4, endLine: 4, callee: "@account.custom_filters" }] },
    });
    expect(typeOfReceiver("filter", 6, ctx)).toEqual({ form: "instance", name: "CustomFilter" });
  });

  it("is invisible on its own statement — `x = x.m` reads the PREVIOUS x", () => {
    const ctx = emptyCtx({
      structuredReturnTypes: {
        "Trends::Links#query": { form: "instance", name: "Trends::Query" },
        "Trends::Query#filtered_for": { form: "instance", name: "Trends::Query" },
      },
      localBindings: { links: [{ line: 1, type: "Trends::Links" }] },
      classAncestors: { "Trends::Query": [] },
      callResultBindings: {
        scope: [
          { line: 2, endLine: 2, callee: "links.query" },
          { line: 3, endLine: 3, callee: "scope.filtered_for" },
        ],
      },
    });
    // On line 3 the right-hand side's `scope` is line 2's binding.
    expect(typeOfReceiver("scope", 3, ctx)).toEqual({ form: "instance", name: "Trends::Query" });
    // Below it, line 3's binding folds through line 2's.
    expect(typeOfReceiver("scope", 4, ctx)).toEqual({ form: "instance", name: "Trends::Query" });
    // Above line 2's statement nothing binds it.
    expect(typeOfReceiver("scope", 2, ctx)).toBeUndefined();
  });

  it("declines a fold naming a class the project does not declare, so the older readings still answer", () => {
    // `status = trend.status` where `belongs_to :status` derives `Statu`: a
    // phantom type would DROP the call the naming convention resolved before.
    const ctx = emptyCtx({
      localBindings: { trend: [{ line: 1, type: "StatusTrend" }] },
      associationTypes: { StatusTrend: { status: "Statu" } },
      callResultBindings: { status: [{ line: 2, endLine: 2, callee: "trend.status" }] },
    });
    expect(typeOfReceiver("status", 4, ctx)).toBeUndefined();
  });

  it("stays untyped when any hop of the spelled chain is unknown", () => {
    const ctx = emptyCtx({
      callResultBindings: { result: [{ line: 2, endLine: 2, callee: "client.fetch" }] },
    });
    expect(typeOfReceiver("result", 5, ctx)).toBeUndefined();
  });

  it("a walker-typed local binding still wins over the call-result fold", () => {
    const ctx = emptyCtx({
      localBindings: { user: [{ line: 1, type: "User" }] },
      structuredReturnTypes: { "Admin.me": { form: "instance", name: "Admin" } },
      callResultBindings: { user: [{ line: 3, endLine: 3, callee: "Admin.me" }] },
    });
    expect(typeOfReceiver("user", 5, ctx)).toEqual({ form: "instance", name: "User" });
  });

  it("CODEGRAPH_RB_CALL_RESULT_BINDINGS=0 disables the fold", () => {
    const ctx = emptyCtx({
      localBindings: { links: [{ line: 1, type: "Trends::Links" }] },
      classAncestors: { "Trends::Query": [] },
      structuredReturnTypes: { "Trends::Links#query": { form: "instance", name: "Trends::Query" } },
      callResultBindings: { scope: [{ line: 2, endLine: 2, callee: "links.query" }] },
    });
    process.env.CODEGRAPH_RB_CALL_RESULT_BINDINGS = "0";
    try {
      expect(typeOfReceiver("scope", 4, ctx)).toBeUndefined();
    } finally {
      delete process.env.CODEGRAPH_RB_CALL_RESULT_BINDINGS;
    }
    expect(typeOfReceiver("scope", 4, ctx)).toEqual({ form: "instance", name: "Trends::Query" });
  });
});

// ── Self-copy locals (bd tea-rags-mcp-m99j1.1.91) ───────────────────────────
//
// `app_client = dup` (octokit `Client#as_app`): `dup` / `clone` / `itself`
// return an object of the receiver's own class, so a local bound to one inside
// an instance method of a declared CLASS is an instance of that class. The
// assigned-local gate dropped the fan these locals used to get; typing them
// hands the call to the exact chain instead.

describe("typeOfReceiver — self-copy local (m99j1.1.91)", () => {
  const classTable = (fqName: string, symbolKind: "class" | "module"): InMemoryGlobalSymbolTable => {
    const table = new InMemoryGlobalSymbolTable();
    table.upsertFile("lib/octokit/client.rb", [
      {
        symbolId: fqName,
        fqName,
        shortName: fqName.split("::").pop()!,
        relPath: "lib/octokit/client.rb",
        scope: [],
        symbolKind,
      },
    ]);
    return table;
  };

  it.each(["dup", "clone", "itself"])("types `x = %s` in an instance method as the caller's class", (verb) => {
    const ctx = emptyCtx({
      callerScope: ["Octokit", "Client"],
      callerSymbolId: "Octokit::Client#as_app",
      symbolTable: classTable("Octokit::Client", "class"),
      callResultBindings: { app_client: [{ line: 2, endLine: 2, callee: verb }] },
    });
    expect(typeOfReceiver("app_client", 3, ctx)).toEqual({ form: "instance", name: "Octokit::Client" });
  });

  it("types `x = dup` in a singleton method as the class object", () => {
    const ctx = emptyCtx({
      callerScope: ["Octokit", "Client"],
      callerSymbolId: "Octokit::Client.build",
      symbolTable: classTable("Octokit::Client", "class"),
      callResultBindings: { copy: [{ line: 2, endLine: 2, callee: "dup" }] },
    });
    expect(typeOfReceiver("copy", 3, ctx)).toEqual({ form: "class", name: "Octokit::Client" });
  });

  it("declines inside a MODULE — self there is an unknown includer", () => {
    const ctx = emptyCtx({
      callerScope: ["Octokit", "Configurable"],
      callerSymbolId: "Octokit::Configurable#reset!",
      symbolTable: classTable("Octokit::Configurable", "module"),
      callResultBindings: { copy: [{ line: 2, endLine: 2, callee: "dup" }] },
    });
    expect(typeOfReceiver("copy", 3, ctx)).toBeUndefined();
  });

  it("declines outside a method (class body / top level)", () => {
    const ctx = emptyCtx({
      callerScope: [],
      callerSymbolId: "Octokit::Client",
      symbolTable: classTable("Octokit::Client", "class"),
      callResultBindings: { copy: [{ line: 2, endLine: 2, callee: "dup" }] },
    });
    expect(typeOfReceiver("copy", 3, ctx)).toBeUndefined();
  });

  it("lets a DECLARED `dup` return fact on the caller's MRO win", () => {
    const ctx = emptyCtx({
      callerScope: ["Octokit", "Client"],
      callerSymbolId: "Octokit::Client#as_app",
      symbolTable: classTable("Octokit::Client", "class"),
      structuredReturnTypes: { "Octokit::Client#dup": { form: "instance", name: "Octokit::Client" } },
      callResultBindings: { app_client: [{ line: 2, endLine: 2, callee: "dup" }] },
    });
    expect(typeOfReceiver("app_client", 3, ctx)).toEqual({ form: "instance", name: "Octokit::Client" });
  });
});

// ── AR relation chain heads (bd tea-rags-mcp-2m83f.32.3) ────────────────────

describe("typeOfReceiver — AR relation chain head", () => {
  const relationOf = (name: string) => ({ form: "container", element: { form: "instance", name } }) as const;
  const modelCtx = (over: Partial<CallContext> = {}): CallContext => {
    const symbolTable = new InMemoryGlobalSymbolTable();
    symbolTable.upsertFile("lib/concerns/soft_deletable.rb", [
      {
        symbolId: "SoftDeletable",
        fqName: "SoftDeletable",
        shortName: "SoftDeletable",
        relPath: "lib/concerns/soft_deletable.rb",
        scope: [],
        symbolKind: "module",
      },
    ]);
    return emptyCtx({
      symbolTable,
      classAncestors: { Firm: ["ApplicationRecord", "SoftDeletable"], ApplicationRecord: ["ActiveRecord::Base"] },
      structuredReturnTypes: { "SoftDeletable#without_deleted": relationOf("SoftDeletable") },
      ...over,
    });
  };

  it("a query method on an AR model is a relation of it", () => {
    expect(typeOfReceiver("Firm.select(1)", 3, modelCtx())).toEqual(relationOf("Firm"));
  });

  it("a root-anchored head names the same constant", () => {
    expect(typeOfReceiver("::Firm.where(id: 1)", 3, modelCtx())).toEqual(relationOf("Firm"));
  });

  it("a concern's scope on a model ranges over the model, through a query-method hop too", () => {
    expect(typeOfReceiver("Firm.without_deleted", 3, modelCtx())).toEqual(relationOf("Firm"));
    expect(typeOfReceiver("Firm.where(id: 1).without_deleted", 3, modelCtx())).toEqual(relationOf("Firm"));
  });

  it("a query method on a class that is no AR model stays untyped", () => {
    expect(typeOfReceiver("Report.select(1)", 3, modelCtx())).toBeUndefined();
  });
});

/**
 * bd tea-rags-mcp-kd3te — a fact's class spelled RELATIVE to the scope it was written
 * in (`attribute :display_conditions, Question::Condition.to_type` inside
 * `TaxPreparation::OrganizerTemplate::Question`). Left relative, the chain's constant
 * lookup fell to the Zeitwerk convention and found `Section::Condition`.
 */
describe("returnTypeOf — a relative class name reads from the declaring scope (kd3te)", () => {
  const condition = "TaxPreparation::OrganizerTemplate::Question::Condition";
  const ctx = emptyCtx({
    callerScope: ["TaxPreparation::OrganizerTemplates::VersionsHelper"],
    callerSymbolId: "TaxPreparation::OrganizerTemplates::VersionsHelper#answers_for",
    structuredReturnTypes: {
      "TaxPreparation::OrganizerTemplate::Question#display_conditions": {
        form: "instance",
        name: "Question::Condition",
      },
    },
  });
  ctx.symbolTable.upsertFile("app/models/tax_preparation/organizer_template/question/condition.rb", [
    {
      symbolId: condition,
      fqName: condition,
      shortName: "Condition",
      relPath: "app/models/tax_preparation/organizer_template/question/condition.rb",
      scope: ["TaxPreparation", "OrganizerTemplate", "Question", "Condition"],
    },
    {
      symbolId: `${condition}#answers`,
      fqName: `${condition}#answers`,
      shortName: "answers",
      relPath: "app/models/tax_preparation/organizer_template/question/condition.rb",
      scope: ["TaxPreparation", "OrganizerTemplate", "Question", "Condition"],
    },
  ]);
  const section = "TaxPreparation::OrganizerTemplate::Section::Condition";
  ctx.symbolTable.upsertFile("app/models/tax_preparation/organizer_template/section/condition.rb", [
    {
      symbolId: section,
      fqName: section,
      shortName: "Condition",
      relPath: "app/models/tax_preparation/organizer_template/section/condition.rb",
      scope: ["TaxPreparation", "OrganizerTemplate", "Section", "Condition"],
    },
    {
      symbolId: `${section}#answers`,
      fqName: `${section}#answers`,
      shortName: "answers",
      relPath: "app/models/tax_preparation/organizer_template/section/condition.rb",
      scope: ["TaxPreparation", "OrganizerTemplate", "Section", "Condition"],
    },
  ]);

  it("qualifies `Question::Condition` written on `…::Question` by the declaring scope", () => {
    expect(
      returnTypeOf(
        { form: "instance", name: "TaxPreparation::OrganizerTemplate::Question" },
        "display_conditions",
        ctx,
      ),
    ).toEqual({
      form: "instance",
      name: condition,
    });
  });

  it("the next hop then resolves on that class, not on the Zeitwerk namesake", () => {
    expect(typeOfReceiver("display_conditions.answers", 44, ctx)).toBeUndefined();
    const local: CallContext = {
      ...ctx,
      localBindings: { display_conditions: [{ line: 43, type: condition }] },
    };
    expect(typeOfReceiver("display_conditions", 44, local)).toEqual({ form: "instance", name: condition });
  });
});

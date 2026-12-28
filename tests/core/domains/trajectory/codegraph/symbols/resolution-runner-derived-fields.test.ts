/**
 * The class fields derived for the whole run reach every file's resolver
 * underneath the file's own field types. The derived map is as large as the
 * project, so handing it over must not cost a pass over it per file
 * (bd tea-rags-mcp-pb435).
 */
import { describe, expect, it } from "vitest";

import { identifierEntry } from "../../../../../../src/core/contracts/identifier-record.js";
import type {
  CallContext,
  FileExtraction,
  GlobalSymbolTable,
} from "../../../../../../src/core/contracts/types/codegraph.js";
import type { LanguageFactoryDescriptor } from "../../../../../../src/core/contracts/types/language.js";
import { CallEdgeResolutionRunner } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/resolution-runner.js";
import { CodegraphRunState } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/run-state.js";

type FieldMap = Record<string, Record<string, string>>;

const extractionOf = (relPath: string, classFieldTypes?: FieldMap): FileExtraction => ({
  relPath,
  language: "ruby",
  fileScope: [],
  imports: [],
  ...(classFieldTypes && { classFieldTypes }),
  chunks: [
    {
      symbolId: "Caller#run",
      scope: ["Caller"],
      startLine: 1,
      calls: [{ callText: "@firm.save", receiver: "@firm", member: "save", startLine: 2 }],
    },
  ],
});

/** The field map the resolver sees for each file, all resolved in one run. */
function fieldTypesSeen(derived: FieldMap, files: readonly FileExtraction[]): CallContext["classFieldTypes"][] {
  const seen: CallContext["classFieldTypes"][] = [];
  const languageFactory = {
    supported: () => ["ruby"],
    create: () => ({
      resolver: {
        resolve: (_call: unknown, ctx: CallContext) => {
          seen.push(ctx.classFieldTypes);
          return null;
        },
      },
    }),
  } as unknown as LanguageFactoryDescriptor;
  const state = new CodegraphRunState();
  state.derivedClassFieldTypes = derived;
  const runner = new CallEdgeResolutionRunner(languageFactory, state);
  const symbolTable = { lookup: () => [], lookupByShortName: () => [] } as unknown as GlobalSymbolTable;
  for (const file of files) runner.resolve(file, symbolTable);
  return seen;
}

describe("derived class fields in the resolver's context", () => {
  it("lets the file's own type win field by field and keeps the rest of the class", () => {
    const [seen] = fieldTypesSeen({ Caller: { "@firm": "Derived", "@user": "User" }, Other: { "@x": "X" } }, [
      extractionOf("a.rb", { Caller: { "@firm": "Firm" }, Local: { "@y": "Y" } }),
    ]);
    expect(seen).toEqual({
      Caller: { "@firm": "Firm", "@user": "User" },
      Local: { "@y": "Y" },
      Other: { "@x": "X" },
    });
  });

  it("answers an enumeration with every class, own and derived, once each", () => {
    const [seen] = fieldTypesSeen({ Caller: { "@user": "User" }, Other: { "@x": "X" } }, [
      extractionOf("a.rb", { Local: { "@y": "Y" }, Caller: { "@firm": "Firm" } }),
    ]);
    expect(Object.keys(seen ?? {})).toEqual(["Local", "Caller", "Other"]);
    expect(Object.values(seen ?? {}).some((fields) => fields["@x"] !== undefined)).toBe(true);
  });

  it("hands over the file's own map when the run derived nothing", () => {
    const own = { Caller: { "@firm": "Firm" } };
    expect(fieldTypesSeen({}, [extractionOf("a.rb", own)])[0]).toBe(own);
    expect(fieldTypesSeen({}, [extractionOf("a.rb")])[0]).toBeUndefined();
  });

  it("does not carry one file's field types into another file or into the run's map", () => {
    const derived: FieldMap = { Caller: { "@user": "User" } };
    const own = { Caller: { "@firm": "Firm" } };
    const [first, second] = fieldTypesSeen(derived, [extractionOf("a.rb", own), extractionOf("b.rb")]);
    expect(first).toEqual({ Caller: { "@user": "User", "@firm": "Firm" } });
    expect(second).toEqual({ Caller: { "@user": "User" } });
    expect(derived).toEqual({ Caller: { "@user": "User" } });
    expect(own).toEqual({ Caller: { "@firm": "Firm" } });
  });

  it("does not enumerate the derived classes again for each file", () => {
    let enumerations = 0;
    const derived = new Proxy<FieldMap>(
      { Caller: { "@user": "User" }, Other: { "@x": "X" } },
      {
        ownKeys: (target) => {
          enumerations++;
          return Reflect.ownKeys(target);
        },
      },
    );

    const seen = fieldTypesSeen(
      derived,
      Array.from({ length: 20 }, (_, index) => extractionOf(`file_${index}.rb`, { Caller: { "@firm": "Firm" } })),
    );

    expect(seen).toHaveLength(20);
    for (const fields of seen) {
      expect(identifierEntry(fields, "Caller")).toEqual({ "@user": "User", "@firm": "Firm" });
      expect(identifierEntry(fields, "Other")).toEqual({ "@x": "X" });
      expect(identifierEntry(fields, "Absent")).toBeUndefined();
    }
    expect(enumerations).toBeLessThanOrEqual(1);
  });
});

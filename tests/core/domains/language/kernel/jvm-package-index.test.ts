/**
 * The nested types a file inherits (bd tea-rags-mcp-d9z2r.2). Supertypes are
 * known by simple name, so a project where every file nests a `Builder` gives
 * that name one shape per file.
 */
import { describe, expect, it } from "vitest";

import type { PackageDeclarationFact } from "../../../../../src/core/contracts/types/codegraph.js";
import { JvmPackageIndex } from "../../../../../src/core/domains/language/kernel/jvm-package-index.js";

const shape = (
  name: string,
  supertypeNames: string[],
  nestedTypeNames: string[] = [],
): NonNullable<PackageDeclarationFact["typeShapes"]>[number] => ({ name, supertypeNames, nestedTypeNames });

describe("JvmPackageIndex#inheritsTypeName", () => {
  it("follows supertypes of supertypes, also around a cycle and past an answered name", () => {
    const index = new JvmPackageIndex({
      "Base.java": { packageName: "p", names: [], typeShapes: [shape("Base", ["Root"], ["Entry"])] },
      "Root.java": { packageName: "p", names: [], typeShapes: [shape("Root", ["Base"], ["Node"])] },
      "Leaf.java": { packageName: "p", names: [], typeShapes: [shape("Leaf", ["Base"])] },
      "Twig.java": { packageName: "p", names: [], typeShapes: [shape("Twig", ["Leaf"], ["Own"])] },
    });
    expect(["Entry", "Node", "Own"].map((name) => index.inheritsTypeName("Leaf.java", name))).toEqual([
      true,
      true,
      false,
    ]);
    expect(["Entry", "Node", "Own"].map((name) => index.inheritsTypeName("Twig.java", name))).toEqual([
      true,
      true,
      false,
    ]);
    expect(index.inheritsTypeName("Unknown.java", "Entry")).toBe(false);
  });

  it("reads each shape of a name many files share once, not once per file", () => {
    let reads = 0;
    const files = Array.from({ length: 200 }, (_, i) => `M${i}.java`);
    const facts = files.map((relPath, i): [string, PackageDeclarationFact] => {
      const builder = {
        name: "Builder",
        supertypeNames: ["Builder", `MessageOrBuilder${i}`],
        get nestedTypeNames(): string[] {
          reads++;
          return [];
        },
      };
      return [
        relPath,
        { packageName: "p", names: [], typeShapes: [shape(`M${i}`, ["Message"], ["Builder"]), builder] },
      ];
    });
    const index = new JvmPackageIndex(Object.fromEntries(facts));
    for (const relPath of files) index.inheritsTypeName(relPath, "Entry");
    expect(reads).toBe(files.length);
  });
});

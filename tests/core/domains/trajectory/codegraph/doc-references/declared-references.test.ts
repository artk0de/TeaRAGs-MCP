/**
 * References a page declares in frontmatter (bd tea-rags-mcp-ltqx3.7): exact
 * paths and symbol ids, never guessed; what does not resolve is broken.
 */
import { describe, expect, it } from "vitest";

import type { DocSection } from "../../../../../../src/core/contracts/types/doc-section-splitter.js";
import {
  createDocReferenceResolver,
  docSectionTargets,
  encodeDocTargetKey,
  extractSectionReferences,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";

const heard: string[] = [];
const resolver = createDocReferenceResolver({
  symbols: [
    { symbolId: "Hot", shortName: "Hot", relPath: "src/presets/hot.ts" },
    { symbolId: "Hot#run", shortName: "run", relPath: "src/presets/hot.ts" },
    { symbolId: "main", shortName: "main", relPath: "src/a.ts" },
    { symbolId: "main", shortName: "main", relPath: "src/b.ts" },
  ],
  filePaths: ["src/presets/deep/cold.ts", "src/presets/README.md", "src/presetsother/x.ts", "website/docs/p.md"],
  onResolutionKey: (key) => heard.push(key),
});

const unit = (targets: string[], invalid: string[] = []): DocSection => ({
  relPath: "website/docs/p.md",
  headingPath: ["@covers"],
  startLine: 5,
  endLine: 9,
  text: "Prose naming `Hot#run`.",
  codeBinding: { targets, invalid },
});
const extract = (targets: string[], invalid?: string[]) => {
  const section = unit(targets, invalid);
  const { edges, broken } = extractSectionReferences(section, resolver);
  const [stamped] = docSectionTargets(
    [{ section, edges }],
    (p) => !p.endsWith(".md"),
    (_p, id) => (id === "Hot" ? "class" : "method"),
  );
  return { keys: stamped?.targetKeys ?? [], broken: broken.map((b) => b.mention), edges };
};

describe("declared doc references", () => {
  it("reads only the declaration, never the unit's text", () => {
    expect(extract(["src/a.ts"]).keys).toEqual([encodeDocTargetKey({ kind: "file", relPath: "src/a.ts" })]);
  });

  it("resolves a file, a directory, a line range, a type and a member", () => {
    expect(extract(["src/a.ts", "src/presets/", "src/a.ts#L3-L7", "Hot", "Hot#run"])).toMatchObject({
      keys: [
        encodeDocTargetKey({ kind: "file", relPath: "src/a.ts" }),
        encodeDocTargetKey({ kind: "directory", relPath: "src/presets" }),
        encodeDocTargetKey({ kind: "lines", relPath: "src/a.ts", startLine: 3, endLine: 7 }),
        encodeDocTargetKey({ kind: "surface", relPath: "src/presets/hot.ts", symbolId: "Hot" }),
        encodeDocTargetKey({ kind: "symbol", relPath: "src/presets/hot.ts", symbolId: "Hot#run" }),
      ],
      broken: [],
    });
  });

  it("expands dir/** to every file and level below, and hears the listing", () => {
    heard.length = 0;
    const { keys, broken } = extract(["src/presets/**"]);
    expect(broken).toEqual([]);
    expect([...keys].sort()).toEqual(
      [
        encodeDocTargetKey({ kind: "directory", relPath: "src/presets" }),
        encodeDocTargetKey({ kind: "directory", relPath: "src/presets/deep" }),
        encodeDocTargetKey({ kind: "file", relPath: "src/presets/deep/cold.ts" }),
        encodeDocTargetKey({ kind: "file", relPath: "src/presets/hot.ts" }),
      ].sort(),
    );
    expect(heard).toContain("tree\u0000src/presets");
  });

  it("requires a file for a symbol id defined in several files", () => {
    expect(extract(["main"])).toMatchObject({ keys: [], broken: ["main"] });
    expect(extract(["src/b.ts#main"]).keys).toEqual([
      encodeDocTargetKey({ kind: "symbol", relPath: "src/b.ts", symbolId: "main" }),
    ]);
  });

  it("never guesses: abbreviations, unknown names, other globs and unreadable entries are broken", () => {
    const entries = ["presets/hot.ts", "run", "Gone", "src/**/*.ts", "src/none/**", "src/a.ts#Gone"];
    expect(extract(entries, ["Heading"])).toMatchObject({ keys: [], broken: ["Heading", ...entries] });
  });

  it("hears codeFree only for a page that declares no code", () => {
    heard.length = 0;
    extract(["src/a.ts"]);
    extract([], ["covers"]);
    expect(heard.some((key) => key.startsWith("codeFree"))).toBe(false);
    extract([]);
    expect(heard).toContain("codeFree\u0000website/docs/p.md");
  });

  it("stores a reference outside the tracked text but does not stamp it", () => {
    const section: DocSection = {
      relPath: "website/docs/p.md",
      headingPath: ["T"],
      startLine: 1,
      endLine: 3,
      text: "Names `Hot#run` and [a](src/a.ts).",
      trackedText: "and [a](src/a.ts).",
    };
    const { edges } = extractSectionReferences(section, resolver);
    expect(edges).toHaveLength(2);
    expect(docSectionTargets([{ section, edges }], () => true)[0]?.targetKeys).toEqual([
      encodeDocTargetKey({ kind: "file", relPath: "src/a.ts" }),
    ]);
  });
});

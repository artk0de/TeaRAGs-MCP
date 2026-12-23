/**
 * The miss classifier's `noInProjectDef` question, asked of the facade the
 * resolution runner reads (bd tea-rags-mcp-329tb.1). A call whose only namesake
 * no edge of the language can reach is not a miss.
 */
import { describe, expect, it } from "vitest";

import type { CallContext, SymbolDefinitionKind } from "../../../../src/core/contracts/types/codegraph.js";
import { LanguageFactory } from "../../../../src/core/domains/language/factory.js";
import { InMemoryGlobalSymbolTable } from "../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

async function answer(language: string, namesakePath: string, symbolKind: SymbolDefinitionKind = "function") {
  const symbolTable = new InMemoryGlobalSymbolTable();
  symbolTable.upsertFile(namesakePath, [
    { symbolId: "deploy", fqName: "deploy", shortName: "deploy", relPath: namesakePath, scope: [], symbolKind },
  ]);
  const ctx: CallContext = { callerFile: "caller", callerScope: [], imports: [], symbolTable };
  const { resolver } = (await LanguageFactory.preloaded()).create(language);
  return resolver?.hasInProjectDefinition?.(
    { callText: "deploy()", receiver: null, member: "deploy", startLine: 1 },
    ctx,
  );
}

describe("hasInProjectDefinition", () => {
  it.each(["java", "kotlin", "bash"])("%s: a TypeScript namesake is no definition", async (language) => {
    expect(await answer(language, "web/deploy.ts")).toBe(false);
  });

  it.each([
    ["java", "Deploy.java"],
    ["java", "Deploy.kt"],
    ["kotlin", "Deploy.kt"],
    ["kotlin", "build.gradle.kts"],
    ["kotlin", "Deploy.java"],
    ["bash", "deploy.sh"],
    ["bash", "deploy.bash"],
  ])("%s: a definition in %s counts", async (language, namesakePath) => {
    expect(await answer(language, namesakePath)).toBe(true);
  });

  it("does not count a kind the language cannot call", async () => {
    expect(await answer("kotlin", "Deploy.kt", "interface")).toBe(false);
  });
});

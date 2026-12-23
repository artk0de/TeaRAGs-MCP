import { extname, relative } from "node:path";

import { RELATIVE_PATH_EXACT_KEY } from "../../../contracts/relative-path-exact.js";
import { TEST_CHUNK_TYPES } from "../../../contracts/types/chunker.js";
import type { PayloadBuilder } from "../../../contracts/types/provider.js";
import type { RecipePayload } from "../../../contracts/types/recipe.js";
import { detectTestFile } from "./test-detection.js";

export class StaticPayloadBuilder implements PayloadBuilder {
  buildPayload(
    chunk: { content: string; startLine: number; endLine: number; metadata: Record<string, unknown> },
    codebasePath: string,
  ): Record<string, unknown> {
    const m = chunk.metadata;
    const filePath = m.filePath as string;
    const methodLines = m.methodLines as number | undefined;
    const payload: Record<string, unknown> = {
      content: chunk.content,
      contentSize: chunk.content.length,
      relativePath: relative(codebasePath, filePath),
      startLine: chunk.startLine,
      endLine: chunk.endLine,
      fileExtension: extname(filePath),
      language: m.language,
      codebasePath,
      chunkIndex: m.chunkIndex,
    };
    // The keyword-indexed twin path-membership filters match (bd
    // tea-rags-mcp-ejio7); not a payload signal descriptor — see the contract.
    payload[RELATIVE_PATH_EXACT_KEY] = payload.relativePath;
    if (m.name) payload.name = m.name;
    if (m.chunkType) payload.chunkType = m.chunkType;
    if (m.parentSymbolId) payload.parentSymbolId = m.parentSymbolId;
    if (m.parentType) payload.parentType = m.parentType;
    if (m.symbolId) payload.symbolId = m.symbolId;
    if (m.isDocumentation) payload.isDocumentation = m.isDocumentation;
    const relativePath = payload.relativePath as string;
    const language = m.language as string;
    // A test chunk inside a production file (Rust #[cfg(test)], Vitest
    // in-source) is test code even though its file is not a test file.
    const isTestChunk = typeof m.chunkType === "string" && TEST_CHUNK_TYPES.has(m.chunkType);
    if (detectTestFile(relativePath, language, codebasePath) || isTestChunk) payload.isTest = true;
    const imports = m.imports as string[] | undefined;
    if (imports?.length) payload.imports = imports;
    const headingPath = m.headingPath as { depth: number; text: string }[] | undefined;
    if (headingPath?.length) payload.headingPath = headingPath;
    const navigation = m.navigation as { prevSymbolId?: string; nextSymbolId?: string } | undefined;
    if (navigation) payload.navigation = navigation;
    // Test-chunk links (bd tea-rags-mcp-5xpq4): a setup chunk's member scope
    // spans and row counts, which explore hydrates examples from, and the
    // members a packed chunk answers find_symbol for. Why they are not
    // payload signal descriptors: `domains/explore/CLAUDE.md`.
    const scopeLineRanges = m.scopeLineRanges as { start: number; end: number }[] | undefined;
    if (scopeLineRanges?.length) payload.scopeLineRanges = scopeLineRanges;
    const memberRowCounts = m.memberRowCounts as number[] | undefined;
    if (memberRowCounts?.length) payload.memberRowCounts = memberRowCounts;
    const memberSymbolIds = m.memberSymbolIds as string[] | undefined;
    if (memberSymbolIds?.length) payload.memberSymbolIds = memberSymbolIds;
    // An example pack's own line range per member (bd tea-rags-mcp-g5i0a):
    // find_symbol answers one member with that member's lines.
    const memberLineRanges = m.memberLineRanges as { start: number; end: number }[] | undefined;
    if (memberLineRanges?.length) payload.memberLineRanges = memberLineRanges;
    // One recipe per point of a recipes collection (bd tea-rags-mcp-hyp8y). Not
    // a payload signal descriptor: descriptors are the whole build's, so one
    // for this key would report schema drift on every index without recipes.
    const recipe = m.recipe as RecipePayload | undefined;
    if (recipe) payload.recipe = recipe;
    if (methodLines) {
      payload.methodLines = methodLines;
    }
    // Symbol mass (chunker post-pass). memberCount rides one chunk per
    // container; the file-scoped fields are flat on every code chunk. Zero
    // carries no ranking information and stats ignore non-positive values —
    // omit it.
    const memberCount = m.memberCount as number | undefined;
    if (memberCount) payload.memberCount = memberCount;
    const moduleLines = m.moduleLines as number | undefined;
    if (moduleLines) payload.moduleLines = moduleLines;
    const moduleMethodCount = m.moduleMethodCount as number | undefined;
    if (moduleMethodCount) payload.moduleMethodCount = moduleMethodCount;
    // Density: chars per line, dampened for small chunks relative to parent size.
    // Threshold adapts: sqrt(methodLines) for split chunks, sqrt(chunkLines) for standalone.
    const chunkLines = chunk.endLine - chunk.startLine;
    if (chunkLines > 0) {
      const threshold = Math.max(2, Math.ceil(Math.sqrt(methodLines ?? chunkLines)));
      const charsPerLine = chunk.content.length / chunkLines;
      const dampening = Math.min(1, chunkLines / threshold);
      payload.methodDensity = Math.round(charsPerLine * dampening);
    }
    return payload;
  }
}

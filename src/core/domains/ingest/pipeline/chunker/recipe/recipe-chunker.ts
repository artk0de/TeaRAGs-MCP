/**
 * RecipeChunker — one recipe file is one chunk (bd tea-rags-mcp-hyp8y): the
 * `when` lines and `what` are the embedded content, the parsed frontmatter
 * rides as the `recipe` payload, the body stays in the file.
 *
 * The chunk is addressed as a documentation file: its lines are the whole
 * file's, and it carries an empty heading path, so `assignNavigationAndDocSymbolId`
 * derives a `doc:` id from the path alone — editing the recipe never moves it.
 */

import { basename, extname, relative, sep } from "node:path";

import type { CodeChunk } from "../../../../../types.js";
import { parseRecipe } from "./recipe-format.js";

export class RecipeChunker {
  /** `projectRoot` — what a recipe's area is derived against; absent → the path as given. */
  constructor(private readonly projectRoot?: string) {}

  /** Throws `RecipeFormatError` when the file breaks the recipe format. */
  chunk(source: string, filePath: string, language: string): CodeChunk[] {
    const { payload, embeddingText } = parseRecipe(source, this.relativePathOf(filePath));
    return [
      {
        content: embeddingText,
        startLine: 1,
        endLine: source.replace(/\n$/, "").split("\n").length,
        metadata: {
          filePath,
          language,
          chunkIndex: 0,
          chunkType: "block",
          isDocumentation: true,
          name: basename(filePath, extname(filePath)),
          headingPath: [],
          recipe: payload,
        },
      },
    ];
  }

  private relativePathOf(filePath: string): string {
    if (this.projectRoot === undefined) return filePath;
    return relative(this.projectRoot, filePath).split(sep).join("/");
  }
}

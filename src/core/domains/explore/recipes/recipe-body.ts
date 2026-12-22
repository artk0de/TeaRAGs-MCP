/** The opening `---` block of a recipe file. */
const FRONTMATTER = /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)??---[ \t]*(?:\r?\n|$)/;

/** A recipe file's body: what follows the frontmatter, outer blank lines dropped. */
export function recipeBodyOf(source: string): string {
  return source.replace(FRONTMATTER, "").trim();
}

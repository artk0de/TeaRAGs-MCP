import { readFileSync } from "node:fs";

/**
 * Loader of the recipes measurement fixture (bd tea-rags-mcp-hyp8y.1.7): 40
 * recipes, 120 English intents and their precomputed vectors, so a suite needs
 * no embedding runtime. Model, cell and scaling are recorded in the vector file.
 */

interface EncodedMatrix {
  rows: number;
  data: string;
}

interface VectorFile {
  scale: number;
  dimensions: number;
  intents: EncodedMatrix;
  documents: EncodedMatrix;
  when: EncodedMatrix;
}

export interface FixtureRecipe {
  id: string;
  when: string[];
  what: string;
}

export interface FixtureIntent {
  text: string;
  /** Null when no recipe of the fixture applies. */
  expectedRecipeId: string | null;
}

export interface RecipeFixture {
  recipes: FixtureRecipe[];
  intents: FixtureIntent[];
  /** One row per intent. */
  intentVectors: number[][];
  /** One row per recipe. */
  recipeVectors: number[][];
  /** One row per `when` line, tagged with the recipe that owns it. */
  whenVectors: { recipeIndex: number; vector: number[] }[];
}

const FIXTURE_DIR = new URL("../../fixtures/recipes/", import.meta.url);

function readFixtureFile(name: string): unknown {
  return JSON.parse(readFileSync(new URL(name, FIXTURE_DIR), "utf8"));
}

function decodeMatrix(matrix: EncodedMatrix, dimensions: number, scale: number): number[][] {
  const bytes = Buffer.from(matrix.data, "base64");
  return Array.from({ length: matrix.rows }, (_row, row) =>
    Array.from({ length: dimensions }, (_column, column) => bytes.readInt16LE((row * dimensions + column) * 2) / scale),
  );
}

export function loadRecipeFixture(): RecipeFixture {
  const { recipes, intents } = readFixtureFile("recipe-intents.json") as Pick<RecipeFixture, "recipes" | "intents">;
  const vectors = readFixtureFile("recipe-vectors.json") as VectorFile;
  const decode = (matrix: EncodedMatrix) => decodeMatrix(matrix, vectors.dimensions, vectors.scale);
  const whenOwners = recipes.flatMap((recipe, recipeIndex) => recipe.when.map(() => recipeIndex));
  return {
    recipes,
    intents,
    intentVectors: decode(vectors.intents),
    recipeVectors: decode(vectors.documents),
    whenVectors: decode(vectors.when).map((vector, line) => ({ recipeIndex: whenOwners[line], vector })),
  };
}

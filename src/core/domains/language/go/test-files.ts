import type { TestFileConvention } from "../../../contracts/types/file-classification.js";

const GO_TEST_FILE_SUFFIX = "_test.go";

/** Go test files: `go test` compiles exactly the `*_test.go` files. */
export const testFiles: TestFileConvention = {
  patterns: [`**/*${GO_TEST_FILE_SUFFIX}`],
};

/** Whether `relPath` is one: compiled for its package's tests, never into the package an import names. */
export function isGoTestFile(relPath: string): boolean {
  return relPath.endsWith(GO_TEST_FILE_SUFFIX);
}

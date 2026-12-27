/**
 * Which copy of a JVM declaration a file reads (bd tea-rags-mcp-d9z2r.2), for the
 * paths the persisted cases cannot reach: the graph leaves `test/` directories out
 * by default, and a project may index them.
 */
import { describe, expect, it } from "vitest";

import { chooseJvmSourceRoot } from "../../../../../src/core/domains/language/kernel/jvm-source-root.js";

const file = (relPath: string): { relPath: string; packageName: string } => ({ relPath, packageName: "lib" });
const chosenFrom = (importer: string, ...relPaths: string[]): string[] =>
  chooseJvmSourceRoot(relPaths.map(file), file(importer)).map(({ relPath }) => relPath);

describe("chooseJvmSourceRoot", () => {
  it.each([
    ["Gradle", "a/src/test/java/T.java", "a/src/main/java/R.java", "b/src/main/java/R.java"],
    ["multiplatform", "a/src/jvmTest/kotlin/T.kt", "a/src/jvmMain/kotlin/R.kt", "a/src/commonMain/kotlin/R.kt"],
    ["short multiplatform", "a/jvm/test/T.kt", "a/jvm/src/R.kt", "a/common/src/R.kt"],
  ])("gives a test the copy of the code it tests in the %s layout", (_layout, test, tested, other) => {
    expect(chosenFrom(test, other, tested)).toEqual([tested]);
  });

  it("shows the common tests to tests only", () => {
    const fake = "a/common/test/Fake.kt";
    expect(chosenFrom("a/jvm/test/T.kt", fake)).toEqual([fake]);
    expect(chosenFrom("a/common/test/T.kt", fake, "a/jvm/test/Fake.kt")).toEqual([fake]);
    expect(chosenFrom("a/jvm/src/App.kt", fake)).toEqual([]);
    expect(chosenFrom("a/common/src/App.kt", fake)).toEqual([]);
  });

  it("does not take a module whose name only starts like a platform for one", () => {
    expect(chosenFrom("a/common/src/App.kt", "a/json/src/R.kt")).toEqual(["a/json/src/R.kt"]);
    expect(chosenFrom("a/common/src/App.kt", "a/js/src/R.kt")).toEqual([]);
  });

  it.each([
    ["common code", "a/common/src/App.kt", "a/jsAndWasmShared/src/R.kt", false],
    ["common code of another module", "b/common/src/App.kt", "a/jsAndWasmShared/src/R.kt", false],
    ["common code, Gradle layout", "a/src/commonMain/kotlin/App.kt", "a/src/jvmAndAndroidMain/kotlin/R.kt", false],
    ["a platform outside the set", "a/jvm/src/App.kt", "a/jsAndWasmShared/src/R.kt", false],
    ["a platform of the set", "a/js/src/App.kt", "a/jsAndWasmShared/src/R.kt", true],
    ["a target of the set's family", "a/wasmJs/src/App.kt", "a/jsAndWasmShared/src/R.kt", true],
    ["the second platform", "a/src/androidMain/kotlin/App.kt", "a/src/jvmAndAndroidMain/kotlin/R.kt", true],
    ["a set naming an unknown platform", "a/common/src/App.kt", "a/jsAndOthers/src/R.kt", true],
  ])("shows a set two platforms share to those platforms: %s", (_case, importer, shared, isRead) => {
    expect(chosenFrom(importer, shared)).toEqual(isRead ? [shared] : []);
  });
});

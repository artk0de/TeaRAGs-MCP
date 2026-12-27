/**
 * Kotlin import → file edges for the forms that name no file of their own (bd
 * tea-rags-mcp-d9z2r.2): package wildcards, top-level callables, and packages
 * their directories do not mirror.
 */
import { describe, expect, it } from "vitest";

import { jvmFileEdgesOf } from "../../__helpers__/jvm-file-edges.js";

const APP = "src/main/kotlin/app/App.kt";
const LIB = "src/main/kotlin/lib";

const app = (imports: string, body: string, pkg = "app"): string => `package ${pkg}\n\n${imports}\n\n${body}\n`;

describe("Kotlin import file edges", () => {
  it.each([
    ["a type", "class Repo", "val r: Repo? = null"],
    ["a type argument", "class Repo", "val r: List<Repo> = listOf()"],
    ["an annotation", "annotation class Repo", "@Repo class A"],
    ["a supertype", "open class Repo", "class A : Repo()"],
    ["a constructor", "class Repo", "val r = Repo()"],
    ["a static receiver", "object Repo", "val r = Repo.open()"],
    ["a class literal", "class Repo", "val r = Repo::class"],
    ["a cast", "class Repo", "fun m(x: Any) = x as Repo"],
    ["a catch clause", "class Repo : Exception()", "fun m() { try { } catch (e: Repo) { } }"],
    ["a type alias", "typealias Repo = String", "val r: Repo? = null"],
    ["a function", "fun open() = 1", "val r = open()"],
    ["a function reference", "fun open() = 1", "val r = ::open"],
    ["a constant", "const val LIMIT = 1", "val r = LIMIT"],
    ["an extension function", "fun String.shout() = this", 'val r = "a".shout()'],
    ["an extension property", "val String.last: Int get() = 1", 'val r = "a".last'],
    ["an infix extension", "infix fun Int.shift(n: Int) = n", "val r = 1 shift 2"],
    ["a safe extension call", "fun String.shout() = this", "fun m(s: String?) = s?.shout()"],
  ])("points a wildcard at the file declaring %s", async (_form, declaration, body) => {
    const edges = await jvmFileEdgesOf({
      [`${LIB}/used.kt`]: `package lib\n\n${declaration}\n`,
      [`${LIB}/unused.kt`]: "package lib\n\nclass Unused\nfun unused() = 1\n",
      [APP]: app("import lib.*", body),
    });
    expect(edges).toEqual([`${APP} -> ${LIB}/used.kt [lib.*]`]);
  });

  it("gives no edge for a wildcard without a used name, or over a package outside the project", async () => {
    const edges = await jvmFileEdgesOf({
      [`${LIB}/List.kt`]: "package lib\n\nclass List\n",
      [APP]: app("import java.util.*", "val items: List? = null"),
      "src/main/kotlin/app/Idle.kt": app("import lib.*", "class Idle"),
    });
    expect(edges).toEqual([]);
  });

  it("lets an explicit import, an alias, the own package and the own file win over the wildcard", async () => {
    const edges = await jvmFileEdgesOf({
      [`${LIB}/all.kt`]: "package lib\n\nclass Repo\nclass Alias\nclass Own\nfun here() = 1\nfun param() = 1\n",
      "src/main/kotlin/other/Repo.kt": "package other\n\nclass Repo\n",
      "src/main/kotlin/app/Own.kt": "package app\n\nclass Own\n",
      [APP]: app(
        "import lib.*\nimport other.Repo\nimport java.util.UUID as Alias",
        "fun here() = 2\nfun m(r: Repo, a: Alias, o: Own, param: Int) = here() + param",
      ),
    });
    expect(edges).toEqual([`${APP} -> src/main/kotlin/other/Repo.kt [other.Repo]`]);
  });

  it("reads `receiver.name` as an extension only when no class of the project declares that member", async () => {
    const edges = await jvmFileEdgesOf({
      [`${LIB}/ext.kt`]: "package lib\n\nfun Sink.finish() = 1\nfun plain() = 1\n",
      [`${LIB}/Sink.kt`]: "package lib\n\nclass Sink\n",
      "src/main/kotlin/other/Task.kt": "package other\n\nclass Task {\n  fun finish() = 1\n}\n",
      [APP]: app("import lib.*\nimport other.Task", "fun m(t: Task, x: Any) = t.finish() + x.plain()"),
    });
    expect(edges).toEqual([`${APP} -> src/main/kotlin/other/Task.kt [other.Task]`]);
  });

  it("does not take a private declaration for the wildcard's or the import's", async () => {
    const edges = await jvmFileEdgesOf({
      [`${LIB}/all.kt`]: "package lib\n\nprivate fun hidden() = 1\nprivate class Secret\n",
      [APP]: app("import lib.*\nimport lib.hidden", "val r = hidden()\nval s: Secret? = null"),
    });
    expect(edges).toEqual([]);
  });

  it("points an import at the file of a top-level function, constant, property or extension", async () => {
    const edges = await jvmFileEdgesOf({
      [`${LIB}/a.kt`]: "package lib\n\nfun open() = 1\n",
      [`${LIB}/b.kt`]: "package lib\n\nconst val LIMIT = 1\n",
      [`${LIB}/c.kt`]: "package lib\n\nval shared = 1\n",
      [`${LIB}/d.kt`]: "package lib\n\nfun String.shout() = this\n",
      [`${LIB}/e.kt`]: "package lib\n\ninternal class Holder { fun inner() = 1 }\n",
      [APP]: app(
        "import lib.open as openIt\nimport lib.LIMIT\nimport lib.shared\nimport lib.shout\nimport lib.inner\nimport kotlin.io.open",
        "",
      ),
    });
    expect(edges).toEqual([
      `${APP} -> ${LIB}/a.kt [lib.open]`,
      `${APP} -> ${LIB}/b.kt [lib.LIMIT]`,
      `${APP} -> ${LIB}/c.kt [lib.shared]`,
      `${APP} -> ${LIB}/d.kt [lib.shout]`,
    ]);
  });

  it("points an import at every file declaring an overload, a type and its factory included", async () => {
    const edges = await jvmFileEdgesOf({
      [`${LIB}/a.kt`]: "package lib\n\nfun open(x: Int) = 1\n",
      [`${LIB}/b.kt`]: "package lib\n\nfun open(x: String) = 1\n",
      [`${LIB}/Repo.kt`]: "package lib\n\ninterface Repo\n",
      [`${LIB}/factory.kt`]: "package lib\n\nfun Repo(): Repo = TODO()\n",
      [APP]: app("import lib.open\nimport lib.Repo", ""),
    });
    expect(edges).toEqual([
      `${APP} -> ${LIB}/Repo.kt [lib.Repo]`,
      `${APP} -> ${LIB}/a.kt [lib.open]`,
      `${APP} -> ${LIB}/b.kt [lib.open]`,
      `${APP} -> ${LIB}/factory.kt [lib.Repo]`,
    ]);
  });

  it("takes the package from the declaration, and still from the directory when they disagree", async () => {
    const edges = await jvmFileEdgesOf({
      "src/main/kotlin/util/Text.kt": "package com.acme.util\n\nclass Text\n",
      "src/main/kotlin/com/acme/Old.kt": "package legacy\n\nclass Old\n",
      [APP]: app("import com.acme.util.Text\nimport com.acme.Old\nimport java.util.Text", ""),
    });
    expect(edges).toEqual([
      `${APP} -> src/main/kotlin/com/acme/Old.kt [com.acme.Old]`,
      `${APP} -> src/main/kotlin/util/Text.kt [com.acme.util.Text]`,
    ]);
  });

  it("reaches Java types by wildcard, but not a package-private one", async () => {
    const java = "src/main/java/lib";
    const edges = await jvmFileEdgesOf({
      [`${java}/Repo.java`]: "package lib;\npublic class Repo {}\n",
      [`${java}/Inner.java`]: "package lib;\nclass Inner {}\n",
      [APP]: app("import lib.*", "val r: Repo? = null\nval i: Inner? = null"),
    });
    expect(edges).toEqual([`${APP} -> ${java}/Repo.java [lib.*]`]);
  });

  describe("source sets of a multiplatform module", () => {
    const set = (name: string, file: string): string => `io/src/${name}/kotlin/${file}`;
    const PLATFORM = {
      [set("commonMain", "lib/Clock.kt")]: "package lib\n\nexpect class Clock\nexpect fun now(): Int\n",
      [set("jvmMain", "lib/ClockJvm.kt")]: "package lib\n\nactual class Clock\nactual fun now() = 1\nclass OnlyJvm\n",
      [set("jsMain", "lib/ClockJs.kt")]: "package lib\n\nactual class Clock\nactual fun now() = 1\n",
    };
    const importer = "import lib.*\nimport lib.now";
    const body = "fun m(c: Clock) = now()";

    it.each([
      ["jvmMain", set("jvmMain", "lib/ClockJvm.kt")],
      ["commonMain", set("commonMain", "lib/Clock.kt")],
      ["nativeMain", set("commonMain", "lib/Clock.kt")],
    ])("points an importer in %s at one declaration", async (sourceSet, target) => {
      const source = set(sourceSet, "app/App.kt");
      const edges = await jvmFileEdgesOf({ ...PLATFORM, [source]: app(importer, body) });
      expect(edges.map((edge) => edge.replace(/ \[.*/, ""))).toEqual([`${source} -> ${target}`]);
    });

    it("never points a common file at a platform source set", async () => {
      const source = set("commonMain", "app/App.kt");
      const edges = await jvmFileEdgesOf({
        [set("jvmMain", "lib/OnlyJvm.kt")]: "package lib\n\nclass OnlyJvm\n",
        [source]: app("import lib.*\nimport lib.OnlyJvm", "val r: OnlyJvm? = null"),
      });
      expect(edges).toEqual([]);
    });

    it("gives no edge when only two other platforms declare the name", async () => {
      const edges = await jvmFileEdgesOf({
        [set("jvmMain", "lib/A.kt")]: "package lib\n\nfun tick() = 1\n",
        [set("jsMain", "lib/B.kt")]: "package lib\n\nfun tick() = 1\n",
        [set("nativeMain", "app/App.kt")]: app("import lib.tick", ""),
      });
      expect(edges).toEqual([]);
    });
  });
});

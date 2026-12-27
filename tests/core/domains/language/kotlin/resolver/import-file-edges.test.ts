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

  it("takes the package from the declaration, not from the directory", async () => {
    const edges = await jvmFileEdgesOf({
      "src/main/kotlin/util/Text.kt": "package com.acme.util\n\nclass Text\n",
      "src/main/kotlin/com/acme/Old.kt": "package legacy\n\nclass Old\n",
      [APP]: app("import com.acme.util.Text\nimport com.acme.Old\nimport java.util.Text", ""),
    });
    expect(edges).toEqual([`${APP} -> src/main/kotlin/util/Text.kt [com.acme.util.Text]`]);
  });

  it("takes the file declaring the package over the one whose path spells it", async () => {
    const edges = await jvmFileEdgesOf({
      "a/src/main/kotlin/com/acme/Old.kt": "package legacy\n\nclass Old\n",
      "b/src/main/kotlin/x/Old.kt": "package com.acme\n\nclass Old\n",
      "a/src/main/kotlin/app/App.kt": app("import com.acme.Old", ""),
    });
    expect(edges).toEqual(["a/src/main/kotlin/app/App.kt -> b/src/main/kotlin/x/Old.kt [com.acme.Old]"]);
  });

  it("takes the importer's own copy over the one whose path spells the package", async () => {
    const edges = await jvmFileEdgesOf({
      "a/src/main/kotlin/util/Text.kt": "package com.acme.util\n\nclass Text\n",
      "b/src/main/kotlin/com/acme/util/Text.kt": "package com.acme.util\n\nclass Text\n",
      "a/src/main/kotlin/app/App.kt": app("import com.acme.util.Text", ""),
    });
    expect(edges).toEqual(["a/src/main/kotlin/app/App.kt -> a/src/main/kotlin/util/Text.kt [com.acme.util.Text]"]);
  });

  it("gives a tie between foreign roots to the file whose path spells the import, for an imported type only", async () => {
    const source = "c/src/main/kotlin/app/App.kt";
    const edges = await jvmFileEdgesOf({
      "a/src/main/kotlin/com/acme/util/Text.kt": "package com.acme.util\n\nclass Text\n",
      "b/src/main/kotlin/util/Text.kt": "package com.acme.util\n\nclass Text\n",
      "a/src/main/kotlin/com/acme/util/trim.kt": "package com.acme.util\n\nfun trim() = 1\n",
      "b/src/main/kotlin/util/trim.kt": "package com.acme.util\n\nfun trim() = 1\n",
      [source]: app("import com.acme.util.Text\nimport com.acme.util.trim", ""),
      "c/src/main/kotlin/app/Wildcard.kt": app("import com.acme.util.*", "val r: Text? = null"),
    });
    expect(edges).toEqual([`${source} -> a/src/main/kotlin/com/acme/util/Text.kt [com.acme.util.Text]`]);
  });

  it("leaves a tie open when the file whose path spells the import declares another package", async () => {
    const edges = await jvmFileEdgesOf({
      "a/src/main/kotlin/com/acme/util/Text.kt": "package legacy\n\nclass Text\n",
      "b/src/main/kotlin/util/Text.kt": "package com.acme.util\n\nclass Text\n",
      "d/src/main/kotlin/util/Text.kt": "package com.acme.util\n\nclass Text\n",
      "c/src/main/kotlin/app/App.kt": app("import com.acme.util.Text", ""),
    });
    expect(edges).toEqual([]);
  });

  it("takes the file declaring the type over the one that is only named after it", async () => {
    const edges = await jvmFileEdgesOf({
      "lib/Query.kt": "package lib\n\nfun Query.run() = 1\n",
      "b/src/main/kotlin/lib/Types.kt": "package lib\n\nclass Query\n",
      "c/src/main/kotlin/app/App.kt": app("import lib.Query", ""),
    });
    expect(edges).toEqual(["c/src/main/kotlin/app/App.kt -> b/src/main/kotlin/lib/Types.kt [lib.Query]"]);
  });

  it("keeps the type's edge when another module adds a factory function of its name", async () => {
    const edges = await jvmFileEdgesOf({
      "a/src/main/kotlin/lib/Repo.kt": "package lib\n\ninterface Repo\n",
      "c/src/main/kotlin/lib/factory.kt": "package lib\n\nfun Repo(): Repo = TODO()\n",
      "c/src/main/kotlin/app/App.kt": app("import lib.Repo", ""),
    });
    expect(edges).toEqual([
      "c/src/main/kotlin/app/App.kt -> a/src/main/kotlin/lib/Repo.kt [lib.Repo]",
      "c/src/main/kotlin/app/App.kt -> c/src/main/kotlin/lib/factory.kt [lib.Repo]",
    ]);
  });

  it.each([
    [
      "an extension on a type the importer does not use",
      "fun Flow.map(f: Any) = this",
      "fun m(x: List<Int>) = x.map { it }",
    ],
    ["an extension on a type parameter", "fun <T> T.tap() = this", "fun m(x: List<Int>) = x.tap()"],
    ["an extension on a function type", "fun (() -> Int).twice() = 2", "fun m(f: () -> Int) = f.twice()"],
    [
      "a bare call in a lambda with a receiver",
      "fun Sink.append(s: String) = this",
      'val r = buildString { append("x") }',
    ],
  ])("does not take the wildcard for %s", async (_form, declaration, body) => {
    const edges = await jvmFileEdgesOf({
      [`${LIB}/ext.kt`]: `package lib\n\n${declaration}\n`,
      [APP]: app("import lib.*", body),
    });
    expect(edges).toEqual([]);
  });

  it.each([
    ["used in a type", "fun m(x: Flow) = x.map { it }"],
    ["used as the last part of a qualified type", "fun m(x: a.b.Flow) = x.map { it }"],
    ["constructed", "val r = Flow().map { it }"],
    ["declared by the importer, called bare", "class Flow {\n  fun m() = map { it }\n}"],
  ])("takes an extension whose receiver type is %s", async (_form, body) => {
    const edges = await jvmFileEdgesOf({
      [`${LIB}/ext.kt`]: "package lib\n\nfun <T> Flow<T>?.map(f: Any) = this\n",
      [APP]: app("import lib.*", body),
    });
    expect(edges).toEqual([`${APP} -> ${LIB}/ext.kt [lib.*]`]);
  });

  it.each([
    ["a constructor property", "x/Task.kt", "package x\n\ndata class Task(val size: Int)\n"],
    ["a property without a written type", "x/Task.kt", "package x\n\nclass Task {\n  val size = compute()\n}\n"],
    [
      "a companion's property",
      "x/Task.kt",
      "package x\n\nclass Task {\n  companion object {\n    val size = 1\n  }\n}\n",
    ],
    ["a Java field", "x/Task.java", "package x;\npublic class Task { public int size; }\n"],
    ["a Java getter", "x/Task.java", "package x;\npublic class Task { public int getSize() { return 1; } }\n"],
    ["a Java record component", "x/Task.java", "package x;\npublic record Task(int size) {}\n"],
  ])("does not take the wildcard for a name that is %s, in a later run too", async (_form, file, source) => {
    const sources = {
      [`${LIB}/ext.kt`]: "package lib\n\nval Task.size: Int get() = 1\nval size = 2\n",
      [file]: source,
      [APP]: app("import lib.*\nimport x.Task", "fun m(t: Task) = t.size\nclass Sub {\n  fun n() = size\n}"),
    };
    const edges = await jvmFileEdgesOf(sources, [Object.keys(sources), [APP]]);
    expect(edges).toEqual([`${APP} -> ${file} [x.Task]`]);
  });

  it("does not take the wildcard for an inherited function, but still for a type named like a member", async () => {
    const edges = await jvmFileEdgesOf({
      [`${LIB}/open.kt`]: "package lib\n\nfun open() = 1\n",
      [`${LIB}/Repo.kt`]: "package lib\n\nclass Repo\n",
      "src/main/kotlin/app/Base.kt": "package app\n\nopen class Base {\n  fun open() = 2\n  fun Repo() = 3\n}\n",
      [APP]: app("import lib.*", "class App : Base() {\n  fun m(r: Repo) = open()\n}"),
    });
    expect(edges).toEqual([`${APP} -> ${LIB}/Repo.kt [lib.*]`]);
  });

  it("lets a nested type inherited through several supertypes win over the wildcard", async () => {
    const edges = await jvmFileEdgesOf({
      [`${LIB}/Entry.kt`]: "package lib\n\nclass Entry\nclass Other\n",
      [`${LIB}/Free.kt`]: "package lib\n\nclass Free\n",
      "src/main/kotlin/x/Root.kt":
        "package x\n\nopen class Root {\n  class Entry\n}\nclass Stranger {\n  class Free\n}\n",
      "src/main/kotlin/x/Base.kt": "package x\n\nopen class Base<T> : Root()\n",
      [APP]: app("import lib.*\nimport x.Base", "class App : Base<Int>() {\n  fun m(e: Entry, f: Free) = 1\n}"),
    });
    expect(edges).toEqual([`${APP} -> ${LIB}/Free.kt [lib.*]`, `${APP} -> src/main/kotlin/x/Base.kt [x.Base]`]);
  });

  it("lets the default package win over the wildcard for a file without a package clause", async () => {
    const edges = await jvmFileEdgesOf({
      [`${LIB}/Repo.kt`]: "package lib\n\nclass Repo\n",
      "src/main/kotlin/Repo.kt": "class Repo\n",
      "src/main/kotlin/App.kt": "import lib.*\n\nval r: Repo? = null\n",
    });
    expect(edges).toEqual([]);
  });

  describe("files the grammar cannot parse", () => {
    // A guarded `when` condition puts the whole class into an ERROR node.
    const broken = (name: string, pkg = "lib"): string =>
      `package ${pkg}\n\nclass ${name} {\n  fun leaked() = 1\n  fun pick(x: Any) = when (x) {\n    is Int if x > 1 -> 1\n    else -> 2\n  }\n  fun late() = 1\n}\n`;

    it("points an import at the file of the package that is named after the type", async () => {
      const edges = await jvmFileEdgesOf({
        "src/main/kotlin/any/Repo.kt": broken("Repo"),
        "src/main/kotlin/any/Other.kt": broken("Other", "foreign"),
        "src/main/kotlin/any/lower.kt": broken("Lower"),
        [APP]: app("import lib.Repo\nimport lib.Repo.pick\nimport lib.Other\nimport lib.lower", ""),
        "src/main/java/app/J.java": "package app;\nimport lib.Repo;\nclass J {}\n",
      });
      expect(edges).toEqual([
        "src/main/java/app/J.java -> src/main/kotlin/any/Repo.kt [lib.Repo]",
        `${APP} -> src/main/kotlin/any/Repo.kt [lib.Repo]`,
      ]);
    });

    it("chooses the copy in the importer's own source root", async () => {
      const edges = await jvmFileEdgesOf({
        "a/src/main/kotlin/lib/Repo.kt": broken("Repo"),
        "b/src/main/kotlin/lib/Repo.kt": broken("Repo"),
        "b/src/main/kotlin/app/App.kt": app("import lib.Repo", ""),
      });
      expect(edges).toEqual(["b/src/main/kotlin/app/App.kt -> b/src/main/kotlin/lib/Repo.kt [lib.Repo]"]);
    });

    it("leaves the name to the file that declares it, and to no file when a parsed one lacks it", async () => {
      const edges = await jvmFileEdgesOf({
        [`${LIB}/Repo.kt`]: broken("Something"),
        [`${LIB}/types.kt`]: "package lib\n\nclass Repo\n",
        [`${LIB}/Strings.kt`]: "package lib\n\nfun trim() = 1\n",
        [APP]: app("import lib.Repo\nimport lib.Strings", ""),
      });
      expect(edges).toEqual([`${APP} -> ${LIB}/types.kt [lib.Repo]`]);
    });

    it("leaves the name to the declaration in another root, for the root of the unparsed file too", async () => {
      const edges = await jvmFileEdgesOf({
        "a/src/main/kotlin/lib/Query.kt": broken("Other").replace("class Other", "fun Query.run() = 1\n\nclass Other"),
        "b/src/main/kotlin/lib/Types.kt": "package lib\n\nclass Query\n",
        "a/src/main/kotlin/app/App.kt": app("import lib.Query", ""),
        "c/src/main/kotlin/app/App.kt": app("import lib.Query", ""),
        "a/src/main/kotlin/app/Wildcard.kt": app("import lib.*", "val r: Query? = null"),
      });
      expect(edges).toEqual([
        "a/src/main/kotlin/app/App.kt -> b/src/main/kotlin/lib/Types.kt [lib.Query]",
        "a/src/main/kotlin/app/Wildcard.kt -> b/src/main/kotlin/lib/Types.kt [lib.*]",
        "c/src/main/kotlin/app/App.kt -> b/src/main/kotlin/lib/Types.kt [lib.Query]",
      ]);
    });

    it("keeps the name when only another platform declares it", async () => {
      const edges = await jvmFileEdgesOf({
        "io/src/jvmMain/kotlin/lib/Repo.kt": broken("Repo"),
        "io/src/jsMain/kotlin/lib/types.kt": "package lib\n\nclass Repo\n",
        "io/src/jvmMain/kotlin/app/App.kt": app("import lib.Repo", ""),
      });
      expect(edges).toEqual(["io/src/jvmMain/kotlin/app/App.kt -> io/src/jvmMain/kotlin/lib/Repo.kt [lib.Repo]"]);
    });

    it("steps back within the one foreign platform that has both", async () => {
      const edges = await jvmFileEdgesOf({
        "io/src/jvmMain/kotlin/lib/Repo.kt": broken("Something"),
        "io/src/jvmMain/kotlin/lib/types.kt": "package lib\n\nclass Repo\n",
        "io/src/androidMain/kotlin/app/App.kt": app("import lib.Repo", ""),
      });
      expect(edges).toEqual(["io/src/androidMain/kotlin/app/App.kt -> io/src/jvmMain/kotlin/lib/types.kt [lib.Repo]"]);
    });

    it("counts for a wildcard when the importer uses the file's name, not for a function of its class", async () => {
      const edges = await jvmFileEdgesOf({
        [`${LIB}/Repo.kt`]: broken("Repo"),
        [`${LIB}/Unused.kt`]: broken("Unused"),
        [`${LIB}/Strings.kt`]: "package lib\n\nfun trim() = 1\n",
        [APP]: app("import lib.*", "fun m(r: Repo, s: Strings) = leaked() + late()"),
      });
      expect(edges).toEqual([`${APP} -> ${LIB}/Repo.kt [lib.*]`]);
    });
  });

  it("reads a class behind two annotations with arguments, which the grammar takes for an expression", async () => {
    const annotated = (declaration: string): string => `@Req(level = "x")\n@Target(A.B)\n${declaration}\n\n`;
    const edges = await jvmFileEdgesOf({
      [`${LIB}/annotations.kt`]: `package lib\n\n${annotated("annotation class InternalApi")}${annotated("private annotation class Hidden")}`,
      [`${LIB}/plain.kt`]: `package lib\n\n${annotated("class Plain {\n  fun go() = 1\n}")}`,
      [APP]: app("import lib.InternalApi\nimport lib.Hidden\nimport lib.*", "@InternalApi val r: Plain? = null"),
    });
    expect(edges).toEqual([`${APP} -> ${LIB}/annotations.kt [lib.InternalApi]`, `${APP} -> ${LIB}/plain.kt [lib.*]`]);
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

    it("prefers the importer's own actual over the common file the path names", async () => {
      const edges = await jvmFileEdgesOf({
        [set("commonMain", "lib/Clock.kt")]: "package lib\n\nexpect class Clock\n",
        [set("jvmMain", "lib/Clock.jvm.kt")]: "package lib\n\nactual typealias Clock = java.time.Clock\n",
        [set("jvmMain", "app/App.kt")]: app("import lib.Clock", ""),
        [set("jvmTest", "app/Check.kt")]: app("import lib.Clock", ""),
        [set("commonMain", "app/Common.kt")]: app("import lib.Clock", ""),
      });
      expect(edges).toEqual([
        `${set("commonMain", "app/Common.kt")} -> ${set("commonMain", "lib/Clock.kt")} [lib.Clock]`,
        `${set("jvmMain", "app/App.kt")} -> ${set("jvmMain", "lib/Clock.jvm.kt")} [lib.Clock]`,
        `${set("jvmTest", "app/Check.kt")} -> ${set("jvmMain", "lib/Clock.jvm.kt")} [lib.Clock]`,
      ]);
    });

    it("shows the common tests to test source sets only", async () => {
      const edges = await jvmFileEdgesOf({
        [set("commonTest", "lib/Fake.kt")]: "package lib\n\nclass Fake\n",
        ...Object.fromEntries(
          ["commonMain", "jvmMain", "jvmTest", "commonTest"].map((name) => [
            set(name, `app/${name}App.kt`),
            app("import lib.Fake", ""),
          ]),
        ),
      });
      expect(edges).toEqual([
        `${set("commonTest", "app/commonTestApp.kt")} -> ${set("commonTest", "lib/Fake.kt")} [lib.Fake]`,
        `${set("jvmTest", "app/jvmTestApp.kt")} -> ${set("commonTest", "lib/Fake.kt")} [lib.Fake]`,
      ]);
    });

    it("does not take another set whose name starts with `common` for the common one", async () => {
      const edges = await jvmFileEdgesOf({
        [set("commonJvmMain", "lib/A.kt")]: "package lib\n\nclass Tick\n",
        [set("jsMain", "lib/B.kt")]: "package lib\n\nclass Tick\n",
        [set("nativeMain", "app/App.kt")]: app("import lib.Tick", ""),
        [set("commonMain", "app/Common.kt")]: app("import lib.Tick", ""),
      });
      expect(edges).toEqual([]);
    });

    it("reads the `<set>/src` layout the same way", async () => {
      const edges = await jvmFileEdgesOf({
        "core/common/src/Clock.kt": "package lib\n\nexpect class Clock\n",
        "core/jvm/src/Clock.kt": "package lib\n\nactual class Clock\nclass OnlyJvm\n",
        "core/common/src/App.kt": app("import lib.Clock\nimport lib.OnlyJvm", ""),
        "core/jvm/src/App.kt": app("import lib.Clock", ""),
        "core/native/src/App.kt": app("import lib.Clock", ""),
        "common/src/lib/Text.kt": "package lib\n\nclass Text\n",
        "json/src/app/App.kt": app("import lib.Text", ""),
      });
      expect(edges).toEqual([
        "core/common/src/App.kt -> core/common/src/Clock.kt [lib.Clock]",
        "core/jvm/src/App.kt -> core/jvm/src/Clock.kt [lib.Clock]",
        "core/native/src/App.kt -> core/common/src/Clock.kt [lib.Clock]",
        "json/src/app/App.kt -> common/src/lib/Text.kt [lib.Text]",
      ]);
    });

    it("does not take a package directory that only starts with `main` for a source set", async () => {
      const edges = await jvmFileEdgesOf({
        "core/jvm/src/lib/OnlyJvm.kt": "package lib\n\nclass OnlyJvm\n",
        "core/common/src/mainline/App.kt": app("import lib.OnlyJvm", "", "mainline"),
      });
      expect(edges).toEqual([]);
    });

    it("never settles a tie with the file of a platform the importer is not built for", async () => {
      const edges = await jvmFileEdgesOf({
        [set("jvmMain", "lib/Tick.kt")]: "package lib\n\nclass Tick\n",
        [set("jsMain", "lib/B.kt")]: "package lib\n\nclass Tick\n",
        [set("nativeMain", "app/App.kt")]: app("import lib.Tick", ""),
        [set("commonMain", "app/Common.kt")]: app("import lib.Tick", ""),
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

  describe("the order for a named type import", () => {
    const TEXT = "package com.acme.util\n\nclass Text\n";
    const NAMED = app("import com.acme.util.Text", "");
    // A guarded `when` condition puts the whole class into an ERROR node.
    const UNPARSED =
      "package com.acme.util\n\nclass Text {\n  fun pick(x: Any) = when (x) {\n    is Int if x > 1 -> 1\n    else -> 2\n  }\n}\n";
    const T = "com/acme/util/Text.kt";
    const STRAY = "b/src/main/kotlin/util/Text.kt";
    const edge = (source: string, target: string): string => `${source} -> ${target} [com.acme.util.Text]`;

    it.each([
      ["a/src/iosMain/kotlin/app/U.kt", `a/src/nativeMain/kotlin/${T}`],
      ["a/jvm/src/app/U.kt", `a/concurrent/src/${T}`],
      ["a/src/androidUnitTest/kotlin/app/U.kt", `a/src/androidMain/kotlin/${T}`],
      ["a/src/integrationTest/kotlin/app/U.kt", `a/src/jvmMain/kotlin/${T}`],
      ["c/src/jvmIntegrationTest/kotlin/app/U.kt", `a/src/jvmMain/kotlin/${T}`],
    ])("keeps the edge of %s when a stray copy exists", async (source, target) => {
      const edges = await jvmFileEdgesOf({ [target]: TEXT, [STRAY]: TEXT, [source]: NAMED });
      expect(edges).toEqual([edge(source, target)]);
    });

    it("takes the importer's own module before the file whose path spells the import", async () => {
      const source = "a/src/iosMain/kotlin/app/U.kt";
      const edges = await jvmFileEdgesOf({
        "a/src/nativeMain/kotlin/util/Text.kt": TEXT,
        [`b/src/main/kotlin/${T}`]: TEXT,
        [source]: NAMED,
      });
      expect(edges).toEqual([edge(source, "a/src/nativeMain/kotlin/util/Text.kt")]);
    });

    it("takes the nearest set of the own module: the parent platform's before the common one", async () => {
      const edges = await jvmFileEdgesOf({
        [`a/src/commonMain/kotlin/${T}`]: TEXT.replace("class", "expect class"),
        "a/src/nativeMain/kotlin/util/Text.native.kt": TEXT.replace("class", "actual class"),
        "a/src/iosMain/kotlin/app/U.kt": NAMED,
        "a/src/jsMain/kotlin/app/U.kt": NAMED,
      });
      expect(edges).toEqual([
        edge("a/src/iosMain/kotlin/app/U.kt", "a/src/nativeMain/kotlin/util/Text.native.kt"),
        edge("a/src/jsMain/kotlin/app/U.kt", `a/src/commonMain/kotlin/${T}`),
      ]);
    });

    it("does not take a set built on the importer's for one the importer reads", async () => {
      const source = "a/src/nativeMain/kotlin/app/U.kt";
      const edges = await jvmFileEdgesOf({
        "a/src/iosMain/kotlin/util/Text.kt": TEXT,
        "a/src/nativeTest/kotlin/util/Text.kt": TEXT,
        [`b/src/commonMain/kotlin/${T}`]: TEXT,
        [source]: NAMED,
      });
      expect(edges).toEqual([edge(source, `b/src/commonMain/kotlin/${T}`)]);
    });

    it("gives two equally near sets to the file whose path spells the import, else to none", async () => {
      const source = "a/jvm/src/app/U.kt";
      const spelled = `a/concurrent/src/${T}`;
      const tied = { "a/jvmShared/src/util/Text.kt": TEXT, [source]: NAMED };
      expect(await jvmFileEdgesOf({ ...tied, [spelled]: TEXT })).toEqual([edge(source, spelled)]);
      expect(await jvmFileEdgesOf({ ...tied, "a/concurrent/src/util/Text.kt": TEXT })).toEqual([]);
    });

    it.each([
      ["a/jvm/src/app/U.kt", `a/concurrent/src/${T}`, "a/jvm/src/util/Text.kt"],
      ["a/src/iosMain/kotlin/app/U.kt", `a/src/nativeMain/kotlin/${T}`, STRAY],
    ])("drops an unparsed copy when %s can read a declaration", async (source, target, unparsed) => {
      const edges = await jvmFileEdgesOf({ [target]: TEXT, [unparsed]: UNPARSED, [source]: NAMED });
      expect(edges).toEqual([edge(source, target)]);
    });

    it.each(["main", "jvmMain"])("does not prefer a foreign common copy to the spelled one in %s", async (set) => {
      const source = `c/src/${set}/kotlin/app/U.kt`;
      const target = `a/src/${set}/kotlin/${T}`;
      const edges = await jvmFileEdgesOf({
        [target]: TEXT,
        "s/src/commonMain/kotlin/util/Text.kt": TEXT,
        [source]: NAMED,
      });
      expect(edges).toEqual([edge(source, target)]);
    });

    it("prefers a foreign common copy to the platform copies of its own module only", async () => {
      const source = "c/src/jvmMain/kotlin/app/U.kt";
      const foreign = {
        "s/src/commonMain/kotlin/util/Text.kt": TEXT,
        "s/src/jvmMain/kotlin/util/Text.jvm.kt": TEXT,
        [source]: NAMED,
      };
      expect(await jvmFileEdgesOf(foreign)).toEqual([edge(source, "s/src/commonMain/kotlin/util/Text.kt")]);
      expect(await jvmFileEdgesOf({ ...foreign, [STRAY]: TEXT })).toEqual([]);
    });

    // ktor: `SocketTimeoutException`, imported by the common code of another module.
    it("gives a common file the `expect` of a foreign module, not the actual whose path spells the import", async () => {
      const module = {
        [`net/nonJvm/src/${T}`]: TEXT.replace("class", "actual class"),
        [`net/jvm/src/${T}`]: "package com.acme.util\n\nactual typealias Text = java.lang.Exception\n",
        "net/common/src/com/acme/util/All.kt": TEXT.replace("class", "expect class"),
      };
      const source = "host/common/src/app/U.kt";
      const edges = await jvmFileEdgesOf({ ...module, [source]: NAMED });
      expect(edges).toEqual([edge(source, "net/common/src/com/acme/util/All.kt")]);
    });

    it("gives a platform file the actual of a foreign module whose path spells the import", async () => {
      const source = "c/src/jvmMain/kotlin/app/U.kt";
      const target = `s/src/jvmMain/kotlin/${T}`;
      const edges = await jvmFileEdgesOf({
        [target]: TEXT.replace("class", "actual class"),
        "s/src/commonMain/kotlin/com/acme/util/All.kt": TEXT.replace("class", "expect class"),
        [source]: NAMED,
      });
      expect(edges).toEqual([edge(source, target)]);
    });

    it("lets a common file read a plain `main` set, in Java too", async () => {
      const source = "app/src/commonMain/kotlin/app/U.kt";
      const target = "core/src/main/java/com/acme/util/Text.java";
      const edges = await jvmFileEdgesOf({
        [target]: "package com.acme.util;\npublic class Text {}\n",
        [source]: NAMED,
      });
      expect(edges).toEqual([edge(source, target)]);
    });

    it.each([
      ["commonMain", ["jvmMain"]],
      ["commonMain", ["iosArm64Main"]],
      ["nativeMain", ["jvmMain", "jsMain"]],
      ["jvmMain", ["jsMain"]],
      ["iosMain", ["linuxX64Main"]],
      ["jsMain", ["wasmJsMain"]],
      ["jvmIntegrationTest", ["nativeMain"]],
      ["jsMain", ["commonJvmMain"]],
      ["jvmMain", ["commonTest"]],
      ["main", ["commonTest"]],
    ])("refuses %s the copies in %j", async (importerSet, targetSets) => {
      const edges = await jvmFileEdgesOf({
        ...Object.fromEntries(targetSets.map((name) => [`a/src/${name}/kotlin/${T}`, TEXT])),
        [`a/src/${importerSet}/kotlin/app/U.kt`]: NAMED,
      });
      expect(edges).toEqual([]);
    });

    it.each([
      ["iosArm64Main", "appleMain"],
      ["linuxX64Main", "nativeMain"],
      ["wasmJsMain", "wasmMain"],
      ["androidMain", "jvmMain"],
      ["jvmMain", "androidMain"],
      ["jsMain", "jsAndWasmMain"],
      ["tvosMain", "iosAndTvosMain"],
      ["commonMain", "generated"],
      ["jvmMain", "commonJvmMain"],
      ["androidMain", "commonJvmMain"],
      ["jvmMain", "commonUtilMain"],
      ["commonMain", "commonUtilMain"],
    ])("lets %s read %s", async (importerSet, targetSet) => {
      const source = `a/src/${importerSet}/kotlin/app/U.kt`;
      const target = `a/src/${targetSet}/kotlin/util/Text.kt`;
      expect(await jvmFileEdgesOf({ [target]: TEXT, [source]: NAMED })).toEqual([edge(source, target)]);
    });
  });
});

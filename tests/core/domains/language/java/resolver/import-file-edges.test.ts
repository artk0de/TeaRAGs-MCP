/**
 * Java import → file edges for the forms that name no single `.java` path (bd
 * tea-rags-mcp-d9z2r.2): package and type wildcards, annotation types, and the
 * Kotlin declarations a Java file imports.
 */
import { describe, expect, it } from "vitest";

import { jvmFileEdgesOf } from "../../__helpers__/jvm-file-edges.js";

const APP = "src/main/java/app/App.java";
const LIB = "src/main/java/lib";

const type = (pkg: string, declaration: string): string => `package ${pkg};\n\n${declaration} {}\n`;
const app = (imports: string, body: string, pkg = "app"): string =>
  `package ${pkg};\n\n${imports}\n\npublic class App {\n${body}\n}\n`;

describe("Java import file edges", () => {
  it.each([
    ["a field type", "Repo r;"],
    ["a type argument", "java.util.List<Repo> r;"],
    ["an annotation", "@Repo void m() {}"],
    ["a static receiver", "void m() { Repo.open(); }"],
    ["a constant's owner", "int k = Repo.K;"],
    ["a catch clause", "void m() { try { } catch (Repo e) { } }"],
    ["a throws clause", "void m() throws Repo { }"],
    ["a cast", "Object m(Object o) { return (Repo) o; }"],
    ["a class literal", "Object k = Repo.class;"],
    ["a method reference", "Runnable k = Repo::open;"],
    ["a nested type's owner", "Repo.Entry e;"],
    ["a constructor", "Object k = new Repo();"],
  ])("points a package wildcard at the file whose name is used as %s", async (_form, body) => {
    const edges = await jvmFileEdgesOf({
      [`${LIB}/Repo.java`]: type("lib", "public class Repo"),
      [`${LIB}/Unused.java`]: type("lib", "public class Unused"),
      [APP]: app("import lib.*;", body),
    });
    expect(edges).toEqual([`${APP} -> ${LIB}/Repo.java [lib.*]`]);
  });

  it("reads a supertype written in the class header", async () => {
    const edges = await jvmFileEdgesOf({
      [`${LIB}/Base.java`]: type("lib", "public class Base"),
      [APP]: "package app;\nimport lib.*;\nclass App extends Base {}\n",
    });
    expect(edges).toEqual([`${APP} -> ${LIB}/Base.java [lib.*]`]);
  });

  it("gives no edge for a wildcard without a used name, or over a package outside the project", async () => {
    const edges = await jvmFileEdgesOf({
      [`${LIB}/List.java`]: type("lib", "public class List"),
      [APP]: app("import java.util.*;", "List items;"),
      "src/main/java/app/Idle.java": "package app;\nimport lib.*;\nclass Idle {}\n",
    });
    expect(edges).toEqual([]);
  });

  it("lets an explicit import win over the wildcard", async () => {
    const edges = await jvmFileEdgesOf({
      [`${LIB}/Repo.java`]: type("lib", "public class Repo"),
      "src/main/java/other/Repo.java": type("other", "public class Repo"),
      [APP]: app("import lib.*;\nimport other.Repo;", "Repo r;"),
    });
    expect(edges).toEqual([`${APP} -> src/main/java/other/Repo.java [other.Repo]`]);
  });

  it("lets the importer's own package and its own nested types win over the wildcard", async () => {
    const edges = await jvmFileEdgesOf({
      [`${LIB}/Repo.java`]: type("lib", "public class Repo"),
      [`${LIB}/Entry.java`]: type("lib", "public class Entry"),
      [`${LIB}/T.java`]: type("lib", "public class T"),
      "src/main/java/app/Repo.java": type("app", "class Repo"),
      [APP]: app("import lib.*;", "Repo r; Entry e; static class Entry {} <T> T m() { return null; }"),
    });
    expect(edges).toEqual([]);
  });

  it("does not read a variable or a method as a type", async () => {
    const edges = await jvmFileEdgesOf({
      [`${LIB}/repo.java`]: type("lib", "public class repo"),
      [`${LIB}/open.java`]: type("lib", "public class open"),
      [APP]: app("import lib.*;", "void m(Object repo) { repo.hashCode(); open(); }"),
    });
    expect(edges).toEqual([]);
  });

  it("keeps a package-private type out: `Record` is then java.lang's", async () => {
    const edges = await jvmFileEdgesOf({
      [`${LIB}/Record.java`]: type("lib", "class Record"),
      [APP]: app("import lib.*;", "Record r;"),
    });
    expect(edges).toEqual([]);
  });

  it("gives no edge when two wildcards declare the name", async () => {
    const edges = await jvmFileEdgesOf({
      [`${LIB}/Repo.java`]: type("lib", "public class Repo"),
      "src/main/java/other/Repo.java": type("other", "public class Repo"),
      [APP]: app("import lib.*;\nimport other.*;", "Repo r;"),
    });
    expect(edges).toEqual([]);
  });

  it("points a type's wildcard at the file of the type, static or not", async () => {
    const edges = await jvmFileEdgesOf({
      [`${LIB}/Math2.java`]: type("lib", "public class Math2"),
      [`${LIB}/Outer.java`]: type("lib", "public class Outer"),
      [APP]: app("import static lib.Math2.*;\nimport lib.Outer.*;\nimport static java.lang.Math.*;", ""),
    });
    expect(edges).toEqual([`${APP} -> ${LIB}/Math2.java [lib.Math2.*]`, `${APP} -> ${LIB}/Outer.java [lib.Outer.*]`]);
  });

  it("points an import at the file of an annotation type, and leaves a library's alone", async () => {
    const edges = await jvmFileEdgesOf({
      [`${LIB}/Marker.java`]: type("lib", "public @interface Marker"),
      [APP]: app("import lib.Marker;\nimport org.lib2.Marker;", "@Marker int k;"),
    });
    expect(edges).toEqual([`${APP} -> ${LIB}/Marker.java [lib.Marker]`]);
  });

  it("reaches Kotlin files by wildcard, by name and through their file class", async () => {
    const kotlin = "src/main/kotlin/anywhere";
    const edges = await jvmFileEdgesOf({
      [`${kotlin}/models.kt`]: "package lib\n\nclass Repo\nclass Order\n",
      [`${kotlin}/text.kt`]: "package lib\n\nfun trim(s: String) = s\n",
      [APP]: app("import lib.*;\nimport lib.Order;\nimport static lib.TextKt.trim;", "Repo r; Order o;"),
    });
    expect(edges.map((edge) => edge.replace(/ \[.*/, ""))).toEqual([
      `${APP} -> ${kotlin}/models.kt`,
      `${APP} -> ${kotlin}/text.kt`,
    ]);
  });

  it("prefers the importer's own source root among copies, and gives no edge from a third root", async () => {
    const edges = await jvmFileEdgesOf({
      "a/src/main/java/lib/Repo.java": type("lib", "public class Repo"),
      "b/src/main/java/lib/Repo.java": type("lib", "public class Repo"),
      "a/src/main/java/app/App.java": app("import lib.*;", "Repo r;"),
      "b/src/main/java/app2/App.java": app("import lib.Repo;", "Repo r;", "app2"),
      "c/src/main/java/app3/App.java": app("import lib.Repo;", "Repo r;", "app3"),
    });
    expect(edges).toEqual([
      "a/src/main/java/app/App.java -> a/src/main/java/lib/Repo.java [lib.*]",
      "b/src/main/java/app2/App.java -> b/src/main/java/lib/Repo.java [lib.Repo]",
    ]);
  });

  it.each([
    ["a superclass", "public class Base { public static class Entry {} }", "class App extends x.Base"],
    [
      "an interface",
      "public interface Base<T> { class Entry {} }",
      "class App implements java.io.Serializable, Base<String>",
    ],
    ["an interface's interface", "public interface Base { interface Entry {} }", "interface App extends Base"],
  ])("lets a nested type inherited from %s win over the wildcard", async (_form, base, header) => {
    const edges = await jvmFileEdgesOf({
      [`${LIB}/Entry.java`]: type("lib", "public class Entry"),
      [`${LIB}/Free.java`]: type("lib", "public class Free"),
      "src/main/java/x/Base.java": `package x;\n${base}\n`,
      [APP]: `package app;\nimport lib.*;\nimport x.Base;\n${header} { Entry e = null; Free f = null; }\n`,
    });
    expect(edges).toEqual([`${APP} -> ${LIB}/Free.java [lib.*]`, `${APP} -> src/main/java/x/Base.java [x.Base]`]);
  });

  it("gives a tie with a stray copy to the file whose path spells the import, for a named import only", async () => {
    const edges = await jvmFileEdgesOf({
      "api/src/main/java/com/acme/util/Text.java": type("com.acme.util", "public class Text"),
      "templates/Text.java": type("com.acme.util", "public class Text"),
      [APP]: app("import com.acme.util.Text;", ""),
      "src/main/java/app/Wildcard.java": app("import com.acme.util.*;", "Text t;"),
    });
    expect(edges).toEqual([`${APP} -> api/src/main/java/com/acme/util/Text.java [com.acme.util.Text]`]);
  });

  it.each([
    "common/src/main/java21",
    "common/src/main/gen",
    "common/src/main/groovy",
    "jvm/src/main/java21",
    "js/src/main/gen",
    "native/src/jvmMain/gen",
    "common/src/integrationTest/groovy",
  ])("reads the Gradle module of %s as a module, not as a platform", async (root) => {
    const edges = await jvmFileEdgesOf({
      "api/src/main/java/com/acme/util/Text.java": type("com.acme.util", "public class Text"),
      [`${root}/app/U.java`]: app("import com.acme.util.Text;", ""),
    });
    expect(edges).toEqual([`${root}/app/U.java -> api/src/main/java/com/acme/util/Text.java [com.acme.util.Text]`]);
  });

  it("lets the default package win over the wildcard for a file without a package clause", async () => {
    const edges = await jvmFileEdgesOf({
      [`${LIB}/Repo.java`]: type("lib", "public class Repo"),
      "src/main/java/Repo.java": "class Repo {}\n",
      "src/main/java/App.java": "import lib.*;\nclass App { Repo r; }\n",
    });
    expect(edges).toEqual([]);
  });

  it("points a static import at a package-private record of the importer's own package only", async () => {
    const record = "package lib;\n\nrecord Conf(int size) {\n  static Conf of() { return null; }\n}\n";
    const edges = await jvmFileEdgesOf({
      "src/main/java/any/Conf.java": record,
      "src/main/java/lib/User.java": "package lib;\nimport static lib.Conf.of;\nclass User { Object o = of(); }\n",
      [APP]: app("import static lib.Conf.of;", ""),
    });
    expect(edges).toEqual(["src/main/java/lib/User.java -> src/main/java/any/Conf.java [lib.Conf.of]"]);
  });

  it("points an import at the unparseable file named after the type", async () => {
    const edges = await jvmFileEdgesOf({
      "x/Repo.java": "package lib;\npublic value class Repo { int a; }\n",
      "x/Whole.java": "package lib;\nclass Other {}\n",
      [APP]: app("import lib.Repo;\nimport lib.Whole;", ""),
    });
    expect(edges).toEqual([`${APP} -> x/Repo.java [lib.Repo]`]);
  });

  it("keeps the edge when a later run walks the importer alone", async () => {
    const sources = {
      "x/models.java": "package lib;\npublic class Repo {}\n",
      [APP]: app("import lib.*;", "Repo r;"),
    };
    const edges = await jvmFileEdgesOf(sources, [Object.keys(sources), [APP]]);
    expect(edges).toEqual([`${APP} -> x/models.java [lib.*]`]);
  });

  it("does not prefer a common copy of a foreign module to the file whose path spells the import", async () => {
    const source = "c/src/main/java/app/App.java";
    const target = "a/src/main/java/com/acme/util/Text.java";
    const edges = await jvmFileEdgesOf({
      [target]: type("com.acme.util", "public class Text"),
      "s/src/commonMain/kotlin/util/Text.kt": "package com.acme.util\n\nclass Text\n",
      [source]: app("import com.acme.util.Text;", ""),
    });
    expect(edges).toEqual([`${source} -> ${target} [com.acme.util.Text]`]);
  });

  it.each([
    ["common/src", "import com.acme.util.Text;"],
    ["common/src", "import static com.acme.util.Text.max;"],
    ["common/src/testFixtures/java21", "import com.acme.util.Text;"],
    ["common/src/jmh/java21", "import com.acme.util.Text;"],
    ["common/src/it/groovy", "import com.acme.util.Text;"],
  ])("lets a file of %s read a plain `main` set through `%s`", async (root, statement) => {
    const source = `${root}/app/U.java`;
    const target = "api/src/main/java/com/acme/util/Text.java";
    const edges = await jvmFileEdgesOf({
      [target]: type("com.acme.util", "public class Text"),
      [source]: app(statement, ""),
    });
    expect(edges.map((edge) => edge.replace(/ \[.*/, ""))).toEqual([`${source} -> ${target}`]);
  });

  it.each(["testFixtures", "jmh", "it"])("reads `common/src/%s` as a set of a Gradle module", async (set) => {
    const source = `common/src/${set}/java21/app/U.java`;
    const target = "core/src/jvmMain/kotlin/com/acme/util/Text.kt";
    const edges = await jvmFileEdgesOf({
      [target]: "package com.acme.util\n\nclass Text\n",
      [source]: app("import com.acme.util.Text;", ""),
    });
    expect(edges).toEqual([`${source} -> ${target} [com.acme.util.Text]`]);
  });
});

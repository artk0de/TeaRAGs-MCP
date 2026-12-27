/**
 * Bash `source` / `.` → file edges (bd tea-rags-mcp-d9z2r.3). The runner's
 * default replayed `source x.sh` as a call of a function named `sh`. Each case
 * indexes a project on disk through the codegraph provider (real walker, facade,
 * resolver, DuckDB) and reads the file graph back from the store.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { DuckDbGraphClient } from "../../../../../../src/core/adapters/duckdb/client.js";
import { readManifestFiles } from "../../../../../../src/core/adapters/filesystem/dependency-manifests.js";
import { LanguageFactory } from "../../../../../../src/core/domains/language/index.js";
import { collectSymbols } from "../../../../../../src/core/domains/language/kernel/collect-symbols.js";
import { DefaultSymbolIdComposer } from "../../../../../../src/core/domains/language/kernel/symbol-id.js";
import { runMigrations } from "../../../../../../src/core/domains/maintenance/migration/database/runner.js";
import { CodegraphEnrichmentProvider } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/provider.js";
import { InMemoryGlobalSymbolTable } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

const MIGRATIONS_DIR = resolvePath(
  import.meta.dirname,
  "../../../../../../src/core/domains/maintenance/migration/database/migrations",
);

const languageFactory = await LanguageFactory.preloaded({ manifestFilesReader: readManifestFiles });

const FUNCTION_SCRIPT = "log_info() {\n  echo info\n}\n";

describe("Bash source file edges", () => {
  const temporaryDirs: string[] = [];

  afterEach(() => {
    for (const dir of temporaryDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function temporaryDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "tea-rags-bash-file-edges-"));
    temporaryDirs.push(dir);
    return dir;
  }

  /** The stored file graph of a project, each edge as `source -> target [import text]`. */
  async function edgesOf(sources: Readonly<Record<string, string>>): Promise<string[]> {
    const root = temporaryDir();
    for (const [relPath, text] of Object.entries(sources)) {
      mkdirSync(dirname(join(root, relPath)), { recursive: true });
      writeFileSync(join(root, relPath), text);
    }
    const client = new DuckDbGraphClient({ path: join(temporaryDir(), "g.duckdb") });
    await client.init();
    try {
      await runMigrations(client, MIGRATIONS_DIR);
      const provider = new CodegraphEnrichmentProvider({
        graphDb: client,
        symbolTable: new InMemoryGlobalSymbolTable(),
        languageFactory,
        composer: new DefaultSymbolIdComposer(),
        collectSymbols,
      });
      await provider.streamFileBatch(root, Object.keys(sources));
      await provider.finalizeSignals(root);
      const graph = await client.readFileDependencyGraph();
      return graph.edges
        .map((edge) => `${edge.sourceRelPath} -> ${edge.targetRelPath} [${edge.importText ?? ""}]`)
        .sort();
    } finally {
      await client.close();
    }
  }

  /** `scripts/run.sh` holding `body`, beside a library at each of `libraries`. */
  const edgesOfScript = async (body: string, libraries: readonly string[]): Promise<string[]> =>
    edgesOf({ ...Object.fromEntries(libraries.map((relPath) => [relPath, FUNCTION_SCRIPT])), "scripts/run.sh": body });

  describe("a path relative to nothing stated", () => {
    it.each([
      ["source", "source ./log.sh\n", "./log.sh"],
      ["the dot command", ". ./log.sh\n", "./log.sh"],
      ["no leading dot", "source log.sh\n", "log.sh"],
      ["double quotes", 'source "./log.sh"\n', "./log.sh"],
      ["single quotes", "source './log.sh'\n", "./log.sh"],
      ["arguments for the sourced script", "source ./log.sh --verbose\n", "./log.sh"],
      ["a redirect", "source ./log.sh 2>/dev/null\n", "./log.sh"],
      ["a file guard", "[[ -f ./log.sh ]] && . ./log.sh\n", "./log.sh"],
      ["a function body", "setup() {\n  source ./log.sh\n}\n", "./log.sh"],
      ["an if block", "if [ -r ./log.sh ]; then\n  . ./log.sh\nfi\n", "./log.sh"],
      ["a subshell", "level=$(. ./log.sh && echo $LEVEL)\n", "./log.sh"],
    ])("resolves against the script's directory: %s", async (_form, body, importText) => {
      expect(await edgesOfScript(body, ["scripts/log.sh"])).toEqual([
        `scripts/run.sh -> scripts/log.sh [${importText}]`,
      ]);
    });

    it("unescapes a space in an unquoted path", async () => {
      expect(await edgesOfScript("source ./my\\ log.sh\n", ["scripts/my log.sh"])).toEqual([
        "scripts/run.sh -> scripts/my log.sh [./my\\ log.sh]",
      ]);
    });

    it("climbs out of the script's directory", async () => {
      expect(await edgesOfScript("source ../lib/log.sh\n", ["lib/log.sh"])).toEqual([
        "scripts/run.sh -> lib/log.sh [../lib/log.sh]",
      ]);
    });

    it("falls back to the repository root", async () => {
      expect(await edgesOfScript("source lib/log.sh\n", ["lib/log.sh"])).toEqual([
        "scripts/run.sh -> lib/log.sh [lib/log.sh]",
      ]);
    });

    it("prefers the script's directory to the repository root", async () => {
      expect(await edgesOfScript("source lib/log.sh\n", ["lib/log.sh", "scripts/lib/log.sh"])).toEqual([
        "scripts/run.sh -> scripts/lib/log.sh [lib/log.sh]",
      ]);
    });

    it("gives one edge per statement when several share a line", async () => {
      expect(
        await edgesOfScript("source ./a.sh; . ./b.sh && . ./c.sh\n", ["scripts/a.sh", "scripts/b.sh", "scripts/c.sh"]),
      ).toEqual([
        "scripts/run.sh -> scripts/a.sh [./a.sh]",
        "scripts/run.sh -> scripts/b.sh [./b.sh]",
        "scripts/run.sh -> scripts/c.sh [./c.sh]",
      ]);
    });

    it.each([
      ["only variables", "LOG_LEVEL=info\nexport LOG_LEVEL\n"],
      ["nothing", ""],
    ])("reaches a script that declares no function: %s", async (_content, text) => {
      expect(await edgesOf({ "scripts/env.bash": text, "scripts/run.sh": "source ./env.bash\n" })).toEqual([
        "scripts/run.sh -> scripts/env.bash [./env.bash]",
      ]);
    });

    it.each([
      ["a file the project does not hold", "source ./missing.sh\n"],
      ["a namesake in another directory", "source ./other/log.sh\n"],
      ["a path above the repository root", "source ../../log.sh\n"],
      ["the script itself", "source ./run.sh\n"],
    ])("gives no edge for %s", async (_miss, body) => {
      expect(await edgesOfScript(body, ["log.sh", "lib/log.sh"])).toEqual([]);
    });
  });

  describe("a path that starts at the script's own directory", () => {
    it.each([
      ['$(dirname "$0")', '$(dirname "$0")/log.sh'],
      ["$(dirname $0) unquoted", "$(dirname $0)/log.sh"],
      ["backticks", "`dirname $0`/log.sh"],
      ['$(dirname "$BASH_SOURCE")', '$(dirname "$BASH_SOURCE")/log.sh'],
      [`$(dirname "\${BASH_SOURCE[0]}")`, `$(dirname "\${BASH_SOURCE[0]}")/log.sh`],
      [`$(dirname -- "\${BASH_SOURCE[0]:-$0}")`, `$(dirname -- "\${BASH_SOURCE[0]:-$0}")/log.sh`],
      [`\${BASH_SOURCE%/*}`, `\${BASH_SOURCE%/*}/log.sh`],
      [`\${BASH_SOURCE[0]%/*}`, `\${BASH_SOURCE[0]%/*}/log.sh`],
      [`\${0%/*}`, `\${0%/*}/log.sh`],
      ["cd && pwd", `$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)/log.sh`],
      ["cd && pwd, silenced", '$(cd -- "$(dirname "$0")" >/dev/null 2>&1 && pwd -P)/log.sh'],
      ["cd; pwd", '$(cd "$(dirname "$0")"; pwd)/log.sh'],
    ])("drops the leading %s", async (_form, path) => {
      expect(await edgesOfScript(`source "${path}"\n`, ["scripts/log.sh"])).toEqual([
        `scripts/run.sh -> scripts/log.sh [${path}]`,
      ]);
    });

    it("reads the directory outside the quotes of the rest", async () => {
      expect(await edgesOfScript('. "$(dirname "$0")"/log.sh\n', ["scripts/log.sh"])).toEqual([
        'scripts/run.sh -> scripts/log.sh [$(dirname "$0")"/log.sh]',
      ]);
    });

    it("follows a parent directory written after it or inside the cd", async () => {
      const body = 'source "$(dirname "$0")/../lib/a.sh"\nsource "$(cd "$(dirname "$0")/.." && pwd)/lib/b.sh"\n';
      expect(await edgesOfScript(body, ["lib/a.sh", "lib/b.sh"])).toEqual([
        'scripts/run.sh -> lib/a.sh [$(dirname "$0")/../lib/a.sh]',
        'scripts/run.sh -> lib/b.sh [$(cd "$(dirname "$0")/.." && pwd)/lib/b.sh]',
      ]);
    });

    it.each([
      ["a plain assignment", `DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"`],
      ["a readonly one", 'readonly DIR="$(dirname "$0")"'],
      ["a parameter expansion", `DIR=\${BASH_SOURCE%/*}`],
    ])("reads a variable set by %s", async (_form, assignment) => {
      // Two more files end with `log.sh`, so only the assignment settles it.
      const libraries = ["scripts/log.sh", "log.sh", "lib/log.sh"];
      expect(await edgesOfScript(`${assignment}\nsource "$DIR/log.sh"\n. "\${DIR}"/log.sh\n`, libraries)).toEqual([
        "scripts/run.sh -> scripts/log.sh [$DIR/log.sh]",
      ]);
    });

    it("reads a local variable of a function", async () => {
      const body = 'load() {\n  local here\n  here="$(dirname "$0")"\n  source "$here/log.sh"\n}\n';
      expect(await edgesOfScript(body, ["scripts/log.sh"])).toEqual([
        "scripts/run.sh -> scripts/log.sh [$here/log.sh]",
      ]);
    });

    it.each([
      ["the repository root is not a second try", 'source "$(dirname "$0")/lib/log.sh"\n'],
      ["the caller's directory", `source "$(dirname "\${BASH_SOURCE[1]}")/log.sh"\n`],
      ["another file's directory", 'source "$(dirname "$1")/log.sh"\n'],
      ["a cd that prints something else", 'source "$(cd "$(dirname "$0")" && ls)/log.sh"\n'],
      ["a variable given two values", 'DIR="$(dirname "$0")"\nDIR=/opt/tool\nsource "$DIR/log.sh"\n'],
      ["a variable appended to", 'DIR="$(dirname "$0")"\nDIR+=/plugins\nsource "$DIR/log.sh"\n'],
      ["a variable given its two values the other way", 'DIR=/opt/tool\nDIR="$(dirname "$0")"\nsource "$DIR/log.sh"\n'],
      ["a variable only appended to", 'DIR+="$(dirname "$0")"\nsource "$DIR/log.sh"\n'],
      ["a suffix glued to the directory", 'source "$(dirname "$0")-extra/log.sh"\n'],
    ])("gives no edge: %s", async (_miss, body) => {
      const libraries = ["scripts/log.sh", "lib/log.sh", "scripts/-extra/log.sh"];
      expect(await edgesOfScript(body, libraries)).toEqual([]);
    });
  });

  describe("a path that starts at a variable nobody can read", () => {
    it.each([
      ['source "$PLUGIN_CORE_AVAILABLE_PATH/common/functions.sh"', "$PLUGIN_CORE_AVAILABLE_PATH/common/functions.sh"],
      [`source "\${ROOT}/common/functions.sh"`, `\${ROOT}/common/functions.sh`],
      ["source $ROOT/common/functions.sh", "$ROOT/common/functions.sh"],
      [`source "\${ROOT:?not set}/common/functions.sh"`, `\${ROOT:?not set}/common/functions.sh`],
      ['source "$BATS_ROOT/$BATS_LIBDIR/common/functions.sh"', "$BATS_ROOT/$BATS_LIBDIR/common/functions.sh"],
    ])("reaches the one project file ending with the rest: %s", async (statement, importText) => {
      const libraries = ["plugins/common/functions.sh", "plugins/config/functions.sh", "plugins/uncommon/functions.sh"];
      expect(await edgesOfScript(`${statement}\n`, libraries)).toEqual([
        `scripts/run.sh -> plugins/common/functions.sh [${importText}]`,
      ]);
    });

    it("reaches a file at the repository root path itself", async () => {
      expect(await edgesOfScript('source "$ROOT/lib/log.sh"\n', ["lib/log.sh"])).toEqual([
        "scripts/run.sh -> lib/log.sh [$ROOT/lib/log.sh]",
      ]);
    });

    it.each([
      ["two files end with the rest", 'source "$ROOT/lib/log.sh"\n', ["lib/log.sh", "plugins/lib/log.sh"]],
      ["the rest has no directory", 'source "$ROOT/log.sh"\n', ["lib/log.sh"]],
      ["the rest hides its missing directory", 'source "$ROOT/./log.sh"\n', ["lib/log.sh"]],
      ["the rest climbs", 'source "$ROOT/../lib/log.sh"\n', ["lib/log.sh"]],
      ["the name only ends alike", 'source "$ROOT/lib/log.sh"\n', ["mylib/log.sh"]],
      ["the only match is the script itself", 'source "$ROOT/scripts/run.sh"\n', []],
      ["a second variable stands inside the rest", 'source "$ROOT/lib/$NAME/conf/log.sh"\n', ["lib/a/conf/log.sh"]],
      ["the variable is glued to the rest", 'source "$ROOT-lib/a/log.sh"\n', ["-lib/a/log.sh"]],
      ["the variable is escaped", 'source "\\$ROOT/lib/log.sh"\n', ["lib/log.sh"]],
      ["the variable is quoted literally", "source '$ROOT/lib/log.sh'\n", ["lib/log.sh"]],
    ])("gives no edge when %s", async (_miss, body, libraries) => {
      expect(await edgesOfScript(body, libraries)).toEqual([]);
    });
  });

  describe("anything else", () => {
    it.each([
      ["a command's output", 'source "$(brew --prefix)/lib/log.sh"\n'],
      ["a positional parameter", 'source "$1/lib/log.sh"\n'],
      ["a variable alone", 'source "$LIB"\n'],
      ["a trimmed variable", `source "\${LIB%/*}/lib/log.sh"\n`],
      ["a default value", `source "\${LIB:-/usr}/lib/log.sh"\n`],
      ["a variable in the file name", "source ../lib/$name.sh\n"],
      ["standard input", "source /dev/stdin <<< 'echo hi'\n"],
      ["process substitution", "source <(cat ../lib/log.sh)\n"],
      ["a command that is no source", "cat ../lib/log.sh\nbash ../lib/log.sh\n"],
      ["no argument", "source\n"],
    ])("gives no edge: %s", async (_form, body) => {
      expect(await edgesOfScript(body, ["lib/log.sh"])).toEqual([]);
    });

    // Each project holds the file a literal reading of the path would reach.
    it.each([
      ["a home directory", "source ~/lib/log.sh\n", "scripts/~/lib/log.sh"],
      ["a glob", "source ../lib/*.sh\n", "lib/*.sh"],
      ["a brace list", "source ../lib/{log,x}.sh\n", "lib/{log,x}.sh"],
      ["an absolute path", "source /lib/log.sh\n. /etc/profile\n", "scripts/lib/log.sh"],
    ])("does not read literally: %s", async (_form, body, literal) => {
      expect(await edgesOfScript(body, ["lib/log.sh", literal])).toEqual([]);
    });

    it.each([
      ["the file's extension", "source missing.sh\n", "sh"],
      ["the file", 'source "$PLUGINS/common/functions"\n', "functions"],
      ["a system file", ". /usr/share/debconf/confmodule\n", "confmodule"],
    ])("never lands on a function named like %s", async (_namesake, body, functionName) => {
      const edges = await edgesOf({
        "lib/names.sh": `${functionName}() {\n  echo namesake\n}\n`,
        "scripts/run.sh": body,
      });
      expect(edges).toEqual([]);
    });
  });

  it("follows the shapes of bats-core and of a directory-relative helper", async () => {
    expect(
      await edgesOf({
        "lib/bats-core/common.bash": FUNCTION_SCRIPT,
        "lib/bats-core/tracing.bash":
          '#!/usr/bin/env bash\n\n# shellcheck source=lib/bats-core/common.bash\nsource "$BATS_ROOT/$BATS_LIBDIR/bats-core/common.bash"\n',
        "tools/helper.bash": `. "$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)/config.sh"\n`,
        "tools/config.sh": `TMP=\${TMP:-/tmp}\n`,
      }),
    ).toEqual([
      "lib/bats-core/tracing.bash -> lib/bats-core/common.bash [$BATS_ROOT/$BATS_LIBDIR/bats-core/common.bash]",
      `tools/helper.bash -> tools/config.sh [$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)/config.sh]`,
    ]);
  });
});

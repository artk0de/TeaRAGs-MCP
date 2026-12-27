/**
 * Which project file a Bash `source` / `.` names (bd tea-rags-mcp-d9z2r.3).
 *
 * The walker reads the statement (`walker/passes/sourced-script-paths.ts`); this
 * asks the symbol table which file that is, never the disk. How a path is tried
 * depends on what it is relative to:
 *
 *   - nothing stated: the script's directory, then the repository root. The
 *     shell takes the working directory, and scripts are run from either.
 *   - the script's directory: that directory alone.
 *   - a variable the script does not show: the one project file whose path ends
 *     with the rest. The rest must have a directory part, since a file name
 *     alone proves little; two such files give no answer.
 *
 * A statement without a readable path is `unknown`, like one whose file the
 * project does not hold.
 */

import { posix } from "node:path";

import { identifierEntry } from "../../../../contracts/identifier-record.js";
import type {
  CallContext,
  GlobalSymbolTable,
  RelPath,
  SourcedScriptPath,
} from "../../../../contracts/types/codegraph.js";
import type { ImportFileMapper, ImportFileTarget } from "../../../../contracts/types/language.js";
import { RunScopedMemo } from "../../kernel/index.js";

interface BashProjectFilesOfTable {
  /**
   * `GlobalSymbolTable#size` when it was read. It counts definitions, not files:
   * a table that gained some is read again, one that gained only files without
   * definitions is not.
   */
  readonly tableSize: number;
  readonly filesByName: ReadonlyMap<string, readonly RelPath[]>;
}

/** The project's files by file name, read once per run. */
export class BashProjectFiles {
  private readonly filesOfTable = new RunScopedMemo<GlobalSymbolTable, BashProjectFilesOfTable>();

  /** The one file whose path is `pathEnd` or ends with `/pathEnd`. */
  onlyFileEndingWith(pathEnd: string, ctx: CallContext): RelPath | undefined {
    const namesakes = this.filesByName(ctx).get(posix.basename(pathEnd)) ?? [];
    const matches = namesakes.filter((relPath) => relPath === pathEnd || relPath.endsWith(`/${pathEnd}`));
    return matches.length === 1 ? matches[0] : undefined;
  }

  private filesByName(ctx: CallContext): ReadonlyMap<string, readonly RelPath[]> {
    const table = ctx.symbolTable;
    const tableSize = table.size();
    const known = this.filesOfTable.get(ctx.runScope, table);
    if (known?.tableSize === tableSize) return known.filesByName;
    const filesByName = new Map<string, RelPath[]>();
    for (const relPath of table.listFiles?.() ?? []) {
      const name = posix.basename(relPath);
      const files = filesByName.get(name);
      if (files === undefined) filesByName.set(name, [relPath]);
      else files.push(relPath);
    }
    this.filesOfTable.set(ctx.runScope, table, { tableSize, filesByName });
    return filesByName;
  }
}

/** Maps the statements of ONE script: `sourcedScriptPaths` is that script's reading. */
export class BashImportFileMapper implements ImportFileMapper {
  constructor(
    private readonly sourcedScriptPaths: Readonly<Record<string, SourcedScriptPath>> | undefined,
    private readonly projectFiles: BashProjectFiles,
  ) {}

  mapImportToFile(importText: string, fromFile: RelPath, ctx: CallContext): ImportFileTarget {
    const sourced = identifierEntry(this.sourcedScriptPaths, importText);
    const relPath = sourced === undefined ? undefined : this.fileOf(sourced, fromFile, ctx);
    return relPath === undefined ? { kind: "unknown" } : { kind: "project", relPath };
  }

  private fileOf({ origin, path }: SourcedScriptPath, fromFile: RelPath, ctx: CallContext): RelPath | undefined {
    if (origin === "unreadVariable") {
      return path.includes("/") ? this.projectFiles.onlyFileEndingWith(path, ctx) : undefined;
    }
    const besideScript = posix.join(posix.dirname(fromFile), path);
    const candidates = origin === "unstated" ? [besideScript, path] : [besideScript];
    return candidates.find((candidate) => ctx.symbolTable.hasFile(candidate));
  }
}

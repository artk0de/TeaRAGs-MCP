/**
 * jsconfig.json `paths` and `baseUrl` (bd tea-rags-mcp-js2s9).
 *
 * Parsed by the TypeScript compiler, as the TypeScript resolver parses
 * tsconfig.json: it reads JSONC and follows `extends`. The compiler gets a
 * virtual host over the manifests the injected reader found, so nothing here
 * touches the disk. It is loaded on the first specifier that has a config above
 * it, never for a project without one.
 */

import { posix } from "node:path";

import type ts from "typescript";

import type { ManifestFile } from "../../../../contracts/types/language.js";
import { ancestorDirs, type EcmascriptModuleFileLookup } from "../../shared/ecmascript-package-map.js";
import { selectSpecifierPattern } from "../../shared/ecmascript-specifier-patterns.js";
import { loadTypeScriptCompiler } from "../../typescript/resolver/program/index.js";

const JSCONFIG_FILE = "jsconfig.json";
const TSCONFIG_FILE = "tsconfig.json";

/** Config files worth reading up front; an `extends` target of another name is read on demand. */
export function isJavascriptPathConfigFile(fileName: string): boolean {
  return fileName === JSCONFIG_FILE || fileName === TSCONFIG_FILE;
}

/** Where the compiler sees the project; a real root would let two hosts disagree on separators. */
const VIRTUAL_ROOT = "/project";

/** One config's mapping. Both bases are repo-relative, outside the repository when they start with `..`. */
interface PathAliases {
  paths: Record<string, string[]>;
  pathsBase: string;
  baseUrl?: string;
}

export interface JavascriptAliasTarget {
  relPath: string | undefined;
  /**
   * A pattern the author wrote for this name. `false` for `baseUrl` and the
   * bare `"*"`, which match every npm package too.
   */
  explicit: boolean;
}

export class JavascriptPathAliasMap {
  private readonly contents = new Map<string, string>();
  private readonly requestedNames = new Set<string>();
  private readonly aliasesByConfig = new Map<string, PathAliases | null>();

  /** `readFilesNamed` finds the config files an `extends` names. */
  constructor(
    configFiles: readonly ManifestFile[],
    private readonly readFilesNamed: (fileName: string) => readonly ManifestFile[],
  ) {
    this.add(configFiles);
  }

  /** What the nearest config above `fromFile` makes of `specifier`, `undefined` when it says nothing. */
  resolve(specifier: string, fromFile: string, lookup: EcmascriptModuleFileLookup): JavascriptAliasTarget | undefined {
    const aliases = this.nearestAliases(fromFile);
    if (aliases === undefined) return undefined;
    const match = selectSpecifierPattern(specifier, aliases.paths);
    if (match !== null) {
      const relPath = match.value
        .map((target) =>
          lookup.moduleFile(
            posix.join(
              aliases.pathsBase,
              target.replace("*", () => match.captured),
            ),
          ),
        )
        .find((file) => file !== undefined);
      return { relPath, explicit: match.pattern !== "*" };
    }
    if (aliases.baseUrl === undefined) return undefined;
    return { relPath: lookup.moduleFile(posix.join(aliases.baseUrl, specifier)), explicit: false };
  }

  /**
   * The nearest jsconfig.json, or the nearest tsconfig.json that admits
   * JavaScript. It answers alone: a config above it does not add to it.
   */
  private nearestAliases(fromFile: string): PathAliases | undefined {
    for (const dir of ancestorDirs(fromFile)) {
      for (const fileName of [JSCONFIG_FILE, TSCONFIG_FILE]) {
        const aliases = this.aliasesOf(posix.join(dir, fileName));
        if (aliases !== null) return aliases;
      }
    }
    return undefined;
  }

  /** `null` for a config that is absent or, a tsconfig, does not cover JavaScript files. */
  private aliasesOf(configPath: string): PathAliases | null {
    if (!this.contents.has(configPath)) return null;
    let aliases = this.aliasesByConfig.get(configPath);
    if (aliases === undefined) {
      aliases = this.parse(configPath);
      this.aliasesByConfig.set(configPath, aliases);
    }
    return aliases;
  }

  private parse(configPath: string): PathAliases | null {
    const compiler = loadTypeScriptCompiler();
    const absolutePath = posix.join(VIRTUAL_ROOT, configPath);
    const read = compiler.readConfigFile(absolutePath, (path) => this.contentAt(path));
    const host: ts.ParseConfigHost = {
      useCaseSensitiveFileNames: true,
      readDirectory: () => [],
      fileExists: (path) => this.contentAt(path) !== undefined,
      readFile: (path) => this.contentAt(path),
    };
    const configDir = posix.dirname(absolutePath);
    const { options } = compiler.parseJsonConfigFileContent(
      read.config ?? {},
      host,
      configDir,
      undefined,
      absolutePath,
    );
    if (posix.basename(configPath) === TSCONFIG_FILE && options.allowJs !== true && options.checkJs !== true) {
      return null;
    }
    // Where `paths` was declared, which `extends` can move; the public typings leave it out.
    const { pathsBasePath } = options;
    const pathsDir = typeof pathsBasePath === "string" ? pathsBasePath : configDir;
    const relative = (path: string): string => posix.relative(VIRTUAL_ROOT, path);
    return {
      paths: options.paths ?? {},
      pathsBase: relative(options.baseUrl ?? pathsDir),
      ...(options.baseUrl === undefined ? {} : { baseUrl: relative(options.baseUrl) }),
    };
  }

  /** A config by its virtual path. An installed base config is not project source and is never looked for. */
  private contentAt(virtualPath: string): string | undefined {
    const relPath = posix.relative(VIRTUAL_ROOT, virtualPath);
    if (relPath.startsWith("..") || relPath.split("/").includes("node_modules")) return undefined;
    const fileName = posix.basename(relPath);
    const known = this.contents.get(relPath);
    if (known !== undefined || !fileName.endsWith(".json") || isJavascriptPathConfigFile(fileName)) return known;
    if (!this.requestedNames.has(fileName)) {
      this.requestedNames.add(fileName);
      this.add(this.readFilesNamed(fileName));
    }
    return this.contents.get(relPath);
  }

  private add(files: readonly ManifestFile[]): void {
    for (const { relDir, fileName, content } of files) this.contents.set(posix.join(relDir, fileName), content);
  }
}

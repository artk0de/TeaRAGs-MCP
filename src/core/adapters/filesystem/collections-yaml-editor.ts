/**
 * Comment-preserving editor of `<root>/.tea-rags/collections.yml` (bd tea-rags-mcp-ghdvs.1).
 *
 * Edits go through the `yaml` document model so header/inline comments and key
 * order survive. The candidate text is validated by the same reader the rest of
 * the system uses (`ProjectConfigDir#readCollections`) BEFORE it is written, so
 * an invalid edit leaves the file untouched. `collections.local.yml` is never written.
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";

import { isMap, isScalar, parseDocument, type Document } from "yaml";

import {
  DEFAULT_RECIPES_INCLUDE,
  MAIN_COLLECTION_NAME,
  type CollectionContentType,
} from "../../contracts/types/project-config.js";
import { writeFileAtomicSync } from "./atomic-file-write.js";
import { ProjectConfigDir, type ProjectConfigDirFs } from "./project-config-dir.js";
import { ProjectConfigError } from "./project-config-errors.js";

export interface CollectionDeclarationInput {
  includeIgnored?: boolean;
  name: string;
  description: string;
  type: CollectionContentType;
  /** Omitted → `DEFAULT_RECIPES_INCLUDE` is written for a recipes collection; any other type is rejected. */
  include?: string[];
  exclude?: string[];
  env?: Record<string, string>;
  /** `true` writes `docDrift: { ignore: true }`; absent writes nothing. */
  docDriftIgnore?: boolean;
}

/** Fields `update` may replace; absent = left as declared. */
export interface CollectionDeclarationPatch {
  includeIgnored?: boolean;
  description?: string;
  type?: CollectionContentType;
  include?: string[];
  exclude?: string[];
  env?: Record<string, string>;
  /** `true` sets `docDrift.ignore`; `false` removes it (and the `docDrift` block when it holds nothing else). */
  docDriftIgnore?: boolean;
}

/** Read seam of the config dir plus the two write operations the editor needs. */
export interface CollectionsYamlEditorFs extends ProjectConfigDirFs {
  writeFile: (path: string, text: string) => void;
  /** Recursive and idempotent. */
  mkdir: (path: string) => void;
}

const nodeFs: CollectionsYamlEditorFs = {
  readFile: (path) => (existsSync(path) ? readFileSync(path, "utf-8") : null),
  writeFile: writeFileAtomicSync,
  mkdir: (path) => {
    mkdirSync(path, { recursive: true });
  },
};

export class CollectionsYamlEditor {
  private readonly configDir: ProjectConfigDir;
  private readonly path: string;

  constructor(
    private readonly root: string,
    private readonly fs: CollectionsYamlEditorFs = nodeFs,
  ) {
    this.configDir = new ProjectConfigDir(root, fs);
    this.path = this.configDir.pathOf("collections");
  }

  /** Adds one collection; creates `.tea-rags/collections.yml` when absent. */
  add(decl: CollectionDeclarationInput): { path: string; created: boolean } {
    if (decl.name === MAIN_COLLECTION_NAME) {
      throw new ProjectConfigError(this.path, `${decl.name}: reserved — edit its description and type by hand`);
    }
    const existing = this.fs.readFile(this.path);
    const doc = this.parse(existing);
    if (doc.hasIn(["collections", decl.name])) {
      throw new ProjectConfigError(this.path, `${decl.name}: already declared`);
    }
    doc.setIn(["collections", decl.name], doc.createNode(toRawDeclaration(decl)));
    this.commit(doc);
    return { path: this.path, created: existing === null };
  }

  /** Removes one; `removed: false` when not declared. */
  remove(name: string): { path: string; removed: boolean } {
    if (name === MAIN_COLLECTION_NAME) {
      throw new ProjectConfigError(this.path, `${name}: main is not removable`);
    }
    const existing = this.fs.readFile(this.path);
    if (existing === null) return { path: this.path, removed: false };
    const doc = this.parse(existing);
    if (!doc.hasIn(["collections", name])) return { path: this.path, removed: false };
    doc.deleteIn(["collections", name]);
    this.commit(doc);
    return { path: this.path, removed: true };
  }

  /**
   * Replaces the given fields of one declaration. A list/map field replaces the
   * whole list/map; an empty `exclude` / `env` drops the key. Fields not given
   * and keys this editor does not know stay untouched.
   */
  update(name: string, patch: CollectionDeclarationPatch): { path: string } {
    if (name === MAIN_COLLECTION_NAME) {
      throw new ProjectConfigError(this.path, `${name}: reserved — edit its description and type by hand`);
    }
    const fields = Object.entries(patch).filter(([, value]) => value !== undefined);
    if (fields.length === 0) {
      throw new ProjectConfigError(this.path, `${name}: nothing to update — give at least one field`);
    }
    const doc = this.parse(this.fs.readFile(this.path));
    if (!doc.hasIn(["collections", name])) {
      const declared = this.declaredNames(doc);
      throw new ProjectConfigError(
        this.path,
        `'${name}' is not declared — declared: ${declared.length > 0 ? declared.join(", ") : "(none)"}`,
      );
    }
    for (const [key, value] of fields) {
      if (key === "docDriftIgnore") {
        this.applyDocDriftIgnore(doc, name, value === true);
        continue;
      }
      const path = ["collections", name, key];
      const empty = Array.isArray(value)
        ? value.length === 0
        : typeof value === "object" && Object.keys(value as object).length === 0;
      if (empty && (key === "exclude" || key === "env")) doc.deleteIn(path);
      else doc.setIn(path, doc.createNode(value));
    }
    this.commit(doc);
    return { path: this.path };
  }

  /** `true` sets `docDrift.ignore`; `false` drops it, and the `docDrift` block once it is empty. */
  private applyDocDriftIgnore(doc: Document, name: string, ignore: boolean): void {
    const block = ["collections", name, "docDrift"];
    if (ignore) {
      doc.setIn([...block, "ignore"], true);
      return;
    }
    const declared = doc.getIn(block);
    if (!isMap(declared)) return;
    declared.delete("ignore");
    if (declared.items.length === 0) doc.deleteIn(block);
  }

  private declaredNames(doc: Document): string[] {
    const map = doc.getIn(["collections"]);
    return isMap(map) ? map.items.map((pair) => String(isScalar(pair.key) ? pair.key.value : pair.key)) : [];
  }

  private parse(text: string | null): Document {
    const doc = parseDocument(text ?? "");
    const [error] = doc.errors;
    if (error) throw new ProjectConfigError(this.path, `invalid YAML — ${error.message}`);
    return doc;
  }

  /** Validate the candidate through the real reader, then write. */
  private commit(doc: Document): void {
    const text = doc.toString();
    const candidate: ProjectConfigDirFs = {
      readFile: (path) => (path === this.path ? text : this.fs.readFile(path)),
    };
    new ProjectConfigDir(this.root, candidate).readCollections();
    this.fs.mkdir(this.configDir.dir);
    this.fs.writeFile(this.path, text);
  }
}

function toRawDeclaration(decl: CollectionDeclarationInput): Record<string, unknown> {
  const include = decl.include ?? (decl.type === "recipes" ? DEFAULT_RECIPES_INCLUDE : undefined);
  const raw: Record<string, unknown> = {
    description: decl.description,
    type: decl.type,
    ...(include ? { include: [...include] } : {}),
  };
  if (decl.exclude !== undefined && decl.exclude.length > 0) raw.exclude = decl.exclude;
  if (decl.env !== undefined && Object.keys(decl.env).length > 0) raw.env = decl.env;
  if (decl.docDriftIgnore === true) raw.docDrift = { ignore: true };
  if (decl.includeIgnored === true) raw.includeIgnored = true;
  return raw;
}

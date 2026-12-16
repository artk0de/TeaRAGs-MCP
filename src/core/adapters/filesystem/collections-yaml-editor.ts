/**
 * Comment-preserving editor of `<root>/.tea-rags/collections.yml` (bd tea-rags-mcp-ghdvs.1).
 *
 * Edits go through the `yaml` document model so header/inline comments and key
 * order survive. The candidate text is validated by the same reader the rest of
 * the system uses (`ProjectConfigDir#readCollections`) BEFORE it is written, so
 * an invalid edit leaves the file untouched. `collections.local.yml` is never written.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

import { parseDocument, type Document } from "yaml";

import { MAIN_COLLECTION_NAME, type CollectionContentType } from "../../contracts/types/project-config.js";
import { ProjectConfigDir, type ProjectConfigDirFs } from "./project-config-dir.js";
import { ProjectConfigError } from "./project-config-errors.js";

export interface CollectionDeclarationInput {
  name: string;
  description: string;
  type: CollectionContentType;
  include: string[];
  exclude?: string[];
  env?: Record<string, string>;
}

/** Read seam of the config dir plus the two write operations the editor needs. */
export interface CollectionsYamlEditorFs extends ProjectConfigDirFs {
  writeFile: (path: string, text: string) => void;
  /** Recursive and idempotent. */
  mkdir: (path: string) => void;
}

const nodeFs: CollectionsYamlEditorFs = {
  readFile: (path) => (existsSync(path) ? readFileSync(path, "utf-8") : null),
  writeFile: (path, text) => {
    writeFileSync(path, text, "utf-8");
  },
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
  const raw: Record<string, unknown> = { description: decl.description, type: decl.type, include: decl.include };
  if (decl.exclude !== undefined && decl.exclude.length > 0) raw.exclude = decl.exclude;
  if (decl.env !== undefined && Object.keys(decl.env).length > 0) raw.env = decl.env;
  return raw;
}

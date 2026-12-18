/**
 * Doc sections of a registered project, read out of its existing index
 * (bd tea-rags-mcp-kv08a.1). Read-only: the project alias resolves through the
 * production `CollectionRegistry`, Qdrant through `resolveQdrantUrl` (attaches
 * to — or starts — the embedded daemon tea-rags itself runs), and the markdown
 * section chunks are scrolled payload-only, no vectors.
 *
 * Field derivation (the payload carries no single "section" record):
 * - `pointId` — the Qdrant point id.
 * - `symbolId` — payload `symbolId` (`doc:<hash>`), else payload `parentSymbolId`, else `doc:<path>:<startLine>`.
 * - `headingPath` — payload `headingPath[].text` (the chunker's ancestor chain
 *   plus the section's own heading(s); a chunk that merged sibling sections
 *   lists each sibling), `[]` for a preamble.
 * - `text` — payload `content` with the chunker's prepended breadcrumb removed
 *   (`stripBreadcrumb`). Fenced code blocks are NOT in it: the chunker cuts them
 *   into their own points, tagged with the fence language, which this reader skips.
 *
 * `chunkDocSectionsFromDisk` is the fallback for a project whose index excludes
 * markdown (e.g. a `.contextignore` with `*.md`): the production
 * `MarkdownChunker` run in memory over the files on disk, so the sections match
 * what an index would hold; `pointId` is then `disk:<path>:<startLine>`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import picomatch from "picomatch";

import { QdrantManager } from "../../../src/core/adapters/qdrant/client.js";
import { collectionHoldsCodegraphData, CollectionRegistry } from "../../../src/core/api/index.js";
import { resolveQdrantUrl } from "../../../src/core/api/public/index.js";
import { MarkdownChunker } from "../../../src/core/domains/ingest/pipeline/chunker/markdown-chunker.js";
import { stripBreadcrumb } from "./doc-edges-core.js";

export interface DocSection {
  pointId: string;
  relativePath: string;
  symbolId: string;
  headingPath: string[];
  startLine: number;
  endLine: number;
  text: string;
}

export interface DocSectionReadOptions {
  pathPattern?: string;
  limit?: number;
}

const DOC_PAYLOAD_KEYS = [
  "relativePath",
  "startLine",
  "endLine",
  "symbolId",
  "parentSymbolId",
  "headingPath",
  "content",
];
/** `INGEST_CHUNK_SIZE` default (`bootstrap/config/schemas.ts`). */
const DEFAULT_MAX_CHUNK_SIZE = 2500;

export interface RegisteredDocProject {
  collectionName: string;
  projectRoot: string;
}

export function lookupDocProject(projectAlias: string): RegisteredDocProject {
  const dataDir = process.env.TEA_RAGS_DATA_DIR ?? join(homedir(), ".tea-rags");
  const entry = new CollectionRegistry(dataDir, { codegraphDataProbe: collectionHoldsCodegraphData }).findByName(
    projectAlias,
  );
  if (entry === null) throw new Error(`no registered project named ${projectAlias}`);
  return { collectionName: entry.collectionName, projectRoot: entry.path };
}

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : typeof value === "number" ? String(value) : fallback;

const headingTexts = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.map((h: unknown) => (typeof h === "object" && h !== null ? str((h as { text?: unknown }).text) : str(h)))
    : [];

function toSection(pointId: string, payload: Record<string, unknown>): DocSection {
  const relativePath = str(payload.relativePath);
  const startLine = Number(payload.startLine ?? 0);
  return {
    pointId,
    relativePath,
    symbolId: str(payload.symbolId, str(payload.parentSymbolId, `doc:${relativePath}:${startLine}`)),
    headingPath: headingTexts(payload.headingPath),
    startLine,
    endLine: Number(payload.endLine ?? startLine),
    text: stripBreadcrumb(str(payload.content)),
  };
}

function finish(sections: DocSection[], opts: DocSectionReadOptions): DocSection[] {
  const matches = opts.pathPattern ? picomatch(opts.pathPattern, { dot: true }) : null;
  const kept = sections
    .filter((s) => matches === null || matches(s.relativePath))
    .sort((a, b) => a.relativePath.localeCompare(b.relativePath) || a.startLine - b.startLine);
  return opts.limit === undefined ? kept : kept.slice(0, opts.limit);
}

/** Every markdown section chunk the project's index holds. */
export async function readDocSections(projectAlias: string, opts: DocSectionReadOptions = {}): Promise<DocSection[]> {
  const { collectionName } = lookupDocProject(projectAlias);
  const qdrant = await resolveQdrantUrl();
  try {
    const manager = new QdrantManager(qdrant.url);
    const sections: DocSection[] = [];
    const filter = { must: [{ key: "language", match: { value: "markdown" } }] };
    for await (const page of manager.scrollPayloadPages(collectionName, DOC_PAYLOAD_KEYS, 1000, filter)) {
      for (const point of page) sections.push(toSection(String(point.id), point.payload));
    }
    return finish(sections, opts);
  } finally {
    if (qdrant.mode === "embedded") qdrant.release();
  }
}

/** The fallback: tracked markdown files on disk, sectioned by the production chunker. */
export async function chunkDocSectionsFromDisk(
  projectAlias: string,
  opts: DocSectionReadOptions = {},
): Promise<DocSection[]> {
  const { projectRoot } = lookupDocProject(projectAlias);
  const tracked = execFileSync("git", ["-C", projectRoot, "ls-files", "-z", "--", "*.md", "*.mdx", "*.markdown"], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  })
    .split("\0")
    .filter(Boolean);
  const chunker = new MarkdownChunker({ maxChunkSize: DEFAULT_MAX_CHUNK_SIZE });
  const sections: DocSection[] = [];
  for (const relPath of tracked) {
    const chunks = await chunker.chunk(readFileSync(join(projectRoot, relPath), "utf8"), relPath, "markdown");
    for (const chunk of chunks) {
      if (chunk.metadata.language !== "markdown") continue;
      const id = `disk:${relPath}:${chunk.startLine}`;
      sections.push(
        toSection(id, {
          relativePath: relPath,
          startLine: chunk.startLine,
          endLine: chunk.endLine,
          symbolId: chunk.metadata.symbolId,
          parentSymbolId: chunk.metadata.parentSymbolId,
          headingPath: chunk.metadata.headingPath,
          content: chunk.content,
        }),
      );
    }
  }
  return finish(sections, opts);
}

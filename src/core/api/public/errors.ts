/**
 * API-layer error classes — input validation errors thrown by facades.
 */

import { CONTAINS_MIN_LITERAL_LENGTH } from "../../contracts/types/literal-match.js";
import { TeaRagsError } from "../../primitives/errors/index.js";
import type { AmbiguousDocSection } from "./dto/doc-drift.js";

/**
 * Input validation error codes. Local strict union — used by InputValidationError
 * subclasses. Aggregates into the runtime ErrorCode = string contract.
 */
export type InputErrorCode =
  | "INPUT_COLLECTION_NOT_PROVIDED"
  | "INPUT_MISSING_ARGUMENT"
  | "INPUT_INVALID_PARAMETER"
  | "INPUT_LANGUAGE_NOT_IN_INDEX"
  | "INPUT_PROJECT_NOT_REGISTERED"
  | "INPUT_UNKNOWN_SUB_COLLECTION"
  | "INPUT_SUB_COLLECTION_DISABLED"
  | "INPUT_COLLECTION_LIST_NOT_SUPPORTED"
  | "INPUT_PROJECT_NAME_NOT_UNIQUE"
  | "INPUT_PROJECT_PATH_ALREADY_REGISTERED"
  | "INPUT_PROJECT_NAME_INVALID"
  | "INPUT_PROJECT_PATH_MISSING"
  | "INPUT_PROJECT_ALIAS_STALE"
  | "INPUT_PROJECT_ENV_KEY_UNKNOWN"
  | "INPUT_PATH_NOT_EXISTS"
  | "INPUT_PATH_IN_UNINDEXED_SUBMODULE"
  | "INPUT_INVALID_DOCUMENT_METADATA_SCHEMA"
  | "INPUT_DOCUMENT_METADATA_SCHEMA_VIOLATION"
  | "INPUT_AMBIGUOUS_DOC_SECTION"
  | "INPUT_UNKNOWN_ARCHITECTURE_COMPONENT"
  | "INPUT_UNKNOWN_RESTRUCTURE_COMPONENT"
  | "INPUT_UNKNOWN_RESTRUCTURE_FILE"
  | "INPUT_UNKNOWN_RESTRUCTURE_EDGE"
  | "INPUT_UNKNOWN_RERANK_SIGNAL"
  | "INPUT_CONTAINS_LITERAL_TOO_SHORT"
  | "INPUT_CONTAINS_UNAVAILABLE"
  | "INPUT_BOUNDARY_DRAFT_EXISTS"
  | "INPUT_BOUNDARY_DRAFT_MISSING"
  | "INPUT_BOUNDARY_LINTER_UNAVAILABLE"
  | "INPUT_BOUNDARY_FILE_OUTSIDE_ROOT"
  | "INPUT_BOUNDARY_FILE_IS_LINK";

/**
 * Abstract base for all input validation errors (httpStatus 400).
 * Facades throw these when request parameters are invalid.
 */
export abstract class InputValidationError extends TeaRagsError {
  constructor(opts: { code: InputErrorCode; message: string; hint: string; httpStatus?: number; cause?: Error }) {
    super({
      ...opts,
      httpStatus: opts.httpStatus ?? 400,
    });
  }
}

/**
 * Thrown when neither 'collection' nor 'path' is provided in a request.
 * `ambientCwd` = the server cwd a read tool tried as its implicit target and no
 * registered project claimed (bd tea-rags-mcp-d0z7b.8) — named so the caller
 * knows which `path` to pass.
 */
export class CollectionNotProvidedError extends InputValidationError {
  constructor(ambientCwd?: string) {
    super(
      ambientCwd === undefined
        ? {
            code: "INPUT_COLLECTION_NOT_PROVIDED",
            message: "Either 'collection' or 'path' parameter is required.",
            hint: "Provide a 'collection' name or a 'path' to the codebase.",
          }
        : {
            code: "INPUT_COLLECTION_NOT_PROVIDED",
            message: `No 'project', 'path' or 'collection' given, and the server cwd '${ambientCwd}' is not inside a registered project.`,
            hint: "Pass path=<your working directory> (or project=<alias>, collection=<name>).",
          },
    );
  }
}

/**
 * Thrown when required arguments are missing from a request.
 */
export class MissingArgumentError extends InputValidationError {
  constructor(args: string[]) {
    super({
      code: "INPUT_MISSING_ARGUMENT",
      message: `Missing required arguments: ${args.join(", ")}`,
      hint: "Provide all required arguments",
    });
  }
}

/**
 * Thrown when a parameter has an invalid value.
 */
export class InvalidParameterError extends InputValidationError {
  constructor(parameter: string, detail: string) {
    super({
      code: "INPUT_INVALID_PARAMETER",
      message: `Invalid parameter "${parameter}": ${detail}`,
      hint: "Check the parameter value and try again",
    });
  }
}

/**
 * Thrown when a read's `path` lies inside a submodule (or another nested
 * repository) of an indexed superproject, and nothing indexes the submodule
 * itself (bd tea-rags-mcp-xi2r9, live P2-8). The submodule is a separate
 * repository, so the superproject's index cannot answer for its tree; without
 * this the path fell through to the path hash and surfaced as a bare
 * "collection not found" naming a collection nobody created.
 */
export class SubmoduleNotIndexedError extends InputValidationError {
  constructor(path: string, nested: { kind: "submodule" | "nested repository"; root: string; superproject: string }) {
    const relativeRoot = nested.root.slice(nested.superproject.length + 1);
    super({
      code: "INPUT_PATH_IN_UNINDEXED_SUBMODULE",
      message:
        `'${path}' is inside ${nested.kind} '${relativeRoot}' of ${nested.superproject} — ` +
        "a separate repository that is not indexed",
      hint:
        `Index it (\`tea-rags index-codebase ${nested.root} --name <alias>\`), ` +
        `or address the superproject (path=${nested.superproject}).`,
    });
  }
}

/**
 * Thrown when a request references a project name that is not present in the registry.
 */
export class ProjectNotRegisteredError extends InputValidationError {
  constructor(name: string, available: string[]) {
    const list = available.length > 0 ? available.join(", ") : "(none)";
    super({
      code: "INPUT_PROJECT_NOT_REGISTERED",
      message: `Project '${name}' is not registered. Available: ${list}`,
      hint: "Register the project via index_codebase, or pick a name from the available list.",
    });
  }
}

/**
 * Thrown when `collection` next to a project names no collection the project
 * declares (bd tea-rags-mcp-a9b3, spec §6). Lists `main` and the registered
 * sub-collection names.
 */
export class UnknownSubCollectionError extends InputValidationError {
  constructor(project: string, collection: string, declared: readonly string[]) {
    super({
      code: "INPUT_UNKNOWN_SUB_COLLECTION",
      message: `Project '${project}' has no collection '${collection}'. Declared: ${declared.join(", ")}`,
      hint: "Pick a declared name, or index the collection first (index_codebase with collection=<name>).",
    });
  }
}

/**
 * Thrown when a request names a sub-collection the collections config switches
 * off (`enabled: false`): it is not indexed, and its kept index goes stale.
 */
export class SubCollectionDisabledError extends InputValidationError {
  constructor(project: string, collection: string) {
    super({
      code: "INPUT_SUB_COLLECTION_DISABLED",
      message: `Collection '${collection}' of project '${project}' is disabled (enabled: false)`,
      hint: "Set enabled: true for it in .tea-rags/collections.local.yml (this machine) or collections.yml, then index the project.",
    });
  }
}

/**
 * Thrown when a call that reads ONE collection receives a list, `*` or a
 * `group` (bd tea-rags-mcp-a9b3): those address several collections.
 */
export class CollectionListNotSupportedError extends InputValidationError {
  constructor(reader: string) {
    super({
      code: "INPUT_COLLECTION_LIST_NOT_SUPPORTED",
      message: `${reader} reads one collection: a collection list, '*' or a group is not accepted here`,
      hint: "Pass one collection name (or none for the project's main collection).",
    });
  }
}

/**
 * Thrown when a project name collides with an already-registered collection.
 */
export class ProjectNameNotUniqueError extends InputValidationError {
  constructor(name: string, existingCollectionName: string) {
    super({
      code: "INPUT_PROJECT_NAME_NOT_UNIQUE",
      message: `Project name '${name}' is not unique — already used by '${existingCollectionName}'`,
      hint: "Choose a different name or remove the existing project.",
    });
  }
}

/**
 * Thrown when a second alias is registered for a directory that another alias
 * already claims (bd tea-rags-mcp-dxa9w).
 *
 * One path, one entry: the registry is addressed by path everywhere a reader
 * resolves a collection, so two entries on one directory would split the
 * project's readers between them with nothing to say which is right.
 */
export class ProjectPathAlreadyRegisteredError extends InputValidationError {
  /**
   * `existing.name` is null for an entry nobody has aliased yet (a first index
   * before `register_project`, or a `recoverFromQdrant` stub). Its collection
   * name is NOT a usable alias, so the two states get different wording —
   * telling an operator to "use the existing alias 'code_9baaea35'" sends them
   * after a name that resolves nowhere.
   */
  constructor(path: string, existing: { name: string | null; collectionName: string }) {
    super({
      code: "INPUT_PROJECT_PATH_ALREADY_REGISTERED",
      message:
        existing.name !== null
          ? `Path '${path}' is already registered as '${existing.name}'`
          : `Path '${path}' is already registered under collection '${existing.collectionName}' (no alias)`,
      hint:
        existing.name !== null
          ? `Use the existing alias '${existing.name}', or unregister it first if you want a different name for this path.`
          : `Register collection '${existing.collectionName}' under a name, or unregister it, before pointing another alias at this directory.`,
      httpStatus: 409,
    });
  }
}

/**
 * Thrown when a project name violates the naming contract.
 *
 * @param reason - "regex" (invalid characters), "tooLong", or "empty"
 */
export class ProjectNameInvalidError extends InputValidationError {
  constructor(name: string, reason: "regex" | "tooLong" | "empty") {
    const reasonPhrase = ProjectNameInvalidError.reasonToPhrase(reason);
    super({
      code: "INPUT_PROJECT_NAME_INVALID",
      message: `Project name '${name}' is invalid: ${reasonPhrase}`,
      hint: "Names must be non-empty, within length limits, and match the allowed character set.",
    });
  }

  private static reasonToPhrase(reason: "regex" | "tooLong" | "empty"): string {
    switch (reason) {
      case "regex":
        return "contains invalid characters";
      case "tooLong":
        return "exceeds maximum length";
      case "empty":
        return "is empty";
    }
  }
}

/**
 * Thrown when a project env edit names a key the registry does not replay
 * (bd tea-rags-mcp-5uk75). The accepted vocabulary is `REGISTRY_ENV_ALLOWLIST`
 * — every canonical key and deprecated spelling an indexing run reads per
 * project. Secrets and server/process knobs are deliberately outside it:
 * they are never persisted per project.
 */
export class ProjectEnvKeyUnknownError extends InputValidationError {
  constructor(key: string) {
    super({
      code: "INPUT_PROJECT_ENV_KEY_UNKNOWN",
      message: `Unknown project env key '${key}'`,
      hint: "Only keys an indexing run reads per project are accepted (e.g. INGEST_CHUNK_SIZE, CODEGRAPH_ENABLED, TRAJECTORY_GIT_ENABLED). Secrets and server/process settings are never stored per project.",
    });
  }
}

/**
 * Thrown when a request provides a filesystem path that does not exist.
 */
export class PathDoesNotExistError extends InputValidationError {
  constructor(path: string) {
    super({
      code: "INPUT_PATH_NOT_EXISTS",
      message: `Path '${path}' does not exist`,
      hint: "Provide an absolute path to an existing directory.",
    });
  }
}

/**
 * Thrown when a registry entry was recovered (e.g. via `tea-rags doctor
 * --recover-registry`) but its `path` is empty, so commands that rely on the
 * alias to resolve a filesystem location cannot proceed. The hint carries
 * the exact shell command the user should run to re-register the project.
 */
export class ProjectPathMissingError extends InputValidationError {
  constructor(name: string, hint: string) {
    super({
      code: "INPUT_PROJECT_PATH_MISSING",
      message: `Project '${name}' has no path stored — re-register it before using as an alias`,
      hint,
    });
  }
}

/**
 * Thrown when a project alias resolves to a non-empty path that no longer
 * exists on disk — typical case: the user registered an alias for a git
 * worktree, then later removed that worktree without unregistering. Without
 * this guard, callers operate silently on a phantom path (empty index,
 * orphan Qdrant collection, 0/0 indexing run) and read stale snapshots from
 * the surviving collection — see the bug report from 2026-05-28.
 *
 * Distinct from `ProjectPathMissingError` (path === "", recovered stub) on
 * purpose: stub entries never had a path; stale entries did and lost it.
 */
export class StaleProjectAliasError extends InputValidationError {
  constructor(name: string, stalePath: string) {
    super({
      code: "INPUT_PROJECT_ALIAS_STALE",
      message: `Project alias '${name}' points at '${stalePath}', which no longer exists on disk`,
      hint: `Unregister the stale alias (\`tea-rags unregister ${name}\`) or re-register it with a live path (\`tea-rags register --name ${name} --path <new-path>\`).`,
    });
  }
}

/**
 * Thrown by `create_collection` when its `schema` cannot serve as a document
 * metadata schema — the top level does not describe an object, or the JSON
 * Schema does not compile. Raised before the collection is created, so a
 * rejected schema never leaves an untyped collection behind.
 */
export class InvalidDocumentMetadataSchemaError extends InputValidationError {
  constructor(detail: string, cause?: Error) {
    super({
      code: "INPUT_INVALID_DOCUMENT_METADATA_SCHEMA",
      message: `Invalid document metadata schema: ${detail}`,
      hint: 'Pass a JSON Schema whose top level is { "type": "object", "properties": { ... } } — it validates each document\'s metadata.',
      cause,
    });
  }
}

/** One schema violation inside an `add_documents` batch. */
export interface DocumentMetadataViolation {
  /** Position of the document in the request's `documents` array. */
  documentIndex: number;
  documentId: string | number;
  /** Dotted path inside `metadata`; empty for a violation on the object itself (e.g. unknown keys). */
  field: string;
  /** Zod's description of what the schema expected. */
  expected: string;
  /** The value found at `field`; `undefined` when the field is absent. */
  received: unknown;
}

/**
 * Thrown by `get_architecture_report` when `knotOf` names a component the
 * layering component graph does not hold (bd tea-rags-mcp-r8hme.38) — an
 * empty knot view would read as "not in any knot".
 */
export class UnknownArchitectureComponentError extends InputValidationError {
  constructor(component: string) {
    super({
      code: "INPUT_UNKNOWN_ARCHITECTURE_COMPONENT",
      message: `Unknown architecture component "${component}": no component of the layering graph has this path.`,
      hint: "Take the component from a knot finding's evidence.drillDown.knotOf, or from any finding's component names.",
    });
  }
}

/**
 * Thrown by `get_architecture_report` restructure mode (bd
 * tea-rags-mcp-r8hme.21) when an op names a component the report's component
 * partition does not hold — simulating it would be a silent no-op.
 */
export class UnknownRestructureComponentError extends InputValidationError {
  constructor(component: string, opIndex: number) {
    super({
      code: "INPUT_UNKNOWN_RESTRUCTURE_COMPONENT",
      message: `restructure[${opIndex}] names unknown architecture component "${component}".`,
      hint: "Take component names from the report's findings (sourceComponent, targetComponent, component).",
    });
  }
}

/**
 * Thrown by `get_architecture_report` restructure mode (bd
 * tea-rags-mcp-r8hme.21) when an op names files the production graph does not
 * hold — unindexed, test, generated or non-production paths cannot be moved.
 */
export class UnknownRestructureFileError extends InputValidationError {
  constructor(files: readonly string[], opIndex: number) {
    super({
      code: "INPUT_UNKNOWN_RESTRUCTURE_FILE",
      message: `restructure[${opIndex}] names files outside the production graph: ${files.join(", ")}.`,
      hint: "Use repo-relative paths of indexed production files, as findings' evidence names them.",
    });
  }
}

/**
 * Thrown by `get_architecture_report` restructure mode (bd
 * tea-rags-mcp-cm9gt.1) when a `removeEdge` names a file pair the production
 * graph holds no edge for, or one an earlier op already removed — cutting it
 * would be a silent no-op.
 */
export class UnknownRestructureEdgeError extends InputValidationError {
  constructor(from: string, to: string, opIndex: number) {
    super({
      code: "INPUT_UNKNOWN_RESTRUCTURE_EDGE",
      message: `restructure[${opIndex}] removes an edge the production graph does not hold: ${from} → ${to}.`,
      hint: "Name a file edge as findings' evidence names it (base paths, source → target), each at most once.",
    });
  }
}

/**
 * Thrown by the search tools (bd tea-rags-mcp-0y5oj) when `rerank: {custom}`
 * names a weight no registered derived signal answers. The schema shows the
 * custom arm as an open `{<signal>: number}` map, so an unknown key would
 * otherwise score as weight 0 — a ranking the caller never asked for.
 */
export class UnknownRerankSignalError extends InputValidationError {
  constructor(unknown: readonly string[], validSignals: readonly string[]) {
    super({
      code: "INPUT_UNKNOWN_RERANK_SIGNAL",
      message: `rerank.custom names unknown signal(s): ${unknown.join(", ")}.`,
      hint: `Valid rerank.custom keys: ${validSignals.join(", ")}. Catalog: tea-rags://guide/signals.`,
    });
  }
}

/**
 * Thrown by find_symbol `contains:` (bd tea-rags-mcp-d0z7b.6) when a literal is
 * shorter than {@link CONTAINS_MIN_LITERAL_LENGTH}: a one- or two-char fixed
 * string matches half the tree and drowns the answer in members.
 */
export class ContainsLiteralTooShortError extends InputValidationError {
  constructor(literal: string) {
    super({
      code: "INPUT_CONTAINS_LITERAL_TOO_SHORT",
      message: `contains literal "${literal}" is shorter than ${CONTAINS_MIN_LITERAL_LENGTH} chars.`,
      hint: `Pass identifiers or phrases of ${CONTAINS_MIN_LITERAL_LENGTH}+ chars; drop the short one or lengthen it to the full name.`,
    });
  }
}

/**
 * Thrown by find_symbol `contains:` (bd tea-rags-mcp-d0z7b.6) when this server
 * was composed without a literal matcher, so no tree line can be matched.
 */
export class ContainsUnavailableError extends InputValidationError {
  constructor() {
    super({
      code: "INPUT_CONTAINS_UNAVAILABLE",
      message: "find_symbol contains: is unavailable — this server has no literal matcher wired.",
      hint: "Search the literal with the default code search tool, then find_symbol the enclosing symbols.",
      httpStatus: 501,
    });
  }
}

const MAX_REPORTED_VIOLATIONS = 10;

/**
 * Thrown by `add_documents` on a typed collection when any document's metadata
 * violates the collection schema. The batch is all-or-nothing: nothing is
 * embedded or stored. `violations` lists every violation across the batch; the
 * message names the first ten.
 */
export class DocumentMetadataSchemaViolationError extends InputValidationError {
  readonly violations: DocumentMetadataViolation[];

  constructor(collection: string, violations: DocumentMetadataViolation[]) {
    const lines = violations.slice(0, MAX_REPORTED_VIOLATIONS).map(describeViolation);
    const rest = violations.length - lines.length;
    if (rest > 0) lines.push(`… and ${rest} more`);
    super({
      code: "INPUT_DOCUMENT_METADATA_SCHEMA_VIOLATION",
      message:
        `${violations.length} metadata violation(s) against the schema of collection "${collection}"; ` +
        `no document was added: ${lines.join("; ")}`,
      hint: "Fix the listed metadata fields and resend the whole batch. get_collection_info shows the collection schema.",
    });
    this.violations = violations;
  }
}

/**
 * Thrown by `acknowledge_doc_sections` when a section locator omits `ordinal`
 * and its heading path names more than one stored section (bd
 * tea-rags-mcp-lku7o). The call is all-or-nothing: nothing is stamped.
 * `ambiguous` lists, per such locator, the candidate ordinals with their lines.
 */
export class AmbiguousDocSectionsError extends InputValidationError {
  readonly ambiguous: AmbiguousDocSection[];

  constructor(ambiguous: AmbiguousDocSection[]) {
    const named = ambiguous.map(
      (a) =>
        `${a.docRelPath} § ${a.headingPath.join(" > ")}: ${a.candidates
          .map((c) => `ordinal ${c.ordinal}${c.startLine === undefined ? "" : ` (lines ${c.startLine}-${c.endLine})`}`)
          .join(", ")}`,
    );
    super({
      code: "INPUT_AMBIGUOUS_DOC_SECTION",
      message: `ambiguous doc sections, nothing acknowledged: ${named.join("; ")}`,
      hint: "Read the candidate sections and resend the call with `ordinal` on each ambiguous locator.",
    });
    this.ambiguous = ambiguous;
  }
}

function describeViolation(v: DocumentMetadataViolation): string {
  const where = `documents[${v.documentIndex}] (id ${JSON.stringify(v.documentId)})`;
  const field = v.field === "" ? "metadata" : `metadata.${v.field}`;
  const got = v.received === undefined ? "" : ` (got ${JSON.stringify(v.received)})`;
  return `${where} ${field}: ${v.expected}${got}`;
}

/** `boundaries import` found an earlier draft, which may hold the user's edits. */
export class BoundaryDraftExistsError extends InputValidationError {
  constructor(draftRelPath: string) {
    super({
      code: "INPUT_BOUNDARY_DRAFT_EXISTS",
      message: `${draftRelPath} already exists`,
      hint: "Pass --force to replace it, or move it away first",
    });
  }
}

/** `boundaries check --draft` was asked to judge by a draft nobody wrote. */
export class BoundaryDraftMissingError extends InputValidationError {
  constructor(root: string, draftRelPath: string) {
    super({
      code: "INPUT_BOUNDARY_DRAFT_MISSING",
      message: `There is no ${draftRelPath} in ${root}`,
      hint: "Write it, or run `tea-rags boundaries import` to draft it from the linter's rules",
    });
  }
}

/** `boundaries import` has no linter to read, or cannot tell which one is meant. */
export class BoundaryLinterUnavailableError extends InputValidationError {
  constructor(message: string, hint: string) {
    super({ code: "INPUT_BOUNDARY_LINTER_UNAVAILABLE", message, hint });
  }
}

/** A boundary file tea-rags writes is a symbolic link, so writing it would change what it points at. */
export class BoundaryFileIsLinkError extends InputValidationError {
  constructor(relPath: string) {
    super({
      code: "INPUT_BOUNDARY_FILE_IS_LINK",
      message: `"${relPath}" is a symbolic link, so nothing was written`,
      hint: "Replace the symbolic link with a regular file, or remove it",
    });
  }
}

/** A boundary file would land outside the project, by its path or through a symbolic link. */
export class BoundaryFileOutsideRootError extends InputValidationError {
  constructor(relPath: string, root: string) {
    super({
      code: "INPUT_BOUNDARY_FILE_OUTSIDE_ROOT",
      message: `"${relPath}" lies outside the project ${root}, so nothing was written`,
      hint: "Replace the symbolic link on that path with a directory or file inside the project",
    });
  }
}

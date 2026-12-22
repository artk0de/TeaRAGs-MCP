/**
 * check-upstream-versions.ts (bd tea-rags-mcp-kle2m)
 *
 * Weekly upstream watcher: reads every pinned external dependency from its ONE
 * source in this repo (never a second hand-kept list), asks its upstream for the
 * newest release, and prints a Markdown table of what moved. The scheduled
 * workflow `.github/workflows/upstream-updates.yml` turns the report into the
 * single "Upstream updates" issue.
 *
 *   npm run check:upstream            # Markdown report
 *   npm run check:upstream -- --json  # the rows as JSON
 *
 * A failing upstream lookup is a row (`latest: "lookup failed: <reason>"`), never
 * a crash, and the exit code does not depend on whether updates exist. Only an
 * unreadable PIN SOURCE fails the run — that is a repo defect, not upstream noise.
 * `GITHUB_TOKEN` authenticates GitHub API calls (rate limit); when
 * `GITHUB_OUTPUT` is set, `has_updates` / `has_failures` are appended to it.
 */

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

export type UpstreamUpdateClass = "none" | "patch" | "minor" | "major" | "build" | "date" | "revision";

export type UpstreamSource =
  | { kind: "npm"; packageName: string; distTags: readonly string[] }
  | { kind: "github-release"; repo: string; buildTags?: true }
  | { kind: "rustup-nightly" }
  | { kind: "huggingface"; repo: string }
  | { kind: "crates-io"; crateName: string };

export interface UpstreamPin {
  dependency: string;
  pinned: string;
  /** Repo-relative file the pin is read from. */
  pinSource: string;
  upstream: UpstreamSource;
  /** Fixed note: what a bump of this dependency can break in tea-rags. */
  breakingRisk: string;
}

export interface UpstreamRelease {
  version: string;
  /** `YYYY-MM-DD`, or "" when the upstream does not say. */
  releasedAt: string;
}

export interface UpstreamReportRow {
  dependency: string;
  pinned: string;
  latest: string;
  releasedAt: string;
  update: UpstreamUpdateClass;
  breakingRisk: string;
}

export interface UpstreamLookupDeps {
  fetchImpl: typeof fetch;
  githubToken?: string;
}

const LOOKUP_FAILED_PREFIX = "lookup failed: ";

const QDRANT_VERSION_FILE = ".qdrant-required-version";
const PACKAGE_JSON = "package.json";
const LLAMA_CPP_MANIFEST = "src/core/adapters/llama-server/install/llama-cpp-manifest.generated.ts";
const RUSTC_DRIVER_PIN = "src/core/adapters/rustc-driver/pin.ts";
const RUSTC_DRIVER_CARGO_TOML = "native/tea-rags-rustc-driver/Cargo.toml";
const RUSTC_PLUGIN_CRATE = "rustc_plugin";
const MODEL_CATALOG = "src/core/adapters/embeddings/model-catalog.ts";

const RUSTUP_NIGHTLY_MANIFEST = "https://static.rust-lang.org/dist/channel-rust-nightly.toml";

/** The npm packages watched by name, with the risk a bump carries. Tree-sitter packages are matched by pattern. */
const WATCHED_NPM_PACKAGES: readonly { packageName: string; distTags: readonly string[]; breakingRisk: string }[] = [
  {
    packageName: "@qdrant/js-client-rest",
    distTags: ["latest"],
    breakingRisk: "REST API surface; must stay compatible with the pinned Qdrant server",
  },
  {
    packageName: "@duckdb/node-api",
    distTags: ["latest"],
    breakingRisk: "storage format of the codegraph .duckdb files (a major bump converts live DBs)",
  },
  {
    packageName: "@huggingface/transformers",
    distTags: ["latest", "next"],
    breakingRisk: "ONNX runtime + model-loading API of the embedded provider",
  },
  { packageName: "es-git", distTags: ["latest"], breakingRisk: "native git binding API used by the git trajectory" },
  {
    packageName: "@modelcontextprotocol/sdk",
    distTags: ["latest"],
    breakingRisk: "MCP server / transport API and protocol version",
  },
  {
    packageName: "typescript",
    distTags: ["latest"],
    breakingRisk: "compiler API (ts.Program) used by the TypeScript codegraph; new type errors",
  },
];

const TREE_SITTER_PACKAGE = /^(?:@[^/]+\/)?tree-sitter(?:-[a-z0-9-]+)?$/;
const TREE_SITTER_CORE_RISK = "parser ABI — every grammar must match it; node types used by chunker hooks";
const TREE_SITTER_GRAMMAR_RISK = "parser ABI / node types — chunker hooks";

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const LLAMA_BUILD = /^b(\d+)$/;
const NIGHTLY_DATE = /^(?:nightly-)?(\d{4}-\d{2}-\d{2})$/;
const GIT_SHA = /^[0-9a-f]{40}$/;

// ---------------------------------------------------------------------------
// Pins
// ---------------------------------------------------------------------------

function readPinSource(repoRoot: string, relPath: string): string {
  try {
    return readFileSync(join(repoRoot, relPath), "utf8");
  } catch (error) {
    throw new Error(`Pin source ${relPath} unreadable: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
}

function readStringConstant(source: string, name: string, relPath: string): string {
  const match = new RegExp(`export const ${name} = "([^"]+)"`).exec(source);
  if (match?.[1] === undefined) throw new Error(`Pin source ${relPath} has no \`export const ${name} = "…"\``);
  return match[1];
}

/**
 * The version a `package.json` spec pins. A `npm:@artk0de/<pkg>@<base>-prebuild.N`
 * fork alias pins its BASE version — the fork tracks the upstream package of the
 * same dependency name.
 */
function pinnedNpmVersion(spec: string, packageName: string): string {
  const aliased = /^npm:(?:@[^/]+\/)?[^@]+@(.+)$/.exec(spec);
  const version = (aliased?.[1] ?? spec).replace(/^[\^~=v>< ]+/, "").replace(/-prebuild\.\d+$/, "");
  if (!SEMVER.test(version)) throw new Error(`package.json ${packageName}: cannot read a version from "${spec}"`);
  return version;
}

function collectNpmPins(repoRoot: string): UpstreamPin[] {
  const manifest = JSON.parse(readPinSource(repoRoot, PACKAGE_JSON)) as Record<string, unknown>;
  const specs = new Map<string, string>();
  for (const field of ["dependencies", "optionalDependencies", "devDependencies"]) {
    const deps = (manifest[field] ?? {}) as Record<string, string>;
    for (const [name, spec] of Object.entries(deps)) if (!specs.has(name)) specs.set(name, spec);
  }

  const pins: UpstreamPin[] = [];
  const npmPin = (packageName: string, distTags: readonly string[], breakingRisk: string): UpstreamPin | undefined => {
    const spec = specs.get(packageName);
    if (spec === undefined) return undefined;
    return {
      dependency: packageName,
      pinned: pinnedNpmVersion(spec, packageName),
      pinSource: PACKAGE_JSON,
      upstream: { kind: "npm", packageName, distTags },
      breakingRisk,
    };
  };
  for (const watched of WATCHED_NPM_PACKAGES) {
    const pin = npmPin(watched.packageName, watched.distTags, watched.breakingRisk);
    if (pin) pins.push(pin);
  }
  const treeSitter = [...specs.keys()].filter((name) => TREE_SITTER_PACKAGE.test(name)).sort();
  for (const name of treeSitter) {
    const pin = npmPin(name, ["latest"], name === "tree-sitter" ? TREE_SITTER_CORE_RISK : TREE_SITTER_GRAMMAR_RISK);
    if (pin) pins.push(pin);
  }
  return pins;
}

function collectGgufPins(repoRoot: string): UpstreamPin[] {
  const source = readPinSource(repoRoot, MODEL_CATALOG);
  const pins: UpstreamPin[] = [];
  for (const block of source.matchAll(/gguf:\s*\{([^}]*)\}/g)) {
    const body = block[1] ?? "";
    const repo = /repo:\s*"([^"]+)"/.exec(body)?.[1];
    const revision = /revision:\s*"([^"]+)"/.exec(body)?.[1];
    if (repo === undefined || revision === undefined) {
      throw new Error(`Pin source ${MODEL_CATALOG}: a gguf pin lacks repo or revision`);
    }
    pins.push({
      dependency: `GGUF ${repo}`,
      pinned: revision,
      pinSource: MODEL_CATALOG,
      upstream: { kind: "huggingface", repo },
      breakingRisk: "vectors change → reindex every collection embedded with this model",
    });
  }
  return pins;
}

/** The exact `=<version>` pins of one crate in `[dependencies]` / `[build-dependencies]` of a Cargo manifest. */
function exactCratePins(manifest: string, crateName: string): { section: string; version: string }[] {
  const pins: { section: string; version: string }[] = [];
  let section = "";
  for (const line of manifest.split("\n")) {
    const header = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (header?.[1] !== undefined) {
      section = header[1].trim();
      continue;
    }
    if (section !== "dependencies" && section !== "build-dependencies") continue;
    const version = new RegExp(`^\\s*${crateName}\\s*=\\s*(?:"=([^"]+)"|\\{[^}]*version\\s*=\\s*"=([^"]+)")`).exec(
      line,
    );
    const exact = version?.[1] ?? version?.[2];
    if (exact !== undefined) pins.push({ section, version: exact });
  }
  return pins;
}

/**
 * The `rustc_plugin` crate pin of the rustc driver. Its releases are tied to a
 * nightly date, so it moves with `RUSTC_DRIVER_TOOLCHAIN_PIN`. A repo without
 * the driver manifest (no native/ tree) has no such pin; a manifest that exists
 * but lacks or desyncs the pin is a defect and throws.
 */
function collectCratePins(repoRoot: string): UpstreamPin[] {
  if (!existsSync(join(repoRoot, RUSTC_DRIVER_CARGO_TOML))) return [];
  const pins = exactCratePins(readPinSource(repoRoot, RUSTC_DRIVER_CARGO_TOML), RUSTC_PLUGIN_CRATE);
  const versions = new Set(pins.map((pin) => pin.version));
  if (pins.length === 0) {
    throw new Error(`Pin source ${RUSTC_DRIVER_CARGO_TOML} has no exact \`${RUSTC_PLUGIN_CRATE} = "=<version>"\` pin`);
  }
  if (versions.size > 1) {
    const detail = pins.map((pin) => `[${pin.section}] ${pin.version}`).join(" vs ");
    throw new Error(`${RUSTC_DRIVER_CARGO_TOML}: ${RUSTC_PLUGIN_CRATE} pins differ (${detail})`);
  }
  return [
    {
      dependency: RUSTC_PLUGIN_CRATE,
      pinned: pins[0]?.version ?? "",
      pinSource: RUSTC_DRIVER_CARGO_TOML,
      upstream: { kind: "crates-io", crateName: RUSTC_PLUGIN_CRATE },
      breakingRisk: "must publish for the rustc driver toolchain nightly date; moves together with that pin",
    },
  ];
}

/** Every watched pin, each read from its single source under `repoRoot`. */
export function collectPins(repoRoot: string): UpstreamPin[] {
  return [
    {
      dependency: "Qdrant server",
      pinned: readPinSource(repoRoot, QDRANT_VERSION_FILE).trim(),
      pinSource: QDRANT_VERSION_FILE,
      upstream: { kind: "github-release", repo: "qdrant/qdrant" },
      breakingRisk: "storage format / snapshot compatibility of existing collections",
    },
    {
      dependency: "llama.cpp",
      pinned: readStringConstant(readPinSource(repoRoot, LLAMA_CPP_MANIFEST), "LLAMA_CPP_BUILD", LLAMA_CPP_MANIFEST),
      pinSource: LLAMA_CPP_MANIFEST,
      upstream: { kind: "github-release", repo: "ggml-org/llama.cpp", buildTags: true },
      breakingRisk: "llama-server flags + /props response shape; re-pin via scripts/gen-llama-cpp-manifest.ts",
    },
    {
      dependency: "rustc driver toolchain",
      pinned: readStringConstant(
        readPinSource(repoRoot, RUSTC_DRIVER_PIN),
        "RUSTC_DRIVER_TOOLCHAIN_PIN",
        RUSTC_DRIVER_PIN,
      ),
      pinSource: RUSTC_DRIVER_PIN,
      upstream: { kind: "rustup-nightly" },
      breakingRisk: "nightly compiler API used by the rustc driver (rustc_plugin must publish for the new date)",
    },
    ...collectCratePins(repoRoot),
    ...collectNpmPins(repoRoot),
    ...collectGgufPins(repoRoot),
  ];
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

interface ParsedSemver {
  core: [number, number, number];
  prerelease: string[];
}

function parseSemver(version: string): ParsedSemver | undefined {
  const match = SEMVER.exec(version);
  if (!match) return undefined;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] === undefined ? [] : match[4].split("."),
  };
}

function comparePrereleaseIdentifiers(a: string, b: string): number {
  const aNumeric = /^\d+$/.test(a);
  const bNumeric = /^\d+$/.test(b);
  if (aNumeric && bNumeric) return Number(a) - Number(b);
  if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** SemVer 2.0 precedence: core triple, then a release above any prerelease, then identifier by identifier. */
function compareSemver(a: ParsedSemver, b: ParsedSemver): number {
  for (let i = 0; i < 3; i++) {
    const delta = a.core[i] - b.core[i];
    if (delta !== 0) return delta;
  }
  if (a.prerelease.length === 0 || b.prerelease.length === 0) return b.prerelease.length - a.prerelease.length;
  for (let i = 0; i < Math.min(a.prerelease.length, b.prerelease.length); i++) {
    const delta = comparePrereleaseIdentifiers(a.prerelease[i], b.prerelease[i]);
    if (delta !== 0) return delta;
  }
  return a.prerelease.length - b.prerelease.length;
}

/**
 * How far `latest` moved past `pinned`. Version shapes: SemVer (patch/minor/major
 * by the highest core position that grew; a prerelease step is a patch), llama.cpp
 * `bNNNNN` (build), rustup `nightly-YYYY-MM-DD` (date), a 40-hex git revision
 * (revision). `latest` at or below `pinned` is `none`. Mismatched shapes throw.
 */
export function classifyUpdate(pinned: string, latest: string): UpstreamUpdateClass {
  if (pinned === latest) return "none";

  const pinnedBuild = LLAMA_BUILD.exec(pinned);
  const latestBuild = LLAMA_BUILD.exec(latest);
  if (pinnedBuild && latestBuild) return Number(latestBuild[1]) > Number(pinnedBuild[1]) ? "build" : "none";

  const pinnedDate = NIGHTLY_DATE.exec(pinned);
  const latestDate = NIGHTLY_DATE.exec(latest);
  if (pinnedDate?.[1] && latestDate?.[1]) return latestDate[1] > pinnedDate[1] ? "date" : "none";

  if (GIT_SHA.test(pinned) && GIT_SHA.test(latest)) return "revision";

  const pinnedSemver = parseSemver(pinned);
  const latestSemver = parseSemver(latest);
  if (pinnedSemver && latestSemver) {
    if (compareSemver(latestSemver, pinnedSemver) <= 0) return "none";
    if (latestSemver.core[0] !== pinnedSemver.core[0]) return "major";
    if (latestSemver.core[1] !== pinnedSemver.core[1]) return "minor";
    return "patch";
  }
  throw new Error(`cannot compare "${pinned}" with "${latest}"`);
}

// ---------------------------------------------------------------------------
// Upstream lookups (I/O through the injected fetch)
// ---------------------------------------------------------------------------

async function getResponse(url: string, deps: UpstreamLookupDeps, headers: Record<string, string>): Promise<Response> {
  const response = await deps.fetchImpl(url, { headers: { "user-agent": "tea-rags-upstream-watcher", ...headers } });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`);
  return response;
}

function isoDay(timestamp: unknown): string {
  return typeof timestamp === "string" ? timestamp.slice(0, 10) : "";
}

function githubHeaders(deps: UpstreamLookupDeps): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/vnd.github+json" };
  if (deps.githubToken) headers.authorization = `Bearer ${deps.githubToken}`;
  return headers;
}

const GITHUB_BUILD_TAG = /^b(\d+)$/;

async function latestGitHubRelease(repo: string, deps: UpstreamLookupDeps): Promise<UpstreamRelease> {
  const response = await getResponse(`https://api.github.com/repos/${repo}/releases/latest`, deps, githubHeaders(deps));
  const release = (await response.json()) as { tag_name?: unknown; published_at?: unknown };
  if (typeof release.tag_name !== "string") throw new Error(`no tag_name in the latest ${repo} release`);
  return { version: release.tag_name.replace(/^v/, ""), releasedAt: isoDay(release.published_at) };
}

/**
 * Projects such as llama.cpp publish `b<N>` builds as prereleases while `/releases/latest`
 * points at an unrelated semver tag, so the newest build is read from the release list.
 */
async function latestGitHubBuildRelease(repo: string, deps: UpstreamLookupDeps): Promise<UpstreamRelease> {
  const response = await getResponse(
    `https://api.github.com/repos/${repo}/releases?per_page=50`,
    deps,
    githubHeaders(deps),
  );
  const releases = (await response.json()) as { tag_name?: unknown; published_at?: unknown }[];
  let newest: { build: number; tag: string; publishedAt: unknown } | undefined;
  for (const release of Array.isArray(releases) ? releases : []) {
    const match = typeof release.tag_name === "string" ? GITHUB_BUILD_TAG.exec(release.tag_name) : null;
    if (!match) continue;
    const build = Number(match[1]);
    if (newest === undefined || build > newest.build) {
      newest = { build, tag: release.tag_name as string, publishedAt: release.published_at };
    }
  }
  if (newest === undefined) throw new Error(`no b<N> build tag in the latest 50 ${repo} releases`);
  return { version: newest.tag, releasedAt: isoDay(newest.publishedAt) };
}

async function latestNpmVersion(
  packageName: string,
  distTags: readonly string[],
  deps: UpstreamLookupDeps,
): Promise<UpstreamRelease> {
  const url = `https://registry.npmjs.org/${packageName.replace("/", "%2F")}`;
  const response = await getResponse(url, deps, { accept: "application/json" });
  const packument = (await response.json()) as { "dist-tags"?: Record<string, string>; time?: Record<string, string> };
  let best: { version: string; parsed: ParsedSemver } | undefined;
  for (const tag of distTags) {
    const version = packument["dist-tags"]?.[tag];
    const parsed = version === undefined ? undefined : parseSemver(version);
    if (version === undefined || parsed === undefined) continue;
    if (best === undefined || compareSemver(parsed, best.parsed) > 0) best = { version, parsed };
  }
  if (best === undefined) throw new Error(`no SemVer under dist-tags ${distTags.join(", ")}`);
  return { version: best.version, releasedAt: isoDay(packument.time?.[best.version]) };
}

async function latestRustupNightly(deps: UpstreamLookupDeps): Promise<UpstreamRelease> {
  const manifest = await (await getResponse(RUSTUP_NIGHTLY_MANIFEST, deps, {})).text();
  const date = /^date = "(\d{4}-\d{2}-\d{2})"$/m.exec(manifest)?.[1];
  if (date === undefined) throw new Error("no date in the rustup nightly channel manifest");
  return { version: `nightly-${date}`, releasedAt: date };
}

async function latestHuggingFaceRevision(repo: string, deps: UpstreamLookupDeps): Promise<UpstreamRelease> {
  const response = await getResponse(`https://huggingface.co/api/models/${repo}`, deps, { accept: "application/json" });
  const model = (await response.json()) as { sha?: unknown; lastModified?: unknown };
  if (typeof model.sha !== "string") throw new Error(`no sha for Hugging Face repo ${repo}`);
  return { version: model.sha, releasedAt: isoDay(model.lastModified) };
}

async function latestCratesIoVersion(crateName: string, deps: UpstreamLookupDeps): Promise<UpstreamRelease> {
  const response = await getResponse(`https://crates.io/api/v1/crates/${crateName}`, deps, {
    accept: "application/json",
  });
  const body = (await response.json()) as {
    crate?: { max_version?: unknown };
    versions?: { num?: unknown; created_at?: unknown }[];
  };
  // `max_version` is the highest SemVer including prereleases (`max_stable_version` is the stable-only one).
  const version = body.crate?.max_version;
  if (typeof version !== "string") throw new Error(`no max_version for crate ${crateName}`);
  const entry = body.versions?.find((candidate) => candidate.num === version);
  return { version, releasedAt: isoDay(entry?.created_at) };
}

/** The newest upstream release of one pin. Rejects on any HTTP or shape failure. */
export async function lookupLatestRelease(pin: UpstreamPin, deps: UpstreamLookupDeps): Promise<UpstreamRelease> {
  switch (pin.upstream.kind) {
    case "github-release":
      return pin.upstream.buildTags
        ? latestGitHubBuildRelease(pin.upstream.repo, deps)
        : latestGitHubRelease(pin.upstream.repo, deps);
    case "npm":
      return latestNpmVersion(pin.upstream.packageName, pin.upstream.distTags, deps);
    case "rustup-nightly":
      return latestRustupNightly(deps);
    case "huggingface":
      return latestHuggingFaceRevision(pin.upstream.repo, deps);
    case "crates-io":
      return latestCratesIoVersion(pin.upstream.crateName, deps);
  }
}

/** One row per pin; a lookup or comparison failure becomes a `lookup failed` row. */
export async function buildUpstreamReport(
  pins: readonly UpstreamPin[],
  deps: UpstreamLookupDeps,
): Promise<UpstreamReportRow[]> {
  return Promise.all(
    pins.map(async (pin): Promise<UpstreamReportRow> => {
      const base = { dependency: pin.dependency, pinned: pin.pinned, breakingRisk: pin.breakingRisk };
      try {
        const release = await lookupLatestRelease(pin, deps);
        return {
          ...base,
          latest: release.version,
          releasedAt: release.releasedAt,
          update: classifyUpdate(pin.pinned, release.version),
        };
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return { ...base, latest: `${LOOKUP_FAILED_PREFIX}${reason}`, releasedAt: "", update: "none" };
      }
    }),
  );
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

function isLookupFailure(row: UpstreamReportRow): boolean {
  return row.latest.startsWith(LOOKUP_FAILED_PREFIX);
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function cell(value: string): string {
  return value === "" ? "—" : value.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

function renderUpdateTable(updates: readonly UpstreamReportRow[]): string[] {
  if (updates.length === 0) return [];
  return [
    "| dependency | pinned | latest | released at | update | breaking risk |",
    "| --- | --- | --- | --- | --- | --- |",
    ...updates.map(
      (row) =>
        `| ${[row.dependency, row.pinned, row.latest, row.releasedAt, row.update, row.breakingRisk].map(cell).join(" | ")} |`,
    ),
    "",
  ];
}

function renderFailedLookups(failures: readonly UpstreamReportRow[]): string[] {
  if (failures.length === 0) return [];
  return [
    "Failed lookups:",
    "",
    ...failures.map((row) => `- ${row.dependency} (pinned ${row.pinned}): ${row.latest.replace(/\n/g, " ")}`),
    "",
  ];
}

/**
 * The Markdown report: a one-line summary, one table line per dependency with a
 * new version, then the failed lookups. Up-to-date pins only count in the summary.
 */
export function renderUpstreamReport(rows: readonly UpstreamReportRow[]): string {
  const updates = rows.filter((row) => row.update !== "none");
  const failures = rows.filter(isLookupFailure);
  return [
    "# Upstream updates",
    "",
    `${plural(updates.length, "update")} available · ${plural(failures.length, "lookup")} failed · ${plural(rows.length, "pin")} watched`,
    "",
    ...renderUpdateTable(updates),
    ...renderFailedLookups(failures),
    "Generated by `npm run check:upstream` (scripts/check-upstream-versions.ts).",
    "",
    renderUpstreamVersionMarker(rows),
    "",
  ].join("\n");
}

const VERSION_MARKER_PATTERN = /<!-- upstream-versions: (.*?) -->/;

/**
 * The machine-readable line `scripts/upsert-upstream-issue.ts` compares issues by:
 * `dep@latest` for every row with an available update, sorted by dependency.
 * An HTML comment, so the rendered issue body does not show it.
 */
function renderUpstreamVersionMarker(rows: readonly UpstreamReportRow[]): string {
  const entries = rows
    .filter((row) => row.update !== "none" && !isLookupFailure(row))
    .sort((a, b) => (a.dependency < b.dependency ? -1 : a.dependency > b.dependency ? 1 : 0))
    .map((row) => `${row.dependency}@${row.latest}`);
  return `<!-- upstream-versions: ${entries.join(";")} -->`;
}

/** The `dep@latest` entries of a report's version marker; `undefined` when the body carries none. */
export function parseUpstreamVersionMarker(body: string): string[] | undefined {
  const match = VERSION_MARKER_PATTERN.exec(body);
  if (match === null) return undefined;
  return match[1]
    .split(";")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

export interface UpstreamWatcherIo {
  repoRoot: string;
  fetchImpl: typeof fetch;
  env: Record<string, string | undefined>;
  write: (text: string) => void;
}

export async function main(argv: readonly string[], io: UpstreamWatcherIo): Promise<void> {
  const rows = await buildUpstreamReport(collectPins(io.repoRoot), {
    fetchImpl: io.fetchImpl,
    githubToken: io.env.GITHUB_TOKEN,
  });
  io.write(argv.includes("--json") ? `${JSON.stringify(rows, null, 2)}\n` : renderUpstreamReport(rows));
  if (io.env.GITHUB_OUTPUT) {
    const hasUpdates = rows.some((row) => row.update !== "none");
    const hasFailures = rows.some(isLookupFailure);
    appendFileSync(io.env.GITHUB_OUTPUT, `has_updates=${hasUpdates}\nhas_failures=${hasFailures}\n`);
  }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split(sep).pop() ?? "")) {
  main(process.argv.slice(2), {
    repoRoot: join(dirname(fileURLToPath(import.meta.url)), ".."),
    fetchImpl: fetch,
    env: process.env,
    write: (text) => process.stdout.write(text),
  }).catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}

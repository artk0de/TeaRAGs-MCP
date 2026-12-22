import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  buildUpstreamReport,
  classifyUpdate,
  collectPins,
  lookupLatestRelease,
  main,
  parseUpstreamVersionMarker,
  renderUpstreamReport,
  type UpstreamPin,
  type UpstreamReportRow,
} from "../../scripts/check-upstream-versions.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

/** Every file `collectPins` reads — copied into a temp repo so the parsers run on real shapes. */
const PIN_SOURCE_FILES = [
  ".qdrant-required-version",
  "package.json",
  "src/core/adapters/llama-server/install/llama-cpp-manifest.generated.ts",
  "src/core/adapters/rustc-driver/pin.ts",
  "src/core/adapters/embeddings/model-catalog.ts",
];

function copyPinSources(root: string): void {
  for (const file of PIN_SOURCE_FILES) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    cpSync(join(REPO_ROOT, file), join(root, file));
  }
}

function writeRepoFile(root: string, file: string, content: string): void {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), content);
}

const FIXTURE_PACKAGE_JSON = JSON.stringify({
  name: "fixture",
  overrides: { "tree-sitter": "npm:@artk0de/tree-sitter@0.25.1-prebuild.3" },
  optionalDependencies: { "@huggingface/transformers": "^4.0.0-next.6", "es-git": "^0.7.0" },
  dependencies: {
    "@duckdb/node-api": "^2.0.0-r.1",
    "@modelcontextprotocol/sdk": "^1.28.0",
    "@qdrant/js-client-rest": "1.18.0",
    "@tree-sitter-grammars/tree-sitter-kotlin": "1.1.0",
    express: "^5.2.1",
    "tree-sitter": "npm:@artk0de/tree-sitter@0.25.1-prebuild.3",
    "tree-sitter-ruby": "^0.23.1",
    "tree-sitter-swift": "npm:@artk0de/tree-sitter-swift@0.7.3-prebuild.1",
  },
  devDependencies: { typescript: "~6.0.3", vitest: "^4.0.0" },
});

function writeFixtureRepo(root: string): void {
  writeRepoFile(root, ".qdrant-required-version", "1.18.2\n");
  writeRepoFile(root, "package.json", FIXTURE_PACKAGE_JSON);
  writeRepoFile(
    root,
    "src/core/adapters/llama-server/install/llama-cpp-manifest.generated.ts",
    'export const LLAMA_CPP_BUILD = "b12032";\nexport const LLAMA_CPP_ASSET_SHA256 = {};\n',
  );
  writeRepoFile(
    root,
    "src/core/adapters/rustc-driver/pin.ts",
    'export const RUSTC_DRIVER_TOOLCHAIN_PIN = "nightly-2026-05-01";\n',
  );
  writeRepoFile(
    root,
    "src/core/adapters/embeddings/model-catalog.ts",
    [
      "export const EMBEDDING_MODEL_CATALOG = [",
      "  {",
      '    id: "a/model",',
      "    gguf: {",
      '      repo: "org/model-a-GGUF",',
      '      file: "a.gguf",',
      '      revision: "05e79e9a6c8b99491e92ebb28d753268f8601e3c",',
      '      sha256: "00",',
      "      bytes: 1,",
      "    },",
      "  },",
      '  { id: "b/model", gguf: null },',
      "];",
      "",
    ].join("\n"),
  );
}

type FixtureResponse = { status?: number; json?: unknown; text?: string } | Error;

/** A `fetch` serving fixture bodies by URL; records every request it saw. */
function fixtureFetch(routes: Record<string, FixtureResponse>): {
  fetchImpl: typeof fetch;
  requests: { url: string; headers: Record<string, string> }[];
} {
  const requests: { url: string; headers: Record<string, string> }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    requests.push({ url, headers: { ...(init?.headers as Record<string, string> | undefined) } });
    const route = routes[url];
    if (route === undefined) return new Response("not found", { status: 404 });
    if (route instanceof Error) throw route;
    const body = route.text ?? JSON.stringify(route.json);
    return new Response(body, { status: route.status ?? 200 });
  }) as typeof fetch;
  return { fetchImpl, requests };
}

const NPM = "https://registry.npmjs.org/";
const GITHUB = "https://api.github.com/repos/";

function npmPackument(latest: string, extraTags: Record<string, string> = {}): unknown {
  const tags = { latest, ...extraTags };
  return {
    "dist-tags": tags,
    time: Object.fromEntries(Object.values(tags).map((v) => [v, "2026-12-01T10:00:00.000Z"])),
  };
}

describe("collectPins", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "upstream-pins-"));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("reads every pin from its single source in a fixture repo", () => {
    writeFixtureRepo(root);
    const pins = collectPins(root);
    const byName = new Map(pins.map((p) => [p.dependency, p]));

    expect(byName.get("Qdrant server")).toMatchObject({
      pinned: "1.18.2",
      upstream: { kind: "github-release", repo: "qdrant/qdrant" },
    });
    expect(byName.get("llama.cpp")).toMatchObject({
      pinned: "b12032",
      upstream: { kind: "github-release", repo: "ggml-org/llama.cpp" },
    });
    expect(byName.get("rustc driver toolchain")).toMatchObject({
      pinned: "nightly-2026-05-01",
      upstream: { kind: "rustup-nightly" },
    });
    expect(byName.get("GGUF org/model-a-GGUF")).toMatchObject({
      pinned: "05e79e9a6c8b99491e92ebb28d753268f8601e3c",
      upstream: { kind: "huggingface", repo: "org/model-a-GGUF" },
    });
    expect(byName.get("@qdrant/js-client-rest")).toMatchObject({
      pinned: "1.18.0",
      upstream: { kind: "npm", packageName: "@qdrant/js-client-rest", distTags: ["latest"] },
    });
    expect(byName.get("@duckdb/node-api")?.pinned).toBe("2.0.0-r.1");
    expect(byName.get("@huggingface/transformers")).toMatchObject({
      pinned: "4.0.0-next.6",
      upstream: { kind: "npm", distTags: ["latest", "next"] },
    });
    expect(byName.get("es-git")?.pinned).toBe("0.7.0");
    expect(byName.get("@modelcontextprotocol/sdk")?.pinned).toBe("1.28.0");
    expect(byName.get("typescript")?.pinned).toBe("6.0.3");
    expect(byName.get("tree-sitter-ruby")?.pinned).toBe("0.23.1");
    expect(byName.get("@tree-sitter-grammars/tree-sitter-kotlin")?.pinned).toBe("1.1.0");
  });

  it("compares an @artk0de prebuild fork by its BASE version against the upstream package", () => {
    writeFixtureRepo(root);
    const byName = new Map(collectPins(root).map((p) => [p.dependency, p]));
    expect(byName.get("tree-sitter")).toMatchObject({
      pinned: "0.25.1",
      upstream: { kind: "npm", packageName: "tree-sitter" },
    });
    expect(byName.get("tree-sitter-swift")).toMatchObject({
      pinned: "0.7.3",
      upstream: { kind: "npm", packageName: "tree-sitter-swift" },
    });
  });

  it("watches only the listed dependencies — never an unpinned-by-us package", () => {
    writeFixtureRepo(root);
    const names = collectPins(root).map((p) => p.dependency);
    expect(names).not.toContain("express");
    expect(names).not.toContain("vitest");
    expect(new Set(names).size).toBe(names.length);
  });

  it("gives every pin a fixed breaking-risk note", () => {
    writeFixtureRepo(root);
    const byName = new Map(collectPins(root).map((p) => [p.dependency, p.breakingRisk]));
    expect(byName.get("@duckdb/node-api")).toMatch(/storage format/);
    expect(byName.get("Qdrant server")).toMatch(/storage format/);
    expect(byName.get("tree-sitter-ruby")).toMatch(/parser ABI/);
    expect(byName.get("tree-sitter-ruby")).toMatch(/chunker hooks/);
    expect(byName.get("rustc driver toolchain")).toMatch(/compiler API/);
    expect(byName.get("llama.cpp")).toMatch(/\/props/);
    expect(byName.get("GGUF org/model-a-GGUF")).toMatch(/reindex/);
    for (const risk of byName.values()) expect(risk.length).toBeGreaterThan(0);
  });

  it("parses the real pin sources copied from this repo", () => {
    copyPinSources(root);
    const pins = collectPins(root);
    const byName = new Map(pins.map((p) => [p.dependency, p.pinned]));
    expect(byName.get("Qdrant server")).toBe(readFileSync(join(REPO_ROOT, ".qdrant-required-version"), "utf8").trim());
    expect(byName.get("llama.cpp")).toMatch(/^b\d+$/);
    expect(byName.get("rustc driver toolchain")).toMatch(/^nightly-\d{4}-\d{2}-\d{2}$/);
    expect(pins.filter((p) => p.upstream.kind === "huggingface").length).toBeGreaterThan(0);
    for (const pin of pins) expect(pin.pinned).not.toBe("");
  });

  it("throws naming the file when a pin source is missing", () => {
    writeFixtureRepo(root);
    rmSync(join(root, "src/core/adapters/rustc-driver/pin.ts"));
    expect(() => collectPins(root)).toThrow(/rustc-driver\/pin\.ts/);
  });
});

describe("classifyUpdate", () => {
  it.each([
    ["1.18.0", "1.18.0", "none"],
    ["1.18.0", "1.18.2", "patch"],
    ["1.18.2", "1.19.0", "minor"],
    ["1.18.2", "2.0.0", "major"],
    ["0.25.1", "0.25.0", "none"],
    ["4.0.0-next.6", "4.0.0-next.7", "patch"],
    ["4.0.0-next.6", "4.0.0", "patch"],
    ["4.0.0-next.6", "4.4.0-next.1", "minor"],
    ["4.0.0", "4.0.0-next.9", "none"],
    ["2.0.0-r.1", "2.0.1-r.1", "patch"],
    ["b12032", "b12100", "build"],
    ["b12032", "b12032", "none"],
    ["b12100", "b12032", "none"],
    ["nightly-2026-05-01", "nightly-2026-12-13", "date"],
    ["nightly-2026-05-01", "nightly-2026-05-01", "none"],
    ["05e79e9a6c8b99491e92ebb28d753268f8601e3c", "1111111111111111111111111111111111111111", "revision"],
    ["05e79e9a6c8b99491e92ebb28d753268f8601e3c", "05e79e9a6c8b99491e92ebb28d753268f8601e3c", "none"],
  ])("%s → %s = %s", (pinned, latest, expected) => {
    expect(classifyUpdate(pinned, latest)).toBe(expected);
  });

  it("refuses to compare mismatched version shapes", () => {
    expect(() => classifyUpdate("1.18.2", "b12100")).toThrow(/cannot compare/);
  });
});

const QDRANT_PIN: UpstreamPin = {
  dependency: "Qdrant server",
  pinned: "1.18.2",
  pinSource: ".qdrant-required-version",
  upstream: { kind: "github-release", repo: "qdrant/qdrant" },
  breakingRisk: "storage format",
};

describe("lookupLatestRelease", () => {
  it("reads the latest GitHub release tag without its leading v, authenticated when a token is given", async () => {
    const { fetchImpl, requests } = fixtureFetch({
      [`${GITHUB}qdrant/qdrant/releases/latest`]: {
        json: { tag_name: "v1.19.0", published_at: "2026-12-10T08:00:00Z" },
      },
    });
    await expect(lookupLatestRelease(QDRANT_PIN, { fetchImpl, githubToken: "tok" })).resolves.toEqual({
      version: "1.19.0",
      releasedAt: "2026-12-10",
    });
    expect(requests[0]?.headers.authorization).toBe("Bearer tok");
  });

  it("never sends the GitHub token to a non-GitHub host", async () => {
    const { fetchImpl, requests } = fixtureFetch({ [`${NPM}es-git`]: { json: npmPackument("0.8.0") } });
    const pin: UpstreamPin = {
      dependency: "es-git",
      pinned: "0.7.0",
      pinSource: "package.json",
      upstream: { kind: "npm", packageName: "es-git", distTags: ["latest"] },
      breakingRisk: "x",
    };
    await lookupLatestRelease(pin, { fetchImpl, githubToken: "tok" });
    expect(requests[0]?.headers.authorization).toBeUndefined();
  });

  it("takes the highest version among the watched npm dist-tags", async () => {
    const { fetchImpl } = fixtureFetch({
      [`${NPM}@huggingface%2Ftransformers`]: { json: npmPackument("4.3.2", { next: "4.4.0-next.1", beta: "9.0.0" }) },
    });
    const pin: UpstreamPin = {
      dependency: "@huggingface/transformers",
      pinned: "4.0.0-next.6",
      pinSource: "package.json",
      upstream: { kind: "npm", packageName: "@huggingface/transformers", distTags: ["latest", "next"] },
      breakingRisk: "x",
    };
    await expect(lookupLatestRelease(pin, { fetchImpl })).resolves.toEqual({
      version: "4.4.0-next.1",
      releasedAt: "2026-12-01",
    });
  });

  it("reads the rustup nightly channel manifest date", async () => {
    const { fetchImpl } = fixtureFetch({
      "https://static.rust-lang.org/dist/channel-rust-nightly.toml": {
        text: 'manifest-version = "2"\ndate = "2026-12-13"\n[pkg.rustc]\nversion = "1.95.0-nightly"\n',
      },
    });
    const pin: UpstreamPin = {
      dependency: "rustc driver toolchain",
      pinned: "nightly-2026-05-01",
      pinSource: "src/core/adapters/rustc-driver/pin.ts",
      upstream: { kind: "rustup-nightly" },
      breakingRisk: "x",
    };
    await expect(lookupLatestRelease(pin, { fetchImpl })).resolves.toEqual({
      version: "nightly-2026-12-13",
      releasedAt: "2026-12-13",
    });
  });

  it("reads the Hugging Face repo head sha and lastModified", async () => {
    const { fetchImpl } = fixtureFetch({
      "https://huggingface.co/api/models/org/model-a-GGUF": {
        json: { sha: "1111111111111111111111111111111111111111", lastModified: "2026-11-02T00:00:00.000Z" },
      },
    });
    const pin: UpstreamPin = {
      dependency: "GGUF org/model-a-GGUF",
      pinned: "05e79e9a6c8b99491e92ebb28d753268f8601e3c",
      pinSource: "src/core/adapters/embeddings/model-catalog.ts",
      upstream: { kind: "huggingface", repo: "org/model-a-GGUF" },
      breakingRisk: "x",
    };
    await expect(lookupLatestRelease(pin, { fetchImpl })).resolves.toEqual({
      version: "1111111111111111111111111111111111111111",
      releasedAt: "2026-11-02",
    });
  });

  it("rejects on a non-OK HTTP status", async () => {
    const { fetchImpl } = fixtureFetch({ [`${GITHUB}qdrant/qdrant/releases/latest`]: { status: 403, json: {} } });
    await expect(lookupLatestRelease(QDRANT_PIN, { fetchImpl })).rejects.toThrow(/HTTP 403/);
  });
});

const LLAMA_PIN: UpstreamPin = {
  dependency: "llama.cpp",
  pinned: "b12032",
  pinSource: "src/core/adapters/llama-server/install/llama-cpp-manifest.generated.ts",
  upstream: { kind: "github-release", repo: "ggml-org/llama.cpp", buildTags: true },
  breakingRisk: "server flags",
};
const LLAMA_RELEASES_URL = `${GITHUB}ggml-org/llama.cpp/releases?per_page=50`;

describe("lookupLatestRelease with build tags (llama.cpp)", () => {
  it("picks the highest b<N> build among prereleases, ignoring the semver latest", async () => {
    const { fetchImpl, requests } = fixtureFetch({
      [LLAMA_RELEASES_URL]: {
        json: [
          { tag_name: "v1.2.0", prerelease: false, published_at: "2026-12-16T00:00:00Z" },
          { tag_name: "b13370", prerelease: true, published_at: "2026-12-14T09:00:00Z" },
          { tag_name: "b13372", prerelease: true, published_at: "2026-12-15T10:00:00Z" },
        ],
      },
    });
    const latest = await lookupLatestRelease(LLAMA_PIN, { fetchImpl, githubToken: "tok" });
    expect(latest).toEqual({ version: "b13372", releasedAt: "2026-12-15" });
    expect(classifyUpdate(LLAMA_PIN.pinned, latest.version)).toBe("build");
    expect(requests[0]?.headers.authorization).toBe("Bearer tok");
  });

  it("compares build numbers numerically, not lexically", async () => {
    const { fetchImpl } = fixtureFetch({
      [LLAMA_RELEASES_URL]: {
        json: [
          { tag_name: "b9999", published_at: "2026-01-01T00:00:00Z" },
          { tag_name: "b10000", published_at: "2026-02-01T00:00:00Z" },
        ],
      },
    });
    await expect(lookupLatestRelease(LLAMA_PIN, { fetchImpl })).resolves.toMatchObject({ version: "b10000" });
  });

  it("fails the lookup with a clear message when the page has no b<N> tag", async () => {
    const { fetchImpl } = fixtureFetch({
      [LLAMA_RELEASES_URL]: { json: [{ tag_name: "v1.2.0", published_at: "2026-12-16T00:00:00Z" }] },
    });
    await expect(lookupLatestRelease(LLAMA_PIN, { fetchImpl })).rejects.toThrow(/no b<N> build tag/);
    const rows = await buildUpstreamReport([LLAMA_PIN], { fetchImpl });
    expect(rows[0]?.latest).toMatch(/^lookup failed: .*no b<N> build tag/);
  });

  it("keeps /releases/latest for a pin without the build-tag selector", async () => {
    const { fetchImpl, requests } = fixtureFetch({
      [`${GITHUB}qdrant/qdrant/releases/latest`]: {
        json: { tag_name: "v1.19.0", published_at: "2026-12-10T08:00:00Z" },
      },
    });
    await lookupLatestRelease(QDRANT_PIN, { fetchImpl });
    expect(requests.map((r) => r.url)).toEqual([`${GITHUB}qdrant/qdrant/releases/latest`]);
  });
});

describe("buildUpstreamReport", () => {
  it("turns a failing lookup into a row instead of crashing", async () => {
    const { fetchImpl } = fixtureFetch({ [`${GITHUB}qdrant/qdrant/releases/latest`]: new Error("ECONNRESET") });
    const rows = await buildUpstreamReport([QDRANT_PIN], { fetchImpl });
    expect(rows).toEqual([
      {
        dependency: "Qdrant server",
        pinned: "1.18.2",
        latest: "lookup failed: ECONNRESET",
        releasedAt: "",
        update: "none",
        breakingRisk: "storage format",
      },
    ]);
  });

  it("classifies a successful lookup", async () => {
    const { fetchImpl } = fixtureFetch({
      [`${GITHUB}qdrant/qdrant/releases/latest`]: {
        json: { tag_name: "v1.19.0", published_at: "2026-12-10T08:00:00Z" },
      },
    });
    const rows = await buildUpstreamReport([QDRANT_PIN], { fetchImpl });
    expect(rows[0]).toMatchObject({ latest: "1.19.0", releasedAt: "2026-12-10", update: "minor" });
  });

  it("reports an upstream version it cannot compare as a failed lookup", async () => {
    const { fetchImpl } = fixtureFetch({
      [`${GITHUB}qdrant/qdrant/releases/latest`]: { json: { tag_name: "release-2027", published_at: null } },
    });
    const rows = await buildUpstreamReport([QDRANT_PIN], { fetchImpl });
    expect(rows[0]?.latest).toMatch(/^lookup failed: cannot compare "1\.18\.2" with "release-2027"/);
    expect(rows[0]?.update).toBe("none");
  });
});

const ROWS: UpstreamReportRow[] = [
  {
    dependency: "Qdrant server",
    pinned: "1.18.2",
    latest: "1.19.0",
    releasedAt: "2026-12-10",
    update: "minor",
    breakingRisk: "storage format",
  },
  {
    dependency: "es-git",
    pinned: "0.7.0",
    latest: "0.7.0",
    releasedAt: "2026-01-01",
    update: "none",
    breakingRisk: "git API",
  },
  {
    dependency: "llama.cpp",
    pinned: "b12032",
    latest: "lookup failed: HTTP 500",
    releasedAt: "",
    update: "none",
    breakingRisk: "server flags | /props",
  },
];

describe("renderUpstreamReport", () => {
  it("renders one table line per dependency with a new version, escaping pipes", () => {
    const lines = renderUpstreamReport([{ ...ROWS[0], breakingRisk: "storage | format" }, ROWS[1], ROWS[2]]).split(
      "\n",
    );
    expect(lines).toContain("| dependency | pinned | latest | released at | update | breaking risk |");
    expect(lines).toContain("| --- | --- | --- | --- | --- | --- |");
    expect(lines).toContain("| Qdrant server | 1.18.2 | 1.19.0 | 2026-12-10 | minor | storage \\| format |");
    expect(lines.filter((line) => line.startsWith("|"))).toHaveLength(3);
  });

  it("leaves a dependency without a new version out of the report", () => {
    expect(renderUpstreamReport(ROWS)).not.toContain("es-git");
  });

  it("lists failed lookups below the table instead of as table rows", () => {
    const lines = renderUpstreamReport(ROWS).split("\n");
    expect(lines).toContain("- llama.cpp (pinned b12032): lookup failed: HTTP 500");
    expect(renderUpstreamReport([ROWS[0]])).not.toContain("Failed lookups");
  });

  it("renders no table when nothing has a new version", () => {
    const text = renderUpstreamReport([ROWS[1]]);
    expect(text).not.toContain("| dependency |");
    expect(text).toContain("0 updates available · 0 lookups failed · 1 pin watched");
  });

  it("summarises updates and failed lookups above the table", () => {
    const text = renderUpstreamReport(ROWS);
    expect(text).toMatch(/1 update/);
    expect(text).toMatch(/1 lookup failed/);
  });
});

describe("upstream version marker", () => {
  const MORE_ROWS: UpstreamReportRow[] = [
    ...ROWS,
    {
      dependency: "@qdrant/js-client-rest",
      pinned: "1.15.0",
      latest: "1.16.1",
      releasedAt: "2026-12-01",
      update: "minor",
      breakingRisk: "client API",
    },
  ];

  it("lists every available update as dep@latest, sorted by dependency, skipping current and failed rows", () => {
    const lines = renderUpstreamReport(MORE_ROWS).split("\n");
    expect(lines).toContain("<!-- upstream-versions: @qdrant/js-client-rest@1.16.1;Qdrant server@1.19.0 -->");
  });

  it("renders an empty marker when nothing is behind", () => {
    const lines = renderUpstreamReport([ROWS[1]]).split("\n");
    expect(lines).toContain("<!-- upstream-versions:  -->");
  });

  it("round-trips through parseUpstreamVersionMarker", () => {
    expect(parseUpstreamVersionMarker(renderUpstreamReport(MORE_ROWS))).toEqual([
      "@qdrant/js-client-rest@1.16.1",
      "Qdrant server@1.19.0",
    ]);
    expect(parseUpstreamVersionMarker(renderUpstreamReport([ROWS[1]]))).toEqual([]);
  });

  it("returns undefined for a body without a marker (legacy issue)", () => {
    expect(parseUpstreamVersionMarker("# Upstream updates\n\n| a | b |\n")).toBeUndefined();
  });
});

describe("main", () => {
  let root: string;
  let outputFile: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "upstream-main-"));
    writeRepoFile(root, ".qdrant-required-version", "1.18.2\n");
    writeRepoFile(root, "package.json", JSON.stringify({ dependencies: {} }));
    writeRepoFile(
      root,
      "src/core/adapters/llama-server/install/llama-cpp-manifest.generated.ts",
      'export const LLAMA_CPP_BUILD = "b1";\n',
    );
    writeRepoFile(
      root,
      "src/core/adapters/rustc-driver/pin.ts",
      'export const RUSTC_DRIVER_TOOLCHAIN_PIN = "nightly-2026-05-01";\n',
    );
    writeRepoFile(
      root,
      "src/core/adapters/embeddings/model-catalog.ts",
      "export const EMBEDDING_MODEL_CATALOG = [];\n",
    );
    outputFile = join(root, "github-output");
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const routes: Record<string, FixtureResponse> = {
    [`${GITHUB}qdrant/qdrant/releases/latest`]: { json: { tag_name: "v1.18.2", published_at: "2026-11-01T00:00:00Z" } },
    [`${GITHUB}ggml-org/llama.cpp/releases?per_page=50`]: {
      json: [{ tag_name: "b2", prerelease: true, published_at: "2026-12-12T00:00:00Z" }],
    },
    "https://static.rust-lang.org/dist/channel-rust-nightly.toml": new Error("offline"),
  };

  it("prints the Markdown report and writes the outcome to GITHUB_OUTPUT", async () => {
    const { fetchImpl } = fixtureFetch(routes);
    let out = "";
    await main([], { repoRoot: root, fetchImpl, env: { GITHUB_OUTPUT: outputFile }, write: (s) => (out += s) });
    expect(out).toContain("| llama.cpp | b1 | b2 | 2026-12-12 | build |");
    expect(out).toContain("lookup failed: offline");
    expect(readFileSync(outputFile, "utf8")).toBe("has_updates=true\nhas_failures=true\n");
  });

  it("prints the rows as JSON under --json", async () => {
    const { fetchImpl } = fixtureFetch(routes);
    let out = "";
    await main(["--json"], { repoRoot: root, fetchImpl, env: {}, write: (s) => (out += s) });
    const rows = JSON.parse(out) as UpstreamReportRow[];
    expect(rows.map((r) => r.dependency)).toEqual(["Qdrant server", "llama.cpp", "rustc driver toolchain"]);
    expect(rows[0]?.update).toBe("none");
  });
});

/**
 * Exported string constants in `src/core/adapters/**` that name a version/build/pin
 * but are NOT an external artefact. A new external pin must instead become a
 * watched pin in `collectPins` — this test is the tripwire.
 */
const NOT_EXTERNAL: ReadonlySet<string> = new Set<string>([]);

/** The constants `collectPins` reads; the guard accepts exactly these as watched. */
const WATCHED_PIN_CONSTANTS: ReadonlySet<string> = new Set(["LLAMA_CPP_BUILD", "RUSTC_DRIVER_TOOLCHAIN_PIN"]);

function listTsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return listTsFiles(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

describe("external pin guard", () => {
  it("every exported VERSION/BUILD/PIN string constant in src/core/adapters is watched or allow-listed", () => {
    const adapters = join(REPO_ROOT, "src/core/adapters");
    const pattern = /export const ([A-Z_]*(?:VERSION|BUILD|PIN)[A-Z_]*) = "/g;
    const found: string[] = [];
    for (const file of listTsFiles(adapters)) {
      for (const match of readFileSync(file, "utf8").matchAll(pattern)) {
        found.push(`${match[1]} (${relative(REPO_ROOT, file)})`);
      }
    }
    const unwatched = found.filter((entry) => {
      const name = entry.split(" ")[0] ?? "";
      return !WATCHED_PIN_CONSTANTS.has(name) && !NOT_EXTERNAL.has(name);
    });
    expect(unwatched).toEqual([]);
  });

  it("the watched constants are the ones collectPins actually reports", () => {
    const pins = collectPins(REPO_ROOT);
    const sources = new Set(pins.map((p) => p.pinSource));
    expect(sources).toContain("src/core/adapters/llama-server/install/llama-cpp-manifest.generated.ts");
    expect(sources).toContain("src/core/adapters/rustc-driver/pin.ts");
    expect(pins.find((p) => p.dependency === "llama.cpp")?.pinned).toMatch(/^b\d+$/);
  });
});

// ---------------------------------------------------------------------------
// crates.io — the `rustc_plugin` crate (bd kle2m)
// ---------------------------------------------------------------------------

const DRIVER_CARGO_TOML = "native/tea-rags-rustc-driver/Cargo.toml";
const CRATES_IO_RUSTC_PLUGIN = "https://crates.io/api/v1/crates/rustc_plugin";

function cargoManifest(dependencyVersion: string, buildDependencyVersion: string = dependencyVersion): string {
  return [
    "[package]",
    'name = "tea-rags-rustc-driver"',
    "",
    "[dependencies]",
    `rustc_plugin = "${dependencyVersion}"`,
    'serde = { version = "1", features = ["derive"] }',
    "",
    "[build-dependencies]",
    `rustc_plugin = "${buildDependencyVersion}"`,
    "",
  ].join("\n");
}

function cratesIoRustcPlugin(maxVersion: string, versions: { num: string; created_at: string }[]): unknown {
  return { crate: { id: "rustc_plugin", max_version: maxVersion, newest_version: maxVersion }, versions };
}

const RUSTC_PLUGIN_PIN: UpstreamPin = {
  dependency: "rustc_plugin",
  pinned: "0.15.2-nightly-2026-05-01",
  pinSource: DRIVER_CARGO_TOML,
  upstream: { kind: "crates-io", crateName: "rustc_plugin" },
  breakingRisk: "x",
};

describe("crates.io rustc_plugin pin", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "upstream-crates-"));
    writeFixtureRepo(root);
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("collects the exact =version pin of rustc_plugin from the driver Cargo.toml", () => {
    writeRepoFile(root, DRIVER_CARGO_TOML, cargoManifest("=0.15.2-nightly-2026-05-01"));
    const pin = collectPins(root).find((p) => p.dependency === "rustc_plugin");
    expect(pin).toMatchObject({
      pinned: "0.15.2-nightly-2026-05-01",
      pinSource: DRIVER_CARGO_TOML,
      upstream: { kind: "crates-io", crateName: "rustc_plugin" },
    });
    expect(pin?.breakingRisk).toMatch(/rustc driver toolchain/);
  });

  it("throws when [dependencies] and [build-dependencies] pin different versions", () => {
    writeRepoFile(root, DRIVER_CARGO_TOML, cargoManifest("=0.15.2-nightly-2026-05-01", "=0.15.1-nightly-2026-05-01"));
    expect(() => collectPins(root)).toThrow(/rustc_plugin.*differ/i);
  });

  it("throws when the manifest exists but pins no rustc_plugin", () => {
    writeRepoFile(root, DRIVER_CARGO_TOML, '[package]\nname = "x"\n\n[dependencies]\nserde = "1"\n');
    expect(() => collectPins(root)).toThrow(/rustc_plugin/);
  });

  it("throws when rustc_plugin is declared without an exact = pin", () => {
    writeRepoFile(root, DRIVER_CARGO_TOML, cargoManifest("0.15.2-nightly-2026-05-01"));
    expect(() => collectPins(root)).toThrow(/rustc_plugin/);
  });

  it("reads the real driver Cargo.toml of this repo", () => {
    const pin = collectPins(REPO_ROOT).find((p) => p.dependency === "rustc_plugin");
    expect(pin?.upstream).toEqual({ kind: "crates-io", crateName: "rustc_plugin" });
    expect(pin?.pinned).toMatch(/^\d+\.\d+\.\d+-nightly-\d{4}-\d{2}-\d{2}$/);
  });

  it("looks the crate up on crates.io with a generic User-Agent and counts prereleases", async () => {
    const { fetchImpl, requests } = fixtureFetch({
      [CRATES_IO_RUSTC_PLUGIN]: {
        json: cratesIoRustcPlugin("0.15.3-nightly-2026-06-10", [
          { num: "0.15.3-nightly-2026-06-10", created_at: "2026-06-11T08:30:00.000000Z" },
          { num: "0.15.2-nightly-2026-05-01", created_at: "2026-05-03T23:52:33.653917Z" },
        ]),
      },
    });
    await expect(lookupLatestRelease(RUSTC_PLUGIN_PIN, { fetchImpl })).resolves.toEqual({
      version: "0.15.3-nightly-2026-06-10",
      releasedAt: "2026-06-11",
    });
    expect(requests[0]?.url).toBe(CRATES_IO_RUSTC_PLUGIN);
    expect(requests[0]?.headers["user-agent"]).toBe("tea-rags-upstream-watcher");
  });

  it("leaves releasedAt empty when versions[] has no entry for the newest version", async () => {
    const { fetchImpl } = fixtureFetch({
      [CRATES_IO_RUSTC_PLUGIN]: { json: cratesIoRustcPlugin("0.15.3-nightly-2026-06-10", []) },
    });
    await expect(lookupLatestRelease(RUSTC_PLUGIN_PIN, { fetchImpl })).resolves.toEqual({
      version: "0.15.3-nightly-2026-06-10",
      releasedAt: "",
    });
  });

  it("rejects when the crates.io response carries no max_version", async () => {
    const { fetchImpl } = fixtureFetch({ [CRATES_IO_RUSTC_PLUGIN]: { json: { crate: {}, versions: [] } } });
    await expect(lookupLatestRelease(RUSTC_PLUGIN_PIN, { fetchImpl })).rejects.toThrow(/rustc_plugin/);
  });

  it.each([
    ["0.15.2-nightly-2026-05-01", "0.15.3-nightly-2026-06-10", "patch"],
    ["0.15.2-nightly-2026-05-01", "0.16.0-nightly-2026-07-01", "minor"],
    ["0.15.2-nightly-2026-05-01", "0.15.2-nightly-2026-06-10", "patch"],
    ["0.15.2-nightly-2026-05-01", "0.15.2-nightly-2026-05-01", "none"],
    ["0.15.2-nightly-2026-05-01", "0.15.1-nightly-2026-05-01", "none"],
  ])("classifies the crate step %s → %s = %s", (pinned, latest, expected) => {
    expect(classifyUpdate(pinned, latest)).toBe(expected);
  });
});

describe("external Cargo pin guard", () => {
  /** Hand-written manifests only — vendored crates, fixtures and build output are not pin sites. */
  function listPinManifests(dir: string): string[] {
    return readdirSync(dir).flatMap((entry) => {
      if (["vendor", "tests", "target", "node_modules"].includes(entry)) return [];
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) return listPinManifests(path);
      return entry === "Cargo.toml" ? [path] : [];
    });
  }

  it("every =-pinned crate dependency in native/ Cargo.toml files has a crates.io watcher entry", () => {
    const watched = new Set(
      collectPins(REPO_ROOT).flatMap((p) => (p.upstream.kind === "crates-io" ? [p.upstream.crateName] : [])),
    );
    const pinned = new Set<string>();
    for (const manifest of listPinManifests(join(REPO_ROOT, "native"))) {
      const text = readFileSync(manifest, "utf8");
      for (const match of text.matchAll(/^\s*([A-Za-z0-9_-]+)\s*=\s*(?:"=|\{[^}]*version\s*=\s*"=)/gm)) {
        pinned.add(match[1] ?? "");
      }
    }
    expect([...pinned].filter((crate) => !watched.has(crate))).toEqual([]);
    expect(pinned.has("rustc_plugin")).toBe(true);
  });
});

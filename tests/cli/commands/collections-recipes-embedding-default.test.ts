import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runCollectionsAdd } from "../../../src/cli/commands/collections.js";
import { ProjectConfigDir } from "../../../src/core/adapters/filesystem/project-config-dir.js";
import { withCollectionEnvDefaults } from "../../../src/core/api/internal/ops/collection-suggest-ops.js";
import { CollectionRegistry } from "../../../src/core/domains/maintenance/registry/collection-registry.js";

const GRANITE = "ibm-granite/granite-embedding-english-r2";
const GRANITE_ONNX = "onnx-community/granite-embedding-english-r2-ONNX-fp16";

/** Spec "Runtime choice": decided once, when the collection is declared, from the project's provider. */
describe("recipes collections declare their embedding runtime (hyp8y.1.4)", () => {
  describe("withCollectionEnvDefaults", () => {
    it("sets only the model on a llama-server project", () => {
      const env = withCollectionEnvDefaults("recipes", {}, () => ({ EMBEDDING_PROVIDER: "llama-server" }));

      expect(env.EMBEDDING_MODEL).toBe(GRANITE);
      expect(env).not.toHaveProperty("EMBEDDING_PROVIDER");
    });

    it("reads the managed marker as llama-server", () => {
      expect(withCollectionEnvDefaults("recipes", {}, () => ({ LLAMA_SERVER_MANAGED: "true" })).EMBEDDING_MODEL).toBe(
        GRANITE,
      );
    });

    it.each(["ollama", "openai", "voyage", "cohere", "onnx", undefined])(
      "falls back to the ONNX build when the project provider is %s",
      (provider) => {
        expect(withCollectionEnvDefaults("recipes", {}, () => ({ EMBEDDING_PROVIDER: provider }))).toMatchObject({
          EMBEDDING_PROVIDER: "onnx",
          EMBEDDING_MODEL: GRANITE_ONNX,
        });
      },
    );

    it.each(["llama-server", "ollama"])(
      "keeps a hand-written model on a %s project and adds no provider",
      (provider) => {
        const env = withCollectionEnvDefaults("recipes", { EMBEDDING_MODEL: "bge-m3" }, () => ({
          EMBEDDING_PROVIDER: provider,
        }));

        expect(env.EMBEDDING_MODEL).toBe("bge-m3");
        expect(env).not.toHaveProperty("EMBEDDING_PROVIDER");
      },
    );

    it("a hand-written provider decides the runtime over the project's", () => {
      expect(
        withCollectionEnvDefaults("recipes", { EMBEDDING_PROVIDER: "onnx" }, () => ({ LLAMA_SERVER_MANAGED: "true" })),
      ).toMatchObject({ EMBEDDING_PROVIDER: "onnx", EMBEDDING_MODEL: GRANITE_ONNX });
      expect(
        withCollectionEnvDefaults("recipes", { EMBEDDING_PROVIDER: "llama-server" }, () => ({
          EMBEDDING_PROVIDER: "ollama",
        })),
      ).toMatchObject({ EMBEDDING_PROVIDER: "llama-server", EMBEDDING_MODEL: GRANITE });
    });

    it("adds no model beside a hand-written provider that cannot serve it, or a hand-written endpoint", () => {
      const project = () => ({ EMBEDDING_PROVIDER: "ollama" });

      expect(withCollectionEnvDefaults("recipes", { EMBEDDING_PROVIDER: "openai" }, project)).not.toHaveProperty(
        "EMBEDDING_MODEL",
      );
      const withEndpoint = withCollectionEnvDefaults("recipes", { EMBEDDING_BASE_URL: "http://host:1" }, project);
      expect(withEndpoint).not.toHaveProperty("EMBEDDING_MODEL");
      expect(withEndpoint).not.toHaveProperty("EMBEDDING_PROVIDER");
    });

    it.each(["docs", "code", "tests", "config", "other"] as const)(
      "a %s collection gets no embedding default and never reads the project env",
      (type) => {
        const projectEnv = vi.fn(() => ({ EMBEDDING_PROVIDER: "ollama" }));

        expect(withCollectionEnvDefaults(type, {}, projectEnv)).toEqual(withCollectionEnvDefaults(type, {}));
        expect(projectEnv).not.toHaveBeenCalled();
      },
    );
  });

  describe("collections add --type recipes", () => {
    let dataDir: string;
    let repo: string;

    beforeEach(() => {
      dataDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-collections-recipes-")));
      repo = join(dataDir, "repo");
      mkdirSync(repo);
      vi.stubEnv("TEA_RAGS_DATA_DIR", dataDir);
      vi.stubEnv("HOME", dataDir);
      for (const key of ["EMBEDDING_PROVIDER", "EMBEDDING_MODEL", "EMBEDDING_BASE_URL", "LLAMA_SERVER_MANAGED"]) {
        vi.stubEnv(key, undefined);
      }
      vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      process.exitCode = undefined;
    });

    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      process.exitCode = undefined;
      rmSync(dataDir, { recursive: true, force: true });
    });

    function registerProject(env: Record<string, string>): void {
      const registry = new CollectionRegistry(dataDir);
      registry.record({
        embeddingModel: "m",
        embeddingDimensions: 1,
        qdrantUrl: "http://q",
        indexedAt: "2026-12-17T00:00:00.000Z",
        teaRagsVersion: "",
        chunksCount: 9,
        path: repo,
        collectionName: "code_p",
        filesCount: 3,
        env,
      });
      registry.setName("code_p", "proj");
    }

    function declareRecipes(env?: string[]): Record<string, string> | undefined {
      runCollectionsAdd({
        project: "proj",
        name: "rules",
        type: "recipes",
        description: "project rules",
        include: ["**/recipes/**/*.md"],
        ...(env ? { env } : {}),
      });
      return new ProjectConfigDir(repo).readCollections().collections.find((d) => d.name === "rules")?.env;
    }

    it("takes the provider from the project's registry stamp", () => {
      registerProject({ LLAMA_SERVER_MANAGED: "true" });

      const env = declareRecipes();

      expect(env?.EMBEDDING_MODEL).toBe(GRANITE);
      expect(env).not.toHaveProperty("EMBEDDING_PROVIDER");
    });

    it("declares the ONNX build on an Ollama project", () => {
      registerProject({ EMBEDDING_PROVIDER: "ollama" });

      expect(declareRecipes()).toMatchObject({ EMBEDDING_PROVIDER: "onnx", EMBEDDING_MODEL: GRANITE_ONNX });
    });

    it("reads the provider a project config declares when the stamp records none", () => {
      registerProject({});
      mkdirSync(join(repo, ".tea-rags"));
      writeFileSync(join(repo, ".tea-rags", "config.yml"), "env:\n  EMBEDDING_PROVIDER: llama-server\n");

      expect(declareRecipes()?.EMBEDDING_MODEL).toBe(GRANITE);
    });

    it.each<Record<string, string>>([{ LLAMA_SERVER_MANAGED: "true" }, { EMBEDDING_PROVIDER: "ollama" }])(
      "keeps --env EMBEDDING_MODEL on a project with %o",
      (stamp) => {
        registerProject(stamp);

        expect(declareRecipes(["EMBEDDING_MODEL=custom"])?.EMBEDDING_MODEL).toBe("custom");
      },
    );
  });
});

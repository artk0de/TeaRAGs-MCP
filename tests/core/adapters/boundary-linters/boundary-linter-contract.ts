/**
 * The behaviour every `BoundaryLinterAdapter` must have. An adapter's test file
 * calls `describeBoundaryLinterContract` with a harness for its linter; the
 * harness owns every filesystem effect.
 */
import { afterEach, describe, expect, it } from "vitest";

import type {
  BoundaryLinterAdapter,
  BoundaryLinterRendering,
} from "../../../../src/core/contracts/types/boundary-linter.js";
import type { BoundaryLayer, BoundaryPolicy } from "../../../../src/core/contracts/types/boundary-policy.js";
import type { TemporaryBoundaryProject } from "./temporary-boundary-project.js";

type MaybePromise<T> = T | Promise<T>;

export interface BoundaryLinterContractHarness {
  adapter: BoundaryLinterAdapter;
  /**
   * A project wired to load the rendered files, which are not written yet: the
   * suite writes them. `policy` is for laying out source files under its layers,
   * when the linter needs them to exist.
   */
  createProject: (policy: BoundaryPolicy) => MaybePromise<TemporaryBoundaryProject>;
  /** The linter is configured, but does not load the rendered files. */
  createUnwiredProject: (policy: BoundaryPolicy) => MaybePromise<TemporaryBoundaryProject>;
  createProjectWithoutLinter: () => MaybePromise<TemporaryBoundaryProject>;
  /** A wired project and a policy with a rule the linter cannot express. */
  createInexpressibleCase: () => MaybePromise<{
    project: TemporaryBoundaryProject;
    policy: BoundaryPolicy;
    /** Text the adapter must use to name the rule. */
    ruleName: string;
  }>;
  /** Like `createProject`, with the rules turned off for a part of the project. Omit if the linter has no such means. */
  createOverriddenProject?: (policy: BoundaryPolicy) => MaybePromise<TemporaryBoundaryProject>;
  /** Set when the linter's rules live in a file users also edit. */
  sharedFile?: {
    /** Receives rules under {@link CONTRACT_POLICY}. */
    relPath: string;
    /** Must appear verbatim in the rendered file, and be all of it once no rule is needed there. */
    handWritten: string;
    /** Needs no rule in `relPath`. */
    policyWithoutRules: BoundaryPolicy;
  };
}

const BILLING_LAYER: BoundaryLayer = { name: "billing", paths: ["src/billing/**"], mayDependOn: [] };

export function boundaryPolicyOf(...layers: BoundaryLayer[]): BoundaryPolicy {
  return { ruleSets: [{ source: ".tea-rags/boundaries.yml", layers, exceptions: [] }] };
}

/** Plain directory layers and one runtime permission: any linter can express it. */
export const CONTRACT_POLICY = boundaryPolicyOf(
  { name: "orders", paths: ["src/orders/**"], mayDependOn: [{ layer: "billing" }] },
  BILLING_LAYER,
);

/** {@link CONTRACT_POLICY} with its permission withdrawn. */
const CHANGED_POLICY = boundaryPolicyOf({ name: "orders", paths: ["src/orders/**"], mayDependOn: [] }, BILLING_LAYER);

export function describeBoundaryLinterContract(name: string, harness: BoundaryLinterContractHarness): void {
  const { adapter, createOverriddenProject, sharedFile } = harness;

  describe(`${name}: boundary linter contract`, () => {
    const opened: TemporaryBoundaryProject[] = [];

    afterEach(() => {
      for (const project of opened.splice(0)) project.cleanup();
    });

    async function open(created: MaybePromise<TemporaryBoundaryProject>): Promise<TemporaryBoundaryProject> {
      const project = await created;
      opened.push(project);
      return project;
    }

    function renderFor({ root }: TemporaryBoundaryProject, policy: BoundaryPolicy): BoundaryLinterRendering {
      return adapter.render(policy, adapter.readRenderFacts(root));
    }

    function sync(project: TemporaryBoundaryProject, policy: BoundaryPolicy): BoundaryLinterRendering {
      const rendering = renderFor(project, policy);
      project.writeFiles(rendering.files);
      return rendering;
    }

    /** The files whose bytes `policy` would change, given what was written last. */
    function changedRelPaths(
      project: TemporaryBoundaryProject,
      written: BoundaryLinterRendering,
      policy: BoundaryPolicy,
    ): string[] {
      const contentOf = new Map(written.files.map(({ relPath, content }) => [relPath, content]));
      return renderFor(project, policy)
        .files.filter(({ relPath, content }) => contentOf.get(relPath) !== content)
        .map(({ relPath }) => relPath);
    }

    describe("detect", () => {
      it("answers absent for a project without the linter", async () => {
        const project = await open(harness.createProjectWithoutLinter());
        expect(adapter.detect(project.root)).toEqual({ state: "absent" });
      });

      it("answers supported whether or not the rules are wired", async () => {
        const wired = await open(harness.createProject(CONTRACT_POLICY));
        const unwired = await open(harness.createUnwiredProject(CONTRACT_POLICY));
        expect(adapter.detect(wired.root).state).toBe("supported");
        expect(adapter.detect(unwired.root).state).toBe("supported");
      });
    });

    describe("render", () => {
      it("depends on its arguments' values alone", async () => {
        const project = await open(harness.createProject(CONTRACT_POLICY));
        const facts = adapter.readRenderFacts(project.root);
        const copies = [structuredClone(CONTRACT_POLICY), structuredClone(facts)] as const;

        const rendering = adapter.render(CONTRACT_POLICY, facts);

        expect(rendering.files).not.toEqual([]);
        expect(adapter.render(CONTRACT_POLICY, facts)).toEqual(rendering);
        expect(adapter.render(...copies)).toEqual(rendering);
      });

      it("gives the same bytes from the facts read after its files were written", async () => {
        const project = await open(harness.createProject(CONTRACT_POLICY));
        const written = sync(project, CONTRACT_POLICY);
        expect(renderFor(project, CONTRACT_POLICY)).toEqual(written);
      });

      it("lists files in path order, in the facts and in the output", async () => {
        const project = await open(harness.createProject(CONTRACT_POLICY));
        const { files } = sync(project, CONTRACT_POLICY);
        for (const listed of [files, adapter.readRenderFacts(project.root).configFiles]) {
          const relPaths = listed.map(({ relPath }) => relPath);
          expect(relPaths).toEqual([...relPaths].sort());
        }
      });

      it("tells the user how to load the files", async () => {
        const project = await open(harness.createUnwiredProject(CONTRACT_POLICY));
        expect(renderFor(project, CONTRACT_POLICY).wiringHint.trim()).not.toBe("");
      });

      it("names a rule the linter cannot express, and only such a rule", async () => {
        const { project, policy, ruleName } = await harness.createInexpressibleCase();
        await open(project);
        expect(renderFor(project, policy).inexpressible).toEqual([expect.stringContaining(ruleName)]);

        const expressible = await open(harness.createProject(CONTRACT_POLICY));
        expect(renderFor(expressible, CONTRACT_POLICY).inexpressible).toEqual([]);
      });
    });

    describe("verify", () => {
      it("answers inSync once the rendered files are written to a wired project", async () => {
        const project = await open(harness.createProject(CONTRACT_POLICY));
        sync(project, CONTRACT_POLICY);
        expect(await adapter.verify(project.root, CONTRACT_POLICY)).toEqual({ state: "inSync" });
      });

      it("answers stale with the files a policy change alters, until they are written again", async () => {
        const project = await open(harness.createProject(CONTRACT_POLICY));
        const written = sync(project, CONTRACT_POLICY);
        const relPaths = changedRelPaths(project, written, CHANGED_POLICY);

        expect(relPaths).not.toEqual([]);
        expect(await adapter.verify(project.root, CHANGED_POLICY)).toEqual({ state: "stale", relPaths });
        sync(project, CHANGED_POLICY);
        expect(await adapter.verify(project.root, CHANGED_POLICY)).toEqual({ state: "inSync" });
      });

      it("answers stale with every rendered file when a wired project has none of them", async () => {
        const project = await open(harness.createProject(CONTRACT_POLICY));
        const relPaths = renderFor(project, CONTRACT_POLICY).files.map(({ relPath }) => relPath);
        expect(await adapter.verify(project.root, CONTRACT_POLICY)).toEqual({ state: "stale", relPaths });
      });

      it("answers notWired without the wiring, before it looks at the files", async () => {
        const project = await open(harness.createUnwiredProject(CONTRACT_POLICY));
        const notWired = { state: "notWired", relPaths: [expect.any(String)] };

        expect(await adapter.verify(project.root, CONTRACT_POLICY)).toMatchObject(notWired);
        sync(project, CONTRACT_POLICY);
        expect(await adapter.verify(project.root, CONTRACT_POLICY)).toMatchObject(notWired);
      });

      it.runIf(createOverriddenProject)("answers overridden, but only for current files", async () => {
        const project = await open(createOverriddenProject!(CONTRACT_POLICY));
        sync(project, CONTRACT_POLICY);

        const verification = await adapter.verify(project.root, CONTRACT_POLICY);
        expect(verification).toEqual({ state: "overridden", relPaths: expect.any(Array) });
        expect(verification).not.toHaveProperty("relPaths", []);
        expect((await adapter.verify(project.root, CHANGED_POLICY)).state).toBe("stale");
      });
    });

    if (sharedFile !== undefined) {
      const { relPath, handWritten, policyWithoutRules } = sharedFile;
      const sharedContentIn = ({ files }: BoundaryLinterRendering): string | undefined =>
        files.find((file) => file.relPath === relPath)?.content;

      describe("a file shared with the user", () => {
        async function openWithHandWrittenPart(): Promise<TemporaryBoundaryProject> {
          const project = await open(harness.createProject(CONTRACT_POLICY));
          project.writeFiles([{ relPath, content: handWritten }]);
          return project;
        }

        it("keeps its hand-written part through a render and a re-render", async () => {
          const project = await openWithHandWrittenPart();

          const first = sync(project, CONTRACT_POLICY);
          expect(sharedContentIn(first)).toContain(handWritten);
          expect(sharedContentIn(first)).not.toBe(handWritten);
          expect(renderFor(project, CONTRACT_POLICY)).toEqual(first);

          expect(sharedContentIn(sync(project, CHANGED_POLICY))).toContain(handWritten);
          expect(await adapter.verify(project.root, CHANGED_POLICY)).toEqual({ state: "inSync" });
        });

        it("loses only its generated part once the policy needs no rule in it", async () => {
          const project = await openWithHandWrittenPart();
          sync(project, CONTRACT_POLICY);

          expect(await adapter.verify(project.root, policyWithoutRules)).toEqual({
            state: "stale",
            relPaths: expect.arrayContaining([relPath]),
          });
          expect(sharedContentIn(sync(project, policyWithoutRules))).toBe(handWritten);
          expect(await adapter.verify(project.root, policyWithoutRules)).toEqual({ state: "inSync" });
        });
      });
    }
  });
}

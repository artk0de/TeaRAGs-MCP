/**
 * The behaviour every `BoundaryLinterAdapter` must have. An adapter's test file
 * calls `describeBoundaryLinterContract` with a harness for its linter; the
 * harness owns every filesystem effect.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  BoundaryLinterAdapter,
  BoundaryLinterRendering,
} from "../../../../src/core/contracts/types/boundary-linter.js";
import type { BoundaryLayer, BoundaryPolicy } from "../../../../src/core/contracts/types/boundary-policy.js";
import { compileBoundaryPolicy } from "../../../../src/core/primitives/boundaries/index.js";
import { BOUNDARY_POLICY_CASES } from "../../primitives/boundaries/boundary-policy-cases.js";
import type { TemporaryBoundaryProject } from "./temporary-boundary-project.js";

type MaybePromise<T> = T | Promise<T>;

/** A project that `verify` does not find in sync, and the paths it must report. */
export interface BoundaryVerificationCase {
  project: TemporaryBoundaryProject;
  /** Sorted, and compared exactly. */
  relPaths: readonly string[];
}

export interface BoundaryLinterContractHarness {
  adapter: BoundaryLinterAdapter;
  /**
   * A project wired to load the rendered files, which are not written yet: the
   * suite writes them. `policy` is for laying out source files under its layers,
   * when the linter needs them to exist.
   */
  createProject: (policy: BoundaryPolicy) => MaybePromise<TemporaryBoundaryProject>;
  /**
   * The linter is configured, but does not load the rendered files. `relPaths`
   * are the configs that fail to load them. Omit if there is nothing to wire: a
   * linter whose rules live in its own config file has no such state.
   */
  createUnwiredProject?: (policy: BoundaryPolicy) => MaybePromise<BoundaryVerificationCase>;
  createProjectWithoutLinter: () => MaybePromise<TemporaryBoundaryProject>;
  /**
   * Runs the real linter, as the user's project would, over `source` importing
   * `target`, and answers whether it reports that import as a boundary breach.
   * The project comes from `createProject`; the suite has written both files
   * (empty) and the rendered rules. A linter for another language maps the
   * `.ts` paths of the cases onto its own in `createProject` and here.
   */
  reportsImport: (
    project: TemporaryBoundaryProject,
    edge: { source: string; target: string; typeOnly: boolean },
  ) => Promise<boolean>;
  /**
   * A wired project and a policy with a rule the linter cannot express. Omit if
   * the linter expresses every rule.
   */
  createInexpressibleCase?: () => MaybePromise<{
    project: TemporaryBoundaryProject;
    policy: BoundaryPolicy;
    /** Text the adapter must use to name the rule. */
    ruleName: string;
  }>;
  /**
   * Like `createProject`, with the rules turned off for a part of the project;
   * `relPaths` are those parts. Omit if the linter has no such means.
   */
  createOverriddenProject?: (policy: BoundaryPolicy) => MaybePromise<BoundaryVerificationCase>;
  /** Set when the linter's rules live in a file users also edit. */
  sharedFile?: {
    /** Receives rules under {@link CONTRACT_POLICY}. */
    relPath: string;
    /** Must appear verbatim in the rendered file, and be all of it once no rule is needed there. */
    handWritten: string;
    /** Needs no rule in `relPath`. */
    policyWithoutRules: BoundaryPolicy;
    /**
     * The rendered content of `relPath` as a user would leave it after editing
     * inside the generated part, the rest untouched.
     */
    editGeneratedPart: (content: string) => string;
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

/**
 * The {@link BOUNDARY_POLICY_CASES} the linter does not answer as the policy
 * does, each edge asked as a runtime and as a type-only import. Empty for an
 * adapter whose rendered rules enforce the whole policy.
 */
export async function unenforcedBoundaryCases(harness: BoundaryLinterContractHarness): Promise<string[]> {
  const { adapter } = harness;
  const unenforced: string[] = [];
  for (const policy of new Set(BOUNDARY_POLICY_CASES.map((policyCase) => policyCase.policy))) {
    const cases = BOUNDARY_POLICY_CASES.filter((policyCase) => policyCase.policy === policy);
    const { judge } = compileBoundaryPolicy(policy);
    const project = await harness.createProject(policy);
    try {
      const sources = new Set(cases.flatMap(({ edge }) => [edge.source, edge.target]));
      project.writeFiles([...sources].map((relPath) => ({ relPath, content: "" })));
      project.writeFiles(adapter.render(policy, adapter.readRenderFacts(project.root)).files);
      for (const { name, edge } of cases) {
        for (const typeOnly of [true, false]) {
          const asked = { source: edge.source, target: edge.target, typeOnly };
          const expected = judge(asked).kind === "forbidden";
          if ((await harness.reportsImport(project, asked)) === expected) continue;
          unenforced.push(`${name} (type-only: ${typeOnly}): ${expected ? "not reported" : "reported"}`);
        }
      }
    } finally {
      project.cleanup();
    }
  }
  return unenforced;
}

export function describeBoundaryLinterContract(name: string, harness: BoundaryLinterContractHarness): void {
  const { adapter, createUnwiredProject, createOverriddenProject, createInexpressibleCase, sharedFile } = harness;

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

    async function openCase(created: MaybePromise<BoundaryVerificationCase>): Promise<BoundaryVerificationCase> {
      const verificationCase = await created;
      opened.push(verificationCase.project);
      expect(verificationCase.relPaths).not.toEqual([]);
      return verificationCase;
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

      it("answers supported for a wired project", async () => {
        const project = await open(harness.createProject(CONTRACT_POLICY));
        expect(adapter.detect(project.root).state).toBe("supported");
      });

      it.runIf(createUnwiredProject)("answers supported before the rules are wired", async () => {
        const { project } = await openCase(createUnwiredProject!(CONTRACT_POLICY));
        expect(adapter.detect(project.root).state).toBe("supported");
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

      it("gives the same output on another day", async () => {
        const project = await open(harness.createProject(CONTRACT_POLICY));
        const facts = adapter.readRenderFacts(project.root);
        try {
          vi.useFakeTimers({ toFake: ["Date"] });
          vi.setSystemTime(new Date("2001-02-03T04:05:06Z"));
          const rendering = adapter.render(CONTRACT_POLICY, facts);
          vi.setSystemTime(new Date("2031-11-12T13:14:15Z"));
          expect(adapter.render(CONTRACT_POLICY, facts)).toEqual(rendering);
        } finally {
          vi.useRealTimers();
        }
      });

      it("gives the same output for the same project at another root", async () => {
        const first = await open(harness.createProject(CONTRACT_POLICY));
        const second = await open(harness.createProject(CONTRACT_POLICY));
        expect(second.root).not.toBe(first.root);
        expect(renderFor(second, CONTRACT_POLICY)).toEqual(renderFor(first, CONTRACT_POLICY));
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
        const project = await open(harness.createProject(CONTRACT_POLICY));
        expect(renderFor(project, CONTRACT_POLICY).wiringHint.trim()).not.toBe("");
      });

      it.runIf(createInexpressibleCase)("names a rule the linter cannot express, and only such a rule", async () => {
        const { project, policy, ruleName } = await createInexpressibleCase!();
        await open(project);
        expect(renderFor(project, policy).inexpressible).toEqual([expect.stringContaining(ruleName)]);
      });

      it("reports nothing inexpressible for a policy any linter can express", async () => {
        const expressible = await open(harness.createProject(CONTRACT_POLICY));
        expect(renderFor(expressible, CONTRACT_POLICY).inexpressible).toEqual([]);
      });
    });

    describe("enforcement", () => {
      it("enforces every declared-policy case through the real linter", async () => {
        expect(await unenforcedBoundaryCases(harness)).toEqual([]);
      }, 60_000);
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

      it.runIf(sharedFile === undefined)(
        "answers stale for a generated file edited under the same policy",
        async () => {
          const project = await open(harness.createProject(CONTRACT_POLICY));
          const [{ relPath, content }] = sync(project, CONTRACT_POLICY).files;
          project.writeFiles([{ relPath, content: `${content}# edited by hand\n` }]);

          expect(await adapter.verify(project.root, CONTRACT_POLICY)).toEqual({ state: "stale", relPaths: [relPath] });
        },
      );

      it("answers stale with every rendered file when a wired project has none of them", async () => {
        const project = await open(harness.createProject(CONTRACT_POLICY));
        const relPaths = renderFor(project, CONTRACT_POLICY).files.map(({ relPath }) => relPath);
        expect(await adapter.verify(project.root, CONTRACT_POLICY)).toEqual({ state: "stale", relPaths });
      });

      it.runIf(createUnwiredProject)("answers notWired without the wiring, before it looks at the files", async () => {
        const { project, relPaths } = await openCase(createUnwiredProject!(CONTRACT_POLICY));
        const notWired = { state: "notWired", relPaths };

        expect(await adapter.verify(project.root, CONTRACT_POLICY)).toEqual(notWired);
        sync(project, CONTRACT_POLICY);
        expect(await adapter.verify(project.root, CONTRACT_POLICY)).toEqual(notWired);
      });

      it.runIf(createOverriddenProject)("answers overridden, but only for current files", async () => {
        const { project, relPaths } = await openCase(createOverriddenProject!(CONTRACT_POLICY));
        sync(project, CONTRACT_POLICY);

        expect(await adapter.verify(project.root, CONTRACT_POLICY)).toEqual({ state: "overridden", relPaths });
        expect((await adapter.verify(project.root, CHANGED_POLICY)).state).toBe("stale");
      });
    });

    if (sharedFile !== undefined) {
      const { relPath, handWritten, policyWithoutRules, editGeneratedPart } = sharedFile;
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

        it("answers stale for an edit inside its generated part under the same policy", async () => {
          const project = await openWithHandWrittenPart();
          const content = sharedContentIn(sync(project, CONTRACT_POLICY))!;
          const edited = editGeneratedPart(content);
          expect(edited).not.toBe(content);
          expect(edited).toContain(handWritten);
          project.writeFiles([{ relPath, content: edited }]);

          expect(await adapter.verify(project.root, CONTRACT_POLICY)).toEqual({ state: "stale", relPaths: [relPath] });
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

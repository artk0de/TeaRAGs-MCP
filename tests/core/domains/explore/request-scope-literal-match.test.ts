/**
 * One request matches one literal set once (bd tea-rags-mcp-zfchm): every
 * collection of a project family reads the SAME tree, so a federated
 * `contains:` shares the match through the request scope; a later request gets
 * a fresh scope and sees the tree as it is then.
 */

import { describe, expect, it, vi } from "vitest";

import type { LiteralMatchOutcome, LiteralMatchRequest } from "../../../../src/core/contracts/types/literal-match.js";
import { ExploreRequestScope } from "../../../../src/core/domains/explore/index.js";

const REQUEST: LiteralMatchRequest = { root: "/repo", literals: ["needle"], ignoreCase: false, maxHits: 10 };
const OUTCOME: LiteralMatchOutcome = { hits: [], truncated: false };

describe("ExploreRequestScope#literalMatchOf", () => {
  it("matches an identical request once per scope", async () => {
    const scope = new ExploreRequestScope();
    const match = vi.fn(async () => OUTCOME);

    const [a, b] = await Promise.all([
      scope.literalMatchOf({ ...REQUEST }, match),
      scope.literalMatchOf({ ...REQUEST }, match),
    ]);

    expect(match).toHaveBeenCalledTimes(1);
    expect(a).toBe(OUTCOME);
    expect(b).toBe(OUTCOME);
  });

  it("matches a request that differs in any field again", async () => {
    const scope = new ExploreRequestScope();
    const match = vi.fn(async () => OUTCOME);

    await scope.literalMatchOf(REQUEST, match);
    await scope.literalMatchOf({ ...REQUEST, untrackedPaths: ["new.ts"] }, match);
    await scope.literalMatchOf({ ...REQUEST, pathPattern: "src/**" }, match);

    expect(match).toHaveBeenCalledTimes(3);
  });

  it("forgets a failed match, so the next ask matches again", async () => {
    const scope = new ExploreRequestScope();
    const match = vi.fn().mockRejectedValueOnce(new Error("rg died")).mockResolvedValueOnce(OUTCOME);

    await expect(scope.literalMatchOf(REQUEST, match)).rejects.toThrow("rg died");
    await expect(scope.literalMatchOf(REQUEST, match)).resolves.toBe(OUTCOME);
    expect(match).toHaveBeenCalledTimes(2);
  });

  it("never shares a match across scopes", async () => {
    const match = vi.fn(async () => OUTCOME);

    await new ExploreRequestScope().literalMatchOf(REQUEST, match);
    await new ExploreRequestScope().literalMatchOf(REQUEST, match);

    expect(match).toHaveBeenCalledTimes(2);
  });
});

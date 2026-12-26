import { describe, expect, it } from "vitest";

import {
  isQdrantColdError as adapterIsQdrantColdError,
  QdrantOperationError,
  QdrantOptimizationInProgressError,
  QdrantRecoveringError,
  QdrantStartingError,
  QdrantTimeoutError,
  QdrantUnavailableError,
} from "../../../src/core/adapters/qdrant/errors.js";
import { isQdrantColdError } from "../../../src/core/contracts/qdrant-cold.js";

describe("isQdrantColdError", () => {
  it.each([
    ["unreachable", new QdrantUnavailableError("http://q:6333")],
    ["starting", new QdrantStartingError("http://q:6333")],
    ["recovering", new QdrantRecoveringError("http://q:6333")],
    ["timed out", new QdrantTimeoutError("http://q:6333", "count")],
  ])("is true for a Qdrant that is %s", (_state, error) => {
    expect(isQdrantColdError(error)).toBe(true);
  });

  it.each([
    ["a failed operation", new QdrantOperationError("count", "boom")],
    ["an optimization in progress", new QdrantOptimizationInProgressError("code_abc")],
    ["a plain Error", new Error("Qdrant is not reachable")],
    ["a non-Error object carrying a cold code", { code: "INFRA_QDRANT_UNAVAILABLE" }],
    ["undefined", undefined],
  ])("is false for %s", (_case, error) => {
    expect(isQdrantColdError(error)).toBe(false);
  });

  it("is the one definition the adapter exposes", () => {
    expect(adapterIsQdrantColdError).toBe(isQdrantColdError);
  });
});

import { describe, expect, it } from "vitest";

import type { CollectionContentType } from "../../../../../src/core/contracts/types/project-config.js";
import { pruneTargetsByType } from "../../../../../src/core/domains/explore/federation/index.js";

const t = (type: CollectionContentType, collection: string = type, explicit = false) => ({
  type,
  explicit,
  project: "p",
  collection,
});
const ALL = [t("code"), t("tests"), t("docs"), t("config"), t("other")];
const names = (xs: { collection: string }[]) => xs.map((x) => x.collection);

describe("pruneTargetsByType", () => {
  it("testFile=only keeps tests and code", () => {
    const { kept, skipped } = pruneTargetsByType(ALL, { testFile: "only", impliesProduction: false });
    expect(names(kept)).toEqual(["code", "tests"]);
    expect(skipped).toEqual([
      { project: "p", collection: "docs", type: "docs", reason: "testFile=only" },
      { project: "p", collection: "config", type: "config", reason: "testFile=only" },
      { project: "p", collection: "other", type: "other", reason: "testFile=only" },
    ]);
  });

  it("documentation=only keeps docs and other", () => {
    const { kept, skipped } = pruneTargetsByType(ALL, { documentation: "only", impliesProduction: false });
    expect(names(kept)).toEqual(["docs", "other"]);
    expect(skipped.every((s) => s.reason === "documentation=only")).toBe(true);
    expect(names(skipped)).toEqual(["code", "tests", "config"]);
  });

  it("impliesProduction keeps code and config", () => {
    const { kept, skipped } = pruneTargetsByType(ALL, { impliesProduction: true });
    expect(names(kept)).toEqual(["code", "config"]);
    expect(skipped.every((s) => s.reason === "production filter")).toBe(true);
    expect(names(skipped)).toEqual(["tests", "docs", "other"]);
  });

  it("first matching row wins: testFile=only beats documentation=only and production", () => {
    const { kept } = pruneTargetsByType(ALL, { testFile: "only", documentation: "only", impliesProduction: true });
    expect(names(kept)).toEqual(["code", "tests"]);
  });

  it("documentation=only beats production when testFile is not only", () => {
    const { kept } = pruneTargetsByType(ALL, { testFile: "exclude", documentation: "only", impliesProduction: true });
    expect(names(kept)).toEqual(["docs", "other"]);
  });

  it("never prunes explicit targets", () => {
    const targets = [t("docs", "d", true), t("docs", "d2")];
    const { kept, skipped } = pruneTargetsByType(targets, { testFile: "only", impliesProduction: false });
    expect(names(kept)).toEqual(["d"]);
    expect(names(skipped)).toEqual(["d2"]);
  });

  it("never prunes main — the remainder holds every content kind (live 2026-12-17: * + documentation=only dropped main's markdown)", () => {
    const targets = [t("code", "main"), t("docs", "agent-docs"), t("tests", "tests")];
    for (const request of [
      { documentation: "only" as const, impliesProduction: false },
      { testFile: "only" as const, impliesProduction: false },
      { impliesProduction: true },
    ]) {
      const { kept, skipped } = pruneTargetsByType(targets, request);
      expect(names(kept)).toContain("main");
      expect(names(skipped)).not.toContain("main");
    }
  });

  it("keeps everything when no row matches", () => {
    const { kept, skipped } = pruneTargetsByType(ALL, {
      testFile: "include",
      documentation: "exclude",
      impliesProduction: false,
    });
    expect(kept).toHaveLength(5);
    expect(skipped).toEqual([]);
  });
});

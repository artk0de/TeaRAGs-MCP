import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { FirstIndexResumeStore } from "../../../../../../src/core/domains/ingest/sync/resume/first-index-resume.js";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(async (dir) => rm(dir, { recursive: true, force: true })));
});

async function snapshotDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "first-index-resume-cleanup-"));
  dirs.push(dir);
  return dir;
}

const FILE = new Map([["src/a.ts", { mtime: 1_000, size: 10, hash: "a" }]]);

describe("FirstIndexResumeStore#discard — the <alias>.resume parent (x25us)", () => {
  it("removes the <alias>.resume parent once the completed generation was its last checkpoint", async () => {
    const root = await snapshotDir();
    const store = new FirstIndexResumeStore(root, "code_x", "code_x_v1");
    await store.save(FILE);

    await store.discard();

    expect(existsSync(join(root, "code_x.resume"))).toBe(false);
  });

  it("keeps the parent and a sibling generation's checkpoint when another physical still resumes", async () => {
    const root = await snapshotDir();
    const completed = new FirstIndexResumeStore(root, "code_x", "code_x_v1");
    const interrupted = new FirstIndexResumeStore(root, "code_x", "code_x_v2");
    await completed.save(FILE);
    await interrupted.save(FILE);

    await completed.discard();

    expect(await readdir(join(root, "code_x.resume"))).toEqual(["code_x_v2"]);
    expect(await interrupted.load()).toEqual(FILE);
  });

  it("leaves an interrupted index's checkpoint in place until discard runs", async () => {
    const root = await snapshotDir();
    const store = new FirstIndexResumeStore(root, "code_x", "code_x_v1");
    await store.save(FILE);

    expect(await new FirstIndexResumeStore(root, "code_x", "code_x_v1").load()).toEqual(FILE);
    expect(existsSync(join(root, "code_x.resume", "code_x_v1", "meta.json"))).toBe(true);
  });

  it("is a no-op when no checkpoint was ever written", async () => {
    const root = await snapshotDir();

    await new FirstIndexResumeStore(root, "code_x", "code_x_v1").discard();

    expect(await readdir(root)).toEqual([]);
  });
});

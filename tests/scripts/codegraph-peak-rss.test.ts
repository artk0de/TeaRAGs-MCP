import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it, vi } from "vitest";

import { formatTimingBlock, run } from "../../scripts/codegraph-chain-tally.js";

it("reports the Node process high-water RSS in MiB with its observation boundary (daqyz)", async () => {
  const corpus = mkdtempSync(join(tmpdir(), "codegraph-peak-rss-"));
  const resources = vi.spyOn(process, "resourceUsage").mockReturnValue({
    ...process.resourceUsage(),
    maxRSS: 12_345 * 1024,
  });
  try {
    writeFileSync(join(corpus, "fixture.rb"), "class Worker; def run; puts :ok; end; end\n");
    const result = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, { timeOnly: true });
    expect(result.timing?.peakRssMb).toBe(12_345);
    expect(formatTimingBlock(result.timing!, { files: 1, sites: 1, timeOnly: true }).join("\n")).toContain(
      "peak RSS 12345 MB (Node process high-water through the tally)",
    );
  } finally {
    resources.mockRestore();
    rmSync(corpus, { recursive: true, force: true });
  }
});

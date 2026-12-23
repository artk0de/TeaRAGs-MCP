/** Env variable names a doc section cites (bd tea-rags-mcp-rgogz). */
import { describe, expect, it } from "vitest";

import {
  extractEnvVariableMentions,
  isChangelogDoc,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";

const FENCE = "```";

describe("extractEnvVariableMentions", () => {
  it("reads a backtick span holding one name, with or without a value", () => {
    expect(
      extractEnvVariableMentions("`POOL_SIZE`, `POOL_TTL=10 s` and `POOL_SIZE`; POOL_PROSE <!-- `POOL_HIDDEN` -->"),
    ).toEqual(["POOL_SIZE", "POOL_TTL"]);
  });

  it("reads a span spelling the name as a shell reference", () => {
    const spans = ["$POOL_A", `\${POOL_B}`, `\${POOL_C:-7}`, `\${POOL_NO`, "$POOL_"].map((span) => `\`${span}\``);
    expect(extractEnvVariableMentions(spans.join(", "))).toEqual(["POOL_A", "POOL_B", "POOL_C"]);
  });

  it("ignores prefixes, commands, mixed case and comparisons", () => {
    expect(extractEnvVariableMentions("`POOL_`, `POOL_*`, `npm run POOL_A`, `Pool_A`, `POOL_B == 1`, `AB`")).toEqual(
      [],
    );
  });

  it("reads the keys of a one-line JSON object in a fence", () => {
    const config = `{ "env": { "POOL_A": "1", "POOL_B": "2" }, "x": "POOL_NO" }`;
    expect(extractEnvVariableMentions([`${FENCE}json`, config, FENCE].join("\n"))).toEqual(["POOL_A", "POOL_B"]);
  });

  it("reads assignment lines of a fence and nothing else in it", () => {
    const text = [
      `${FENCE}bash`,
      "export POOL_A=1",
      "POOL_B=2 POOL_C=3 run",
      "docker run -e POOL_D=4 img",
      "# POOL_E=5",
      '  "POOL_F": "6",',
      "- POOL_G: 7",
      "echo $POOL_NO `POOL_NO`",
      "if (POOL_NO == 1) x::POOL_NO",
      FENCE,
      "`POOL_H`",
    ].join("\n");
    expect(extractEnvVariableMentions(text)).toEqual([
      "POOL_A",
      "POOL_B",
      "POOL_C",
      "POOL_D",
      "POOL_E",
      "POOL_F",
      "POOL_G",
      "POOL_H",
    ]);
  });
});

describe("isChangelogDoc", () => {
  it.each(["CHANGELOG.md", "docs/change-log.md", "HISTORY.md", "docs/release-notes/v2.md"])("%s is one", (path) => {
    expect(isChangelogDoc(path)).toBe(true);
  });
  it.each(["docs/changeset-guide.md", "README.md", "docs/releasing.md"])("%s is not", (path) => {
    expect(isChangelogDoc(path)).toBe(false);
  });
});

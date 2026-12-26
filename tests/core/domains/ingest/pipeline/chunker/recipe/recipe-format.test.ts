import { describe, expect, it } from "vitest";

import {
  IngestError,
  QuarantinableIngestError,
  RecipeFormatError,
} from "../../../../../../../src/core/domains/ingest/errors/index.js";
import {
  normalizeRecipeTag,
  parseRecipe,
} from "../../../../../../../src/core/domains/ingest/pipeline/chunker/recipe/recipe-format.js";
import { classifyQuarantinable } from "../../../../../../../src/core/domains/ingest/sync/quarantine-classifier.js";

const PATH = "src/core/adapters/recipes/retry.md";

/** A recipe source: the frontmatter lines given, then a one-line body. */
const recipe = (...frontmatter: string[]): string => ["---", ...frontmatter, "---", "", "# Body", ""].join("\n");

const REQUIRED = ["when:", "  - retry a request", "what: Use withRetry"];

const whenLines = (count: number): string[] => [
  "when:",
  ...Array.from({ length: count }, (_, i) => `  - situation ${i + 1}`),
];

const payloadOf = (source: string, path = PATH) => parseRecipe(source, path).payload;

/** What `parseRecipe` throws for `source`; fails when it parses. */
function rejectionOf(source: string): RecipeFormatError {
  let thrown: unknown;
  try {
    parseRecipe(source, PATH);
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(RecipeFormatError);
  return thrown as RecipeFormatError;
}

function expectRejected(source: string, field: string, reason: RegExp): void {
  const error = rejectionOf(source);
  expect(error.field).toBe(field);
  expect(error.reason).toMatch(reason);
}

describe("parseRecipe", () => {
  describe("a valid recipe", () => {
    it("reads every field of the spec example", () => {
      const source = [
        "---",
        "when:",
        "  - retry a request that timed out",
        "  - call an external service that may be slow",
        "what:",
        "  Wrap outbound calls in withRetry from primitives/retry, never a hand-written",
        "  loop",
        "triggers:",
        '  - "fetch("',
        '  - "setTimeout("',
        "check: withRetry(",
        "tags: [retry, timeout, http]",
        "paths:",
        '  - "src/core/adapters/**"',
        "---",
        "",
        "# Retrying outbound calls",
        "",
      ].join("\n");

      expect(parseRecipe(source, "docs/recipes/retry.md")).toEqual({
        payload: {
          when: ["retry a request that timed out", "call an external service that may be slow"],
          what: "Wrap outbound calls in withRetry from primitives/retry, never a hand-written loop",
          triggers: ["fetch(", "setTimeout("],
          check: "withRetry(",
          tags: ["retry", "timeout", "http"],
          paths: ["src/core/adapters/**"],
        },
        embeddingText: [
          "retry a request that timed out",
          "call an external service that may be slow",
          "Wrap outbound calls in withRetry from primitives/retry, never a hand-written loop",
        ].join("\n"),
      });
    });

    it("fills the defaults of the optional fields and omits check", () => {
      const payload = payloadOf(recipe(...REQUIRED));
      expect(payload).toEqual({
        when: ["retry a request"],
        what: "Use withRetry",
        triggers: [],
        tags: [],
        paths: ["**"],
      });
      expect(payload).not.toHaveProperty("check");
    });

    it("ignores unknown frontmatter keys", () => {
      const payload = payloadOf(recipe(...REQUIRED, "owner: platform", "related: [a, b]", "strength: must"));
      expect(payload).toEqual(payloadOf(recipe(...REQUIRED)));
    });

    it("reads CRLF line endings the same as LF", () => {
      const source = recipe(...REQUIRED, "triggers:", "  - fetch(", "tags: [http]");
      expect(parseRecipe(source.replaceAll("\n", "\r\n"), PATH)).toEqual(parseRecipe(source, PATH));
    });

    it("needs neither a body nor a newline after the closing fence", () => {
      expect(payloadOf(["---", ...REQUIRED, "---"].join("\n")).what).toBe("Use withRetry");
    });

    it("leaves a horizontal rule of the body out of the frontmatter", () => {
      expect(payloadOf(`${recipe(...REQUIRED)}\n---\nwhat: not this\n---\n`).what).toBe("Use withRetry");
    });
  });

  describe("file size", () => {
    const withLines = (count: number): string => {
      const head = ["---", ...REQUIRED, "---"];
      return [...head, ...Array.from({ length: count - head.length }, () => "x")].join("\n");
    };
    const withChars = (count: number): string => recipe(...REQUIRED).padEnd(count, "x");

    it("accepts 150 lines", () => {
      expect(payloadOf(withLines(150)).what).toBe("Use withRetry");
    });

    it("does not count a trailing newline as a line, as find_symbol does not", () => {
      expect(payloadOf(`${withLines(150)}\n`).what).toBe("Use withRetry");
    });

    it("rejects 151 lines", () => {
      expectRejected(withLines(151), "file", /151 lines.*150/);
      expectRejected(`${withLines(151)}\n`, "file", /151 lines.*150/);
    });

    it("accepts 9000 characters", () => {
      expect(withChars(9000)).toHaveLength(9000);
      expect(payloadOf(withChars(9000)).what).toBe("Use withRetry");
    });

    it("rejects 9001 characters", () => {
      expectRejected(withChars(9001), "file", /9001 characters.*9000/);
    });
  });

  describe("frontmatter", () => {
    it.each([
      ["an empty file", ""],
      ["a file without fences", "# Just a heading\n\nwhen: never\n"],
      ["an unclosed fence", ["---", ...REQUIRED, ""].join("\n")],
      ["a fence that is not on the first line", `\n${recipe(...REQUIRED)}`],
    ])("rejects %s", (_label, source) => {
      expectRejected(source, "frontmatter", /missing/);
    });

    it("rejects malformed YAML, pointing at the line of the file", () => {
      const error = rejectionOf(recipe(...REQUIRED, "tags: [retry"));
      expect(error.field).toBe("frontmatter");
      expect(error.reason).toMatch(/not valid YAML.*line \d+/);
      expect(error.reason).not.toContain("\n");
      expect(error.cause).toBeInstanceOf(Error);
    });

    it("counts the opening fence in the reported line", () => {
      expect(rejectionOf(recipe(...REQUIRED, "what: again")).reason).toContain("line 5");
    });

    it.each([
      ["a list", "- when"],
      ["a scalar", "when"],
    ])("rejects %s in place of the map", (_label, line) => {
      expectRejected(recipe(line), "frontmatter", /map/);
    });

    it("rejects an empty frontmatter for the first required field", () => {
      expectRejected("---\n---\n", "when", /required/);
    });
  });

  describe("when", () => {
    it("accepts 5 lines", () => {
      expect(payloadOf(recipe(...whenLines(5), "what: Rule")).when).toHaveLength(5);
    });

    it("rejects 6 lines", () => {
      expectRejected(recipe(...whenLines(6), "what: Rule"), "when", /at most 5/);
    });

    it.each([
      ["a missing key", [], /required/],
      ["an empty key", ["when:"], /required/],
      ["an empty list", ["when: []"], /empty/],
      ["a blank line", ["when:", "  - retry", '  - "  "'], /empty/],
      ["a plain string", ["when: retry a request"], /list/],
      ["a number in the list", ["when: [429]"], /list of strings/],
      ["a two-line entry", ["when:", "  - |", "    one", "    two"], /one line/],
    ])("rejects %s", (_label, lines, reason) => {
      expectRejected(recipe(...lines, "what: Rule"), "when", reason);
    });
  });

  describe("when_on_review", () => {
    const reviewLines = (count: number): string[] => [
      "when_on_review:",
      ...Array.from({ length: count }, (_, i) => `  - the diff adds table ${i + 1}`),
    ];

    it("reads the conditions of a reviewer, up to 5, and leaves the key out when none is declared", () => {
      expect(payloadOf(recipe(...REQUIRED, ...reviewLines(2))).whenOnReview).toEqual([
        "the diff adds table 1",
        "the diff adds table 2",
      ]);
      expect(payloadOf(recipe(...REQUIRED, ...reviewLines(5))).whenOnReview).toHaveLength(5);
      expect(payloadOf(recipe(...REQUIRED))).not.toHaveProperty("whenOnReview");
    });

    it("never enters the embedding of the recipe", () => {
      expect(parseRecipe(recipe(...REQUIRED, ...reviewLines(2)), PATH).embeddingText).toBe(
        parseRecipe(recipe(...REQUIRED), PATH).embeddingText,
      );
    });

    it("stands without when: a review-only recipe embeds what alone", () => {
      const { payload, embeddingText } = parseRecipe(recipe(...reviewLines(1), "what: Use withRetry"), PATH);
      expect(payload.when).toEqual([]);
      expect(payload.whenOnReview).toEqual(["the diff adds table 1"]);
      expect(embeddingText).toBe("Use withRetry");
    });

    it("a recipe with neither condition is rejected, naming both fields", () => {
      const { field, reason } = rejectionOf(recipe("what: Rule"));
      expect(`${field} ${reason}`).toMatch(/when or when_on_review is required/);
    });

    it.each([
      ["an empty key", ["when:"], /required/],
      ["an empty list", ["when: []"], /empty/],
    ])("does not excuse a when that is %s", (_label, lines, reason) => {
      expectRejected(recipe(...lines, ...reviewLines(1), "what: Rule"), "when", reason);
    });

    it.each([
      ["6 lines", reviewLines(6), /at most 5/],
      ["an empty key", ["when_on_review:"], /required/],
      ["an empty list", ["when_on_review: []"], /empty/],
      ["a two-line entry", ["when_on_review:", "  - |", "    one", "    two"], /one line/],
    ])("rejects %s", (_label, lines, reason) => {
      expectRejected(recipe(...REQUIRED, ...lines), "when_on_review", reason);
    });
  });

  describe("what", () => {
    const WHEN = whenLines(1);

    it("accepts a sentence YAML folds into one line", () => {
      expect(payloadOf(recipe(...WHEN, "what: >", "  Use", "  withRetry")).what).toBe("Use withRetry");
    });

    it.each([
      ["a missing key", [], /required/],
      ["an empty key", ["what:"], /required/],
      ["a blank string", ['what: "  "'], /empty/],
      ["a list", ["what: [Use withRetry]"], /string/],
      ["a literal block of two lines", ["what: |", "  Use", "  withRetry"], /one line/],
      ["a folded block with a paragraph break", ["what: >", "  Use", "", "  withRetry"], /one line/],
    ])("rejects %s", (_label, lines, reason) => {
      expectRejected(recipe(...WHEN, ...lines), "what", reason);
    });
  });

  describe("triggers and check", () => {
    it("accepts a trigger of 3 characters", () => {
      expect(payloadOf(recipe(...REQUIRED, "triggers: [abc]")).triggers).toEqual(["abc"]);
    });

    it("keeps the spaces of a trigger: it is a literal", () => {
      expect(payloadOf(recipe(...REQUIRED, 'triggers: ["new "]')).triggers).toEqual(["new "]);
    });

    it.each([
      ["a trigger of 2 characters", "triggers: [abc, ab]", /"ab".*3 characters/],
      ["a blank trigger", 'triggers: ["    "]', /empty/],
      ["a plain string", "triggers: fetch(", /list/],
      ["a boolean in the list", "triggers: [true]", /list of strings/],
    ])("rejects %s", (_label, line, reason) => {
      expectRejected(recipe(...REQUIRED, line), "triggers", reason);
    });

    it("accepts check with triggers", () => {
      expect(payloadOf(recipe(...REQUIRED, "triggers: [fetch(]", "check: withRetry(")).check).toBe("withRetry(");
    });

    it.each([
      ["without triggers", ["check: withRetry("], /triggers/],
      ["with an empty triggers list", ["triggers: []", "check: withRetry("], /triggers/],
      ["that is blank", ["triggers: [fetch(]", 'check: ""'], /empty/],
      ["that is a list", ["triggers: [fetch(]", "check: [withRetry(]"], /string/],
    ])("rejects check %s", (_label, lines, reason) => {
      expectRejected(recipe(...REQUIRED, ...lines), "check", reason);
    });

    it("rejects a check written as a pattern: it stays a literal", () => {
      expectRejected(recipe(...REQUIRED, "triggers: [fetch(]", "check:", "  regex: withRetry"), "check", /string/);
    });
  });

  describe("a trigger pattern", () => {
    it("keeps the pattern beside plain triggers, in the order of the file", () => {
      const lines = ["triggers:", "  - fetch(", "  - regex: 'process\\.kill\\([^,]+, 0\\)'"];
      expect(payloadOf(recipe(...REQUIRED, ...lines)).triggers).toEqual([
        "fetch(",
        { regex: "process\\.kill\\([^,]+, 0\\)" },
      ]);
    });

    it("keeps a plain string a literal, however much it looks like a pattern", () => {
      expect(payloadOf(recipe(...REQUIRED, "triggers: ['(a+)+$', 'regex: abc']")).triggers).toEqual([
        "(a+)+$",
        "regex: abc",
      ]);
    });

    it("allows check beside a pattern alone", () => {
      const lines = ["triggers:", "  - regex: 'fetch\\w*\\('", "check: withRetry("];
      expect(payloadOf(recipe(...REQUIRED, ...lines)).check).toBe("withRetry(");
    });

    it.each([
      ["another key", ["  - pattern: abc"], /single key `regex`/],
      ["a second key", ["  - regex: abc", "    flags: i"], /single key `regex`/],
      ["no key", ["  - {}"], /single key `regex`/],
      ["a number", ["  - regex: 123"], /`regex` must be a string/],
      ["a list", ["  - regex: [abc]"], /`regex` must be a string/],
      ["an unsafe pattern", ["  - regex: 'x(a+)+y'"], /"x\(a\+\)\+y".*group/],
    ])("rejects a mapping with %s", (_label, entry, reason) => {
      expectRejected(recipe(...REQUIRED, "triggers:", ...entry), "triggers", reason);
    });
  });

  describe("mode", () => {
    it.each(["create", "edit"])("keeps %s", (mode) => {
      expect(payloadOf(recipe(...REQUIRED, `mode: ${mode}`)).mode).toBe(mode);
    });

    it("reads all as no restriction, the same as an absent mode", () => {
      expect(payloadOf(recipe(...REQUIRED, "mode: all"))).toEqual(payloadOf(recipe(...REQUIRED)));
      expect(payloadOf(recipe(...REQUIRED))).not.toHaveProperty("mode");
    });

    it.each(["update", "Create", "true", "[edit]"])("rejects %s", (mode) => {
      expectRejected(recipe(...REQUIRED, `mode: ${mode}`), "mode", /create, edit or all/);
    });
  });

  describe("tags", () => {
    it("normalises and deduplicates in order", () => {
      const line = "tags: [Rate Limit, http, rate-limit, rateLimit, HTTP]";
      expect(payloadOf(recipe(...REQUIRED, line)).tags).toEqual(["rate_limit", "http"]);
    });

    it.each([
      ["a plain string", "tags: retry", /list/],
      ["a number in the list", "tags: [429]", /list of strings/],
      ["a tag with no letter or digit", 'tags: ["--"]', /"--"/],
    ])("rejects %s", (_label, line, reason) => {
      expectRejected(recipe(...REQUIRED, line), "tags", reason);
    });
  });

  describe("area", () => {
    it.each(["recipes/x.md", "recipes/http/x.md", "src/a/recipes/x.md", "docs/rules/x.md"])(
      "covers the whole project without paths, wherever the file lies: %s",
      (path) => {
        expect(payloadOf(recipe(...REQUIRED), path).paths).toEqual(["**"]);
      },
    );

    it("lets declared paths win over the location", () => {
      const lines = ["paths:", '  - "src/b/**"', '  - "lib/*.ts"'];
      expect(payloadOf(recipe(...REQUIRED, ...lines)).paths).toEqual(["src/b/**", "lib/*.ts"]);
    });

    it.each([
      ["an empty list", "paths: []", /empty/],
      ["a blank glob", 'paths: [""]', /empty/],
      ["a plain string", 'paths: "src/**"', /list/],
    ])("rejects %s", (_label, line, reason) => {
      expectRejected(recipe(...REQUIRED, line), "paths", reason);
    });
  });

  describe("the rejection as an error", () => {
    it("names the file, the field and the reason", () => {
      const error = rejectionOf(recipe("when: [retry]"));
      expect(error.code).toBe("INGEST_RECIPE_FORMAT_INVALID");
      expect(error.message).toContain(PATH);
      expect(error.message).toContain(`${error.field} ${error.reason}`);
      expect(error).toBeInstanceOf(IngestError);
    });

    it("is a content verdict, never a quarantine candidate", () => {
      const error = rejectionOf(recipe("when: [retry]"));
      expect(error).not.toBeInstanceOf(QuarantinableIngestError);
      expect(classifyQuarantinable(error, PATH)).toBeNull();
    });
  });
});

describe("normalizeRecipeTag", () => {
  it.each([
    ["Rate Limit", "rate_limit"],
    ["rate-limit", "rate_limit"],
    ["rateLimit", "rate_limit"],
    ["rate_limit", "rate_limit"],
    ["  RATE  limit ", "rate_limit"],
    ["HTTPClient", "http_client"],
    ["http2", "http2"],
    ["Лимит Запросов", "лимит_запросов"],
    ["--", ""],
  ])("turns %j into %j", (tag, normalized) => {
    expect(normalizeRecipeTag(tag)).toBe(normalized);
  });
});

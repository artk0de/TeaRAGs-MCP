import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { run } from "../../scripts/codegraph-chain-tally.js";

const BASE = `class Base
  def stamp; end
end
`;

async function rowsOf(files: Record<string, string>) {
  const corpus = mkdtempSync(join(tmpdir(), "ruby-const-set-classes-"));
  try {
    for (const [name, source] of Object.entries(files)) writeFileSync(join(corpus, name), source);
    const result = await run(corpus, "ruby", null, Number.MAX_SAFE_INTEGER, true, true, {
      timeOnly: true,
      callerParams: true,
    });
    return result.rows;
  } finally {
    rmSync(corpus, { recursive: true, force: true });
  }
}

function targets(rows: Awaited<ReturnType<typeof rowsOf>>, text: string): (string | null)[] {
  const row = rows.find((candidate) => candidate.callText === text);
  expect(row, text).toBeDefined();
  return row!.runnerEdges.map((edge) => edge.targetSymbolId);
}

describe("Ruby classes built by Class.new and registered with const_set (m99j1.2.5)", () => {
  it("resolves members of a class registered inline under a literal symbol", async () => {
    const rows = await rowsOf({
      "base.rb": BASE,
      "registry.rb": `class Registry
  def self.build
    const_set(:Widget, Class.new(Base) do
      def render; end
    end)
  end

  def use
    Widget.new.render
  end
end
`,
    });
    expect(targets(rows, "Widget.new.render")).toEqual(["Registry::Widget#render"]);
  });

  it("resolves a class held in a local and registered on an explicit receiver under a string", async () => {
    const rows = await rowsOf({
      "base.rb": BASE,
      "cleaner.rb": `class Cleaner
  def run
    klass = Class.new(Base) do
      def purge; end
    end
    Object.const_set("Scratch", klass)
    Scratch.new.purge
    Scratch.new.stamp
  end
end
`,
    });
    expect(targets(rows, "Scratch.new.purge")).toEqual(["Scratch#purge"]);
    expect(targets(rows, "Scratch.new.stamp")).toEqual(["Base#stamp"]);
  });

  it("registers a class named from a literal symbol passed to a block-taking builder method", async () => {
    const rows = await rowsOf({
      "base.rb": BASE,
      "host.rb": `class Host
  def self.define_part(name, &block)
    const_set("#{name.to_s.camelize}", Class.new(Base, &block))
  end

  define_part :engine_room do
    def start; end
  end

  def go
    EngineRoom.new.start
  end
end
`,
    });
    expect(targets(rows, "EngineRoom.new.start")).toEqual(["Host::EngineRoom#start"]);
  });

  it("answers an inherited member of a nested registered class as the keyword-declared class does", async () => {
    const use = `
  def use
    Widget.new.stamp
  end
end
`;
    const registered = await rowsOf({
      "base.rb": BASE,
      "registry.rb": `class Registry
  def self.build
    const_set(:Widget, Class.new(Base) { def render; end })
  end
${use}`,
    });
    const declared = await rowsOf({
      "base.rb": BASE,
      "registry.rb": `class Registry
  class Widget < Base
    def render; end
  end
${use}`,
    });
    expect(targets(registered, "Widget.new.stamp")).toEqual(targets(declared, "Widget.new.stamp"));
  });

  it("keeps a real declaration of the same constant in another file as the only target", async () => {
    const rows = await rowsOf({
      "base.rb": BASE,
      "scratch.rb": `class Scratch < Base
  def purge; end
end
`,
      "cleaner.rb": `class Cleaner
  def run
    klass = Class.new(Base)
    Object.const_set(:Scratch, klass)
  end

  def use
    Scratch.new.purge
  end
end
`,
    });
    expect(targets(rows, "Scratch.new.purge")).toEqual(["Scratch#purge"]);
  });
});

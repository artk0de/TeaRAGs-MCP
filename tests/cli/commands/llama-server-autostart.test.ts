import { describe, expect, it } from "vitest";

import {
  productionLlamaServerAutostartDeps,
  runLlamaServerAutostart,
  type LlamaServerAutostartDeps,
} from "../../../src/cli/commands/llama-server-autostart.js";
import {
  LlamaServerAutostartCommandError,
  LlamaServerAutostartUnsupportedPlatformError,
} from "../../../src/core/api/index.js";

const HOME = "/Users/dev";
const NODE = "/Users/dev/.asdf/installs/nodejs/24.1.0/bin/node";
const CLI = "/Users/dev/.asdf/installs/nodejs/24.1.0/lib/node_modules/tea-rags/build/cli/index.js";
const PLIST = `${HOME}/Library/LaunchAgents/com.tea-rags.llama-server-dispatcher.plist`;
const UNIT = `${HOME}/.config/systemd/user/tea-rags-llama-server-dispatcher.service`;
const TASK = "tea-rags llama-server dispatcher";

interface FakeAutostart {
  deps: LlamaServerAutostartDeps;
  files: Map<string, string>;
  calls: string[][];
  lines: string[];
  dirs: string[];
}

function fakeDeps(
  platform: NodeJS.Platform,
  o: {
    files?: Record<string, string>;
    dirEntries?: Record<string, string[]>;
    exec?: (cmd: string, args: string[]) => { code: number; stdout: string };
    nodePath?: string;
  } = {},
): FakeAutostart {
  const files = new Map(Object.entries(o.files ?? {}));
  const calls: string[][] = [];
  const lines: string[] = [];
  const dirs: string[] = [];
  const deps: LlamaServerAutostartDeps = {
    platform,
    home: HOME,
    uid: 501,
    nodePath: o.nodePath ?? NODE,
    cliPath: CLI,
    dataDir: `${HOME}/.tea-rags`,
    writeFile: async (path, text) => {
      calls.push(["writeFile", path]);
      files.set(path, text);
    },
    removeFile: async (path) => {
      calls.push(["removeFile", path]);
      files.delete(path);
    },
    makeDir: async (path) => {
      dirs.push(path);
    },
    readFile: (path) => {
      const text = files.get(path);
      if (text === undefined) throw new Error(`ENOENT ${path}`);
      return text;
    },
    exists: (path) => files.has(path),
    listDir: (path) => o.dirEntries?.[path] ?? [],
    exec: async (cmd, args) => {
      calls.push([cmd, ...args]);
      return o.exec?.(cmd, args) ?? { code: 0, stdout: "" };
    },
    out: (line) => lines.push(line),
  };
  return { deps, files, calls, lines, dirs };
}

function statusOf(f: FakeAutostart): Record<string, unknown> {
  expect(f.lines).toHaveLength(1);
  return JSON.parse(f.lines[0]) as Record<string, unknown>;
}

describe("runLlamaServerAutostart on macOS", () => {
  it("enable writes a plist that runs node directly on `llama-server ensure --all`, no shell, no KeepAlive", async () => {
    const f = fakeDeps("darwin");
    await runLlamaServerAutostart("enable", f.deps);
    const plist = f.files.get(PLIST) ?? "";
    expect(plist).toContain("<key>Label</key><string>com.tea-rags.llama-server-dispatcher</string>");
    expect(plist).toContain(
      [
        "  <key>ProgramArguments</key>",
        "  <array>",
        `    <string>${NODE}</string>`,
        `    <string>${CLI}</string>`,
        "    <string>llama-server</string>",
        "    <string>ensure</string>",
        "    <string>--all</string>",
        "  </array>",
      ].join("\n"),
    );
    expect(plist).toContain("<key>RunAtLoad</key><true/>");
    expect(plist).not.toContain("KeepAlive");
    expect(plist).not.toContain("/bin/sh");
    expect(plist).toContain(
      `<key>StandardOutPath</key><string>${HOME}/.tea-rags/logs/llama-server-dispatcher.log</string>`,
    );
    expect(plist).toContain(
      `<key>StandardErrorPath</key><string>${HOME}/.tea-rags/logs/llama-server-dispatcher.log</string>`,
    );
    expect(f.dirs).toContain(`${HOME}/.tea-rags/logs`);
  });

  it("enable writes the plist, boots out any loaded copy, then bootstraps it — in that order", async () => {
    const f = fakeDeps("darwin");
    await runLlamaServerAutostart("enable", f.deps);
    expect(f.calls).toEqual([
      ["writeFile", PLIST],
      ["launchctl", "bootout", "gui/501/com.tea-rags.llama-server-dispatcher"],
      ["launchctl", "bootstrap", "gui/501", PLIST],
    ]);
  });

  it("re-enable over an installed agent boots the old one out before bootstrapping", async () => {
    const f = fakeDeps("darwin", { files: { [PLIST]: "old" } });
    await runLlamaServerAutostart("enable", f.deps);
    const bootout = f.calls.findIndex((c) => c[1] === "bootout");
    const bootstrap = f.calls.findIndex((c) => c[1] === "bootstrap");
    expect(bootout).toBeGreaterThanOrEqual(0);
    expect(bootout).toBeLessThan(bootstrap);
    expect(f.files.get(PLIST)).not.toBe("old");
  });

  it("a failing bootout (agent not loaded) does not abort enable", async () => {
    const f = fakeDeps("darwin", {
      exec: (_cmd, args) => (args[0] === "bootout" ? { code: 3, stdout: "" } : { code: 0, stdout: "" }),
    });
    await runLlamaServerAutostart("enable", f.deps);
    expect(f.calls.at(-1)).toEqual(["launchctl", "bootstrap", "gui/501", PLIST]);
  });

  it("a failing bootstrap rejects with a typed error carrying the BTM hint", async () => {
    const f = fakeDeps("darwin", {
      exec: (_cmd, args) => (args[0] === "bootstrap" ? { code: 5, stdout: "" } : { code: 0, stdout: "" }),
    });
    const err = await runLlamaServerAutostart("enable", f.deps).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlamaServerAutostartCommandError);
    expect((err as LlamaServerAutostartCommandError).hint).toContain("sfltool dumpbtm");
  });

  it("XML-escapes argv in the plist", async () => {
    const f = fakeDeps("darwin", { nodePath: "/opt/a&b/node" });
    await runLlamaServerAutostart("enable", f.deps);
    expect(f.files.get(PLIST)).toContain("<string>/opt/a&amp;b/node</string>");
  });

  it("disable boots the agent out and removes the plist", async () => {
    const f = fakeDeps("darwin", { files: { [PLIST]: "x" } });
    await runLlamaServerAutostart("disable", f.deps);
    expect(f.calls).toEqual([
      ["launchctl", "bootout", "gui/501/com.tea-rags.llama-server-dispatcher"],
      ["removeFile", PLIST],
    ]);
    expect(f.files.has(PLIST)).toBe(false);
  });

  it("disable with nothing installed removes nothing", async () => {
    const f = fakeDeps("darwin");
    await runLlamaServerAutostart("disable", f.deps);
    expect(f.calls.some((c) => c[0] === "removeFile")).toBe(false);
  });

  it("status of a host without the agent reports exists false and no recorded paths", async () => {
    const f = fakeDeps("darwin", { exec: () => ({ code: 113, stdout: "" }) });
    await runLlamaServerAutostart("status", f.deps);
    expect(statusOf(f)).toEqual({
      platform: "darwin",
      artefact: PLIST,
      exists: false,
      loaded: false,
      nodePath: null,
      nodePathExists: false,
      cliPath: null,
      cliPathExists: false,
      legacyAgents: [],
      hint: expect.stringContaining("sfltool dumpbtm | grep -A3 node"),
    });
  });

  it("status reads node/cli back from the plist and flags a node an asdf upgrade removed", async () => {
    const enabled = fakeDeps("darwin");
    await runLlamaServerAutostart("enable", enabled.deps);
    const f = fakeDeps("darwin", {
      files: { [PLIST]: enabled.files.get(PLIST) ?? "", [CLI]: "" },
      nodePath: "/Users/dev/.asdf/installs/nodejs/25.0.0/bin/node",
      exec: (_cmd, args) => (args[0] === "print" ? { code: 0, stdout: "state = running" } : { code: 0, stdout: "" }),
    });
    await runLlamaServerAutostart("status", f.deps);
    const s = statusOf(f);
    expect(s).toMatchObject({
      exists: true,
      loaded: true,
      nodePath: NODE,
      nodePathExists: false,
      cliPath: CLI,
      cliPathExists: true,
    });
    expect(f.calls).toContainEqual(["launchctl", "print", "gui/501/com.tea-rags.llama-server-dispatcher"]);
  });

  it("status lists the legacy per-port agents left by the old command sheet", async () => {
    const f = fakeDeps("darwin", {
      dirEntries: {
        [`${HOME}/Library/LaunchAgents`]: [
          "com.tea-rags.llama-server.8081.plist",
          "com.tea-rags.llama-server-dispatcher.plist",
          "com.tea-rags.llama-server.8082.plist",
          "com.other.plist",
        ],
      },
    });
    await runLlamaServerAutostart("status", f.deps);
    expect(statusOf(f).legacyAgents).toEqual([
      `${HOME}/Library/LaunchAgents/com.tea-rags.llama-server.8081.plist`,
      `${HOME}/Library/LaunchAgents/com.tea-rags.llama-server.8082.plist`,
    ]);
  });
});

describe("runLlamaServerAutostart on Linux", () => {
  it("enable writes a oneshot user unit whose ExecStart is the quoted argv", async () => {
    const f = fakeDeps("linux", { nodePath: "/home/dev/my node/bin/node" });
    await runLlamaServerAutostart("enable", f.deps);
    const unit = f.files.get(UNIT) ?? "";
    expect(unit).toContain("[Service]\nType=oneshot\n");
    expect(unit).toContain(`ExecStart="/home/dev/my node/bin/node" ${CLI} llama-server ensure --all`);
    expect(unit).toContain("[Install]\nWantedBy=default.target");
    expect(unit).not.toContain("/bin/sh");
  });

  it("enable writes the unit, reloads the daemon, then enables it — in that order", async () => {
    const f = fakeDeps("linux");
    await runLlamaServerAutostart("enable", f.deps);
    expect(f.calls).toEqual([
      ["writeFile", UNIT],
      ["systemctl", "--user", "daemon-reload"],
      ["systemctl", "--user", "enable", "tea-rags-llama-server-dispatcher.service"],
    ]);
  });

  it("a failing systemctl enable rejects with a typed error", async () => {
    const f = fakeDeps("linux", {
      exec: (_cmd, args) => (args[1] === "enable" ? { code: 1, stdout: "" } : { code: 0, stdout: "" }),
    });
    await expect(runLlamaServerAutostart("enable", f.deps)).rejects.toBeInstanceOf(LlamaServerAutostartCommandError);
  });

  it("disable disables the unit, removes it and reloads the daemon", async () => {
    const f = fakeDeps("linux", { files: { [UNIT]: "x" } });
    await runLlamaServerAutostart("disable", f.deps);
    expect(f.calls).toEqual([
      ["systemctl", "--user", "disable", "tea-rags-llama-server-dispatcher.service"],
      ["removeFile", UNIT],
      ["systemctl", "--user", "daemon-reload"],
    ]);
  });

  it("status parses ExecStart back, checks is-enabled and never lists legacy agents", async () => {
    const enabled = fakeDeps("linux", { nodePath: "/home/dev/my node/bin/node" });
    await runLlamaServerAutostart("enable", enabled.deps);
    const f = fakeDeps("linux", {
      files: { [UNIT]: enabled.files.get(UNIT) ?? "", "/home/dev/my node/bin/node": "" },
      exec: () => ({ code: 1, stdout: "disabled" }),
    });
    await runLlamaServerAutostart("status", f.deps);
    expect(statusOf(f)).toMatchObject({
      platform: "linux",
      artefact: UNIT,
      exists: true,
      loaded: false,
      nodePath: "/home/dev/my node/bin/node",
      nodePathExists: true,
      cliPath: CLI,
      cliPathExists: false,
      legacyAgents: [],
    });
    expect(f.calls).toContainEqual(["systemctl", "--user", "is-enabled", "tea-rags-llama-server-dispatcher.service"]);
  });
});

describe("runLlamaServerAutostart on Windows", () => {
  const WIN_NODE = "C:\\Program Files\\nodejs\\node.exe";
  const WIN_CLI = "C:\\Users\\dev\\AppData\\Roaming\\npm\\node_modules\\tea-rags\\build\\cli\\index.js";

  it("enable creates an ONLOGON task for the current user running node on the CLI directly", async () => {
    const f = fakeDeps("win32", { nodePath: WIN_NODE });
    f.deps.cliPath = WIN_CLI;
    await runLlamaServerAutostart("enable", f.deps);
    expect(f.calls).toEqual([
      [
        "schtasks",
        "/Create",
        "/TN",
        TASK,
        "/SC",
        "ONLOGON",
        "/TR",
        `"${WIN_NODE}" "${WIN_CLI}" llama-server ensure --all`,
        "/F",
      ],
    ]);
    expect(f.calls.flat().join(" ")).not.toMatch(/SYSTEM|\/RU/);
  });

  it("a failing schtasks /Create rejects with a typed error", async () => {
    const f = fakeDeps("win32", { exec: () => ({ code: 1, stdout: "" }) });
    await expect(runLlamaServerAutostart("enable", f.deps)).rejects.toBeInstanceOf(LlamaServerAutostartCommandError);
  });

  it("disable deletes the task", async () => {
    const f = fakeDeps("win32");
    await runLlamaServerAutostart("disable", f.deps);
    expect(f.calls).toEqual([["schtasks", "/Delete", "/TN", TASK, "/F"]]);
  });

  it("status reads node/cli back from the registered task XML", async () => {
    const xml = [
      "<Task><Actions><Exec>",
      `<Command>${WIN_NODE}</Command>`,
      `<Arguments>"${WIN_CLI}" llama-server ensure --all</Arguments>`,
      "</Exec></Actions></Task>",
    ].join("");
    const f = fakeDeps("win32", { files: { [WIN_CLI]: "" }, exec: () => ({ code: 0, stdout: xml }) });
    await runLlamaServerAutostart("status", f.deps);
    expect(statusOf(f)).toMatchObject({
      platform: "win32",
      artefact: TASK,
      exists: true,
      loaded: true,
      nodePath: WIN_NODE,
      nodePathExists: false,
      cliPath: WIN_CLI,
      cliPathExists: true,
      legacyAgents: [],
    });
    expect(f.calls).toEqual([["schtasks", "/Query", "/TN", TASK, "/XML"]]);
  });

  it("status without the task reports exists false", async () => {
    const f = fakeDeps("win32", { exec: () => ({ code: 1, stdout: "" }) });
    await runLlamaServerAutostart("status", f.deps);
    expect(statusOf(f)).toMatchObject({ exists: false, loaded: false, nodePath: null, cliPath: null });
  });
});

describe("runLlamaServerAutostart on an unsupported platform", () => {
  it.each(["enable", "disable", "status"] as const)(
    "%s rejects with a typed error and runs nothing",
    async (action) => {
      const f = fakeDeps("freebsd");
      await expect(runLlamaServerAutostart(action, f.deps)).rejects.toBeInstanceOf(
        LlamaServerAutostartUnsupportedPlatformError,
      );
      expect(f.calls).toEqual([]);
    },
  );
});

describe("productionLlamaServerAutostartDeps", () => {
  it("binds the running node, this host and a non-throwing exec", async () => {
    const deps = productionLlamaServerAutostartDeps();
    expect(deps.nodePath).toBe(process.execPath);
    expect(deps.platform).toBe(process.platform);
    expect(typeof deps.uid).toBe("number");
    expect(deps.exists(process.execPath)).toBe(true);
    await expect(deps.exec(process.execPath, ["-e", "process.stdout.write('ok')"])).resolves.toEqual({
      code: 0,
      stdout: "ok",
    });
    await expect(deps.exec(process.execPath, ["-e", "process.exit(3)"])).resolves.toMatchObject({ code: 3 });
    await expect(deps.exec("definitely-not-a-binary-xyz", [])).resolves.toMatchObject({ code: 127 });
  });
});

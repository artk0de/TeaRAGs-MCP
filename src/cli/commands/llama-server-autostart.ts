/**
 * `tea-rags llama-server autostart enable|disable|status` — one login agent that
 * runs `tea-rags llama-server ensure --all` once per login, so the pool
 * dispatcher brings every recorded pool up without a per-port agent. The agent
 * execs node directly: agents wrapped in `/bin/sh -c` showed up in macOS
 * Background Task Management as `sh` / "Unknown Developer", got switched off,
 * and nothing started after reboot (2026-10-13). Side effects run over
 * injected deps so tests use object literals.
 */

import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { dirname, join, posix } from "node:path";

import {
  LlamaServerAutostartCommandError,
  LlamaServerAutostartUnsupportedPlatformError,
} from "../../core/api/index.js";
import { systemdExec, xmlEscape } from "./llama-server-command-format.js";

export interface LlamaServerAutostartDeps {
  platform: NodeJS.Platform;
  home: string;
  uid: number;
  /** `process.execPath`: the node the agent runs. */
  nodePath: string;
  /** Realpath of the CLI entry (`build/cli/index.js`). */
  cliPath: string;
  /** tea-rags data dir (`TEA_RAGS_DATA_DIR`, else `~/.tea-rags`); the launchd log lives under its `logs/`. */
  dataDir: string;
  writeFile: (path: string, text: string) => Promise<void>;
  removeFile: (path: string) => Promise<void>;
  makeDir: (path: string) => Promise<void>;
  readFile: (path: string) => string;
  exists: (path: string) => boolean;
  listDir: (path: string) => string[];
  /** Resolves with the exit code, never rejects on a non-zero exit. */
  exec: (cmd: string, args: string[]) => Promise<{ code: number; stdout: string }>;
  out: (line: string) => void;
}

export type LlamaServerAutostartAction = "enable" | "disable" | "status";

interface LlamaServerAutostartStatus {
  platform: NodeJS.Platform;
  artefact: string;
  exists: boolean;
  loaded: boolean;
  nodePath: string | null;
  nodePathExists: boolean;
  cliPath: string | null;
  cliPathExists: boolean;
  legacyAgents: string[];
  hint: string;
}

const LAUNCHD_LABEL = "com.tea-rags.llama-server-dispatcher";
const SYSTEMD_UNIT = "tea-rags-llama-server-dispatcher.service";
const SCHTASKS_NAME = "tea-rags llama-server dispatcher";
const ENSURE_ARGS = ["llama-server", "ensure", "--all"];
/** Per-port agents written by the old `llama-server` command sheet; the dispatcher agent replaces them. */
const LEGACY_LAUNCHD_AGENT = /^com\.tea-rags\.llama-server\.\d+\.plist$/;

const MACOS_HINT = `sfltool dumpbtm | grep -A3 node — enable it under System Settings > General > Login Items > Allow in the Background`;
const LINUX_HINT = `systemctl --user status ${SYSTEMD_UNIT}; journalctl --user -u ${SYSTEMD_UNIT}`;
const WINDOWS_HINT = `schtasks /Query /TN "${SCHTASKS_NAME}" /V /FO LIST`;

/** Install, remove or inspect the login agent of this platform; status prints ONE JSON object. */
export async function runLlamaServerAutostart(
  action: LlamaServerAutostartAction,
  deps: LlamaServerAutostartDeps,
): Promise<void> {
  const agent = autostartAgentFor(deps);
  if (action === "enable") await agent.enable();
  else if (action === "disable") await agent.disable();
  else deps.out(JSON.stringify(await agent.status()));
}

interface AutostartAgent {
  enable: () => Promise<void>;
  disable: () => Promise<void>;
  status: () => Promise<LlamaServerAutostartStatus>;
}

function autostartAgentFor(deps: LlamaServerAutostartDeps): AutostartAgent {
  if (deps.platform === "darwin") return launchdAgent(deps);
  if (deps.platform === "linux") return systemdAgent(deps);
  if (deps.platform === "win32") return schtasksAgent(deps);
  throw new LlamaServerAutostartUnsupportedPlatformError(deps.platform);
}

function dispatcherArgv(deps: LlamaServerAutostartDeps): string[] {
  return [deps.nodePath, deps.cliPath, ...ENSURE_ARGS];
}

async function execOrThrow(deps: LlamaServerAutostartDeps, cmd: string, args: string[], hint: string): Promise<void> {
  const { code } = await deps.exec(cmd, args);
  if (code !== 0) throw new LlamaServerAutostartCommandError([cmd, ...args].join(" "), code, hint);
}

/** Status JSON; `argv` is the one recorded IN the artefact (`[node, cli, ...]`), so a node an asdf / nvm upgrade moved reads as missing. */
function statusOf(
  deps: LlamaServerAutostartDeps,
  o: { artefact: string; exists: boolean; loaded: boolean; argv: string[] | undefined; legacy: string[]; hint: string },
): LlamaServerAutostartStatus {
  const nodePath = o.argv?.[0] ?? null;
  const cliPath = o.argv?.[1] ?? null;
  return {
    platform: deps.platform,
    artefact: o.artefact,
    exists: o.exists,
    loaded: o.loaded,
    nodePath,
    nodePathExists: nodePath !== null && deps.exists(nodePath),
    cliPath,
    cliPathExists: cliPath !== null && deps.exists(cliPath),
    legacyAgents: o.legacy,
    hint: o.hint,
  };
}

function xmlUnescape(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

// ── macOS: launchd user agent ───────────────────────────────────────────────

function launchdAgent(deps: LlamaServerAutostartDeps): AutostartAgent {
  const agentsDir = posix.join(deps.home, "Library", "LaunchAgents");
  const plist = posix.join(agentsDir, `${LAUNCHD_LABEL}.plist`);
  const domain = `gui/${deps.uid}`;
  // Booting out an agent that is not loaded exits non-zero; that is the normal first-enable case.
  const bootout = async (): Promise<void> => {
    await deps.exec("launchctl", ["bootout", `${domain}/${LAUNCHD_LABEL}`]);
  };
  return {
    enable: async () => {
      const logDir = posix.join(deps.dataDir, "logs");
      await deps.makeDir(logDir);
      await deps.writeFile(
        plist,
        launchdPlist(dispatcherArgv(deps), posix.join(logDir, "llama-server-dispatcher.log")),
      );
      // bootstrap refuses a label already loaded; booting it out first lets re-enable replace the agent.
      await bootout();
      await execOrThrow(deps, "launchctl", ["bootstrap", domain, plist], MACOS_HINT);
    },
    disable: async () => {
      await bootout();
      if (deps.exists(plist)) await deps.removeFile(plist);
    },
    status: async () => {
      const exists = deps.exists(plist);
      const { code } = await deps.exec("launchctl", ["print", `${domain}/${LAUNCHD_LABEL}`]);
      return statusOf(deps, {
        artefact: plist,
        exists,
        loaded: code === 0,
        argv: exists ? launchdProgramArguments(deps.readFile(plist)) : undefined,
        legacy: deps
          .listDir(agentsDir)
          .filter((name) => LEGACY_LAUNCHD_AGENT.test(name))
          .sort()
          .map((name) => posix.join(agentsDir, name)),
        hint: MACOS_HINT,
      });
    },
  };
}

function launchdPlist(argv: string[], log: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    `  <key>Label</key><string>${LAUNCHD_LABEL}</string>`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    ...argv.map((arg) => `    <string>${xmlEscape(arg)}</string>`),
    "  </array>",
    "  <key>RunAtLoad</key><true/>",
    `  <key>StandardOutPath</key><string>${xmlEscape(log)}</string>`,
    `  <key>StandardErrorPath</key><string>${xmlEscape(log)}</string>`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

function launchdProgramArguments(plist: string): string[] {
  const array = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(plist)?.[1] ?? "";
  return [...array.matchAll(/<string>([\s\S]*?)<\/string>/g)].map((m) => xmlUnescape(m[1]));
}

// ── Linux: systemd user unit ────────────────────────────────────────────────

function systemdAgent(deps: LlamaServerAutostartDeps): AutostartAgent {
  const unitPath = posix.join(deps.home, ".config", "systemd", "user", SYSTEMD_UNIT);
  const systemctl = async (...args: string[]): Promise<void> =>
    execOrThrow(deps, "systemctl", ["--user", ...args], LINUX_HINT);
  return {
    enable: async () => {
      await deps.writeFile(unitPath, systemdUnit(dispatcherArgv(deps)));
      await systemctl("daemon-reload");
      await systemctl("enable", SYSTEMD_UNIT);
    },
    disable: async () => {
      // Disabling a unit that was never enabled exits 0; a failure here is real.
      await systemctl("disable", SYSTEMD_UNIT);
      if (deps.exists(unitPath)) await deps.removeFile(unitPath);
      await systemctl("daemon-reload");
    },
    status: async () => {
      const exists = deps.exists(unitPath);
      const { code } = await deps.exec("systemctl", ["--user", "is-enabled", SYSTEMD_UNIT]);
      return statusOf(deps, {
        artefact: unitPath,
        exists,
        loaded: code === 0,
        argv: exists ? systemdExecStart(deps.readFile(unitPath)) : undefined,
        legacy: [],
        hint: LINUX_HINT,
      });
    },
  };
}

function systemdUnit(argv: string[]): string {
  return [
    "[Unit]",
    "Description=tea-rags llama-server pool dispatcher",
    "After=network-online.target",
    "",
    "[Service]",
    "Type=oneshot",
    `ExecStart=${systemdExec(argv)}`,
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

/** Inverse of {@link systemdExec} for the argv it writes: `"…"` tokens with `\\` / `\"` escapes, `%%` → `%`. */
function systemdExecStart(unit: string): string[] {
  const line = /^ExecStart=(.*)$/m.exec(unit)?.[1] ?? "";
  return [...line.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)].map((m) =>
    (m[1] === undefined ? m[2] : m[1].replace(/\\(.)/g, "$1")).replace(/%%/g, "%"),
  );
}

// ── Windows: Task Scheduler logon task for the current user ─────────────────

function schtasksAgent(deps: LlamaServerAutostartDeps): AutostartAgent {
  return {
    enable: async () => {
      // No /RU: the task runs as the user who creates it, at that user's logon.
      const command = `"${deps.nodePath}" "${deps.cliPath}" ${ENSURE_ARGS.join(" ")}`;
      await execOrThrow(
        deps,
        "schtasks",
        ["/Create", "/TN", SCHTASKS_NAME, "/SC", "ONLOGON", "/TR", command, "/F"],
        WINDOWS_HINT,
      );
    },
    disable: async () => {
      await execOrThrow(deps, "schtasks", ["/Delete", "/TN", SCHTASKS_NAME, "/F"], WINDOWS_HINT);
    },
    status: async () => {
      const { code, stdout } = await deps.exec("schtasks", ["/Query", "/TN", SCHTASKS_NAME, "/XML"]);
      const registered = code === 0;
      return statusOf(deps, {
        artefact: SCHTASKS_NAME,
        exists: registered,
        loaded: registered,
        argv: registered ? schtasksArgv(stdout) : undefined,
        legacy: [],
        hint: WINDOWS_HINT,
      });
    },
  };
}

/** `[node, cli]` from the task XML: `<Command>` is node, the first `<Arguments>` token the CLI. */
function schtasksArgv(xml: string): string[] {
  const command = /<Command>([\s\S]*?)<\/Command>/.exec(xml)?.[1];
  if (command === undefined) return [];
  const args = xmlUnescape(/<Arguments>([\s\S]*?)<\/Arguments>/.exec(xml)?.[1] ?? "");
  const cli = /^\s*(?:"([^"]*)"|(\S+))/.exec(args);
  const argv = [xmlUnescape(command).replace(/^"(.*)"$/, "$1")];
  if (cli !== null) argv.push(cli[1] ?? cli[2]);
  return argv;
}

// ── Production wiring ───────────────────────────────────────────────────────

/** Exit code for a command that could not be spawned at all (shell convention for "not found"). */
const SPAWN_FAILED_EXIT = 127;

/** Real host deps; the CLI path and data dir are read when called, not at module load. */
export function productionLlamaServerAutostartDeps(): LlamaServerAutostartDeps {
  const home = homedir();
  return {
    platform: process.platform,
    home,
    uid: userInfo().uid,
    nodePath: process.execPath,
    cliPath: realpathSync(process.argv[1]),
    dataDir: process.env.TEA_RAGS_DATA_DIR ?? join(home, ".tea-rags"),
    writeFile: async (path, text) => {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, text, "utf8");
    },
    removeFile: async (path) => rm(path, { force: true }),
    makeDir: async (path) => {
      await mkdir(path, { recursive: true });
    },
    readFile: (path) => readFileSync(path, "utf8"),
    exists: existsSync,
    listDir: (path) => (existsSync(path) ? readdirSync(path) : []),
    exec: async (cmd, args) =>
      new Promise((resolve) => {
        execFile(cmd, args, (error, stdout) => {
          const code = error === null ? 0 : typeof error.code === "number" ? error.code : SPAWN_FAILED_EXIT;
          resolve({ code, stdout: String(stdout) });
        });
      }),
    out: (line) => process.stdout.write(`${line}\n`),
  };
}

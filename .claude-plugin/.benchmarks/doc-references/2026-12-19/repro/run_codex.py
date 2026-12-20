#!/usr/bin/env python3
"""Codex arm of the doc-references routing suite (bd tea-rags-mcp-255yf / ltqx3.6 / fljqi / gj9mb).

Launcher copied from find-symbol-contains/2026-11-30/repro/run_codex.py; only the
workspace setup (CASE_FILES committed, WORKTREE_EDITS left uncommitted), the fixture
shape (per-case CANNED / ACK_SECTIONS / head) and a WRITABLE workspace (D5-D8 edit
docs or config) differ.

One isolated Codex actor per case x run, protocol copied from the GruntWorx
isolated-10 Codex run (tea-rags-research/gruntworx/codex-isolated10-A-0554):
per run a fresh OS HOME, a fresh CODEX_HOME copied from a template in which
ONLY the generated harness/codex tea-rags plugin was installed
(`codex plugin marketplace add <checkout>` + `codex plugin add tea-rags@tea-rags`),
a fresh hook-state dir, a fresh `codex exec` process and thread. Model
gpt-6.1-sol, reasoning medium, approval never. The plugin's `.mcp.json` runs
`tea-rags server`; a per-run `tea-rags` shim on PATH answers `server` with the
fixture MCP (repro/fixture_mcp.py: real tools.json + instructions.txt) and
`prime` with the same minimal digest as the Claude arm. The actor's shell runs
under a seatbelt permission profile that denies the filesystem root and allows
only the case workspace (read + write) + the binaries it needs, so grading.json, the
stand and the checkout are unreadable; network is off for shell commands.

Usage: run_codex.py <template-codex-home> <work-root> D1-which-docs-mention,... r1
"""
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from cases import ACK_SECTIONS, CANNED, CASE_CHUNKS, CASE_FILES, CASES, CHUNKS, FILES, WORKTREE_EDITS  # noqa: E402

BASE = Path(__file__).resolve().parent
OUT = BASE.parent
CODEX = "/Users/artk0re/.npm-global/lib/node_modules/@openai/codex/node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex"
RG_DIR = "/Users/artk0re/.npm-global/lib/node_modules/@openai/codex/node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/codex-path"
NODE_DIR = "/Users/artk0re/.asdf/installs/nodejs/24.15.0/bin"
PY = "/opt/homebrew/bin/python3"
MODEL, EFFORT = "gpt-6.1-sol", "medium"
PROXY = "http://127.0.0.1:7890"

template, work_root = Path(sys.argv[1]), Path(sys.argv[2])
ids = sys.argv[3].split(",")
label = sys.argv[4]
GIT_ENV = dict(os.environ, GIT_AUTHOR_NAME="fx", GIT_AUTHOR_EMAIL="fx@x",
               GIT_COMMITTER_NAME="fx", GIT_COMMITTER_EMAIL="fx@x")


def config_tail(cwd: Path, home: Path, shim: Path) -> str:
    plugin = home / "plugins/cache/tea-rags"
    shell_path = f"{shim}:{RG_DIR}:/usr/bin:/bin:/usr/sbin:/sbin"
    skills = "".join(
        f'\n[[skills.config]]\npath = "{home}/skills/.system/{s}/SKILL.md"\nenabled = false\n'
        for s in ("imagegen", "openai-docs", "review-agent", "skill-creator", "skill-installer"))
    return f'''
model = "{MODEL}"
model_reasoning_effort = "{EFFORT}"
approval_policy = "never"
default_permissions = "benchmark"
allow_login_shell = false
web_search = "disabled"
project_doc_max_bytes = 0

[features]
sleep_tool = false
apps = false
browser_use = false
browser_use_external = false
in_app_browser = false
computer_use = false
image_generation = false
view_image = false
multi_agent = false
memories = false
shell_snapshot = false
skip_host_skill_discovery = true
remote_plugin = false
plugin_sharing = false
plugin_discovery_prefetch = false
skill_search = false
skill_mcp_dependency_install = false
plugins = true
hooks = true

[projects."{cwd}"]
trust_level = "trusted"

[shell_environment_policy]
inherit = "none"
set = {{ PATH = "{shell_path}", HOME = "/nonexistent", TMPDIR = "/nonexistent", LANG = "en_US.UTF-8" }}

[permissions.benchmark.filesystem]
":root" = "deny"
":minimal" = "read"
":slash_tmp" = "deny"
":tmpdir" = "deny"
"{RG_DIR}/rg" = "read"
"{shim}" = "read"
"{plugin}" = "read"

[permissions.benchmark.filesystem."{cwd}"]
"." = "write"

[permissions.benchmark.network]
enabled = false
{skills}'''


def one(cid: str) -> None:
    out = Path(os.environ.get("RUNS_OUT", OUT / "runs-codex")) / f"{cid}-{label}"
    out.mkdir(parents=True)
    work = work_root / f"{cid}-{label}-{time.strftime('%Y%m%d-%H%M%S')}"
    cwd, osh, home, hook_state, shim = (work / "workspace", work / "os-home", work / "codex-home",
                                        work / "hook-state", work / "bin")
    for d in (cwd, osh, hook_state, shim):
        d.mkdir(parents=True)
    shutil.copytree(template, home)
    base_files = {**FILES, **CASE_FILES.get(cid, {})}
    for rel, text in base_files.items():
        (cwd / rel).parent.mkdir(parents=True, exist_ok=True)
        (cwd / rel).write_text(text)
    for args in (["init", "-q", "-b", "main"], ["add", "-A"], ["commit", "-q", "-m", "base"]):
        subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, env=GIT_ENV)
    head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()
    for rel, text in WORKTREE_EDITS.get(cid, {}).items():
        (cwd / rel).write_text(text)
    alias = "acme"
    # The fixture reads the working tree, as the server does: base files plus the uncommitted edits.
    tree_files = {**base_files, **WORKTREE_EDITS.get(cid, {})}
    fixture = work / "fixture.json"   # outside the actor's readable set
    fixture.write_text(json.dumps({"cwd": str(cwd), "alias": alias, "files": tree_files, "chunks": CASE_CHUNKS.get(cid, CHUNKS),
                                   "canned": CANNED[cid], "ackSections": ACK_SECTIONS.get(cid, []),
                                   "head": head}, indent=1))
    shutil.copy2(fixture, out / "fixture.json")
    audit = out / "fixture-tool-audit.jsonl"
    prime = (f"# tea-rags digest — {alias}\nproject `{alias}` · path {cwd} — pass `project: \"{alias}\"` + `path` on tea-rags calls\n"
             "codegraph: on\nindex: current\n")
    (shim / "tea-rags").write_text(
        "#!/bin/sh\ncase \"$1\" in\n"
        f"  server) exec {PY} {BASE / 'fixture_mcp.py'} --fixture {fixture} --audit {audit};;\n"
        "  prime) /bin/cat <<'DIGEST'\n" + prime + "DIGEST\n;;\n  *) exit 0;;\nesac\n")
    (shim / "tea-rags").chmod(0o755)
    # top-level keys must precede the template's [marketplaces]/[plugins] tables
    installed = (home / "config.toml").read_text()
    (home / "config.toml").write_text(config_tail(cwd, home, shim) + "\n" + installed)
    shutil.copy2(home / "config.toml", out / "codex-config.toml")
    (out / "actor-input.txt").write_text(CASES[cid])
    env = {"HOME": str(osh), "CODEX_HOME": str(home), "TEA_RAGS_HOOK_STATE_DIR": str(hook_state),
           "TEA_RAGS_AUTO_UPDATE": "0", "LANG": "en_US.UTF-8", "TMPDIR": str(work / "tmp"),
           "PATH": f"{shim}:{NODE_DIR}:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin",
           "HTTP_PROXY": PROXY, "HTTPS_PROXY": PROXY, "NO_PROXY": "localhost,127.0.0.1,::1"}
    (work / "tmp").mkdir()
    cmd = [CODEX, "exec", "--json", "--strict-config", "--dangerously-bypass-hook-trust",
           "--skip-git-repo-check", "-C", str(cwd), "-m", MODEL, "-c", f'model_reasoning_effort="{EFFORT}"',
           "-o", str(out / "last-message.txt"), CASES[cid]]
    (out / "launch.json").write_text(json.dumps({"cmd": cmd, "env": {k: v for k, v in env.items()}}, indent=1))
    if os.environ.get("DRY_SANDBOX"):  # no model turn: probe the actor's seatbelt profile only
        for probe in (["/bin/cat", "src/billing/totals.ts"], [f"{RG_DIR}/rg", "-l", "recalculate", "docs"],
                      ["/usr/bin/git", "status", "--short"], ["/usr/bin/touch", "probe-write"],
                      ["/bin/cat", str(OUT / "grading.json")], ["/bin/cat", str(BASE / "cases.py")],
                      ["/bin/ls", str(template)], ["/bin/ls", "/Users/artk0re/Dev/Tools/tea-rags-mcp"],
                      ["/bin/ls", str(OUT)], ["/bin/ls", "/Users/artk0re"], ["tea-rags", "prime"]):
            p = subprocess.run([CODEX, "sandbox", "--", *probe], cwd=cwd, env=env, capture_output=True, text=True)
            print("PROBE", probe[0], probe[-1][-40:], "rc", p.returncode, (p.stdout + p.stderr)[:120].replace("\n", " | "))
        return
    started = time.monotonic()
    with (out / "events.jsonl").open("w") as so, (out / "stderr.txt").open("w") as se:
        rc = subprocess.run(cmd, cwd=cwd, env=env, stdout=so, stderr=se, stdin=subprocess.DEVNULL,
                            timeout=900).returncode
    wall = round(time.monotonic() - started, 1)
    rollouts = sorted((home / "sessions").rglob("rollout-*.jsonl")) if (home / "sessions").exists() else []
    for r in rollouts:
        shutil.copy2(r, out / r.name)
    (out / "status.json").write_text(json.dumps({"case": cid, "run": label, "rc": rc, "wall_seconds": wall,
                                                 "model": MODEL, "effort": EFFORT, "cwd": str(cwd),
                                                 "codex_home": str(home), "rollouts": [r.name for r in rollouts]}))
    print("CASE", cid, label, rc, wall, flush=True)


for cid in ids:
    one(cid)

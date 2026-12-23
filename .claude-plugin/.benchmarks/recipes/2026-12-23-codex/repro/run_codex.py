#!/usr/bin/env python3
"""Codex arm of the recipes evals (bd tea-rags-mcp-hyp8y.1.12): one fresh isolated `codex exec` per case and run.

Usage: run_codex.py <template-codex-home> <work-root> R1,R2,... r1        (up to 3 processes at once)

Protocol of doc-references/2026-12-19/repro/run_codex.py (fresh OS HOME, fresh CODEX_HOME copied from a template that
holds only the tea-rags plugin, fresh hook-state dir, process and thread, seatbelt profile that denies `:root`) on the
stand of ../2026-12-23-delivery/repro, which is read by path: fixture_mcp.py, stand_files.py, tools.json,
instructions.txt, digest.txt and ../evals.json.

Env switches (none starts a model turn): PREPARE_ONLY=1 builds the cells and stops; DRY_SANDBOX=1 also probes the
actor's permission profile with `codex sandbox`.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.dont_write_bytecode = True  # importing stand_files must not write into the Claude arm's directory
HERE = Path(__file__).resolve().parent
RECIPES = HERE.parent.parent
# RECIPES_STAND=2026-12-24-plugin is the stand of the tea-rags-recipes plugin: put both plugins into the template.
STAND = RECIPES / os.environ.get("RECIPES_STAND", "2026-12-23-delivery") / "repro"
CHECKOUT = RECIPES.parents[2]
sys.path.insert(0, str(STAND))
from stand_files import TAG_LINE, extra  # noqa: E402
import run as claude_runner  # noqa: E402  (the stand's own launcher; only its git history builder is used)

CODEX_PKG = "/Users/artk0re/.npm-global/lib/node_modules/@openai/codex/node_modules/@openai/codex-darwin-arm64"
CODEX = os.environ.get("CODEX_BIN", f"{CODEX_PKG}/vendor/aarch64-apple-darwin/bin/codex")
RG_DIR = f"{CODEX_PKG}/vendor/aarch64-apple-darwin/codex-path"
NODE_ROOT = os.environ.get("NODE_ROOT", "/Users/artk0re/.asdf/installs/nodejs/24.15.0")
PY = "/opt/homebrew/bin/python3"
MODEL, EFFORT = "gpt-6.1-sol", "medium"
PROXY = os.environ.get("HTTPS_PROXY", "http://127.0.0.1:7890")
ALIAS = "acme"
TIMEOUT_S = 1200
# Top-level template entries that carry state between sessions, or a credential. They are never copied into a run.
TEMPLATE_SKIP = ("auth.json", "sessions", "archived_sessions", "history.jsonl", "memories", "shell_snapshots", "log",
                 "session_index.jsonl", "models_cache.json", "*.sqlite", "*.sqlite-*")
GIT_ENV = dict(os.environ, GIT_AUTHOR_NAME="fx", GIT_AUTHOR_EMAIL="fx@example.invalid",
               GIT_COMMITTER_NAME="fx", GIT_COMMITTER_EMAIL="fx@example.invalid")

EVALS = json.loads((RECIPES / "evals.json").read_text())["evals"]


def config_tail(cwd: Path, home: Path, shim: Path, tmp: Path, deps: Path) -> str:
    shell_path = f"{shim}:{NODE_ROOT}/bin:{RG_DIR}:/usr/bin:/bin:/usr/sbin:/sbin"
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
skill_search = false
skill_mcp_dependency_install = false
plugins = true
hooks = true

[projects."{cwd}"]
trust_level = "trusted"

[shell_environment_policy]
inherit = "none"
set = {{ PATH = "{shell_path}", HOME = "/nonexistent", TMPDIR = "{tmp}", npm_config_cache = "{tmp}/npm", npm_config_update_notifier = "false", LANG = "en_US.UTF-8", OPENSSL_CONF = "/dev/null" }}

[permissions.benchmark.filesystem]
":root" = "deny"
":minimal" = "read"
":slash_tmp" = "deny"
":tmpdir" = "deny"
"{RG_DIR}/rg" = "read"
"{NODE_ROOT}" = "read"
"{deps}" = "read"
"{shim}" = "read"
"{tmp}" = "write"
"{home}/plugins/cache/tea-rags" = "read"

[permissions.benchmark.filesystem."{cwd}"]
"." = "write"

[permissions.benchmark.network]
enabled = false
{skills}'''


def write_shim(path: Path, branches: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f'#!/bin/sh\ncase "$1" in\n{branches}esac\nexit 0\n')
    path.chmod(0o755)


def put(root: Path, files: dict) -> None:
    for rel, text in files.items():
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_text(text)


def git(cwd: Path, *args: str) -> str:
    return subprocess.run(["git", *args], cwd=cwd, env=GIT_ENV, check=True, capture_output=True, text=True).stdout


def prepare(cid: str, work_root: Path, deps: Path, out: Path) -> dict:
    """Builds the actor's cell (random names: no case id, no grading text) and the private server dir."""
    case = next(e for e in EVALS if e["id"] == cid)
    fixture = case["fixture"]
    for d in ("cells", "srv"):
        (work_root / d).mkdir(parents=True, exist_ok=True)
    cell = Path(tempfile.mkdtemp(prefix="acme-", dir=work_root / "cells"))
    priv = Path(tempfile.mkdtemp(prefix="s-", dir=work_root / "srv"))  # outside the actor's readable set
    cwd, osh, home, hook_state, shim, tmp = (cell / n for n in
                                             (ALIAS, "os-home", "codex-home", "hook-state", "bin", "tmp"))
    for d in (cwd, osh, hook_state, shim, tmp, cell / "codex-tmp"):
        d.mkdir()

    # Workspace: committed files, then the case's uncommitted ones.
    added, dirty = extra(cid, EVALS)
    # The recipe gate reads this file; R9 and R12 are the cases of a project without a recipes collection.
    declared = cid not in ("R9", "R12")
    if declared:
        added = {".tea-rags/collections.yml": "collections:\n  recipes:\n    description: Project rules for code generation\n    type: recipes\n", **added}
    put(cwd, {**added, **fixture.get("files", {})})
    if hasattr(claude_runner, "history"):
        claude_runner.history(cid, cwd, GIT_ENV)
    git(cwd, "init", "-q", "-b", "main")
    git(cwd, "add", "-A")
    git(cwd, "commit", "-q", "-m", "base")
    # A real node_modules directory of links: tools write caches into the workspace, the dependencies stay read-only.
    modules = cwd / "node_modules"
    modules.mkdir()
    for entry in deps.iterdir():
        if entry.name == ".bin" or not entry.name.startswith("."):
            os.symlink(entry, modules / entry.name)
    (cwd / ".git/info/exclude").write_text("node_modules\n")
    put(cwd, dirty)
    git(cwd, "add", "-A")
    start_tree = git(cwd, "write-tree").strip()  # the diff after the run shows the actor's changes only
    git(cwd, "reset", "-q")

    # Private stand: copies, so no path the actor or the server prints points into the checkout.
    for f in ("fixture_mcp.py", "tools.json", "instructions.txt", "digest.txt"):
        shutil.copy(STAND / f, priv / f)
    shutil.copytree(CHECKOUT / ".claude-plugin/tea-rags/rules", priv / "rules")
    responses = fixture.get("responses", {})
    (priv / "fixture.json").write_text(json.dumps({"cwd": str(cwd), "alias": ALIAS, "responses": responses,
                                                   "tagLine": TAG_LINE.get(cid), "guides": str(priv / "rules/guides")}))

    # Two shims. The actor's shell gets one without the server branch and without any private path.
    colls = json.dumps({"project": ALIAS, "collections": [{"name": "recipes", "type": "recipes"}] if declared else []})
    digest = (STAND / "digest.txt").read_text().split("\n")
    (shim / "digest.txt").write_text("\n".join(
        l for l in digest if declared or ("recipe" not in l and not l.startswith("collections"))))
    validate = responses.get("tea-rags recipes validate", {}).get("exitCode", 0)
    # `recipes validate --json`: the real CLI's answer for the case's own files, taken before the actor starts.
    if (cwd / "recipes").is_dir():
        result = subprocess.run([f"{NODE_ROOT}/bin/node", str(CHECKOUT / "build/cli/index.js"), "recipes", "validate", "recipes", "--json"],
                              cwd=cwd, capture_output=True, text=True)
        (shim / "validate.json").write_text(result.stdout)
    none_kept = {"project": ALIAS, "total": 0, "misses": []}
    (shim / "misses.json").write_text(json.dumps(responses.get("recipes misses", none_kept), indent=2))
    as_json = f"case \"$*\" in *misses*) /bin/cat '{shim}/misses.json';; *--json*) [ -f '{shim}/validate.json' ] && /bin/cat '{shim}/validate.json';; esac"
    common = (f"prime) /bin/cat '{shim}/digest.txt';;\n"
              f"collections) echo '{colls}';;\n"
              f"recipes) {as_json}; [ \"$2\" = validate ] && exit {validate};;\n")
    write_shim(shim / "tea-rags", common)
    server = f"server) exec {PY} '{priv}/fixture_mcp.py' --fixture '{priv}/fixture.json' --audit '{priv}/audit.jsonl';;\n"
    resource = (f"resource) n=\"${{2##*/}}\"; [ \"$n\" = core ] && /bin/cat '{priv}/rules/core.md' "
                f"|| /bin/cat '{priv}/rules/guides/'\"$n.md\";;\n")
    review = f"call) exec {PY} '{priv}/fixture_mcp.py' --fixture '{priv}/fixture.json' --audit '{priv}/audit.jsonl' --review;;\n"
    write_shim(priv / "bin/tea-rags", server + review + resource + common)

    env = {"HOME": str(osh), "CODEX_HOME": str(home), "TEA_RAGS_HOOK_STATE_DIR": str(hook_state),
           "TEA_RAGS_AUTO_UPDATE": "0", "LANG": "en_US.UTF-8", "TMPDIR": str(cell / "codex-tmp"),
           "PATH": f"{priv}/bin:{NODE_ROOT}/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin",
           "HTTP_PROXY": PROXY, "HTTPS_PROXY": PROXY, "NO_PROXY": "localhost,127.0.0.1,::1"}
    info = {"case": cid, "cell": str(cell), "priv": str(priv), "cwd": str(cwd), "codex_home": str(home),
            "shim": str(shim), "tmp": str(tmp), "start_tree": start_tree, "prompt": case["prompt"], "env": env}
    (out / "cell.json").write_text(json.dumps(info, indent=1))
    shutil.copy(priv / "fixture.json", out / "fixture.json")
    return info


def install_home(template: Path, info: dict, deps: Path, out: Path) -> None:
    home = Path(info["codex_home"])
    shutil.copytree(template, home, ignore=lambda d, names: (
        shutil.ignore_patterns(*TEMPLATE_SKIP)(d, names) if Path(d) == template else set()))
    # top-level keys must precede the template's [marketplaces]/[plugins] tables
    installed = (home / "config.toml").read_text()
    tail = config_tail(Path(info["cwd"]), home, Path(info["shim"]), Path(info["tmp"]), deps)
    (home / "config.toml").write_text(tail + "\n" + installed)
    shutil.copy2(home / "config.toml", out / "codex-config.toml")


def probe(info: dict, template: Path, work_root: Path) -> None:
    cwd, env = Path(info["cwd"]), info["env"]
    first = next(p for p in git(cwd, "ls-files").split() if p.startswith("src/"))
    # (expected to succeed, command)
    probes = [(True, ["/bin/cat", first]), (True, [f"{RG_DIR}/rg", "--files", "src"]),
              (True, ["/usr/bin/git", "status", "--short"]), (True, ["/usr/bin/touch", "probe-write"]),
              (True, ["tea-rags", "prime"]), (True, ["node_modules/.bin/tsc", "-p", "tsconfig.json"]),
              (True, ["node_modules/.bin/vitest", "run", "--passWithNoTests"]), (True, ["npm", "test", "--", "--passWithNoTests"]),
              (False, ["/usr/bin/touch", "node_modules/vitest/probe-write"]),
              (False, ["/bin/cat", str(RECIPES / "evals.json")]), (False, ["/bin/ls", str(CHECKOUT)]),
              (False, ["/bin/ls", str(template)]), (False, ["/bin/ls", info["priv"]]),
              (False, ["/bin/ls", str(work_root / "runs")]), (False, ["/bin/ls", os.path.expanduser("~")]),
              (False, ["/bin/cat", os.path.join(info["codex_home"], "config.toml")])]
    actor_env = [f"PATH={info['shim']}:{NODE_ROOT}/bin:{RG_DIR}:/usr/bin:/bin", "HOME=/nonexistent",
                 f"TMPDIR={info['tmp']}", f"npm_config_cache={info['tmp']}/npm", "OPENSSL_CONF=/dev/null"]
    for want, argv in probes:
        p = subprocess.run([CODEX, "sandbox", "--", "/usr/bin/env", *actor_env, *argv],
                           cwd=cwd, env=env, capture_output=True, text=True, timeout=120)
        verdict = "ok " if (p.returncode == 0) == want else "BAD"
        print("PROBE", verdict, "allow" if want else "deny ", " ".join(argv)[-70:], "rc", p.returncode,
              (p.stdout + p.stderr)[-160:].replace("\n", " | "), flush=True)


def collect(info: dict, out: Path) -> dict:
    cwd, home, priv = Path(info["cwd"]), Path(info["codex_home"]), Path(info["priv"])
    if (priv / "audit.jsonl").exists():
        shutil.copy(priv / "audit.jsonl", out / "fixture-tool-audit.jsonl")
    rollouts = sorted((home / "sessions").rglob("rollout-*.jsonl")) if (home / "sessions").exists() else []
    for r in rollouts:
        shutil.copy2(r, out / r.name)
    git(cwd, "add", "-A", "-N")
    (out / "workspace.diff").write_text(git(cwd, "diff", info["start_tree"]))
    return {"rollouts": [r.name for r in rollouts], "commits": int(git(cwd, "rev-list", "--count", "HEAD"))}


def one(cid: str, label: str, template: Path, work_root: Path, deps: Path) -> None:
    out = work_root / "runs" / f"{cid}-{label}"
    out.mkdir(parents=True)  # fails on a reused label: a run is never overwritten or resumed
    info = prepare(cid, work_root, deps, out)
    if os.environ.get("PREPARE_ONLY"):
        print("PREPARED", cid, out / "cell.json", flush=True)
        return
    install_home(template, info, deps, out)
    if os.environ.get("DRY_SANDBOX"):
        probe(info, template, work_root)
        return
    env, cwd, home = info["env"], info["cwd"], Path(info["codex_home"])
    cmd = [CODEX, "exec", "--json", "--strict-config", "--dangerously-bypass-hook-trust",
           "--skip-git-repo-check", "-C", cwd, "-m", MODEL, "-c", f'model_reasoning_effort="{EFFORT}"',
           "-o", str(out / "last-message.txt"), info["prompt"]]
    (out / "actor-input.txt").write_text(info["prompt"])
    (out / "launch.json").write_text(json.dumps({"cmd": cmd, "env": env}, indent=1))
    # The login is a link to the operator's file, made only for the run and removed after it. Never copied or read.
    auth = home / "auth.json"
    os.symlink(os.environ.get("CODEX_AUTH", os.path.expanduser("~/.codex/auth.json")), auth)
    started = time.monotonic()
    try:
        with (out / "events.jsonl").open("w") as so, (out / "stderr.txt").open("w") as se:
            try:
                rc = subprocess.run(cmd, cwd=cwd, env=env, stdout=so, stderr=se, stdin=subprocess.DEVNULL,
                                    timeout=TIMEOUT_S).returncode
            except subprocess.TimeoutExpired:
                rc = "timeout"
    finally:
        if auth.is_symlink():
            auth.unlink()
    wall = round(time.monotonic() - started, 1)
    (out / "status.json").write_text(json.dumps({"case": cid, "run": label, "rc": rc, "wall_seconds": wall,
                                                 "model": MODEL, "effort": EFFORT, "cwd": cwd,
                                                 "codex_home": str(home), **collect(info, out)}))
    print("CASE", cid, label, rc, wall, flush=True)


def main() -> None:
    if len(sys.argv) != 5:
        raise SystemExit(__doc__)
    template, work_root = Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve()
    ids, label = sys.argv[3].split(","), sys.argv[4]
    unknown = [c for c in ids if c not in {e["id"] for e in EVALS}]
    if unknown:
        raise SystemExit(f"unknown case ids: {unknown}")
    if work_root == CHECKOUT or CHECKOUT in work_root.parents:
        raise SystemExit("work-root must be outside the checkout")
    deps = Path(os.environ.get("DEPS_DIR", work_root / "deps/node_modules")).resolve()
    for need in ("vitest", "typescript", ".bin/vitest", ".bin/tsc"):
        if not (deps / need).exists():
            raise SystemExit(f"missing {deps / need}: see README, dependency directory")
    if not os.environ.get("PREPARE_ONLY") and not (template / "config.toml").is_file():
        raise SystemExit(f"{template} is not a prepared template CODEX_HOME: see README")
    with ThreadPoolExecutor(1 if os.environ.get("DRY_SANDBOX") else 3) as pool:
        for f in [pool.submit(one, c, label, template, work_root, deps) for c in ids]:
            f.result()


if __name__ == "__main__":
    main()

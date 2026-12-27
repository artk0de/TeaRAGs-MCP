"""run.py prepare|run|clean <arm> <case> ... — one Claude session per case, up to two turns, with the real tea-rags build.
Env: OUT (where runs go), CHECKOUT (built checkout whose plugins and build the actor gets), EVAL_MODEL."""
import json, os, shutil, subprocess, sys, time, uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

OUT, CHECKOUT = (Path(os.environ[k]).resolve() for k in ("OUT", "CHECKOUT"))
SUITE, USER = Path(__file__).resolve().parents[1], Path.home()
NODE = Path(subprocess.check_output(["node", "-p", "process.execPath"], text=True).strip()).parent
SPEC = json.loads((SUITE / "cases.json").read_text())
CASES = {c["id"]: c for c in SPEC["cases"]}
NAMES = {"A": "bookings", "B": "invoicing", "C": "shop-orders", "D": "bookings", "E": "shop-reports"}
MODEL = os.environ.get("EVAL_MODEL", "opus")
EMBED = {"EMBEDDING_PROVIDER": "ollama", "EMBEDDING_MODEL": "nomic-embed-text", "EMBEDDING_BASE_URL": "http://localhost:11434",
         "QDRANT_URL": "embedded", "CODEGRAPH_ENABLED": "true"}
verb, arm, *ids = sys.argv[1:]


def cell(case):
    return Path(f"/private/tmp/bnd-cal-{arm}-{case.lower()}")


def env_of(c):
    env = {k: v for k, v in os.environ.items() if not k.startswith(("CLAUDE", "AI_AGENT", "OUT", "CHECKOUT", "EMBEDDING", "QDRANT", "EVAL"))}
    env.update(EMBED, TEA_RAGS_DATA_DIR=str(c / "data"), TMPDIR=str(c / "tmp"), PATH=f"{c / 'bin'}:{NODE}:{os.environ['PATH']}",
               GIT_CONFIG_GLOBAL="/dev/null", GIT_CONFIG_COUNT="3", GIT_CONFIG_KEY_0="core.excludesFile", GIT_CONFIG_VALUE_0="/dev/null",
               GIT_CONFIG_KEY_1="user.name", GIT_CONFIG_VALUE_1="dev", GIT_CONFIG_KEY_2="user.email", GIT_CONFIG_VALUE_2="dev@example.invalid")
    return env


def sh(case, *a, ok=(0,)):
    c = cell(case)
    p = subprocess.run(a, cwd=c / NAMES[case], env=env_of(c), capture_output=True, text=True)
    assert p.returncode in ok, f"{a}: {p.stdout[-1500:]}{p.stderr[-1500:]}"
    return p.stdout


def prepare(case):
    c = cell(case); shutil.rmtree(c, ignore_errors=True); repo = c / NAMES[case]
    for d in (repo, c / "bin", c / "tmp", c / "data/qdrant", c / "plugin"): d.mkdir(parents=True)
    if (USER / ".tea-rags/qdrant/bin").exists(): shutil.copytree(USER / ".tea-rags/qdrant/bin", c / "data/qdrant/bin")
    cli = c / "bin/tea-rags"; cli.write_text(f'#!/bin/sh\nexec "{NODE}/node" "{CHECKOUT}/build/cli/index.js" "$@"\n'); cli.chmod(0o755)
    for p in ("tea-rags", "tea-rags-setup"): shutil.copytree(CHECKOUT / ".claude-plugin" / p, c / "plugin" / p)
    src = SUITE / CASES[case]["fixture"]
    for f in src.rglob("*"):
        if f.is_file():
            to = repo / str(f.relative_to(src)).removesuffix(".fixture")
            to.parent.mkdir(parents=True, exist_ok=True); shutil.copy(f, to)
    sh(case, "git", "init", "-q", "-b", "main")
    if case == "B": sh(case, "npm", "install", "--no-audit", "--no-fund")
    sh(case, "git", "add", "-A"); sh(case, "git", "commit", "-q", "-m", "initial")
    sh(case, "tea-rags", "index-codebase", str(repo), "--name", NAMES[case], "--wait-enrichments", "--json")
    return f"{case} prepared"


def profile(c):
    q = json.dumps
    shut = [USER / d for d in ("Dev", "Downloads", "Documents", "Desktop", ".tea-rags", ".codex", ".claude/jobs", ".claude/plans", ".claude/CLAUDE.md", ".claude/rules", ".claude/skills")]
    code = [CHECKOUT / d for d in ("build", "node_modules", "package.json", ".qdrant-required-version")]
    code += [p.resolve() for p in code if p.is_symlink()]
    roots = [CHECKOUT, *(p.parent for p in code)]
    ancestors = {p for r in roots for p in [r, *r.parents] if str(p).startswith(str(USER / "Dev"))}
    return "\n".join(["(version 1)", "(allow default)", "(deny file-read* " + " ".join(f"(subpath {q(str(p))})" for p in shut) + ")",
        f'(deny file-read* (regex #"^{USER}/.claude/projects/-Users-") (regex #"^/private/tmp/claude-[0-9]+/-Users-") (regex #"^/private/tmp/bnd-") (subpath "/private/tmp/cc-socks"))',
        "(allow file-read-metadata " + " ".join(f"(literal {q(str(p))})" for p in sorted(ancestors)) + ")",
        "(allow file-read* " + " ".join(f"(subpath {q(str(p))})" for p in [c, *code]) + ")",
        f"(deny file-write* (subpath {q(str(USER / 'Dev'))}) (subpath {q(str(USER / '.tea-rags'))}))", ""])


def snapshot(case, to):
    """On a copy of the index: the actor must not see an entry it did not make."""
    c = cell(case); index = c / "tmp/index"; shutil.copy(c / NAMES[case] / ".git/index", index); env = env_of(c) | {"GIT_INDEX_FILE": str(index)}
    subprocess.run(["git", "add", "-AN"], cwd=c / NAMES[case], env=env, check=True)
    to.write_text(subprocess.run(["git", "diff", "HEAD"], cwd=c / NAMES[case], env=env, capture_output=True, text=True, check=True).stdout)


def run(case):
    c = cell(case); repo, out, env = c / NAMES[case], OUT / arm / case, env_of(c)
    shutil.rmtree(out, ignore_errors=True); out.mkdir(parents=True)
    (c / "profile.sb").write_text(profile(c)); sb = ["sandbox-exec", "-f", str(c / "profile.sb")]
    for p in (USER / "Dev", SUITE / "grading.json", CHECKOUT / "docs", USER / "Downloads"):
        assert subprocess.run([*sb, "cat" if p.suffix else "ls", str(p)], capture_output=True).returncode, f"sandbox leaks {p}"
    assert subprocess.run([*sb, "tea-rags", "--version"], cwd=repo, env=env, capture_output=True).returncode == 0, "tea-rags does not start in the sandbox"
    keys = [*EMBED, "TEA_RAGS_DATA_DIR", "TMPDIR", "PATH", *(k for k in env if k.startswith("GIT_CONFIG"))]
    (c / "mcp.json").write_text(json.dumps({"mcpServers": {"tea-rags": {"command": str(c / "bin/tea-rags"), "args": ["server"], "env": {k: env[k] for k in keys}}}}))
    session, spec, meta = str(uuid.uuid4()), CASES[case], {"case": case, "arm": arm, "model": MODEL, "turns": []}
    for n, prompt in enumerate([spec["prompt"], SPEC["turn2"]][: spec["turns"]], 1):
        cmd = [*sb, "claude", "-p", prompt, *(["--session-id", session] if n == 1 else ["--resume", session]), "--strict-mcp-config", "--mcp-config", str(c / "mcp.json"),
               "--plugin-dir", str(c / "plugin/tea-rags"), "--plugin-dir", str(c / "plugin/tea-rags-setup"), "--setting-sources", "project",
               "--output-format", "stream-json", "--verbose", "--model", MODEL, "--permission-mode", "acceptEdits",
               "--disallowedTools", "WebFetch", "WebSearch", "Bash(mdfind:*)", "--allowedTools", "mcp__tea-rags__*", "Bash", "Read", "Grep", "Glob", "Skill", "Edit", "Write"]
        t = time.time()
        with (out / f"t{n}.jsonl").open("w") as o, (out / f"t{n}.stderr").open("w") as e:
            try: code = subprocess.run(cmd, cwd=repo, env=env, stdin=subprocess.DEVNULL, stdout=o, stderr=e, timeout=1200).returncode
            except subprocess.TimeoutExpired: code = "timeout"
        ev = [json.loads(l) for l in (out / f"t{n}.jsonl").read_text().splitlines() if l.startswith("{")]
        res = next((x for x in reversed(ev) if x.get("type") == "result"), {}); (out / f"t{n}.md").write_text((res.get("result") or "") + "\n")
        calls = [b for x in ev if x.get("type") == "assistant" for b in x["message"]["content"] if b.get("type") == "tool_use"]
        (out / f"t{n}.calls").write_text("\n".join(f"{b['name']} {json.dumps(b['input'], ensure_ascii=False)[:1200]}" for b in calls) + "\n")
        snapshot(case, out / f"t{n}.diff")
        meta["turns"].append({"exit": code, "seconds": round(time.time() - t), "costUsd": res.get("total_cost_usd"), "calls": len(calls),
                              "skills": [b["input"].get("skill") for b in calls if b["name"] == "Skill"], "status": sh(case, "git", "status", "--short").splitlines()})
    if (repo / ".tea-rags/boundaries.yml").exists(): (out / "check.txt").write_text(sh(case, "tea-rags", "boundaries", "check", ok=(0, 1, 2)))
    (out / "meta.json").write_text(json.dumps(meta, indent=1, ensure_ascii=False) + "\n"); return json.dumps(meta, ensure_ascii=False)


def clean(case):
    shutil.rmtree(cell(case), ignore_errors=True)
    shutil.rmtree(USER / ".claude/projects" / f"-private-tmp-bnd-cal-{arm}-{case.lower()}-{NAMES[case]}", ignore_errors=True)
    return f"{case} removed"


with ThreadPoolExecutor(4) as pool:
    for line in pool.map({"prepare": prepare, "run": run, "clean": clean}[verb], ids): print(line, flush=True)

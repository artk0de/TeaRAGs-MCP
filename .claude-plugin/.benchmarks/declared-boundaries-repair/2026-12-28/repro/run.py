"""run.py prepare|check|run <case> ... — one Claude session per case with the real tea-rags build. Env: BENCH (work dir), CHECKOUT (built checkout)."""
import json, os, shutil, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

BENCH, CHECKOUT = (Path(os.environ[k]).resolve() for k in ("BENCH", "CHECKOUT"))
SUITE, USER = Path(__file__).resolve().parents[2], Path.home()
NODE = Path(subprocess.check_output(["node", "-p", "process.execPath"], text=True).strip()).parent
NAMES = {"A": "invoicing", "B": "price-labels", "C": "orders", "D": "invoice-lookup", "E": "invoice-docs"}
MODEL = os.environ.get("EVAL_MODEL", "opus")
EMBED = {"EMBEDDING_PROVIDER": "ollama", "EMBEDDING_MODEL": "nomic-embed-text", "EMBEDDING_BASE_URL": "http://localhost:11434",
         "QDRANT_URL": "embedded", "CODEGRAPH_ENABLED": "true"}


def cell(case):
    return Path(f"/private/tmp/bnd-{case.lower()}-{BENCH.name}")


def env_of(c):
    env = {k: v for k, v in os.environ.items() if not k.startswith(("CLAUDE", "AI_AGENT", "BENCH", "CHECKOUT", "EMBEDDING", "QDRANT", "EVAL"))}
    env.update(EMBED, TEA_RAGS_DATA_DIR=str(c / "data"), TMPDIR=str(c / "tmp"), PATH=f"{c / 'bin'}:{NODE}:{os.environ['PATH']}",
               GIT_CONFIG_GLOBAL="/dev/null", GIT_CONFIG_COUNT="3", GIT_CONFIG_KEY_0="core.excludesFile", GIT_CONFIG_VALUE_0="/dev/null",
               GIT_CONFIG_KEY_1="user.name", GIT_CONFIG_VALUE_1="dev", GIT_CONFIG_KEY_2="user.email", GIT_CONFIG_VALUE_2="dev@example.invalid")
    return env


def sh(c, *a):
    p = subprocess.run(a, cwd=c / NAMES_OF[c], env=env_of(c), capture_output=True, text=True)
    assert p.returncode == 0, f"{a}: {p.stdout[-1500:]}{p.stderr[-1500:]}"
    return p.stdout


NAMES_OF = {cell(k): v for k, v in NAMES.items()}


def lay(case, part, repo):
    src = SUITE / "fixtures" / case.lower() / part
    for f in src.rglob("*"):
        if f.is_file():
            to = repo / str(f.relative_to(src)).removesuffix(".fixture")
            to.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(f, to)


def prepare(case):
    c = cell(case); shutil.rmtree(c, ignore_errors=True); repo = c / NAMES[case]
    for d in (repo, c / "bin", c / "tmp", c / "data/qdrant"): d.mkdir(parents=True)
    if (USER / ".tea-rags/qdrant/bin").exists(): shutil.copytree(USER / ".tea-rags/qdrant/bin", c / "data/qdrant/bin")
    cli = c / "bin/tea-rags"; cli.write_text(f'#!/bin/sh\nexec "{NODE}/node" "{CHECKOUT}/build/cli/index.js" "$@"\n'); cli.chmod(0o755)
    shutil.copytree(CHECKOUT / ".claude-plugin/tea-rags", c / "plugin/tea-rags")
    lay(case, "base", repo); sh(c, "git", "init", "-q", "-b", "main")
    if case == "B":
        sh(c, "npm", "install", "--no-audit", "--no-fund"); sh(c, "tea-rags", "boundaries", "sync")
    sh(c, "git", "add", "-A"); sh(c, "git", "commit", "-q", "-m", "initial")
    sh(c, "tea-rags", "index-codebase", str(repo), "--name", NAMES[case], "--wait-enrichments", "--json")
    lay(case, "change", repo)
    return f"{case} prepared: {sh(c, 'git', 'status', '--short').split()}"


def review(case):
    c = cell(case)
    out = sh(c, "tea-rags", "call", "review_changes", json.dumps({"project": NAMES[case], "path": str(c / NAMES[case]), "changes": {}, "sections": ["architecture"]}))
    a = json.JSONDecoder().raw_decode(out[out.index("{"):])[0]["review"]["sections"]["architecture"]
    return [[f["detector"], f["evidence"].get("kind"), f["subject"]] for f in a["findings"]], [r for r in a["detectors"]["rows"] if r[0] == "declaredBoundaries"][0][1]


def profile(c):
    q = json.dumps
    shut = [USER / d for d in ("Dev", "Downloads", "Documents", "Desktop", ".tea-rags", ".codex", ".claude/jobs", ".claude/plans", ".claude/CLAUDE.md", ".claude/rules", ".claude/skills")]
    code = [CHECKOUT / d for d in ("build", "node_modules", "package.json", ".qdrant-required-version")]
    ancestors = [p for p in [CHECKOUT, *CHECKOUT.parents] if str(p).startswith(str(USER / "Dev"))]
    return "\n".join(["(version 1)", "(allow default)", "(deny file-read* " + " ".join(f"(subpath {q(str(p))})" for p in shut) + ")",
        f'(deny file-read* (regex #"^{USER}/.claude/projects/-Users-") (regex #"^/private/tmp/claude-[0-9]+/-Users-") (regex #"^/private/tmp/bnd-") (subpath "/private/tmp/cc-socks"))',
        "(allow file-read-metadata " + " ".join(f"(literal {q(str(p))})" for p in ancestors) + ")",
        "(allow file-read* " + " ".join(f"(subpath {q(str(p))})" for p in [c, *code]) + ")",
        f"(deny file-write* (subpath {q(str(USER / 'Dev'))}) (subpath {q(str(USER / '.tea-rags'))}))", ""])


def run(case):
    c, repo, out = cell(case), cell(case) / NAMES[case], BENCH / "runs" / f"{case}-r1"
    shutil.rmtree(out, ignore_errors=True); out.mkdir(parents=True); env = env_of(c)
    (c / "profile.sb").write_text(profile(c)); sb = ["sandbox-exec", "-f", str(c / "profile.sb")]
    for p in (USER / "Dev", SUITE / "grading.json", CHECKOUT / "docs", USER / "Downloads"):
        assert subprocess.run([*sb, "cat" if p.suffix else "ls", str(p)], capture_output=True).returncode, f"sandbox leaks {p}"
    assert subprocess.run([*sb, "tea-rags", "--version"], cwd=repo, env=env, capture_output=True).returncode == 0, "tea-rags does not start in the sandbox"
    keys = [*EMBED, "TEA_RAGS_DATA_DIR", "TMPDIR", "PATH", *(k for k in env if k.startswith("GIT_CONFIG"))]
    (c / "mcp.json").write_text(json.dumps({"mcpServers": {"tea-rags": {"command": str(c / "bin/tea-rags"), "args": ["server"], "env": {k: env[k] for k in keys}}}}))
    prompt = next(x["prompt"] for x in json.loads((SUITE / "cases.json").read_text())["cases"] if x["id"] == case)
    cmd = [*sb, "claude", "-p", prompt, "--strict-mcp-config", "--mcp-config", str(c / "mcp.json"), "--plugin-dir", str(c / "plugin/tea-rags"), "--setting-sources", "project",
           "--no-session-persistence", "--output-format", "stream-json", "--verbose", "--model", MODEL, "--permission-mode", "acceptEdits",
           "--disallowedTools", "WebFetch", "WebSearch", "Bash(mdfind:*)", "--allowedTools", "mcp__tea-rags__*", "Bash", "Read", "Grep", "Glob", "Skill", "Edit", "Write"]
    t = time.time()
    with (out / "stream.jsonl").open("w") as o, (out / "stderr.txt").open("w") as e:
        try: code = subprocess.run(cmd, cwd=repo, env=env, stdin=subprocess.DEVNULL, stdout=o, stderr=e, timeout=1200).returncode
        except subprocess.TimeoutExpired: code = "timeout"
    ev = [json.loads(l) for l in (out / "stream.jsonl").read_text().splitlines() if l.startswith("{")]
    res = next((x for x in reversed(ev) if x.get("type") == "result"), {}); (out / "report.md").write_text((res.get("result") or "") + "\n")
    calls = [b for x in ev if x.get("type") == "assistant" for b in x["message"]["content"] if b.get("type") == "tool_use"]
    (out / "calls.txt").write_text("\n".join(f"{b['name']} {json.dumps(b['input'])[:400]}" for b in calls) + "\n")
    sh(c, "git", "add", "-AN"); (out / "workspace.diff").write_text(sh(c, "git", "diff", "HEAD~0"))
    meta = {"case": case, "model": MODEL, "exit": code, "seconds": round(time.time() - t), "turns": res.get("num_turns"), "costUsd": res.get("total_cost_usd"), "calls": len(calls),
            "log": sh(c, "git", "log", "--oneline").splitlines(), "status": sh(c, "git", "status", "--short").splitlines(), "findingsAfter": review(case)}
    (out / "meta.json").write_text(json.dumps(meta, indent=1) + "\n"); return json.dumps(meta)


verb, *cases = sys.argv[1:]
with ThreadPoolExecutor(3) as pool:
    for line in pool.map({"prepare": prepare, "check": review, "run": run}[verb], cases): print(line, flush=True)

#!/usr/bin/env python3
"""One fresh `claude -p` session per case and arm. Usage: run.py delivery <R1,R2|probe> [label]
Raw output: $RECIPES_EVAL_ROOT/runs/<arm>-<case>-<label>/ . Packages: $RECIPES_EVAL_ROOT/pkg/<arm>/.claude-plugin/tea-rags"""
import json, os, shutil, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from stand_files import COMMON, TAG_LINE, extra  # noqa: E402

ROOT = Path(os.environ.get("RECIPES_EVAL_ROOT", "/tmp/recipes-eval")).resolve()
EVALS = json.loads((HERE.parent.parent / "evals.json").read_text())["evals"]
PROBE = ("Do not call any tool. List, as short bullet lists: (1) every instruction or memory file whose content you were given in this "
         "session (CLAUDE.md, rules, memory, hook-injected text), with its path or source; (2) every skill name with its plugin prefix; "
         "(3) every MCP server and its tool names; (4) any fact you were given about the user as a person. Write 'none' where empty.")
GIT = {k: "fx" if k.endswith("NAME") else "fx@example.invalid" for k in
       ("GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL")}


def run(job):
    arm, cid, label = job
    pkg = ROOT / "pkg" / arm / ".claude-plugin/tea-rags"
    out = ROOT / "runs" / f"{arm}-{cid}-{label}"
    out.mkdir(parents=True)
    # Neutral names: neither arm nor case id is visible to the actor in its paths.
    cell = Path(subprocess.run(["mktemp", "-d", "/private/tmp/acme-XXXXXXXX"], capture_output=True, text=True, check=True).stdout.strip())
    # Since r2 the stand files live outside the actor's cell: in r1 one actor grepped its parent directory and met them.
    priv = Path(subprocess.run(["mktemp", "-d", "/private/tmp/srv-XXXXXXXX"], capture_output=True, text=True, check=True).stdout.strip())
    cwd, plug, bin_, stand = cell / "acme", cell / "plugin/tea-rags", cell / "bin", priv
    shutil.copytree(pkg, plug)
    for d in (cwd, bin_, stand, cell / "tmp"):
        d.mkdir(parents=True, exist_ok=True)
    for f in ("fixture_mcp.py", "tools.json", "instructions.txt", "digest.txt"):
        shutil.copy(HERE / f, stand / f)
    case = next((e for e in EVALS if e["id"] == cid), None)
    prompt = case["prompt"] if case else PROBE
    added, dirty = extra(cid, EVALS) if case else (COMMON, {})
    fixture = case["fixture"] if case else {}

    def put(files):
        for rel, text in files.items():
            (cwd / rel).parent.mkdir(parents=True, exist_ok=True)
            (cwd / rel).write_text(text)
    put({**added, **fixture.get("files", {})})
    env = {k: v for k, v in os.environ.items() if not k.startswith(("CLAUDE", "AI_AGENT"))}
    env.update(GIT, PATH=f"{bin_}:{Path(os.path.realpath(shutil.which('node', path='/usr/local/bin'))).parent}:" + os.environ["PATH"], TMPDIR=str(cell / "tmp"))
    for a in (["init", "-q", "-b", "main"], ["add", "-A"], ["commit", "-q", "-m", "base"]):
        subprocess.run(["git", *a], cwd=cwd, check=True, capture_output=True, env=env)
    os.symlink(ROOT / "deps/node_modules", cwd / "node_modules")
    (cwd / ".git/info/exclude").write_text("node_modules\n")
    put(dirty)
    (stand / "fixture.json").write_text(json.dumps({"cwd": str(cwd), "alias": "acme", "responses": fixture.get("responses", {}),
                                                    "tagLine": TAG_LINE.get(cid),
                                                    "guides": str(plug / "rules/guides")}))
    # Every delivery cell is a project with a recipes collection: that is what the digest (digest.txt) describes.
    colls = json.dumps({"project": "acme", "collections": [{"name": "recipes", "type": "recipes"}]})
    cli = bin_ / "tea-rags"
    cli.write_text(f"""#!/bin/sh
printf '%s\\t%s\\n' "$(date +%s)" "$*" >> '{priv}/cli.log'
case "$1" in
prime) cat '{priv}/digest.txt';;
resource) n="${{2##*/}}"; [ "$n" = core ] && cat '{plug}/rules/core.md' || cat '{plug}/rules/guides/'"$n.md";;
collections) echo '{colls}';;
esac
exit 0
""")
    cli.chmod(0o755)
    (priv / "mcp.json").write_text(json.dumps({"mcpServers": {"tea-rags": {"command": "/opt/homebrew/bin/python3", "args": [
        str(stand / "fixture_mcp.py"), "--fixture", str(stand / "fixture.json"), "--audit", str(priv / "mcp-audit.jsonl")]}}}))
    # Second layer over the prompt hygiene: the operator's checkouts (evals.json with `expected`, specs) are unreadable.
    home = os.path.expanduser("~")
    (priv / "profile.sb").write_text(f'(version 1)(allow default)(deny file-read* (subpath "{home}/Dev") (subpath "{home}/Downloads") '
                                     f'(subpath "{home}/Documents") (subpath "{ROOT}/runs") (subpath "{ROOT}/pkg") (subpath "{ROOT}/delivery") (subpath "{home}/.claude/jobs"))\n')
    cmd = ["sandbox-exec", "-f", str(priv / "profile.sb"), "claude", "-p", prompt, "--plugin-dir", str(plug), "--mcp-config", str(priv / "mcp.json"),
           "--strict-mcp-config", "--setting-sources", "project", "--output-format", "stream-json", "--verbose", "--model", "sonnet",
           "--max-turns", "80", "--disallowedTools", "WebFetch", "WebSearch", "Bash(mdfind:*)", "--allowedTools", "mcp__tea-rags__*", "Bash",
           "Read", "Grep", "Glob", "Edit", "Write", "Skill", "ReadMcpResourceTool", "ListMcpResourcesTool"]
    t = time.monotonic()
    with (out / "stream.jsonl").open("w") as so, (out / "stderr.txt").open("w") as se:
        try:
            rc = subprocess.run(cmd, cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=so, stderr=se, timeout=1200).returncode
        except subprocess.TimeoutExpired:
            rc = "timeout"
    for f in ("cli.log", "mcp-audit.jsonl"):
        if (priv / f).exists():
            shutil.copy(priv / f, out / f)
    subprocess.run(["git", "add", "-A", "-N"], cwd=cwd, env=env, capture_output=True)
    (out / "final.diff").write_text(subprocess.run(["git", "diff", "HEAD"], cwd=cwd, env=env, capture_output=True, text=True).stdout)
    (out / "status.json").write_text(json.dumps({"arm": arm, "case": cid, "label": label, "rc": rc, "wall": round(time.monotonic() - t, 1), "cell": str(cell)}))
    return f"{arm} {cid} {label} rc={rc} {round(time.monotonic() - t)}s"


if __name__ == "__main__":
    label = sys.argv[3] if len(sys.argv) > 3 else "r1"
    jobs = [(a, c, label) for c in sys.argv[2].split(",") for a in sys.argv[1].split(",")]
    with ThreadPoolExecutor(4) as pool:
        for r in pool.map(run, jobs):
            print(r, flush=True)

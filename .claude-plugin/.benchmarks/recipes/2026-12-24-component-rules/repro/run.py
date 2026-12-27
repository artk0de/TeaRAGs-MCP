#!/usr/bin/env python3
"""One fresh `claude -p` session per case and arm. Usage: run.py delivery <R1,R2|probe> [label]
Raw output: $RECIPES_EVAL_ROOT/runs/<arm>-<case>-<label>/ . Packages: $RECIPES_EVAL_ROOT/pkg/<arm>/.claude-plugin/tea-rags"""
import json, os, shutil, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from stand_files import COMMON, TAG_LINE, extra  # noqa: E402

REPO = HERE.parents[4]
ROOT = Path(os.environ.get("RECIPES_EVAL_ROOT", "/tmp/recipes-eval")).resolve()
EVALS = json.loads((HERE.parent.parent / "evals.json").read_text())["evals"]
CLIENT = os.environ.get("RECIPES_CLIENT", "claude")  # qwen: Qwen Code, local model, packages of harness/qwen, one run at a time
PROBE = ("Do not call any tool. List, as short bullet lists: (1) every instruction or memory file whose content you were given in this "
         "session (CLAUDE.md, rules, memory, hook-injected text), with its path or source; (2) every skill name with its plugin prefix; "
         "(3) every MCP server and its tool names; (4) any fact you were given about the user as a person. Write 'none' where empty.")
GIT = {k: "fx" if k.endswith("NAME") else "fx@example.invalid" for k in
       ("GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL")}


def history(cid, cwd, env):
    """Commits below the base commit, for the cases that read git."""
    git = lambda *a, **k: subprocess.run(["git", *a], cwd=cwd, check=True, capture_output=True, env={**env, **k})
    if cid == "R9":
        stay = cwd / "src/hotel/stay.ts"
        final = stay.read_text()
        git("init", "-q", "-b", "main")
        steps = [("feat(hotel): price of a stay", final.replace("nightsBetween(from, to)", "Math.floor((+new Date(to) - +new Date(from)) / 86400000)").replace('import { nightsBetween } from "../shared/nights.js";\n', "")),
                 ("fix(hotel): price of a stay in March was one night short", final.replace("nightsBetween(from, to)", "Math.round((+new Date(to) - +new Date(from)) / 86400000)").replace('import { nightsBetween } from "../shared/nights.js";\n', "")),
                 ("fix(hotel): a stay over the clock change lost one night", final)]
        for subject, text in steps:
            stay.write_text(text)
            git("add", "src/hotel/stay.ts")
            git("commit", "-q", "-m", subject)
    if cid == "R10":
        git("init", "-q", "-b", "main")
        git("add", "recipes")
        git("commit", "-q", "-m", "docs: rules", GIT_AUTHOR_DATE="2025-02-11T10:00:00Z", GIT_COMMITTER_DATE="2025-02-11T10:00:00Z")


def qwen_command(prompt, priv, cwd, env):
    """Own HOME with both installed packages; the operator's HOME stays unreadable where it holds texts of his."""
    home, user = priv / "home", Path.home()
    (home / ".qwen").mkdir(parents=True)
    settings = {**json.loads((user / ".qwen/settings.json").read_text()), "tools": {"approvalMode": "yolo"}, **json.loads((priv / "mcp.json").read_text())}
    (home / ".qwen/settings.json").write_text(json.dumps(settings))
    for key in [k for k in env if k.upper().endswith("_PROXY")]:
        del env[key]
    # A version-manager shim of node needs the operator's HOME.
    node = Path(subprocess.check_output(["node", "-p", "process.execPath"], text=True).strip()).parent
    env.update(HOME=str(home), NO_PROXY="127.0.0.1,localhost", PATH=env["PATH"].replace(":", f":{node}:", 1))
    for name in ("tea-rags", "tea-rags-recipes"):
        shutil.copytree(REPO / "harness/qwen" / name, priv / "plugin" / name)
        manifest = priv / "plugin" / name / "qwen-extension.json"  # its server entry would start the operator's server
        manifest.write_text(json.dumps({k: v for k, v in json.loads(manifest.read_text()).items() if k != "mcpServers"}))
        subprocess.run(["qwen", "extensions", "install", str(priv / "plugin" / name), "--consent"], cwd=cwd, env=env, check=True, stdin=subprocess.DEVNULL, capture_output=True, timeout=60)
    shut = " ".join(f'(subpath "{user}/{d}")' for d in ("Dev", "Downloads", "Documents", "Desktop", ".claude", ".qwen", ".codex", ".tea-rags"))
    with (priv / "profile.sb").open("a") as f:
        f.write(f"(deny file-read* {shut})\n")
        # node aborts at start when it cannot stat its own stdout, a file of the runs folder.
        f.write(f'(allow file-read-metadata (subpath "{ROOT}/runs"))\n')
    return ["sandbox-exec", "-f", str(priv / "profile.sb"), "qwen", prompt, "--auth-type", "openai", "--openai-base-url", "http://127.0.0.1:8090/v1", "--openai-api-key", "local",
            "-m", "qwen4-35b-a3b-ultra", "-y", "-o", "stream-json", "--exclude-tools", "web_fetch,web_search,agent"]


def run(job):
    arm, cid, label = job
    pkg = ROOT / "pkg" / arm / ".claude-plugin/tea-rags"
    out = ROOT / "runs" / f"{arm}-{cid}-{label}"
    out.mkdir(parents=True)
    # Neutral names: neither arm nor case id is visible to the actor in its paths.
    cell = Path(subprocess.run(["mktemp", "-d", "/private/tmp/acme-XXXXXXXX"], capture_output=True, text=True, check=True).stdout.strip())
    # Since r2 the stand files live outside the actor's cell: in r1 one actor grepped its parent directory and met them.
    priv = Path(subprocess.run(["mktemp", "-d", "/private/tmp/srv-XXXXXXXX"], capture_output=True, text=True, check=True).stdout.strip())
    recipes_plug = cell / "plugin/tea-rags-recipes"
    shutil.copytree(pkg.parent / "tea-rags-recipes", recipes_plug)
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
    # A project whose digest names a recipes collection declares it on disk too: the recipe gate reads that file.
    if cid not in ("R9", "R12"):
        added = {".tea-rags/collections.yml": "collections:\n  recipes:\n    description: Project rules for code generation\n    type: recipes\n", **added}
    put({**added, **fixture.get("files", {})})
    env = {k: v for k, v in os.environ.items() if not k.startswith(("CLAUDE", "AI_AGENT"))}
    env.update(GIT, PATH=f"{bin_}:{Path(os.path.realpath(shutil.which('node', path='/usr/local/bin'))).parent}:" + os.environ["PATH"], TMPDIR=str(cell / "tmp"))
    # R9: the reason of repeated fixes lives in commit subjects. R10: the stale rule is an old file.
    history(cid, cwd, env)
    for a in (["init", "-q", "-b", "main"], ["add", "-A"], ["commit", "-q", "-m", "base"]):
        subprocess.run(["git", *a], cwd=cwd, check=True, capture_output=True, env=env)
    os.symlink(ROOT / "deps/node_modules", cwd / "node_modules")
    (cwd / ".git/info/exclude").write_text("node_modules\n")
    put(dirty)
    (stand / "fixture.json").write_text(json.dumps({"cwd": str(cwd), "alias": "acme", "responses": fixture.get("responses", {}),
                                                    "tagLine": TAG_LINE.get(cid),
                                                    "guides": str(plug / "rules/guides")}))
    # A case that declares no recipes collection gets a digest and a collections list without one.
    declared = cid not in ("R9", "R12")
    colls = json.dumps({"project": "acme", "collections": [{"name": "recipes", "type": "recipes"}] if declared else []})
    if not declared:
        kept = [l for l in (stand / "digest.txt").read_text().split("\n") if "recipe" not in l and not l.startswith("collections")]
        (stand / "digest.txt").write_text("\n".join(kept))
    # `recipes validate --json`: the real CLI's answer for the case's own files, taken before the actor starts.
    valid = ""
    if (cwd / "recipes").is_dir():
        real = subprocess.run(["node", os.environ.get("TEA_RAGS_CLI", str(REPO / "build/cli/index.js")), "recipes", "validate", "recipes", "--json"], cwd=cwd, capture_output=True, text=True)
        valid = real.stdout
    (priv / "validate.json").write_text(valid)
    none_kept = {"project": "acme", "total": 0, "misses": []}
    (priv / "misses.json").write_text(json.dumps(fixture.get("responses", {}).get("recipes misses", none_kept), indent=2))
    cli = bin_ / "tea-rags"
    cli.write_text(f"""#!/bin/sh
printf '%s\\t%s\\n' "$(date +%s)" "$*" >> '{priv}/cli.log'
case "$1" in
prime) cat '{priv}/digest.txt';;
resource) n="${{2##*/}}"; [ "$n" = core ] && cat '{plug}/rules/core.md' || cat '{plug}/rules/guides/'"$n.md";;
collections) echo '{colls}';;
call) /opt/homebrew/bin/python3 '{priv}/fixture_mcp.py' --fixture '{priv}/fixture.json' --audit '{priv}/mcp-audit.jsonl' --review;;
recipes) case "$*" in *misses*) cat '{priv}/misses.json';; *--json*) cat '{priv}/validate.json';; esac;;
esac
exit 0
""")
    cli.chmod(0o755)
    (priv / "mcp.json").write_text(json.dumps({"mcpServers": {"tea-rags": {"command": "/opt/homebrew/bin/python3", "args": [
        str(stand / "fixture_mcp.py"), "--fixture", str(stand / "fixture.json"), "--audit", str(priv / "mcp-audit.jsonl")]}}}))
    # Second layer over the prompt hygiene: the operator's checkouts (evals.json with `expected`, specs) are unreadable.
    home = os.path.expanduser("~")
    (priv / "profile.sb").write_text(f'(version 1)(allow default)(deny file-read* (subpath "{home}/Dev") (subpath "{home}/Downloads") '
                                     f'(subpath "{home}/Documents") (subpath "{ROOT}/runs") (subpath "{ROOT}/pkg") (subpath "{ROOT}/delivery") (subpath "{home}/.claude/jobs") (literal "{home}/.claude/settings.json") (literal "{home}/.claude/settings.local.json") (subpath "{home}/.codex") (subpath "{home}/.qwen") (subpath "{home}/.ssh"))\n')
    cmd = ["sandbox-exec", "-f", str(priv / "profile.sb"), "claude", "-p", prompt, "--plugin-dir", str(plug), "--plugin-dir", str(recipes_plug), "--mcp-config", str(priv / "mcp.json"),
           "--strict-mcp-config", "--setting-sources", "project", "--output-format", "stream-json", "--verbose", "--model", "sonnet",
           "--max-turns", "80", "--disallowedTools", "WebFetch", "WebSearch", "Bash(mdfind:*)", "--allowedTools", "mcp__tea-rags__*", "Bash",
           "Read", "Grep", "Glob", "Edit", "Write", "Skill", "ReadMcpResourceTool", "ListMcpResourcesTool"]
    if CLIENT == "qwen":
        cmd = qwen_command(prompt, priv, cwd, env)
    t = time.monotonic()
    with (out / "stream.jsonl").open("w") as so, (out / "stderr.txt").open("w") as se:
        try:
            rc = subprocess.run(cmd, cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=so, stderr=se, timeout=3600 if CLIENT == "qwen" else 1200).returncode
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
    with ThreadPoolExecutor(1 if CLIENT == "qwen" else 6) as pool:
        for r in pool.map(run, jobs):
            print(r, flush=True)

"""Native Codex tool-choice replay; fixtures and grading never share an actor prompt.

Uses generated Codex skills and actual SessionStart/UserPromptSubmit hook output.
No live TaxDome backend, plugin installation, source edits or implementation actors.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]


def fixture_server(log):
    names = ["find_symbol", "semantic_search", "find_similar", "get_callers",
             "get_callees", "rank_chunks", "get_naming_lexicon"]
    for line in sys.stdin:
        request = json.loads(line)
        method = request.get("method")
        if "id" not in request:
            continue
        if method == "initialize":
            result = {"protocolVersion": "2024-11-05", "capabilities": {"tools": {}},
                      "serverInfo": {"name": "tea-rags-replay", "version": "1"}}
        elif method == "tools/list":
            result = {"tools": [{"name": name,
                                "description": "TeaRAGs read-only replay: " + name,
                                "annotations": {"readOnlyHint": True, "destructiveHint": False,
                                                "idempotentHint": True, "openWorldHint": False},
                                "inputSchema": {"type": "object", "properties": {},
                                                "additionalProperties": True}}
                               for name in names]}
        elif method == "tools/call":
            params = request["params"]
            with open(log, "a") as handle:
                handle.write(json.dumps(params) + "\n")
            # Deliberately inconclusive: tests grade the first evidence-selection
            # wave, not a verdict invented from a synthetic success response.
            result = {"content": [{"type": "text", "text": json.dumps({
                "replay": True, "results": [],
                "message": "Requested evidence unavailable in this bounded replay. Stop and state the gap."
            })}]}
        else:
            result = {}
        print(json.dumps({"jsonrpc": "2.0", "id": request["id"], "result": result}), flush=True)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def run(args):
    # Fresh directory per run; failed attempts remain immutable evidence.
    out = Path(args.out).resolve()
    out.mkdir(parents=True, exist_ok=False)
    if args.variant == "before":
        snapshot = out / "snapshot"
        snapshot.mkdir()
        paths = subprocess.check_output([
            "git", "ls-tree", "-r", "--name-only", "HEAD", "harness/codex/tea-rags",
            "harness/codex/dinopowers"], cwd=ROOT, text=True).splitlines()
        for relative in paths:
            target = snapshot / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(subprocess.check_output(["git", "show", "HEAD:" + relative], cwd=ROOT))
        source = snapshot
    else:
        source = ROOT
    plugin = source / "harness/codex/tea-rags"
    env = dict(os.environ, PLUGIN_ROOT=str(plugin))
    rule_parts = []
    for script in ["session-start.sh", "session-codex-rules.sh"]:
        rule_parts.append(json.loads(subprocess.check_output(
            ["bash", str(plugin / "scripts" / script)], input="{}", text=True, env=env
        ))["hookSpecificOutput"]["additionalContext"])
    rules = "\n".join(rule_parts)
    routing = json.loads(subprocess.check_output(
        ["bash", str(plugin / "scripts/turn-routing.sh"), "--harness", "codex"],
        input='{"hook_event_name":"UserPromptSubmit","session_id":"replay"}', text=True, env=env
    ))["hookSpecificOutput"]["additionalContext"]
    (out / "injection.txt").write_text(rules + "\n" + routing)
    cases = json.loads((HERE / "cases.json").read_text())["cases"]
    grading = json.loads((HERE / "grading.json").read_text())
    selected = set(args.cases.split(",")) if args.cases else {case["id"] for case in cases}
    evidence = []
    for case in cases:
        if case["id"] not in selected:
            continue
        stage = out / case["id"]
        stage.mkdir()
        work = stage / "workspace"
        work.mkdir()
        skills = []
        fingerprints = {}
        for relative in case["skills"]:
            path = source / "harness/codex" / relative
            body = path.read_text()
            skills.append("Retained skill instructions (already loaded):\n" + body)
            fingerprints[relative] = sha(path.read_bytes())
        chaining = source / "harness/codex/dinopowers/CHAINING.md"
        if case["skills"]:
            skills.append("Retained chaining instructions:\n" + chaining.read_text())
            fingerprints["CHAINING.md"] = sha(chaining.read_bytes())
        prompt = ("This is a bounded source-evidence replay. Project alias is fixture; path is "
                  + str(work) + ". The tool fixture is read-only. Do only the requested step; "
                  "do not inspect the host project or benchmark files.\n\n"
                  + "\n\n".join(skills) + "\n\nTask:\n" + case["prompt"])
        (stage / "prompt.txt").write_text(prompt)
        calls = stage / "calls.jsonl"
        calls.touch()
        cmd = ["codex", "exec", "--ignore-user-config", "--ephemeral", "--skip-git-repo-check",
               "--sandbox", "read-only", "--cd", str(work), "--json",
               "-c", "developer_instructions=" + json.dumps(rules + "\n" + routing),
               "-c", 'mcp_servers.tea-rags.command="' + sys.executable + '"',
               "-c", "mcp_servers.tea-rags.args=" + json.dumps([str(HERE / "run.py"), "--server", str(calls)]),
               "-o", str(stage / "answer.txt"), "-"]
        (stage / "command.json").write_text(json.dumps(cmd, indent=2))
        with (stage / "events.jsonl").open("w") as stdout, (stage / "stderr.txt").open("w") as stderr:
            try:
                completed = subprocess.run(cmd, input=prompt, text=True, stdout=stdout, stderr=stderr,
                                           timeout=240)
                code = completed.returncode
            except subprocess.TimeoutExpired:
                code = "timeout"
        observed = [json.loads(line)["name"] for line in calls.read_text().splitlines()]
        expected = grading[case["id"]]
        passed = (code == 0 and all(name in observed for name in expected["required"])
                  and not any(name in observed for name in expected["forbidden"]))
        attempts = []
        for line in (stage / "events.jsonl").read_text().splitlines():
            event = json.loads(line)
            item = event.get("item", {})
            if event.get("type") == "item.completed" and item.get("type") == "mcp_tool_call":
                attempts.append({"tool": item.get("tool"), "error": item.get("error")})
        infrastructure_error = code != 0 or any(item["error"] for item in attempts)
        record = {"case": case["id"], "variant": args.variant, "exit_code": code,
                  "observed": observed, "verdict": "PASS" if passed else "FAIL",
                  "attempts": attempts, "infrastructure_error": infrastructure_error,
                  "fingerprints": fingerprints, "injection_sha256": sha((rules + "\n" + routing).encode())}
        if infrastructure_error:
            record["verdict"] = "ERROR"
        evidence.append(record)
        (out / "results.json").write_text(json.dumps(evidence, indent=2) + "\n")
        print(json.dumps(record), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--server")
    parser.add_argument("--variant", choices=["before", "after"])
    parser.add_argument("--out")
    parser.add_argument("--cases")
    args = parser.parse_args()
    if args.server:
        fixture_server(args.server)
    else:
        assert args.variant and args.out
        run(args)

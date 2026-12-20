#!/usr/bin/env python3
"""Summarise Codex runs of the collections arm: shell/MCP sequence (codex exec
--json events), native model responses and tokens (rollout token_count),
which SessionStart/turn hook contexts reached the rollout, the fixture MCP
audit, and the final plan.
Usage: trace_codex.py <runs-codex dir> [--json out.json]"""
import json
import sys
from pathlib import Path

MARKERS = {"core": "# tea-rags core", "digest": "# tea-rags digest — shop", "codex_rules": "Codex"}


def summarise(run: Path) -> dict:
    seq, final, usage = [], "", {}
    for line in (run / "events.jsonl").read_text().splitlines():
        try:
            ev = json.loads(line)
        except ValueError:
            continue
        it = ev.get("item", {})
        if ev.get("type") == "item.completed":
            if it.get("type") == "mcp_tool_call":
                a = {k: v for k, v in (it.get("arguments") or {}).items() if k not in ("project", "path")}
                seq.append(f"mcp:{it.get('tool')}({json.dumps(a, ensure_ascii=False)})")
            elif it.get("type") == "command_execution":
                cmd = it.get("command", "")
                for pre in ("/bin/zsh -lc ", "/bin/zsh -c ", "/bin/bash -lc ", "/bin/bash -c "):
                    if cmd.startswith(pre):
                        cmd = cmd[len(pre):]
                seq.append(f"sh:{cmd} [exit {it.get('exit_code')}]")
            elif it.get("type") == "agent_message":
                final = it.get("text", "")
        if ev.get("type") == "turn.completed":
            usage = ev.get("usage", {})
    responses, rollout_text = 0, ""
    for r in run.glob("rollout-*.jsonl"):
        rollout_text += r.read_text()
        for line in r.read_text().splitlines():
            e = json.loads(line)
            if e.get("type") == "event_msg" and e.get("payload", {}).get("type") == "token_count" \
                    and (e["payload"].get("info") or {}).get("last_token_usage"):
                responses += 1
    hooks = {k: (m in rollout_text) for k, m in MARKERS.items()}
    hooks["collections_skill_listed"] = "collections" in rollout_text and "sub-collections" in rollout_text
    audit = run / "fixture-tool-audit.jsonl"
    mcp_calls = len(audit.read_text().splitlines()) if audit.exists() else 0
    st = json.loads((run / "status.json").read_text())
    inp, cached = usage.get("input_tokens", 0), usage.get("cached_input_tokens", 0)
    return {"run": run.name, "rc": st["rc"], "wall_s": st["wall_seconds"], "responses": responses,
            "input": inp, "cached": cached, "fresh": inp - cached, "output": usage.get("output_tokens", 0),
            "reasoning": usage.get("reasoning_output_tokens", 0), "hooks": hooks, "fixture_mcp_calls": mcp_calls,
            "sequence": seq, "final": final}


root = Path(sys.argv[1])
rows = [summarise(d) for d in sorted(root.iterdir()) if (d / "status.json").exists()]
for r in rows:
    print(f"== {r['run']} rc={r['rc']} wall={r['wall_s']}s responses={r['responses']} in={r['input']} "
          f"cached={r['cached']} fresh={r['fresh']} out={r['output']} hooks={r['hooks']} mcp={r['fixture_mcp_calls']}")
    for s in r["sequence"]:
        print("  ", s[:220])
    if "--final" in sys.argv:
        print("   FINAL:", r["final"][:1500].replace("\n", " / "))
if "--json" in sys.argv:
    Path(sys.argv[sys.argv.index("--json") + 1]).write_text(json.dumps(rows, indent=1, ensure_ascii=False))

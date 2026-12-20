#!/usr/bin/env python3
"""Summarise Codex runs: tool/command sequence (codex exec --json events),
native model responses (rollout token_count events), tokens, wall time, and the
255yf core-hook cap probe: is the plugin's scripts/core.txt present VERBATIM
(un-elided) in a rollout message, and how long is it.
Usage: trace_codex.py <runs-codex dir> [--core <plugin>/scripts/core.txt] [--json out.json]"""
import json
import sys
from pathlib import Path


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
                if cmd.startswith("/bin/zsh -c "):
                    cmd = cmd[len("/bin/zsh -c "):]
                seq.append(f"sh:{cmd} [exit {it.get('exit_code')}]")
            elif it.get("type") == "agent_message":
                final = it.get("text", "")
        if ev.get("type") == "turn.completed":
            usage = ev.get("usage", {})
    responses, core_found = 0, False
    for r in run.glob("rollout-*.jsonl"):
        for line in r.read_text().splitlines():
            e = json.loads(line)
            if CORE and e.get("type") == "response_item" and e.get("payload", {}).get("type") == "message":
                text = "".join(c.get("text", "") for c in e["payload"].get("content") or [])
                core_found = core_found or CORE in text
            if e.get("type") == "event_msg" and e.get("payload", {}).get("type") == "token_count" \
                    and (e["payload"].get("info") or {}).get("last_token_usage"):
                responses += 1
    st = json.loads((run / "status.json").read_text())
    inp, cached = usage.get("input_tokens", 0), usage.get("cached_input_tokens", 0)
    return {"run": run.name, "rc": st["rc"], "wall_s": st["wall_seconds"], "responses": responses,
            "input": inp, "cached": cached, "fresh": inp - cached, "output": usage.get("output_tokens", 0),
            "reasoning": usage.get("reasoning_output_tokens", 0), "core_hook_verbatim": core_found,
            "core_chars": len(CORE), "sequence": seq, "final": final}


root = Path(sys.argv[1])
CORE = Path(sys.argv[sys.argv.index("--core") + 1]).read_text().strip() if "--core" in sys.argv else ""
rows = [summarise(d) for d in sorted(root.iterdir()) if (d / "status.json").exists()]
for r in rows:
    print(f"== {r['run']} rc={r['rc']} wall={r['wall_s']}s responses={r['responses']} in={r['input']} "
          f"cached={r['cached']} fresh={r['fresh']} out={r['output']} core={r['core_hook_verbatim']}")
    for s in r["sequence"]:
        print("  ", s[:260])
    print("   FINAL:", r["final"][:500].replace("\n", " / "))
if "--json" in sys.argv:
    Path(sys.argv[sys.argv.index("--json") + 1]).write_text(json.dumps(rows, indent=1, ensure_ascii=False))

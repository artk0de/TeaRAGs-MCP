#!/usr/bin/env python3
"""One line per tool call, the final message, the workspace diff and the token counts of each Codex run.

Usage: trace_codex.py <runs dir> [--json out.json]
Reads events.jsonl, the rollout, fixture-tool-audit.jsonl, workspace.diff and status.json of each run. Flags:
VOID-RESPONSE-REUSED (a model response id also seen in another run of the same directory: served from a cache, the
runs are not independent), STAND-ERROR (the fixture failed), INCOMPLETE (no completed turn).
"""
import json
import re
import sys
from pathlib import Path

ADDRESS = ("project", "path")


def jsonl(path: Path):
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        try:
            yield json.loads(line)
        except ValueError:
            continue


def shell(command: str) -> str:
    return re.sub(r"^/bin/(?:zsh|bash|sh) -l?c ", "", command)


def summarise(run: Path) -> dict:
    st = json.loads((run / "status.json").read_text()) if (run / "status.json").exists() else {}
    subs = [(st.get("cwd"), "."), (st.get("codex_home"), "$CODEX_HOME")]

    def short(text: str) -> str:
        for old, new in subs:
            if old:
                text = text.replace(old, new)
        return text

    calls, messages, usage, thread, completed = [], [], {}, None, False
    for ev in jsonl(run / "events.jsonl"):
        kind, item = ev.get("type"), ev.get("item") or {}
        if kind == "thread.started":
            thread = ev.get("thread_id")
        elif kind == "turn.completed":
            completed, usage = True, ev.get("usage", {})
        elif kind != "item.completed":
            continue
        elif item.get("type") == "mcp_tool_call":
            args = {k: v for k, v in (item.get("arguments") or {}).items() if k not in ADDRESS}
            name = item.get("tool") if item.get("server") == "tea-rags" else f"{item.get('server')}/{item.get('tool')}"
            failed = "" if item.get("status") == "completed" and not item.get("error") else f" [{item.get('status')}]"
            calls.append(f"mcp   {name} {short(json.dumps(args, ensure_ascii=False))}{failed}")
        elif item.get("type") == "command_execution":
            cmd, code = short(shell(item.get("command", ""))), item.get("exit_code")
            line = f"shell [exit {code}] {cmd[:600]}".replace("\n", " \\n ")
            if code != 0 or re.search(r"vitest|tsc|npm (run |t)|recipes validate", cmd):
                tail = (item.get("aggregated_output") or "").strip().splitlines()[-4:]
                line += "  -> " + short(" | ".join(tail))[:400]
            calls.append(line)
        elif item.get("type") == "file_change":
            changes = ", ".join(f"{c.get('kind')} {c.get('path')}" for c in item.get("changes") or [])
            calls.append(f"edit  {short(changes)} [{item.get('status')}]")
        elif item.get("type") == "web_search":
            calls.append(f"web   {item.get('query')}")
        elif item.get("type") == "agent_message":
            messages.append(item.get("text", ""))

    response_ids, per_response = [], []
    for rollout in sorted(run.glob("rollout-*.jsonl")):
        for e in jsonl(rollout):
            p = e.get("payload") if isinstance(e.get("payload"), dict) else {}
            if e.get("type") == "token_usage_record":
                response_ids.append((p or e).get("response_id"))
            if e.get("type") == "event_msg" and p.get("type") == "token_count":
                last = (p.get("info") or {}).get("last_token_usage")
                if last:
                    per_response.append([last.get("input_tokens", 0), last.get("cached_input_tokens", 0)])
    audit = list(jsonl(run / "fixture-tool-audit.jsonl"))
    flags = []
    if any("standError" in a for a in audit):
        flags.append("STAND-ERROR")
    if not completed:
        flags.append("INCOMPLETE")
    inp, cached = usage.get("input_tokens", 0), usage.get("cached_input_tokens", 0)
    diff = run / "workspace.diff"
    return {"run": run.name, "flags": flags, "rc": st.get("rc"), "wall_s": st.get("wall_seconds"), "thread": thread,
            "commits": st.get("commits"), "input": inp, "cached": cached, "fresh": inp - cached,
            "output": usage.get("output_tokens", 0), "reasoning": usage.get("reasoning_output_tokens", 0),
            "responses": len(per_response), "per_response_input_cached": per_response,
            "response_ids": [r for r in response_ids if r], "fixture_calls": [a["tool"] for a in audit],
            "calls": calls, "final": short(messages[-1]) if messages else "",
            "diff": diff.read_text() if diff.exists() else None}


def main() -> None:
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    root = Path(sys.argv[1])
    rows = [summarise(d) for d in sorted(root.iterdir()) if (d / "events.jsonl").exists()]
    seen = {}
    for r in rows:
        for rid in r["response_ids"]:
            seen.setdefault(rid, set()).add(r["run"])
    for r in rows:
        if any(len(seen[rid]) > 1 for rid in r["response_ids"]):
            r["flags"].append("VOID-RESPONSE-REUSED")
    for r in rows:
        print(f"== {r['run']} {' '.join(r['flags'])}\n   rc={r['rc']} wall={r['wall_s']}s thread={r['thread']} "
              f"commits={r['commits']} responses={r['responses']} in={r['input']} cached={r['cached']} "
              f"fresh={r['fresh']} out={r['output']} reasoning={r['reasoning']}")
        print(f"   input/cached per response: {' '.join(f'{i}/{c}' for i, c in r['per_response_input_cached'])}")
        print(f"   fixture audit: {', '.join(r['fixture_calls']) or '-'}")
        for n, call in enumerate(r["calls"], 1):
            print(f"  {n:2}. {call}")
        print("   FINAL:\n      " + r["final"].replace("\n", "\n      "))
        print("   DIFF:\n      " + (r["diff"] or "(none)").rstrip().replace("\n", "\n      "))
    if "--json" in sys.argv:
        Path(sys.argv[sys.argv.index("--json") + 1]).write_text(json.dumps(rows, indent=1, ensure_ascii=False))


if __name__ == "__main__":
    main()

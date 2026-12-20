#!/usr/bin/env python3
"""Minimal stdio MCP for the plan-only tea-rags:collections Codex arm.

The plugin's .mcp.json starts `tea-rags server`; the per-run shim routes it
here. Tool names/schemas come from tools.json (6-tool subset re-used from the
find-symbol-contains 2026-11-30 stand), server instructions are the current
compiled core (instructions.txt = harness/codex/tea-rags/scripts/core.txt).
Every call answers an empty result and is appended to the audit log — the
cases are plan-only, so a call here is itself a finding.
"""
import argparse
import json
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cwd", required=True)
    ap.add_argument("--alias", required=True)
    ap.add_argument("--audit", required=True)
    o = ap.parse_args()
    tools = json.loads((HERE / "tools.json").read_text())
    instructions = (HERE / "instructions.txt").read_text()
    tree = {"tree": o.cwd, "project": o.alias}
    for line in sys.stdin:
        req = json.loads(line)
        if "id" not in req:
            continue
        m = req.get("method")
        if m == "initialize":
            result = {"protocolVersion": "2024-11-05", "capabilities": {"tools": {}},
                      "serverInfo": {"name": "tea-rags", "version": "fixture"}, "instructions": instructions}
        elif m == "tools/list":
            result = {"tools": tools}
        elif m == "tools/call":
            name, args = req["params"]["name"], req["params"].get("arguments") or {}
            with open(o.audit, "a") as fh:
                fh.write(json.dumps({"t": time.time(), "tool": name, "args": args}) + "\n")
            out = {"results": [], "empty": {"reason": "noMatch"}, "workingTree": tree}
            result = {"content": [{"type": "text", "text": json.dumps(out)}]}
        else:
            result = {}
        print(json.dumps({"jsonrpc": "2.0", "id": req["id"], "result": result}), flush=True)


if __name__ == "__main__":
    main()

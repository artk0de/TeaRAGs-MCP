#!/usr/bin/env python3
"""tea-rags inside a cell: `stub.py server` = MCP server, anything else = command line. Both ask the bridge."""
import json, os, sys, urllib.request
from pathlib import Path
def ask(**q):
    q.update(cwd=os.environ["CELL_CWD"], arm=os.environ["CELL_ARM"], kase=os.environ["CELL_CASE"])
    o = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    return json.loads(o.open("http://127.0.0.1:%s/" % os.environ["CELL_BRIDGE"], json.dumps(q).encode(), timeout=200).read())
if sys.argv[1:2] != ["server"]:
    r = ask(op="cli", args=sys.argv[1:]); sys.stdout.write(r["stdout"]); sys.exit(r["status"])
tools = json.loads(Path(os.environ["CELL_TOOLS"]).read_text())
for line in sys.stdin:
    m = json.loads(line)
    if "id" not in m: continue
    k, p, r = m["method"], m.get("params") or {}, {}
    if k == "initialize": r = {"protocolVersion": p["protocolVersion"], "capabilities": {"tools": {}}, "serverInfo": {"name": "tea-rags", "version": "1"}}
    elif k == "tools/list": r = {"tools": tools}
    elif k == "tools/call": r = {"content": [{"type": "text", "text": ask(op="tool", name=p["name"], args=p.get("arguments") or {})["text"]}]}
    print(json.dumps({"jsonrpc": "2.0", "id": m["id"], "result": r}), flush=True)

#!/usr/bin/env python3
"""The tea-rags MCP server of one review cell: `stub.py <cell.json>`. Tools and resources are answered by the bridge."""
import json
import sys
import urllib.request
from pathlib import Path

cell = json.loads(Path(sys.argv[1]).read_text())
info = json.loads(Path(cell["info"]).read_text())


def ask(**q):
    q.update(cwd=cell["cwd"], kase=cell["case"], run=cell["run"])
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    return json.loads(opener.open(f"http://127.0.0.1:{cell['port']}/", json.dumps(q).encode(), timeout=200).read())["text"]


for line in sys.stdin:
    m = json.loads(line)
    if "id" not in m:
        continue
    kind, p, r = m["method"], m.get("params") or {}, {}
    if kind == "initialize":
        r = {"protocolVersion": p["protocolVersion"], "capabilities": {"tools": {}, "resources": {}},
             "serverInfo": {"name": "tea-rags", "version": "1"}, "instructions": info["instructions"]}
    elif kind == "tools/list":
        r = {"tools": info["tools"]}
    elif kind == "tools/call":
        r = {"content": [{"type": "text", "text": ask(op="tool", name=p["name"], args=p.get("arguments") or {})}]}
    elif kind == "resources/list":
        r = {"resources": [{"uri": f"tea-rags://guide/{g}", "name": g} for g in info["guides"]]}
    elif kind == "resources/templates/list":
        r = {"resourceTemplates": []}
    elif kind == "resources/read":
        r = {"contents": [{"uri": p["uri"], "mimeType": "text/markdown", "text": ask(op="resource", uri=p["uri"])}]}
    print(json.dumps({"jsonrpc": "2.0", "id": m["id"], "result": r}), flush=True)

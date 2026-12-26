#!/usr/bin/env python3
"""`tea-rags` inside a cell of run.py. `stub.py server` = MCP server with two tools, find_recipe (the real answer, through the
bridge) and find_symbol (reads files of the cell); `stub.py call review_changes <json>` = the end-of-turn check.
Inside a cell of session.py (CELL_COMMANDS set) it hands the whole command line to the bridge.
Env: CELL_PROJECT, CELL_BRIDGE (port), CELL_TOOLS (tools.json of the 2026-12-24-plugin stand)."""
import json, os, sys, urllib.request
from pathlib import Path

CWD = Path(os.environ["CELL_PROJECT"])


def ask(op, args):
    body = json.dumps({"op": op, "cwd": str(CWD), "args": args}).encode()
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    return json.loads(opener.open(f"http://127.0.0.1:{os.environ['CELL_BRIDGE']}/", body, timeout=60).read())


def read(args):
    wanted = args.get("symbols") or [args.get("relativePath") or args.get("symbol") or ""]
    out = []
    for name in wanted:
        file = (CWD / name).resolve()
        ok = file.is_relative_to(CWD.resolve()) and file.is_file()
        out.append(f"## {name}\n{file.read_text()}" if ok else f"## {name}\nnot found: this server reads files by relative path only")
    return "\n\n".join(out)


def serve():
    recipe = next(t for t in json.loads(Path(os.environ["CELL_TOOLS"]).read_text()) if t["name"] == "find_recipe")
    path = {"type": "string"}
    tools = [recipe, {"name": "find_symbol", "description": "Reads a file of the project, a recipe among them: full text by relativePath, several by symbols.",
                      "inputSchema": {"type": "object", "properties": {"project": path, "path": path, "relativePath": path, "symbols": {"type": "array", "items": path}}}}]
    for line in sys.stdin:
        msg = json.loads(line)
        if "id" not in msg:
            continue
        method, params, res = msg["method"], msg.get("params") or {}, {}
        if method == "initialize":
            res = {"protocolVersion": params["protocolVersion"], "capabilities": {"tools": {}}, "serverInfo": {"name": "tea-rags", "version": "1"}}
        elif method == "tools/list":
            res = {"tools": tools}
        elif method == "tools/call":
            args = params.get("arguments") or {}
            text = json.dumps(ask("find_recipe", args)) if params["name"] == "find_recipe" else read(args)
            res = {"content": [{"type": "text", "text": text}]}
        print(json.dumps({"jsonrpc": "2.0", "id": msg["id"], "result": res}), flush=True)


if os.environ.get("CELL_COMMANDS"):
    done = ask("command", [os.getcwd() if a == "." else a for a in sys.argv[1:]])
    sys.stdout.write(done["stdout"])
    sys.exit(done["status"])
elif sys.argv[1:2] == ["server"]:
    serve()
elif sys.argv[1:3] == ["call", "review_changes"]:
    print(json.dumps(ask("triggers", {})))

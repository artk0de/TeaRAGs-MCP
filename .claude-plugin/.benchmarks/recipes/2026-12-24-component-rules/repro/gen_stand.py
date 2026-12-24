#!/usr/bin/env python3
"""Writes the stand inputs that come from the build: digest.txt (the built `tea-rags prime --agent` over a temporary
registry holding project `acme` with one `recipes` sub-collection), tools.json and instructions.txt (a live
`tea-rags server` with an empty data dir and no backend). Usage, from the repo root after `npm run build`:
    python3 <this file>"""
import json, os, subprocess, tempfile, threading
from pathlib import Path

HERE = Path(__file__).resolve().parent
CLI = str(Path("build/cli/index.js").resolve())
NAMES = ["semantic_search", "hybrid_search", "find_symbol", "find_similar", "get_callers", "get_callees",
         "get_naming_lexicon", "index_codebase", "get_index_status", "review_changes", "find_recipe", "rank_chunks"]

# --- digest
data, tree = tempfile.mkdtemp(prefix="stand-data-"), Path(tempfile.mkdtemp(prefix="stand-tree-")).resolve() / "acme"
tree.mkdir()
base = {"embeddingModel": "jinaai/jina-embeddings-v2-base-code", "embeddingDimensions": 768,
        "qdrantUrl": "http://127.0.0.1:6333", "indexedAt": "2026-12-23T00:00:00.000Z", "path": str(tree)}
entries = {
    "code_acme0001": {**base, "chunksCount": 6, "filesCount": 2, "name": "acme"},
    "code_acme0001_recipes": {**base, "chunksCount": 3, "filesCount": 1, "name": None, "parent": "code_acme0001",
                              "childName": "recipes", "collectionType": "recipes",
                              "description": "Project rules for code generation"},
}
(Path(data) / "registry.json").write_text(json.dumps(
    {"version": 1, "revision": 1, "collections": {k: {**v, "collectionName": k} for k, v in entries.items()}}))
env = {**os.environ, "TEA_RAGS_DATA_DIR": data, "TEA_RAGS_AUTO_UPDATE": "0"}
digest = subprocess.run(["node", CLI, "prime", "--agent", str(tree)], env=env, check=True, capture_output=True,
                        text=True, timeout=60).stdout
(HERE / "digest.txt").write_text(digest)

# --- tools + server instructions
server = subprocess.Popen(["node", CLI, "server"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, text=True,
                          env={**env, "TEA_RAGS_DATA_DIR": tempfile.mkdtemp(prefix="stand-srv-"),
                               "QDRANT_URL": "http://127.0.0.1:1", "EMBEDDING_PROVIDER": "ollama",
                               "EMBEDDING_BASE_URL": "http://127.0.0.1:1"})
threading.Timer(60, server.kill).start()


def send(message):
    server.stdin.write(json.dumps({"jsonrpc": "2.0", **message}) + "\n")
    server.stdin.flush()


def rpc(i, method, params):
    send({"id": i, "method": method, "params": params})
    for line in server.stdout:
        try:
            reply = json.loads(line)
        except ValueError:
            continue
        if reply.get("id") == i:
            return reply["result"]
    raise SystemExit("server closed the stream")


init = rpc(1, "initialize", {"protocolVersion": "2024-11-05", "capabilities": {},
                             "clientInfo": {"name": "stand", "version": "0"}})
send({"method": "notifications/initialized"})
tools = {t["name"]: t for t in rpc(2, "tools/list", {})["tools"]}
server.kill()
picked = [{k: v for k, v in tools[n].items() if k != "outputSchema"} for n in NAMES]
(HERE / "tools.json").write_text(json.dumps(picked, indent=1, ensure_ascii=False) + "\n")
(HERE / "instructions.txt").write_text(init.get("instructions", ""))
print(digest, end="", flush=True)
os._exit(0)

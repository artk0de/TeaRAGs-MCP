#!/usr/bin/env python3
"""Fixture-only stdio MCP for the doc-references routing evals.

Tool names, descriptions and input schemas are the REAL ones dumped from this
worktree's build (tools.json); the server instructions are the real compiled
core (instructions.txt). Answers are computed from the case's fixture files and
chunk table, never from grading data (the fixture holds no expectations).
"""
import argparse
import fnmatch
import json
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--fixture", required=True)
    ap.add_argument("--audit", required=True)
    opts = ap.parse_args()
    fx = json.loads(Path(opts.fixture).read_text())
    files, chunks = fx["files"], fx["chunks"]
    cwd, alias = fx["cwd"], fx["alias"]
    tools = json.loads((HERE / "tools.json").read_text())
    instructions = (HERE / "instructions.txt").read_text()

    def docdrift_ignore_globs():
        """`docDrift.ignore` list items of <cwd>/.tea-rags/config.yml (block-list form only)."""
        cfg = Path(cwd) / ".tea-rags" / "config.yml"
        if not cfg.exists():
            return []
        globs, section = [], None
        for raw in cfg.read_text().splitlines():
            line = raw.split(" #", 1)[0].rstrip()
            if not line.strip() or line.lstrip().startswith("#"):
                continue
            indent = len(line) - len(line.lstrip())
            text = line.strip()
            if indent == 0:
                section = "docDrift" if text.startswith("docDrift:") else None
            elif section == "docDrift" and text.startswith("ignore:"):
                section = "ignore"
            elif section == "ignore" and text.startswith("- "):
                globs.append(text[2:].strip().strip("'\""))
        return globs

    def tree():
        return {"tree": cwd, "project": alias}

    def body(c):
        lines = files[c["path"]].splitlines()
        return "\n".join(lines[c["start"] - 1:c["end"]])

    def row(c, **extra):
        return dict(relativePath=c["path"], symbolId=c["id"], startLine=c["start"], endLine=c["end"],
                    content=body(c), **extra)

    def covering(path, n):
        best = None
        for c in chunks:
            if c["path"] == path and c["start"] <= n <= c["end"]:
                if best is None or (c["end"] - c["start"]) < (best["end"] - best["start"]):
                    best = c
        return best

    def contains(args):
        lits = args["contains"]
        lits = [lits] if isinstance(lits, str) else list(lits)
        ic = bool(args.get("ignoreCase"))
        pat = args.get("pathPattern")
        indexed = {c["path"] for c in chunks}
        members, uncovered, total = {}, {}, 0
        for path, text in files.items():
            if pat and not fnmatch.fnmatch(path, pat):
                continue
            for n, line in enumerate(text.splitlines(), 1):
                hay = line.lower() if ic else line
                if not any((l.lower() if ic else l) in hay for l in lits):
                    continue
                total += 1
                c = covering(path, n) if path in indexed else None
                if c is None:
                    text_of = line.rstrip()
                    text_of = text_of[:200] + "…" if len(text_of) > 200 else text_of
                    uncovered.setdefault(path, []).append((n, text_of))
                else:
                    members.setdefault(c["id"], (c, []))[1].append(n)
        rows = [row(c, hitLines=hits) for c, hits in members.values()][: int(args.get("limit") or 10)]
        # Mirrors the server since 84flz: lineTexts[i] = text of lines[i] (quota 40 never reached here).
        return {"results": rows,
                "contains": {"totalHits": total, "totalMembers": len(members), "truncated": False,
                             "uncovered": [{"relativePath": p, "lines": [n for n, _ in ls],
                                            "lineTexts": [t for _, t in ls]} for p, ls in uncovered.items()]},
                "workingTree": tree()}

    def find_symbol(args):
        if "contains" in args:
            return contains(args)
        ids = args.get("symbols") or ([args["symbol"]] if args.get("symbol") else [])
        if ids:
            out = []
            for i in ids:
                hit = [c for c in chunks if c["id"] == i or c["id"].endswith(i) or c["path"] == i]
                out += [row(c) for c in hit]
                if not hit and i in files:
                    # A doc (no code chunks): small file → full text, as the server answers a path.
                    out.append({"relativePath": i, "symbolId": i, "startLine": 1,
                                "endLine": len(files[i].splitlines()), "content": files[i]})
            return {"results": out, "workingTree": tree()}
        rel = args.get("relativePath")
        if rel in files:
            return {"results": [{"relativePath": rel, "kind": "file", "startLine": 1,
                                 "endLine": len(files[rel].splitlines()), "content": files[rel]}],
                    "workingTree": tree()}
        if rel:
            sub = sorted(p for p in files if p.startswith(rel.rstrip("/") + "/"))
            return {"results": [{"relativePath": rel, "kind": "directory", "files": sub}], "workingTree": tree()}
        return {"results": [], "empty": {"reason": "noMatch"}, "workingTree": tree()}

    def search(args):
        q = str(args.get("query", "")).lower().replace("|||", " ")
        words = [w for w in q.replace("|", " ").split() if len(w) > 2]
        scored = []
        for c in chunks:
            b = body(c).lower()
            s = sum(b.count(w) for w in words)
            if s:
                scored.append((s, c))
        scored.sort(key=lambda t: -t[0])
        meta = args.get("metaOnly")
        res = [dict(relativePath=c["path"], symbolId=c["id"], startLine=c["start"], endLine=c["end"],
                    **({} if meta else {"content": body(c)})) for _, c in scored[: int(args.get("limit") or 5)]]
        return {"results": res, "workingTree": tree()}

    def canned(name, args):
        out = json.loads(json.dumps(fx.get("canned", {}).get(name, {"error": "unsupported in fixture"}))
                         .replace("__CWD__", cwd).replace("__HEAD__", fx.get("head", "0" * 40)))
        secs = args.get("sections")
        if name == "review_changes" and secs:
            have = out["review"]["sections"]
            out["review"]["sections"] = {k: v for k, v in have.items() if k in secs}
        if name == "review_docs" and "__pages__" in out:
            # bd tea-rags-mcp-gj9mb: the response budget keeps at most `cap` rows of a kind per page, as the
            # server's budget guard does (f655ebb6f): a trimmed kind reports truncated + nextOffset = offset + kept.
            offset, limit = int(args.get("offset") or 0), int(args.get("limit") or 20)
            pages = {}
            for kind, spec in out.pop("__pages__").items():
                rows, total = spec["rows"], len(spec["rows"])
                kept = rows[offset: offset + min(limit, spec["cap"])]
                page = {"rows": kept, "total": total, "truncated": offset + len(kept) < total}
                if page["truncated"]:
                    page["nextOffset"] = offset + len(kept)
                pages[kind] = page
            out.update(pages)
        if name == "review_docs":
            # bd tea-rags-mcp-gj9mb: `docDrift.ignore` globs of .tea-rags/config.yml are read at query time and
            # drop matching docs from every kind, as the server does (6369c1ae6).
            ignored = docdrift_ignore_globs()
            for kind, page in list(out.items()):
                if isinstance(page, dict) and isinstance(page.get("rows"), list) and ignored:
                    keep = [r for r in page["rows"] if not any(fnmatch.fnmatch(r.get("docRelPath", ""), g) for g in ignored)]
                    page["total"] -= len(page["rows"]) - len(keep)
                    page["rows"] = keep
        if name == "review_docs" and args.get("kinds"):
            out = {k: v for k, v in out.items() if k in args["kinds"]}
        # bd tea-rags-mcp-fljqi: doc references are opt-in, as in the server.
        if name == "get_callers" and args.get("includeDocReferences") is not True:
            out.pop("docReferences", None)
            out.pop("docReferencesTotal", None)
        out["workingTree"] = tree()
        return out

    def acknowledge(args):
        # bd tea-rags-mcp-ltqx3: one unknown section refuses the whole call, nothing written.
        known = fx.get("ackSections", [])
        asked = args.get("sections") or []
        stamped, ambiguous = 0, []
        for s in asked:
            match = [k for k in known if k["docRelPath"] == s.get("docRelPath")
                     and k["headingPath"] == s.get("headingPath")
                     and ("ordinal" not in s or s["ordinal"] == k["ordinal"])]
            if not match:
                return {"error": f"unknown doc section: {s.get('docRelPath')} {s.get('headingPath')}"}
            if "ordinal" not in s and len(match) > 1:
                ambiguous.append((s, match))
            stamped += len(match)
        if ambiguous:
            # Plugin 0.57.3 (lku7o): an omitted ordinal on a heading shared by several sections refuses the WHOLE
            # call, nothing written — AmbiguousDocSectionsError, rendered by errorHandlerMiddleware via
            # TeaRagsError#toUserMessage as an isError text result.
            named = "; ".join(
                f"{s['docRelPath']} § {' > '.join(s['headingPath'])}: "
                + ", ".join(f"ordinal {k['ordinal']} (lines {k['startLine']}-{k['endLine']})" for k in match)
                for s, match in ambiguous)
            return {"__isError__": f"[INPUT_AMBIGUOUS_DOC_SECTION] ambiguous doc sections, nothing acknowledged: "
                                   f"{named}\n\nHint: Read the candidate sections and resend the call with "
                                   f"`ordinal` on each ambiguous locator."}
        return {"sections": stamped, "stamps": stamped}

    handlers = {"find_symbol": find_symbol, "semantic_search": search, "hybrid_search": search,
                "review_docs": lambda a: canned("review_docs", a),
                "acknowledge_doc_sections": acknowledge,
                "find_similar": search,
                "get_callers": lambda a: canned("get_callers", a),
                "review_changes": lambda a: canned("review_changes", a),
                "get_callees": lambda a: {"results": [], "workingTree": tree()}}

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
            out = handlers.get(name, lambda a: {"error": "unsupported in fixture"})(args)
            with open(opts.audit, "a") as fh:
                refused = isinstance(out, dict) and "__isError__" in out
                fh.write(json.dumps({"t": time.time(), "tool": name, "args": args,
                                     **({"isError": True} if refused else {})}) + "\n")
            if isinstance(out, dict) and "__isError__" in out:
                result = {"content": [{"type": "text", "text": out["__isError__"]}], "isError": True}
            else:
                result = {"content": [{"type": "text", "text": json.dumps(out)}]}
        else:
            result = {}
        print(json.dumps({"jsonrpc": "2.0", "id": req["id"], "result": result}), flush=True)


if __name__ == "__main__":
    main()

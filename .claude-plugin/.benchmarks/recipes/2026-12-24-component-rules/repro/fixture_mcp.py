#!/usr/bin/env python3
"""Fixture stdio MCP for the recipes evals; adapted from doc-references/2026-12-19/repro/fixture_mcp.py.
Reads the actor's working tree live. Holds no grading data. `find_recipe` / `review_changes` answers are the
case's canned `responses`; a recipeTriggers row disappears once its condition no longer holds in the file.
A `find_symbol` answer that read a file of the case's recipe area carries the recipe tag line, as
`RecipeTagLineOps#withTagLine` adds it (stand_files.TAG_LINE); search and graph answers do not."""
import argparse, json, re, subprocess, sys, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ap = argparse.ArgumentParser()
ap.add_argument("--fixture", required=True)
ap.add_argument("--audit", required=True)
ap.add_argument("--review", action="store_true")  # `tea-rags call review_changes` of the end-of-turn hook: one answer, no server
opts = ap.parse_args()
fx = json.loads(Path(opts.fixture).read_text())
cwd, alias, canned, guides = Path(fx["cwd"]), fx["alias"], fx["responses"], Path(fx["guides"])
tools = json.loads((HERE / "tools.json").read_text())
instructions = (HERE / "instructions.txt").read_text()
CLEAN = {"changedFiles": 1, "naming": {"built": True, "verdicts": []}, "incompleteChange": {"built": True, "findings": []},
         "cohesion": {"built": True, "splitCandidates": []},
         "architecture": {"built": True, "findings": [], "change": {"introducedCount": 0}},
         "norms": {"built": True, "addedEdgeVerdicts": []},
         "docReferences": {"built": True, "referencing": [], "brokenIntroduced": []},
         "recipeTriggers": {"built": True, "rows": []}}


def tree():
    return {"tree": str(cwd), "project": alias}


def files():
    names = subprocess.run(["git", "ls-files", "-co", "--exclude-standard"], cwd=cwd, capture_output=True, text=True).stdout.split("\n")
    return {n: (cwd / n).read_text() for n in sorted(set(names)) if n and (cwd / n).is_file()}


def chunks(fs):
    out = []
    for p, text in fs.items():
        if not p.endswith(".ts"):
            continue
        ls, owner = text.split("\n"), None
        for i, l in enumerate(ls):
            top = re.match(r"export (?:async )?(function|class|interface|const) (\w+)", l)
            sub = re.match(r"  (static )?(?:async )?(\w+)(?:<[^(]*>)?\(.*\{$", l)
            if top:
                end = i
                if top[1] == "const" and not l.rstrip().endswith((";", "{")):  # a body on the next line
                    end = next((j for j in range(i + 1, len(ls)) if ls[j].rstrip().endswith(";")), i)
                elif not l.rstrip().endswith((";", "}")):
                    end = next((j for j in range(i + 1, len(ls)) if re.match(r"[})]", ls[j])), i)
                owner = top[2] if top[1] == "class" else None
                out.append(dict(p=p, id=top[2], a=i + 1, b=end + 1, kind=top[1]))
            elif sub and owner and sub[2] not in ("constructor", "if", "for", "while"):
                end = next((j for j in range(i + 1, len(ls)) if ls[j] == "  }"), i)
                out.append(dict(p=p, id=f"{owner}{'.' if sub[1] else '#'}{sub[2]}", a=i + 1, b=end + 1, kind="method"))
    return out


def row(fs, c, meta=False):
    r = dict(relativePath=c["p"], symbolId=c["id"], startLine=c["a"], endLine=c["b"])
    if not meta:
        r["content"] = "\n".join(fs[c["p"]].split("\n")[c["a"] - 1:c["b"]])
    return r


def whole(fs, p):
    return dict(relativePath=p, symbolId=p, kind="file", startLine=1, endLine=len(fs[p].splitlines()), content=fs[p])


def with_tag_line(out):
    line = fx.get("tagLine")
    if not line:
        return out
    read = [p for r in out["results"] for p in (r.get("files") or [r.get("relativePath")])]
    read += [u["relativePath"] for u in out.get("contains", {}).get("uncovered", [])]
    if not any(p and p.startswith(line["area"]) for p in read):
        return out
    return dict(out, recipes={"tags": line["tags"], "tool": "find_recipe"})


def read_symbol(a):
    fs = files(); cs = chunks(fs)
    if "contains" in a:
        lits = [a["contains"]] if isinstance(a["contains"], str) else a["contains"]
        mem, unc, total = {}, {}, 0
        for p, t in fs.items():
            for n, l in enumerate(t.split("\n"), 1):
                if any(x in l for x in lits):
                    total += 1
                    cov = [c for c in cs if c["p"] == p and c["a"] <= n <= c["b"]]
                    if cov:
                        c = min(cov, key=lambda c: c["b"] - c["a"]); mem.setdefault((p, c["id"]), (c, []))[1].append(n)
                    else:
                        unc.setdefault(p, []).append((n, l))
        return {"results": [dict(row(fs, c), hitLines=h) for c, h in mem.values()],
                "contains": {"totalHits": total, "totalMembers": len(mem), "truncated": False,
                             "uncovered": [dict(relativePath=p, lines=[n for n, _ in v], lineTexts=[t for _, t in v]) for p, v in unc.items()]},
                "workingTree": tree()}
    ids = a.get("symbols") or ([a["symbol"]] if a.get("symbol") else [])
    # A recipe listed by find_recipe that is not on disk: its text is the case's canned answer.
    for p in [*ids, a.get("relativePath") or ""]:
        text = canned.get("find_symbol " + p)
        if isinstance(text, str):
            fs[p] = text
    out = []
    for i in ids:
        out += [whole(fs, i)] if i in fs else [row(fs, c, a.get("metaOnly")) for c in cs if c["id"] == i or re.search(r"(^|[#.])" + re.escape(i) + "$", c["id"])]
    rel = (a.get("relativePath") or "").rstrip("/")
    if rel in fs:
        out = [whole(fs, rel)]
    elif rel:
        sub = [p for p in fs if rel == "." or p.startswith(rel + "/")]
        out = [dict(relativePath=rel, kind="directory", files=sub)] if sub else []
    missing = [i for i in ids if not any(r["symbolId"] == i or re.search(r"(^|[#.])" + re.escape(i) + "$", r["symbolId"]) for r in out)]
    if a.get("symbols") and missing:
        return {"results": out, "missing": [{"request": i, "message": "unknown symbol"} for i in missing], "workingTree": tree()}
    return {"results": out, "workingTree": tree()} if out else {"results": [], "empty": {"reason": "noMatch"}, "workingTree": tree()}


def find_symbol(a):
    return with_tag_line(read_symbol(a))


def search(a):
    fs = files(); q = a.get("query", "")
    q = " ".join(q) if isinstance(q, list) else str(q)
    ws = {w for w in re.findall(r"[a-z]{3,}", q.lower())}
    sc = []
    for c in chunks(fs):
        t = (c["p"] + " " + row(fs, c)["content"]).lower(); s = sum(w in t for w in ws)
        if s:
            sc.append((s, c))
    sc.sort(key=lambda x: -x[0])
    return {"results": [row(fs, c, a.get("metaOnly")) for _, c in sc[:int(a.get("limit") or 10)]], "workingTree": tree()}


def callers(a):
    fs = files(); name = re.split(r"[#.]", a.get("symbolId") or "")[-1]
    rows = [dict(symbolId=c["id"], relativePath=c["p"], startLine=c["a"]) for c in chunks(fs)
            if name and c["id"].split("#")[-1] != name and c["kind"] != "class" and re.search(r"\b" + name + r"\(", row(fs, c)["content"])]
    return {"callers": rows, "total": len(rows), "workingTree": tree()}


def callees(a):
    fs = files(); cs = chunks(fs); me = [c for c in cs if c["id"] == a.get("symbolId")]
    text = row(fs, me[0])["content"] if me else fs.get(a.get("relativePath") or "", "")
    rows = [dict(symbolId=c["id"], relativePath=c["p"], startLine=c["a"]) for c in cs
            if c["id"] != a.get("symbolId") and re.search(r"\b" + re.split(r"[#.]", c["id"])[-1] + r"\(", text)]
    return {"callees": rows, "imports": re.findall(r'from "([^"]+)"', text), "workingTree": tree()}


def review(a):
    out = json.loads(json.dumps(canned.get("review_changes", CLEAN))); fs = files(); keep = []
    for r in out["recipeTriggers"]["rows"]:
        t = fs.get(r["relativePath"], ""); hit = [n for n, l in enumerate(t.split("\n"), 1) if r["trigger"] in l]
        if hit and not (r["kind"] == "unchecked" and r.get("_check", "callAgain(") in t):
            shown = dict(r, line=r["line"] if r["line"] in hit else hit[0]); shown.pop("_check", None); keep.append(shown)
    out["recipeTriggers"]["rows"] = keep
    if a.get("sections"):
        out = {k: v for k, v in out.items() if k == "changedFiles" or k in a["sections"]}
    return dict(out, workingTree=tree())


def canned_search(a):
    hit = canned.get("semantic_search rerank=bugHunt") if a.get("rerank") == "bugHunt" else None
    return dict(hit, workingTree=tree()) if hit else search(a)


def similar(a):
    ids = " ".join(map(str, a.get("positiveIds") or [])) + " ".join(map(str, a.get("positiveCode") or []))
    hit = next((v for k, v in canned.items() if k.startswith("find_similar ") and k.split(" ", 1)[1] in ids), None)
    if hit:
        return dict(hit, workingTree=tree())
    return search(dict(a, query=ids))


def recipe_answer(a):
    """One canned answer, the one of the change kind (`mode`, else read off relativePath as the tool does), or the
    one whose key names the recipe that shares most words with the intent."""
    if a.get("mode") == "review" and "find_recipe mode=review" in canned:
        return canned["find_recipe mode=review"]
    if "find_recipe mode=create" in canned:
        rel = str(a.get("relativePath") or ""); target = cwd / rel
        kind = a.get("mode") or ("edit" if target.is_file() else "create" if rel and Path(rel).suffix else None)
        if kind:
            return canned["find_recipe mode=" + kind]
        both = [canned["find_recipe mode=" + k] for k in ("create", "edit")]
        merged = {r["relativePath"]: r for o in both for r in o["recipes"]}
        return {"match": "possible", "recipes": list(merged.values()), "tags": both[0].get("tags", [])}
    if "find_recipe" in canned:
        return canned["find_recipe"]
    keys = [k for k in canned if k.startswith("find_recipe (")]
    if not keys:
        return {"match": "none", "reason": "belowThreshold", "recipes": [], "tags": []}
    fs, words = files(), set(re.findall(r"[a-z]{4,}", str(a.get("intent", "")).lower()))
    def shared(k):
        slug = re.search(r"from ([\w-]+)", k)[1]
        return len(words & set(re.findall(r"[a-z]{4,}", next((t for p, t in fs.items() if p.endswith(slug + ".md")), "").lower())))
    return canned[max(keys, key=shared)]


HANDLERS = {
    "find_symbol": find_symbol, "semantic_search": canned_search, "hybrid_search": search, "find_similar": similar,
    "rank_chunks": lambda a: dict(canned.get("rank_chunks rerank=" + str(a.get("rerank")), {"results": []}), workingTree=tree()),
    "get_callers": callers, "get_callees": callees, "review_changes": review,
    "get_naming_lexicon": lambda a: {"verdicts": [dict(n, verdict="ok") for n in a.get("names", []) if isinstance(n, dict)], "workingTree": tree()},
    "index_codebase": lambda a: {"status": "completed", "mode": "incremental", "rejectedRecipes": [], "enrichment": "background"},
    "get_index_status": lambda a: {"status": "indexed", "project": alias, "path": str(cwd)},
    # Cases whose fixture gives no find_recipe answer (R5, R6, R7) get a plain no-match.
    "find_recipe": recipe_answer,
}


def guide(uri):
    n = uri.rsplit("/", 1)[-1]; p = guides / ("../core.md" if n == "core" else n + ".md")
    return p.read_text() if re.fullmatch(r"[a-z-]+", n) and p.is_file() else "unknown resource"


if opts.review:
    section = review({"sections": ["recipeTriggers"]})["recipeTriggers"]
    with open(opts.audit, "a") as fh:
        fh.write(json.dumps({"t": round(time.time(), 1), "tool": "hook:review_changes", "args": {}, "rows": len(section["rows"])}) + "\n")
    print(json.dumps({"review": {"sections": {"recipeTriggers": section}}}))
    sys.exit()

for line in sys.stdin:
    req = json.loads(line)
    if "id" not in req:
        continue
    m, pr = req.get("method"), req.get("params") or {}
    if m == "initialize":
        res = {"protocolVersion": "2024-11-05", "capabilities": {"tools": {}, "resources": {}},
               "serverInfo": {"name": "tea-rags", "version": "fixture"}, "instructions": instructions}
    elif m == "tools/list":
        res = {"tools": tools}
    elif m == "resources/list":
        res = {"resources": [{"uri": "tea-rags://guide/" + p.stem, "name": p.stem, "mimeType": "text/markdown"} for p in sorted(guides.glob("*.md"))]}
    elif m == "resources/templates/list":
        res = {"resourceTemplates": []}
    elif m == "resources/read":
        res = {"contents": [{"uri": pr["uri"], "mimeType": "text/markdown", "text": guide(pr["uri"])}]}
    elif m == "tools/call":
        name, args = pr["name"], pr.get("arguments") or {}
        err = None
        try:
            out = HANDLERS[name](args)
        except Exception as e:  # a stand defect: visible in the audit, run is VOID
            err, out = repr(e), {"error": "fixture failure"}
        with open(opts.audit, "a") as fh:
            fh.write(json.dumps({"t": round(time.time(), 1), "tool": name, "args": args, **({"standError": err} if err else {})}) + "\n")
        res = {"content": [{"type": "text", "text": json.dumps(out)}]}
    else:
        res = {}
    print(json.dumps({"jsonrpc": "2.0", "id": req["id"], "result": res}), flush=True)

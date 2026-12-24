#!/usr/bin/env python3
"""Store raw runs under ../runs, trimmed and scrubbed: per run a transcript of calls, answers and text, the diff and the
final message; the choice tasks of one client and label in one file.
Usage: save_runs.py cases <client> <raw runs dir> | save_runs.py choice <client> <set> <raw dir>"""
import json, re, sys
from pathlib import Path

OUT, CAP = Path(__file__).resolve().parent.parent / "runs", 900


def scrub(s):
    s = re.sub(r"/Users/[A-Za-z0-9._-]+", "~", s)
    s = s.replace(Path.home().name, "user")  # `ls -l`
    s = re.sub(r"-Users-[A-Za-z0-9._]+-", "-Users-x-", s)
    s = re.sub(r"(?!fx@)[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.(com|net|org|io|dev|ai)\b", "<email>", s)
    return re.sub(r"(sk-|ghp_|eyJ)[A-Za-z0-9._-]{16,}", "<secret>", s)


def cut(v):
    s = v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)
    return s if len(s) <= CAP else s[:CAP] + f"…[{len(s) - CAP} more]"


def rows_of(run):
    stream = next((run / f for f in ("stream.jsonl", "events.jsonl") if (run / f).exists()), None)
    for line in stream.open() if stream else ():
        try:
            d = json.loads(line)
        except ValueError:
            continue
        content = (d.get("message") or {}).get("content") if isinstance(d.get("message"), dict) else None
        for b in content if isinstance(content, list) else ():
            if b.get("type") == "text":
                yield {"role": d["type"], "text": cut(b["text"])}
            elif b.get("type") == "tool_use":
                yield {"call": b["name"], "input": cut(b["input"])}
            elif b.get("type") == "tool_result":
                yield {"result": cut(b.get("content"))}
        item = d.get("item") if d.get("type") == "item.completed" else None  # codex
        if item and item.get("type") != "reasoning":
            yield {k: cut(v) for k, v in item.items() if k not in ("id", "status") and v not in (None, "")}


def cases(client, raw):
    for run in sorted(p for p in raw.iterdir() if p.is_dir()):
        dst = OUT / f"{client}-{run.name.removeprefix('after-')}"
        dst.mkdir(parents=True, exist_ok=True)
        rows = list(rows_of(run))
        if not (run / "status.json").exists():
            rows.append({"note": "stopped by the operator before the end: the texts were being changed"})
        (dst / "transcript.jsonl").write_text(scrub("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows)))
        diff = next((run / f for f in ("final.diff", "workspace.diff") if (run / f).exists()), None)
        if diff and diff.stat().st_size:
            (dst / "final.diff").write_text(scrub(diff.read_text()))


def choice(client, name, raw):
    rows = []
    for run in sorted(p for p in raw.iterdir() if p.is_dir()):
        result = json.loads((run / "result.json").read_text()) if (run / "result.json").exists() else {"note": "stopped by the operator"}
        final = [r["text"] for r in rows_of(run) if r.get("role") == "assistant"]
        rows.append({"run": run.name, **result, "answer": final[-1] if final else ""})
    OUT.mkdir(exist_ok=True)
    (OUT / f"choice-{client}-{name}.jsonl").write_text(scrub("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows)))


if __name__ == "__main__":
    kind, *rest = sys.argv[1:]
    {"cases": cases, "choice": choice}[kind](*rest[:-1], Path(rest[-1]))

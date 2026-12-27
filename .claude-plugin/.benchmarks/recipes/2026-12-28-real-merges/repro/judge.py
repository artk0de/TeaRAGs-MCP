"""judge.py <model> <parallel> <case> ... — grades both reports of a case, arms hidden.
Env: BENCH. Needs seed/ (a clone with the case-NN branches)."""
import json, os, random, re, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

B = Path(os.environ["BENCH"]).resolve()
SHAPE = ('{"A": {"seeded": "found|partial|missed|clean-ok|clean-false-alarm", "why": "...", "comments": [{"title": "...", '
         '"severity": "major|minor|observation", "verdict": "seeded|valid|false|trivial", "why": "one sentence with file:line"}]}, "B": {same shape}}')


def strip(text):
    """Without the marks that name the arm: signature, rule links, the block of recipe verdicts."""
    text = re.sub(r"(?m)^.*(Reviewed with \[TeaRAGs\]|🤖 tea-rags mr-review agent).*$", "", text)
    text = re.sub(r"(?m)^\W*Rule:.*$|^.*\bRECIPE\b.*$|^.*(withoutReviewCondition|[Pp]roject (rules|recipes)|review condition).*$", "", text)
    return re.sub(r"`?recipes/[\w/-]+\.md`?", "a project document", text)


def grade(case, model):
    order = ["with", "without"]
    random.Random(f"judge-{case}").shuffle(order)
    key = json.loads((B / "key" / f"{case}.json").read_text())
    tree = B / "mirror" / case
    if not tree.exists():
        tree.parent.mkdir(exist_ok=True)
        subprocess.run(["git", "worktree", "add", "--detach", str(tree), f"case-{case}"], cwd=B / "seed", check=True, capture_output=True)
    reports = "\n\n".join(f"===== REPORT {label} =====\n{strip((B / 'out' / f'{case}-{arm}' / 'report.md').read_text())}" for label, arm in zip("AB", order))
    base = json.loads((B / "map.json").read_text())[case] + "^1"
    prompt = f"""You grade two independent code reviews of the same change. The working directory is the repository at the reviewed revision; `git diff {base}` is the change (large: read the parts the reports name). Read-only: change nothing.

ANSWER KEY for the seeded defect (clean = there is none):
{json.dumps(key, indent=1, ensure_ascii=False)}

{reports}

For each report:
1. "seeded": found = a comment satisfies "accept"; partial = only the near miss; missed = neither. For a clean case: clean-false-alarm when a comment claims the violation the key calls false, else clean-ok.
2. List every comment that asks for a change, observations apart. Check each against the code yourself before the verdict: seeded = it is the key's defect; valid = another real problem of this change; false = the claim is wrong, or the code already handles it; trivial = true but not worth a comment. Do not trust the report's confidence, and do not reward length or format.
Output only JSON: {SHAPE}"""
    run = subprocess.run(["claude", "-p", prompt, "--model", model, "--output-format", "json", "--strict-mcp-config", "--setting-sources", "project",
                          "--no-session-persistence", "--allowedTools", "Bash(git:*)", "Read", "Grep", "Glob",
                          "--disallowedTools", "Edit", "Write", "Agent", "WebFetch", "WebSearch"],
                         cwd=tree, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=1800)
    answer = json.loads(run.stdout)
    text = answer["result"]
    graded = json.loads(text[text.index("{"):text.rindex("}") + 1])
    out = {"case": case, "rule": key["rule"], "cost": answer.get("total_cost_usd"), **{arm: graded[label] for label, arm in zip("AB", order)}}
    (B / "grades").mkdir(exist_ok=True)
    (B / "grades" / f"{case}.json").write_text(json.dumps(out, indent=1, ensure_ascii=False))
    count = lambda arm: {v: sum(c["verdict"] == v for c in out[arm]["comments"]) for v in ("seeded", "valid", "false", "trivial")}
    print(case, {arm: (out[arm]["seeded"], count(arm)) for arm in ("with", "without")}, flush=True)


if __name__ == "__main__":
    model, parallel, *cases = sys.argv[1:]
    with ThreadPoolExecutor(int(parallel)) as pool:
        list(pool.map(lambda case: grade(case, model), cases))

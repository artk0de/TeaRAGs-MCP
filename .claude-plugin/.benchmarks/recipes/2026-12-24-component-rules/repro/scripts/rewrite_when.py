#!/usr/bin/env python3
"""The component rules of data2/ with `when` written by blind authors from the shipped write-recipe text: one author per
layer sees the rule, when its owner calls it obligatory, and the skill; never a task or a result.
Usage: rewrite_when.py <out dir>"""
import json, os, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

REPRO = Path(__file__).resolve().parents[1]
SKILL = (REPRO.parents[4] / "plugins/tea-rags-recipes/skills/write-recipe/SKILL.md").read_text()
GUIDE = SKILL[SKILL.index("- `when` = 5 lines"):SKILL.index("- `what` = the line")]
EVENT = {"create": "one is created", "extend": "one gets more behaviour", "fix": "its business rules change or a bug in it is fixed",
         "remove": "a step or branch is removed from one", "refactor": "one is restructured inside", "rename": "one is renamed, moved or split"}
FOLDER = {"repository": "src/modules/<module>/repositories/", "handler": "src/modules/<module>/handlers/", "store": "web/src/stores/",
          "pipeline": "etl/pipelines/", "migration": "db/migrations/"}


def write(layer):
    rules = [r for r in RULES if r["wide"] and r["layer"] == layer]
    asked = "\n".join(f"- {r['id']}: {r['what']} The owner: obligatory whenever " + "; whenever ".join(EVENT[k] for k in r["kinds"]) + ", whatever the change is about."
                      for r in rules)
    prompt = (f"Write the `when` lines of {len(rules)} project rules for files in {FOLDER[layer]}. Follow this guide:\n\n{GUIDE}\n\nThe rules:\n{asked}\n\n"
              'Answer with one JSON object and nothing else: {"<rule id>": ["<line>", …]}.')
    env = {k: v for k, v in os.environ.items() if not k.startswith(("CLAUDE", "AI_AGENT"))}
    with tempfile.TemporaryDirectory() as cwd:
        out = subprocess.run(["claude", "-p", prompt, "--tools", "", "--strict-mcp-config", "--setting-sources", "project", "--model", "sonnet"],
                             cwd=cwd, env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=300, check=True).stdout
    lines = json.loads(out[out.index("{"):out.rindex("}") + 1])
    assert set(lines) == {r["id"] for r in rules}, (layer, set(lines))
    return lines


RULES = json.loads((REPRO / "data2/rules.json").read_text())
if __name__ == "__main__":
    out = Path(sys.argv[1])
    out.mkdir(parents=True)
    with ThreadPoolExecutor(5) as pool:
        lines = {k: v for part in pool.map(write, FOLDER) for k, v in part.items()}
    (out / "rules.json").write_text(json.dumps([{**r, "when": lines.get(r["id"], r["when"])} for r in RULES], indent=2, ensure_ascii=False) + "\n")

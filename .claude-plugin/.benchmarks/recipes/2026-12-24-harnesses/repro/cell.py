"""Builds one cell of case R11 (project, `tea-rags` shim over the fixture server, empty home) and prints its path.
Usage: cell.py <checkout>"""
import json,subprocess,sys,shutil
from pathlib import Path
REPO=Path(sys.argv[1]);STAND=REPO/".claude-plugin/.benchmarks/recipes/2026-12-24-plugin/repro"
sys.path.insert(0,str(STAND));from stand_files import COMMON
ev=json.loads((REPO/".claude-plugin/.benchmarks/recipes/evals.json").read_text())["evals"]
c=next(e for e in ev if e["id"]=="R11")
mk=lambda p:Path(subprocess.check_output(["mktemp","-d",f"/private/tmp/{p}-XXXXXXXX"],text=True).strip())
cell,priv=mk("acme"),mk("srv");cwd=cell/"acme";(cell/"bin").mkdir();cwd.mkdir();(cell/"home").mkdir()
files={**COMMON,".tea-rags/collections.yml":"collections:\n  recipes:\n    description: Project rules\n    type: recipes\n",**c["fixture"]["files"]}
for r,t in files.items():
    (cwd/r).parent.mkdir(parents=True,exist_ok=True);(cwd/r).write_text(t)
for a in (["init","-q","-b","main"],["add","-A"],["-c","user.name=fx","-c","user.email=fx@example.invalid","commit","-q","-m","base"]):subprocess.run(["git",*a],cwd=cwd,check=True)
for f in ("fixture_mcp.py","tools.json","instructions.txt","digest.txt"):shutil.copy(STAND/f,priv/f)
(priv/"fixture.json").write_text(json.dumps({"cwd":str(cwd),"alias":"acme","responses":c["fixture"].get("responses",{}),"tagLine":None,"guides":str(REPO/"plugins/tea-rags/rules/guides")}))
# What the end-of-turn check asks for: one broken rule in a file the script edits.
(priv/"review.json").write_text(json.dumps({"review":{"sections":{"recipeTriggers":{"built":True,"rows":[{"relativePath":"src/parking/fee.ts","line":2,"trigger":"minutes <= 15","kind":"unchecked","recipe":"recipes/parking/tariff.md","what":"Read limits from the tariff table","strength":"must"}]}}}}))
sh=cell/"bin/tea-rags";sh.write_text(f'#!/bin/sh\nif [ "$1" = server ]; then exec python3 {priv}/fixture_mcp.py --fixture {priv}/fixture.json --audit {priv}/audit.jsonl; fi\n[ "$1" = prime ] && cat {priv}/digest.txt\n[ "$1" = call ] && cat {priv}/review.json\nexit 0\n');sh.chmod(0o755)
print(cell)

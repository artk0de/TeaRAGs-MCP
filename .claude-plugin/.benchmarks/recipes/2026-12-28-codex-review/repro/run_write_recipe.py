#!/usr/bin/env python3
"""R29-R35 of ../../evals.json on Codex: ../../2026-12-23-codex/repro/run_codex.py with the tool schemas of this build.
Usage: run_write_recipe.py <template> <work-root> R29,R30,... <label>. Env: SERVER_INFO = output of server_info.mjs."""
import json
import os
import sys
from pathlib import Path

os.environ.setdefault("RECIPES_STAND", "2026-12-24-component-rules")
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "2026-12-23-codex/repro"))
import run_codex  # noqa: E402

today = {t["name"]: t for t in json.loads(Path(os.environ["SERVER_INFO"]).read_text())["tools"]}
prepare = run_codex.prepare


def prepare_with_todays_schemas(*args):
    info = prepare(*args)
    path = Path(info["priv"]) / "tools.json"
    path.write_text(json.dumps([today.get(t["name"], t) for t in json.loads(path.read_text())]))
    return info


run_codex.prepare = prepare_with_todays_schemas
run_codex.main()

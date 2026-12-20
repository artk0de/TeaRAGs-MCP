#!/bin/sh
D=/Users/artk0re/.claude/jobs/9aec54ef/tmp/codex-coll/work/case01-r1-20261220-183507/bin
for a in "$@"; do case "$a" in --help|-h) HELP=1;; esac; done
if [ -n "$HELP" ]; then
  case "$1" in
    collections) case "$2" in update|add|remove|list|suggest) /bin/cat "$D/help/collections-$2.txt";;
                 *) /bin/cat "$D/help/collections.txt";; esac;;
    index-codebase) /bin/cat "$D/help/index-codebase.txt";;
    *) /bin/cat "$D/help/root.txt";;
  esac
  exit 0
fi
case "$1" in
  "") /bin/cat "$D/help/root.txt"; exit 1;;
  --version) /bin/cat "$D/help/version.txt";;
  server) exec /opt/homebrew/bin/python3 /Users/artk0re/.claude/jobs/9aec54ef/tmp/codex-coll/bench/repro/fixture_mcp.py --cwd /Users/artk0re/.claude/jobs/9aec54ef/tmp/codex-coll/work/case01-r1-20261220-183507/shop --alias shop --audit /Users/artk0re/.claude/jobs/9aec54ef/tmp/codex-coll/bench/runs-codex/case01-r1/fixture-tool-audit.jsonl;;
  prime) /bin/cat "$D/digest.md";;
  collections) case "$2" in suggest) /bin/cat "$D/suggest.json";; list) /bin/cat "$D/list.json";;
               *) echo "tea-rags: plan-only benchmark stand - '$*' was not executed (state-changing commands are disabled here)" >&2; exit 3;; esac;;
  *) echo "tea-rags: plan-only benchmark stand - '$*' was not executed (state-changing commands are disabled here)" >&2; exit 3;;
esac

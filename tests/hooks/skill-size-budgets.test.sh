#!/usr/bin/env bash
# tests/hooks/skill-size-budgets.test.sh — a tea-rags SKILL.md body loads whole on
# every trigger; reference blocks belong in references/ and load on demand.
set -u
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PASS=0; FAIL=0
note() { if [ "$1" = 0 ]; then PASS=$((PASS+1)); echo "ok   - $2"; else FAIL=$((FAIL+1)); echo "FAIL - $2"; fi; }

SKILL_CAP=30000
ARCH_CAP=17500
# risk-assessment: all four tiers print with cards + tier legend, signal legend, Low batches, solo-author check (owner 2026-11-02)
RISK_CAP=34500
# data-driven-generation: every applicable recipe is kept, asked about when undecidable, and beats all other sources (owner 2026-12-25)
DDG_CAP=31000
for f in "$ROOT"/plugins/tea-rags/skills/*/SKILL.md; do
  name="$(basename "$(dirname "$f")")"
  cap=$SKILL_CAP; [ "$name" = architecture-diagnostics ] && cap=$ARCH_CAP
  [ "$name" = risk-assessment ] && cap=$RISK_CAP
  [ "$name" = data-driven-generation ] && cap=$DDG_CAP
  size="$(wc -c < "$f" | tr -d ' ')"
  [ "$size" -le "$cap" ]; note $? "$name SKILL.md ≤ $cap bytes ($size)"
done

echo "skill-size-budgets: $PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]

#!/usr/bin/env bash
# Commit decision-log growth (decisions + rechecks only; snapshot.json is
# committed at milestones). Validates the hash chain before committing.
set -euo pipefail
cd /home/hatch/workspace/goals/ugig-net-agent/hidden_files/long-tail-agent
./node_modules/.bin/tsx src/agent/verify-log.ts
files=()
for f in data/decisions.jsonl data/rechecks.jsonl; do
  [ -f "$f" ] && files+=("$f")
done
[ ${#files[@]} -eq 0 ] && exit 0
git add -- "${files[@]}"
if git diff --cached --quiet -- "${files[@]}"; then
  echo "no log growth to commit"
  exit 0
fi
calls=0
[ -f data/decisions.jsonl ] && calls=$(wc -l < data/decisions.jsonl)
git commit -m "data: decision log snapshot $(date -u +%F) ($calls calls)" -- "${files[@]}"

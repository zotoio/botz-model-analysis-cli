#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
export MODEL_ANALYSIS_ROOT="$ROOT"

echo "==> node --test (metrics + compare)"
node --test tests/metrics/test-*.mjs

echo "==> node --test (CLI package)"
node --test tests/plugin/test-*.mjs

echo "==> node --test (CLI commands)"
node --test tests/cli/test-*.mjs

SKILLS_ROOT="$ROOT/skills"
if python3 -c "import jsonschema" >/dev/null 2>&1; then
  echo "==> validate suite fixture"
  python3 "$SKILLS_ROOT/prompt-suite-themes/scripts/validate_theme_pack.py"
  echo "==> validate results fixtures"
  python3 "$SKILLS_ROOT/prompt-suite-analyse-results/scripts/validate_results.py" \
    tests/fixtures/valid-mini-results.json
else
  echo "==> skip jsonschema fixture validation (pip install -r requirements.txt)"
fi

echo "==> check:leakage"
node scripts/check-leakage.mjs

echo "==> check:cli-pack"
node scripts/check-cli-pack.mjs

echo "==> all cli tests passed"
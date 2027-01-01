#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
export MODEL_ANALYSIS_ROOT="$ROOT"

echo "==> node --test (hook scripts)"
HOOK_TEST_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/prompt-suite-hook-tests-XXXXXX")"
trap 'rm -rf "${HOOK_TEST_ROOT}"' EXIT
export CURSOR_PROJECT_DIR="${HOOK_TEST_ROOT}"
mkdir -p "${HOOK_TEST_ROOT}/prompt-suites/output" "${HOOK_TEST_ROOT}/.cursor/hooks/state"
node --test --test-concurrency=1 tests/hooks/test-*.mjs
unset CURSOR_PROJECT_DIR

echo "==> node --test (metrics + compare)"
node --test tests/metrics/test-*.mjs

echo "==> node --test (CLI package)"
node --test tests/plugin/test-*.mjs

echo "==> node --test (CLI commands)"
node --test tests/cli/test-*.mjs

SKILLS_ROOT="$ROOT/skills"
if python3 -c "import jsonschema" >/dev/null 2>&1; then
  echo "==> validate suite fixture"
  python3 "$SKILLS_ROOT/prompt-suite-generator/scripts/validate_suite.py" \
    tests/fixtures/valid-mini-suite.json
  echo "==> validate theme packs"
  python3 "$SKILLS_ROOT/prompt-suite-themes/scripts/validate_theme_pack.py"
  echo "==> validate results fixtures"
  python3 "$SKILLS_ROOT/prompt-suite-analyse-results/scripts/validate_results.py" \
    tests/fixtures/valid-mini-results.json
else
  echo "==> skip jsonschema fixture validation (pip install -r requirements.txt)"
fi

echo "==> check:leakage"
node scripts/check-leakage.mjs

echo "==> all cli tests passed"
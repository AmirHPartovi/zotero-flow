#!/usr/bin/env bash
# Typecheck the test suite against a ratchet (#53).
#
# The suite runs inside a live Zotero through the scaffold's esbuild
# pipeline, which transpiles without typechecking — so `tsc` never saw
# `test/` before 2026-12-30, and a hard gate would have started with
# dozens of pre-existing violations. The ratchet keeps the gate honest
# without a big-bang cleanup: the count may go down freely, never up.
#
# Lower test/.typecheck-baseline whenever you fix errors, so the gain
# is locked in; raise it only with a reason in the commit message.
set -uo pipefail
cd "$(dirname "$0")/.."

BASELINE_FILE="test/.typecheck-baseline"
BASELINE="$(tr -d '[:space:]' <"$BASELINE_FILE" 2>/dev/null || echo 0)"
LOG="$(mktemp)"
trap 'rm -f "$LOG"' EXIT

npx tsc --noEmit -p test/tsconfig.json >"$LOG" 2>&1
CODE=$?
COUNT=0
if [ "$CODE" -ne 0 ]; then
  COUNT="$(grep -c 'error TS' "$LOG" || true)"
fi

echo "test typecheck: ${COUNT} error(s); baseline ${BASELINE}"
if [ "$COUNT" -gt "$BASELINE" ]; then
  echo "::error::The test suite's type errors grew: ${COUNT} > baseline ${BASELINE}. Fix the new errors; raise test/.typecheck-baseline only with a reason in the commit message."
  cat "$LOG"
  exit 1
fi
if [ "$COUNT" -lt "$BASELINE" ]; then
  echo "::notice::The test suite's type errors dropped to ${COUNT} (baseline ${BASELINE}). Lower test/.typecheck-baseline to ${COUNT} to lock the gain in."
fi
exit 0

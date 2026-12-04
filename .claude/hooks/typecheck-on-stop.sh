#!/usr/bin/env bash
# Stop hook: before Claude finishes a turn that changed TypeScript, type check every workspace.
# A type error sends Claude back to fix it (exit code 2). It runs once per stop: when Claude is
# already continuing because of this hook, it lets the stop through, so it can never loop.

input=$(cat)
case "$input" in
  *'"stop_hook_active":true'* | *'"stop_hook_active": true'*) exit 0 ;;
esac

cd "${CLAUDE_PROJECT_DIR:-.}" || exit 0
[ -x node_modules/.bin/tsc ] || exit 0

# Nothing to check when no .ts or .tsx file differs from the last commit.
if git diff --quiet HEAD -- '*.ts' '*.tsx' 2>/dev/null && [ -z "$(git ls-files --others --exclude-standard -- '*.ts' '*.tsx' 2>/dev/null)" ]; then
  exit 0
fi

if ! out=$(npm run --silent typecheck 2>&1); then
  {
    echo 'npm run typecheck failed. Fix these before finishing:'
    echo "$out" | grep -v '^npm \(error\|ERR\)' | head -60
  } >&2
  exit 2
fi
exit 0

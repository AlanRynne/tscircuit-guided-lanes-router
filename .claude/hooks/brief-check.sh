#!/bin/bash
# Stop hook: when code under src/ changed on this branch but brief/ didn't, ask Claude to check the project brief
# against the change before finishing (brief/README.md, "Keeping it in sync"). It asks once per distinct change:
# the change's hash is remembered in .git/brief-reviewed. tests/brief.test.ts covers the mechanical checks.
INPUT=$(cat)
case "$INPUT" in *'"stop_hook_active":true'*|*'"stop_hook_active": true'*) exit 0 ;; esac
cd "${CLAUDE_PROJECT_DIR:-.}" 2>/dev/null || exit 0
git rev-parse --git-dir >/dev/null 2>&1 || exit 0
BASE=$(git merge-base HEAD origin/dev 2>/dev/null || git merge-base HEAD dev 2>/dev/null) || exit 0
# Committed and uncommitted changes since the branch left dev.
CHANGED=$( { git diff --name-only "$BASE"; git ls-files --others --exclude-standard; } | sort -u)
echo "$CHANGED" | grep -q '^src/' || exit 0
echo "$CHANGED" | grep -q '^brief/' && exit 0
STAMP="$(git rev-parse --git-dir)/brief-reviewed"
HASH=$(git diff "$BASE" -- src | git hash-object --stdin)
[ -f "$STAMP" ] && [ "$(cat "$STAMP")" = "$HASH" ] && exit 0
echo "$HASH" > "$STAMP"
FILES=$(echo "$CHANGED" | grep '^src/' | head -20 | tr '\n' ' ')
REASON="Code under src/ changed on this branch (${FILES}) but brief/ did not. Before finishing, read brief/decisions.md, brief/scope.md and brief/flow.md against the diff (git diff ${BASE} -- src). If the change alters a decision, the scope, the flow or the agent contract, update the brief in the same branch (a changed decision is marked superseded, never rewritten). If not, say in one line why the brief is unaffected. This check asks once per change."
printf '{"decision":"block","reason":%s}\n' "$(printf '%s' "$REASON" | python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()))' 2>/dev/null || printf '"%s"' "$REASON")"

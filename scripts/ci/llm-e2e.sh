#!/usr/bin/env bash
#
# llm-e2e.sh — drive the REAL pipeline with a real model on a toy repo, the whole core cycle:
#   cohorte install → sync → /cohorte-spec → /cohorte-build → (a planted defect) → /cohorte-review
#   → /cohorte-fix → /cohorte-review → /cohorte-verify → /cohorte-ship
# and assert on what lands on disk (spec status, code + tests, build.json, readiness.json, verdict.json,
# verify.json, the ship commit, the local remote) — never on prose. It is the only test that can catch a
# regression in the prompts themselves.
#
#   LLM_E2E_CONFIRM=yes scripts/ci/llm-e2e.sh                      the commands, one by one
#   LLM_E2E_CONFIRM=yes LLM_E2E_MODE=autopilot scripts/ci/llm-e2e.sh   the autopilot: ticket → take → CP1 →
#                                                                    build → review → fix → verify → CP3 → ship
#   LLM_E2E_CONFIRM=yes LLM_E2E_STAGES="build review" scripts/ci/llm-e2e.sh   a subset of the commands
#
# It runs a REAL `claude` and costs money: a few dollars for build + review, roughly $5–15 for a full cycle.
# The claude it runs uses a throwaway CLAUDE_CONFIG_DIR, so it needs CLAUDE_CODE_OAUTH_TOKEN (`claude
# setup-token`) or ANTHROPIC_API_KEY — never your own login or config.
# It refuses to start without LLM_E2E_CONFIRM=yes. Everything happens in a throwaway folder (mktemp, or
# LLM_E2E_DIR, which must be empty): the toy repo, its bare "origin", and the cohorte install
# (CLAUDE_CONFIG_DIR) — never one of your projects, never your own ~/.claude. Not in CI: run it by hand,
# once, before a release that changes the commands' prompts.

set -uo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
[ "${LLM_E2E_CONFIRM:-}" = yes ] || { echo "llm-e2e: runs a real claude and costs money — set LLM_E2E_CONFIRM=yes to run it"; exit 2; }
command -v claude >/dev/null || { echo "llm-e2e: no claude CLI on PATH"; exit 2; }
[ -n "${CLAUDE_CODE_OAUTH_TOKEN:-}${ANTHROPIC_API_KEY:-}" ] || { echo "llm-e2e: needs CLAUDE_CODE_OAUTH_TOKEN (claude setup-token) or ANTHROPIC_API_KEY — it never uses your own login"; exit 2; }
MODE=${LLM_E2E_MODE:-commands}
STAGES=${LLM_E2E_STAGES:-"spec build defect review fix review2 verify ship"}
has() { case " $STAGES " in *" $1 "*) return 0;; *) return 1;; esac; }
work=${LLM_E2E_DIR:-$(mktemp -d)}
if [ -n "${LLM_E2E_DIR:-}" ] && [ -n "$(ls -A "$work" 2>/dev/null)" ]; then echo "llm-e2e: LLM_E2E_DIR must be empty"; exit 2; fi
home="$work/home"; repo="$work/repo"; logs="$work/logs"
mkdir -p "$home" "$repo" "$logs"
fails=0
pass() { echo "  ✓ $1"; }
fail() { echo "  ✗ $1"; fails=$((fails + 1)); }

# Install into a throwaway config dir: commands, agents, workflows, core. The CLI's own login
# (HOME/.claude.json or ANTHROPIC_API_KEY) is untouched.
CLAUDE_CONFIG_DIR="$home/.claude" COHORTE_NO_VERSION_CHECK=1 node "$root/bin/cli.js" install </dev/null >"$logs/install.log" 2>&1 \
  && pass "cohorte install" || { fail "cohorte install"; cat "$logs/install.log"; exit 1; }
export CLAUDE_CONFIG_DIR="$home/.claude" COHORTE_NO_VERSION_CHECK=1
# one cheap call first: a login problem is said now, not as six failed stages
probe=$(cd "$work" && claude -p "reply with the single word ok" --model haiku --max-turns 1 --output-format json </dev/null 2>&1)
case "$probe" in *'"is_error":false'*) pass "claude answers with the token";; *) echo "llm-e2e: claude does not answer in the throwaway config: $(printf %s "$probe" | head -c 300)"; exit 2;; esac

# --- the toy project -----------------------------------------------------------------
cd "$repo"
git init -q -b main
git config user.email e2e@example.invalid; git config user.name e2e
cat > package.json <<'EOF'
{ "name": "e2e-toy", "private": true, "type": "commonjs", "scripts": { "test": "node --test" } }
EOF
mkdir -p src specs
cat > PIPELINE.md <<'EOF'
# e2e-toy

```yaml pipeline-profile
name: e2e-toy
one_liner: A toy library used to test the cohorte pipeline end to end.
project:
  kind: library
package_manager: npm
surfaces:
  - key: lib
    path: src
    label: Library
    agent: lib
    tools: [Read, Write, Edit, Bash, Grep, Glob]
    model: sonnet
    test_cmd: node --test
    test_quiet_cmd: node --test --test-reporter=dot
    lint_cmd: ""
    typecheck_cmd: ""
    build_cmd: ""
    uses_design: false
commands:
  install: "true"
  test: node --test
  test_quiet: node --test --test-reporter=dot
  lint: ""
  typecheck: ""
contract:
  enabled: false
vcs:
  host: none
  default_branch: main
  feature_branch_prefix: feature/
isolation:
  enabled: false
design:
  enabled: false
retrieval:
  provider: none
rbac:
  enabled: false
release_notes:
  enabled: false
gate:
  default_branch: main
  deny: [git push --force, rm -rf]
  ask: []
  ask_on_default_branch: [git push]
  preflight:
    enabled: true
    agents: [cohorte-review]
    max_age_minutes: 30
```

## Conventions

### Shared
- CommonJS modules, no dependencies. Every exported function has a `node:test` test next to it.

### Surface: lib
- One function per file in `src/`, tested in `src/<name>.test.js`.

## Testing
- `node --test` must pass.
EOF
mkdir -p .claude
cat > .claude/gate-config.json <<'EOF'
{ "deny": ["git push --force", "rm -rf"], "ask": [], "ask_on_default_branch": ["git push"], "default_branch": "main",
  "preflight": { "enabled": true, "agents": ["cohorte-review"], "max_age_minutes": 30 } }
EOF
# The surface agent, rendered from the shipped template (the init step does exactly this).
tpl="$home/.claude/cohorte/pipeline/implementer.template.md"
mkdir -p .claude/agents
sed -e 's/<SURFACE_AGENT>/lib/g' -e 's/<SURFACE_LABEL>/Library/g' -e 's#<SURFACE_PATH>#src#g' \
    -e 's/<SURFACE_TOOLS>/Read, Write, Edit, Bash, Grep, Glob/g' -e 's/<SURFACE_MODEL>/sonnet/g' \
    -e 's/<PROJECT_NAME>/e2e-toy/g' -e 's/<SURFACE_EXTRA_NEVER>//g' -e 's/<SURFACE_DESIGN_INPUT>//g' \
    -e 's/<SURFACE_TDD_STEP1>/Write the failing node:test test first./g' \
    -e 's/<SURFACE_CONVENTIONS>/One function per file in src\/, tested in src\/<name>.test.js. CommonJS, no dependencies./g' \
    "$tpl" > .claude/agents/lib.md
cat > specs/sum.md <<'EOF'
---
feature_id: sum
title: Sum of two numbers
status: draft
branch: feature/sum
created: 2026-01-01
migrations: false
reviewed_base:
reviewed_digest:
---

# Sum of two numbers

## 1. Goal & user story

Library users need `sum(a, b)` returning the sum of two finite numbers.

## 2. Scope

**In:** `src/sum.js` exporting `sum(a, b)`, with tests. **Out:** anything else.

## 3. Roles & permissions

None.

## 4. Data model & migrations

None.

## 5. CONTRACT (frozen)

`module.exports = sum` in `src/sum.js`. `sum(a: number, b: number): number` returns `a + b`.
Throws `TypeError('sum expects two finite numbers')` when either argument is not a finite number.

## 6. Surface tasks

- **lib** — implement `src/sum.js` and `src/sum.test.js` (happy path, a negative, the TypeError).

## 8. Design brief (the "spec return")

None (no UI).

## 9. Acceptance criteria / DoD

- [ ] `sum(2, 3) === 5`, `sum(-1, 1) === 0`
- [ ] non-finite input throws `TypeError` with the exact message
- [ ] `node --test` green

## 10. Assumptions & open questions

None.

## Rollback

Not applicable (no migrations).

## Remediation
EOF
printf 'node_modules/\nspecs/reports/\n.claude/preflight.ok\n' > .gitignore
# the allow rules /cohorte-setup writes for the profile's commands (step 5); sync adds the pipeline's own
cat > .claude/settings.json <<'EOF2'
{ "permissions": { "allow": ["Bash(node --test:*)", "Bash(node --test --test-reporter=dot:*)", "Bash(true:*)"] } }
EOF2
# a local bare remote: /cohorte-ship pushes there, never anywhere real (vcs.host: none ⇒ no PR)
git init -q --bare "$work/origin.git" && git remote add origin "$work/origin.git"
git add -A && git commit -q -m "toy repo"
git push -q origin main
CLAUDE_CONFIG_DIR="$home/.claude" COHORTE_NO_VERSION_CHECK=1 node "$root/bin/cli.js" sync . >"$logs/sync.log" 2>&1 \
  && pass "cohorte sync" || fail "cohorte sync"
# the developer ran `claude` here once and accepted the trust dialog (a worktree inherits it)
node -e 'const fs=require("fs"),f=process.argv[1];let s={};try{s=JSON.parse(fs.readFileSync(f,"utf8"))}catch{};s.projects=s.projects||{};s.projects[process.argv[2]]={...(s.projects[process.argv[2]]||{}),hasTrustDialogAccepted:true};fs.writeFileSync(f,JSON.stringify(s,null,2))' "$home/.claude/.claude.json" "$repo"
git add -A && git commit -q -m "wire cohorte" && git push -q origin main   # a worktree starts from origin/main: it must carry the wiring

# --- the autopilot: the flow drives the stages itself ------------------------------------
if [ "$MODE" = autopilot ]; then
  cli=(node "$root/bin/cli.js")
  pty() { python3 "$root/scripts/ci/pty-run.py" node "$root/bin/cli.js" "$@"; }
  printf 'yes\n' | pty ticket create --title "Sum" --need "Library users need sum(a, b)." --criteria "sum(2, 3) === 5" \
    --criteria "non-finite input throws TypeError('sum expects two finite numbers')" --type feature --project "$repo" >"$logs/ticket.log" 2>&1 \
    && pass "ticket created (the person typed yes)" || fail "ticket create (see logs/ticket.log)"
  "${cli[@]}" take sum --no-lead --json --project "$repo" >"$logs/take.json" 2>"$logs/take.log"
  wt=$(node -p "require('$logs/take.json').feature.worktree" 2>/dev/null)
  [ -n "$wt" ] && [ -d "$wt" ] && pass "take --no-lead: the worktree $wt" || { fail "take (see logs/take.log)"; exit 1; }
  sed 's/^status: draft/status: frozen/' specs/sum.md > "$wt/specs/sum.md"
  (cd "$wt" && git add -A && git commit -q -m "spec: sum (frozen)")
  "${cli[@]}" checkpoint sum approve --note "the plan is right, go" --json --project "$repo" >"$logs/autopilot.json" 2>"$logs/autopilot.log"
  rc=$?
  rest=$(node -p "require('$logs/autopilot.json').rest.waiting" 2>/dev/null)
  [ "$rc" = 2 ] && [ "$rest" = cp3 ] && pass "the autopilot ran build → review → (fix) → verify and stopped at CP3" \
    || fail "the autopilot ended with exit $rc, resting at '$rest' (see logs/autopilot.log)"
  stages=$(node -p "require('$logs/autopilot.json').feature.stages.map((s) => s.stage + ':' + s.status).join(' ')" 2>/dev/null)
  echo "    stages: $stages"
  case " $stages " in *" build:done "*) pass "a build stage finished";; *) fail "no finished build stage";; esac
  case " $stages " in *" review:done "*) pass "a review stage finished";; *) fail "no finished review stage";; esac
  [ -f "$wt/src/sum.js" ] && pass "src/sum.js written in the worktree" || fail "src/sum.js missing in the worktree"
  (cd "$wt" && node --test >"$logs/test.log" 2>&1) && pass "the worktree's tests are green" || fail "node --test red in the worktree"
  v=$(node -p "require('$wt/specs/reports/sum.verdict.json').verdict" 2>/dev/null)
  [ "$v" = SHIP ] && pass "the last review says SHIP" || fail "the last verdict is '$v'"
  if [ "$rest" = cp3 ]; then
    printf 'yes\n' | pty checkpoint sum approve --json --project "$repo" >"$logs/ship.log" 2>&1
    git -C "$work/origin.git" rev-parse -q --verify refs/heads/feature/sum >/dev/null && pass "CP3 approved: feature/sum pushed to the (local) remote" || fail "feature/sum not on the remote (see logs/ship.log)"
    [ "$(git -C "$work/origin.git" rev-parse main)" = "$(git -C "$repo" rev-parse main)" ] && pass "the remote's main is untouched" || fail "the remote's main moved"
  fi
  "${cli[@]}" autopilot sum --status --json --project "$repo" >"$logs/status.json" 2>/dev/null
  cost=$(node -p "require('$logs/status.json').feature.costUsd" 2>/dev/null)
  [ -n "$cost" ] && echo "  (the feature's recorded cost: \$$cost)"
  echo ""; echo "logs: $logs"
  if [ "$fails" -gt 0 ]; then echo "llm-e2e (autopilot): $fails failure(s)"; exit 1; fi
  echo "llm-e2e (autopilot): OK"; exit 0
fi

# --- the real model ---------------------------------------------------------------------
# The commands live in the throwaway install (CLAUDE_CONFIG_DIR, exported above).
run() { # run <name> <prompt>
  local name=$1 prompt=$2
  claude -p "$prompt" --permission-mode acceptEdits --output-format json \
    --allowedTools "Bash Read Write Edit Glob Grep Agent Task" \
    --max-turns 60 < /dev/null > "$logs/$name.log" 2>&1
  echo $?
}
# --- spec: freeze the draft (every section is answered: nothing to ask) ---
if has spec; then
  rc=$(run spec "/cohorte-spec sum — every section of specs/sum.md is answered and the human approved it as written: freeze it without asking anything.")
  [ "$rc" = 0 ] && pass "/cohorte-spec exits 0" || fail "/cohorte-spec exits $rc"
  grep -q '^status: frozen' specs/sum.md && pass "the spec is frozen" || fail "specs/sum.md is not frozen"
else
  sed -i.bak 's/^status: draft/status: frozen/' specs/sum.md && rm -f specs/sum.md.bak
fi
git checkout -q -b feature/sum 2>/dev/null || git checkout -q feature/sum

has build || { echo "llm-e2e: no build stage — nothing more to do"; exit $(( fails > 0 )); }
rc=$(run build "/cohorte-build sum")
[ "$rc" = 0 ] && pass "/cohorte-build exits 0" || fail "/cohorte-build exits $rc"
[ -f src/sum.js ] && pass "the surface agent wrote src/sum.js" || fail "src/sum.js missing"
ls src/*.test.js >/dev/null 2>&1 && pass "…and a test file" || fail "no test file in src/"
node --test >"$logs/test.log" 2>&1 && pass "the built code passes its tests" || fail "node --test is red"
[ -f specs/reports/sum.readiness.json ] && pass "readiness.json written" || fail "readiness.json missing"
[ -f specs/reports/sum.build.json ] && pass "build.json written" || fail "build.json missing"

verdict() { node -p "require('./specs/reports/sum.verdict.json').verdict" 2>/dev/null; }

# --- a planted defect, so that review has something to find and fix something to fix ---
if has defect && [ -f src/sum.js ]; then
  # the contract's error message, changed: a spec violation any reviewer must catch
  sed -i.bak "s/sum expects two finite numbers/bad input/" src/sum.js && rm -f src/sum.js.bak
  grep -q "bad input" src/sum.js && pass "defect planted (wrong TypeError message)" || fail "could not plant the defect"
  git add -A && git commit -q -m "wip" || true
fi

rc=$(run review "/cohorte-review sum")
[ "$rc" = 0 ] && pass "/cohorte-review exits 0" || fail "/cohorte-review exits $rc"
if has defect; then
  v=$(verdict)
  [ "$v" = REVISE ] || [ "$v" = BLOCK ] && pass "the planted defect is caught ($v)" || fail "the planted defect was not caught (verdict '$v')"
fi
if has fix; then
  rc=$(run fix "/cohorte-fix sum")
  [ "$rc" = 0 ] && pass "/cohorte-fix exits 0" || fail "/cohorte-fix exits $rc"
  grep -q "sum expects two finite numbers" src/sum.js && pass "the fix restored the contract's message" || fail "src/sum.js still violates the contract"
  grep -q '^## Remediation' specs/sum.md && [ "$(sed -n '/^## Remediation/,$p' specs/sum.md | wc -l)" -gt 1 ] && pass "the review was appended to the spec's Remediation" || fail "Remediation is empty"
  node --test >"$logs/test-fix.log" 2>&1 && pass "tests green after the fix" || fail "node --test red after the fix"
fi
if has review2; then
  rc=$(run review2 "/cohorte-review sum")
  [ "$rc" = 0 ] && pass "second /cohorte-review exits 0" || fail "second /cohorte-review exits $rc"
fi
if [ -f specs/reports/sum.verdict.json ]; then
  v=$(node -p "require('./specs/reports/sum.verdict.json').verdict" 2>/dev/null)
  case "$v" in SHIP|REVISE|BLOCK) pass "verdict.json has a verdict ($v)";; *) fail "verdict.json verdict is '$v'";; esac
  [ "$v" = SHIP ] && grep -q '^reviewed_digest: [0-9a-f]\{16\}' specs/sum.md && pass "SHIP stamps the freshness digest" \
    || { [ "$v" != SHIP ] && pass "not SHIP ⇒ no stamp expected"; } || fail "SHIP without a freshness stamp"
else
  fail "verdict.json missing"
fi
[ -f .claude/preflight.ok ] && pass "the preflight ran and stamped" || fail "no preflight stamp"

if has verify; then
  rc=$(run verify "/cohorte-verify sum")
  [ "$rc" = 0 ] && pass "/cohorte-verify exits 0" || fail "/cohorte-verify exits $rc"
  if [ -f specs/reports/sum.verify.json ]; then
    vv=$(node -p "require('./specs/reports/sum.verify.json').verdict" 2>/dev/null)
    case "$vv" in PASS|SKIPPED) pass "verify.json written ($vv)";; *) fail "verify.json verdict is '$vv'";; esac
  else fail "verify.json missing"; fi
fi

if has ship; then
  if [ "$(verdict)" != SHIP ]; then fail "not SHIP after the fix round — /cohorte-ship skipped"
  else
    # 4.3.0 (lot 4): the code check the command and the gate rely on, when this checkout ships it
    if [ -x "$home/.claude/cohorte/pipeline/scripts/ship-check.sh" ]; then
      "$home/.claude/cohorte/pipeline/scripts/ship-check.sh" sum >"$logs/ship-check.log" 2>&1 && pass "ship-check passes before /cohorte-ship" || fail "ship-check fails (see logs/ship-check.log)"
    fi
    before=$(git -C "$work/origin.git" rev-parse main)
    rc=$(run ship "/cohorte-ship sum — the human approved shipping. vcs.host is none: commit and push the feature branch, no PR.")
    [ "$rc" = 0 ] && pass "/cohorte-ship exits 0" || fail "/cohorte-ship exits $rc"
    git -C "$work/origin.git" rev-parse -q --verify refs/heads/feature/sum >/dev/null && pass "feature/sum pushed to the (local) remote" || fail "feature/sum not on the remote"
    [ "$(git -C "$work/origin.git" rev-parse main)" = "$before" ] && pass "the remote's main is untouched" || fail "the remote's main moved"
    grep -Eq '^status: (shipped|in-review)' specs/sum.md && pass "the spec's status moved on ($(sed -n 's/^status: //p' specs/sum.md))" || fail "spec status is $(sed -n 's/^status: //p' specs/sum.md)"
    [ -z "$(git status --porcelain -- src)" ] && pass "nothing left uncommitted in src/" || fail "src/ has uncommitted changes"
  fi
fi
cost=$(cat "$logs"/*.log 2>/dev/null | grep -o '"total_cost_usd":[0-9.]*' | cut -d: -f2 | paste -sd+ - | bc 2>/dev/null)
[ -n "$cost" ] && echo "  (reported cost: \$$cost)"

echo ""
echo "logs: $logs"
if [ "$fails" -gt 0 ]; then echo "llm-e2e: $fails failure(s)"; exit 1; fi
echo "llm-e2e: OK"

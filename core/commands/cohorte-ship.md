---
model: sonnet
description: At a SHIP verdict, dispatch the release agent to commit, push, and open the PR (with your confirmation).
argument-hint: <feature_id>
---

You are the **lead**. Ship feature **$ARGUMENTS**. This is the outward-facing gate.

> Read `.claude/profile.json` `vcs` (host, remote, default_branch, feature_branch_prefix) (the parsed `pipeline-profile` block; absent ⇒ read that block in `PIPELINE.md`) **and
> §`release_notes`** — §2b below is skipped or required based on it, and skipping it when it is
> required opens a PR that CI fails on arrival.
>
> **Kanban** (`<core>/pipeline/schema/kanban.md`) is mirrored in **explicit steps** below, not as an afterthought:
> §1 moves the card → **Ship**; §4 moves it → **Shipped** and writes the PR number. Both are one
> call to `<core>/pipeline/scripts/kanban-move.sh auto …`, which resolves the board from the config itself and exits 0 with a
> `kanban: <reason>` line when there is none. **Never decide "no board is configured" without running
> it** — a ship session that inferred that, having opened neither the config nor `PIPELINE.md`, is
> exactly how a merged feature's card stayed in "Ready to build". Do not skip §4's move either.

## 0. Re-entry — a spec already past this command

`grep '^status:' specs/$ARGUMENTS.md` first. `shipped` means a PR is (or was) open — reconcile it
instead of shipping twice: `gh pr view <the branch §1 resolves> --json state,mergedAt,url` (no `gh` /
not github ⇒ ask the human what happened to the PR):
- `MERGED` ⇒ set `status: merged` (`<core>/pipeline/schema/spec-status.md`) and say so; go straight to §5's teardown.
- `OPEN` ⇒ nothing to ship again: go to §5's CI watch (a red check routes per §5).
- `CLOSED` (not merged) ⇒ ask the human: reopen and continue (`/cohorte-fix` on what killed it), or
  drop it — then set `status: abandoned`. Never decide that alone.
- **No PR for the branch** — §2 flipped the status but the release never completed (the release
  agent died, or the human stopped it): go to **§3** (the review gate passed before the flip, and
  the §2b release note is now in the tree, so re-running §1's freshness check would call the
  verdict stale for a file this command wrote). Confirm with the human first.

`merged` / `abandoned` ⇒ done already: say so and stop. Anything else ⇒ §1.

## 1. Pre-flight (confirm before doing anything irreversible)

- **Run the ship check — code, not this prose, decides.** One call, from the feature's checkout:
  `<core>/pipeline/scripts/ship-check.sh $ARGUMENTS --json` (`schema: cohorte.ship-check/1`). It reads
  every condition below from the files and prints one `checks[]` entry per condition
  (`pass` · `fail` · `confirm` · `skip`):
  - **exit 1** ⇒ **refuse.** Relay each `missing[]` line verbatim, with its route (`/cohorte-fix`,
    `/cohorte-review`, `/cohorte-verify`, `/cohorte-spec`), and stop. No human override here: a red
    condition is fixed, not waived.
  - **exit 3** ⇒ only questions for the human are left (`confirm`: `verify`, `dod`). Ask each one as
    written below; on an explicit yes to all, re-run with `--confirmed <the names>` (e.g.
    `--confirmed verify,dod`) and continue only on exit 0. A no ⇒ stop. Never pass `--confirmed` for a
    question the human did not answer yes to in this session.
  - **exit 0** ⇒ every condition holds; it wrote `.claude/ship.ok`, the stamp the gate checks before
    the release agent's `git push` / `gh pr create` (a push of code that differs from what passed is
    asked, and refused unattended).
  - script absent (older core) ⇒ stop: `cohorte update`. Never apply the conditions by hand instead.

  What it checks, so you can explain a refusal (it is the contract `/cohorte-review` and
  `/cohorte-verify` write):
  - **The review gate** — `specs/reports/$ARGUMENTS.verdict.json`, never the chat: `verdict` is
    `SHIP` with no `aborted` key; `unreviewed` is `[]`; `severity.HIGH` and `severity.MEDIUM` are both
    `0` (route: `/cohorte-fix $ARGUMENTS`, or the human parks MEDIUMs through `/cohorte-review`'s park
    step, which rewrites this file); the spec front-matter carries `reviewed_base` **and**
    `reviewed_digest`. A legacy spec — `verdict.json` is absent AND the spec carries no stamp AND
    predates the gate — fails the check: the human may still decide to ship it on their own word, and
    then they confirm the push the gate asks them about (an unattended run cannot ship it).
  - **Freshness** — `<core>/pipeline/scripts/feature-diff.sh --base <reviewed_base> --digest` (untracked
    files included, `specs/` + `.claude/` and the release note excluded) equals `reviewed_digest`;
    otherwise the verdict is **stale**: `/cohorte-review $ARGUMENTS`.
  - **Readiness and preflight** — `specs/reports/$ARGUMENTS.readiness.json` is `READY` or
    `RESERVATIONS`, and `.claude/preflight.ok` carries this tree's digest.
  - **Migrations need a way back** — `<core>/pipeline/scripts/verify-run.sh rollback-check
    specs/$ARGUMENTS.md` (`migrations: true` with an empty `## Rollback` ⇒ back to `/cohorte-spec`).
  - **Runtime gate** (`<core>/pipeline/schema/verify.md` §Ship), only when configured:
    `specs/reports/$ARGUMENTS.verify.json` `FAIL` ⇒ **refuse**, stale or not; a `PASS` whose `digest`
    equals `reviewed_digest` passes; absent, `SKIPPED` or a stale `PASS` ⇒ `confirm`: ask **"not
    verified at runtime — ship anyway?"** (say which case, and that `/cohorte-verify $ARGUMENTS` would
    settle it).
  - **DoD** — every `- [ ]` under §`Acceptance criteria / DoD` ticked, else `confirm`: list the open
    ones and ask the human to confirm shipping anyway (they may be deferred on purpose). Verify, don't
    tick — `/cohorte-review` owns the ticking, `/cohorte-verify` the `· runtime` items.
  - **Branch** — HEAD is `<prefix>$ARGUMENTS` (below), never the default branch.
- Show `git status` + `<core>/pipeline/scripts/feature-diff.sh --default <default_branch> --numstat`
  (what ships, new files included); confirm the branch is `<prefix>$ARGUMENTS`, where `<prefix>`
  is `vcs.patch_branch_prefix` (falling back to `fix/` on a profile that predates the key) when the
  spec front-matter carries `kind: patch`, and `vcs.feature_branch_prefix` otherwise. Resolve it once
  here and pass the **literal** branch to §3's dispatch — the release agent must not re-derive it.
- **Ask the human to confirm** they want to commit, push, and open the PR. Wait for yes.
- After the yes: `<core>/pipeline/scripts/kanban-move.sh auto $ARGUMENTS ship`. Report what it
  printed — `moved #…` or `kanban: <reason>` — never a guess about which happened.

## 2. Mark the spec shipped (BEFORE dispatch, so it ships in the same commit)

Once the human confirms, edit `specs/$ARGUMENTS.md` front-matter `status: → shipped` — **before**
dispatching the release agent, so the status flip is part of the tree it commits (otherwise it lands
uncommitted after the PR opens). Only flip after the human's "yes"; if they decline, leave it.

## 2b. Write the release note (only if `release_notes.enabled` — same reason: it must ship in the commit)

`release_notes.enabled: false` (or `tool: none`) ⇒ skip this section entirely, silently.

Otherwise **you** write it — never the release agent, never the implementers. Picking the bump is
project policy and the prose is outward-facing copy; both are the lead's, exactly like the contract.
See `<core>/pipeline/schema/release-notes.md`.

- Write `<release_notes.dir>/<release_notes.filename>` (`<feature_id>` substituted), front-matter
  carrying the **single** key `release_notes.anchor_package` and the chosen level, then the prose body
  in `release_notes.language`.
- **Choose the level** against `release_notes.guidance`, and refuse any level in
  `release_notes.forbid_levels` (a `0.x` repo forbidding `major` declares the rupture `minor`).
- **Ambiguous between two defensible levels?** State your reading in one line and **ask the human to
  pick** before writing. A wrong bump becomes a published version number.
- A `kind: patch` spec is a `patch` bump by default — that is what the level means. It is a default,
  not a rule: a bug fix that changes documented behaviour is still a `minor`, and one that removes it
  is still breaking. Say which you chose when it isn't `patch`.
- The body describes what changed **for the user**, from the spec §1/§2 — no client names, no internal
  paths, no exploitable attack vector, no file lists.
- If the feature genuinely must move no version, use `release_notes.empty_cmd` instead. Prefer that to
  skipping: the CI job wants a file, not a version.
- Then say in one line which level you chose and why — this is the human's last chance to correct it
  before it is committed.

> **Why this is its own gate.** The requirement usually lives in the project's `<memory>`, which this
> flow never reads. Skip it and everything below still "succeeds": commit, push, PR opened, kanban card
> moved to **Shipped** — and CI red on a job nobody watched. The feature reads as shipped while being
> unmergeable.

## 3. Dispatch the `cohorte-release` agent

Spawn one agent (`subagent_type: cohorte-release`):
"Release feature `$ARGUMENTS` on branch
`<the branch §1 resolved>`. Before committing, run `<core>/pipeline/scripts/ship-check.sh $ARGUMENTS
<the --confirmed list §1 used, if any>` and stop on a non-zero exit, relaying it (§2/§2b changed the
tree, so the stamp is re-made here). Read `.claude/profile.json` `vcs` first. Spec: `specs/$ARGUMENTS.md` (already
`status: shipped` — stage it). Write conventional commit(s), push (no force), open the PR (use `gh` if
`host: github` + available; else emit the compare URL + drafted PR body from `<core>/templates/pr-body.md`).
Stage **all** the feature's changes including `specs/$ARGUMENTS.md` and, if `release_notes.enabled`, the
release note at `<release_notes.dir>/<release_notes.filename>` — it is already written, stage it as-is and
never author or edit one yourself. Never edit source, never force-push, never run migrations."

## 4. Relay + move the card to Shipped (do not skip)

Print the release agent's report: commit SHA(s), pushed branch, PR URL (or compare URL + drafted body).
Confirm `specs/$ARGUMENTS.md` was committed as `status: shipped` (part of the release commit), and — if
`release_notes.enabled` — that the release note is in that same commit
(`git show <sha> --stat | grep <release_notes.dir>`). Missing ⇒ commit and push it now, before §5's CI
watch, rather than letting the job go red.

**Move the card to Shipped — required, and verify it actually moved.** Run
`<core>/pipeline/scripts/kanban-move.sh auto $ARGUMENTS shipped --pr <num>`, which **appends the PR
number** so the line reads `- [ ] <title> #$ARGUMENTS — PR #<num>`. Take `<num>` from the PR URL
(`…/pull/13` ⇒ `13`); **always pass it when a PR was created** (the `gh` path) — it is what a
board reader turns into a PR link. If only a compare URL was emitted (no PR yet), drop `--pr`.

Then **read the script's own output**, which is the verification: `moved #$ARGUMENTS -> Shipped
(PR #<num>)` means done, and a `kanban: <reason>` line means the mirror is off and says why. Both are
exit 0 and they are not interchangeable — say which one you got. Only if it moved, confirm placement
with a **grep for `#$ARGUMENTS`** on the board it named (with surrounding heading context —
`grep -B20 '#$ARGUMENTS' | grep '^##'`, or an offset-limited Read around the match): exactly one card,
under the `shipped` heading — never re-read the whole board into context.

## 5. After the PR — CI gate + teardown

- If `host: github` and `gh` is available, watch the PR's checks (`gh pr checks <url> --watch`) and
  report the result — the human merges only on green. A red check ⇒ back to `/cohorte-fix $ARGUMENTS`,
  **except** a red `release_notes.ci_job`: that one is this command's own miss, not a code finding —
  write the note per §2b, commit, push, and re-watch. Never send a missing release note through `/cohorte-fix`.
- Once the PR is **merged** (the human says so, or §0's `gh pr view` shows `MERGED`): set the spec's
  `status: merged` (and `pr: <num>` — `/cohorte-revert` finds the merge commit from it) and commit that one line on the default branch when the human next commits there
  (or leave it to `/cohorte-check`'s reconcile — it does the same check). If `isolation.enabled`, propose the teardown —
  `scripts/remove-feature.sh $ARGUMENTS` (add `--drop-db` to also drop the feature db; kept by
  default). It removes the worktree, deletes the merged branch, frees the slot. Never run it before
  the merge is confirmed, and only with the human's go-ahead (the gate will ask anyway).
- **Write the journal** once the merge is confirmed, BEFORE clearing the report buffer (it is the journal's
  source): run `/cohorte-journal $ARGUMENTS merged` (`<core>/pipeline/schema/learning.md`). It stops by
  itself when the feature is already journaled — the autopilot journals before it starts this command.
- **Propose the product and profile updates** — what shipped changes what the product does, and sometimes
  how the repo is built; nobody should have to remember either:
  - **Product** — draft, in business language (`PRODUCT.md`'s own register: no paths, no technology), the
    lines this feature adds or changes in `PRODUCT.md` — read from the spec §1/§2 and its DoD.
  - **Profile** — if the merged diff touched a manifest, a lockfile's dependency set, a workspace or CI
    config, a Dockerfile/compose file, or added a top-level source folder, say which and that the technical
    profile (stack, surfaces, commands) may be stale.
  Append both to `<main>/.claude/product-updates.md` (`<main>` = the main checkout,
  `$(dirname "$(git rev-parse --git-common-dir)")`; gitignored; create it with a `# Pending product and
  profile updates` heading): one `## $ARGUMENTS — <title> (<date>)` section with the drafted lines and, when
  relevant, a `- profile: <what changed> → /cohorte-update` line. It is a **proposal**: never edit
  `PRODUCT.md` or `PIPELINE.md` from here. A person in this session ⇒ ask once (AskUserQuestion: **Update
  now** runs `/cohorte-product`, which applies the queue with their review · **Later** leaves it queued, and
  the product owner and the next `/cohorte-product` see it). Under the autopilot ⇒ only queue it.
- **Clear the report buffer** once the merge is confirmed and the journal is written (never before —
  `/cohorte-fix`, a re-review and `/cohorte-journal` read it): in the main checkout, one Bash call —
  `rm -f specs/reports/$ARGUMENTS.verify/* 2>/dev/null; rmdir specs/reports/$ARGUMENTS.verify 2>/dev/null; rm -f specs/reports/$ARGUMENTS.* specs/reports/$ARGUMENTS-brainstorm.md`
  (plain `rm -f` + `rmdir`, never `rm -rf`, which many profiles' gate denies).
  These are gitignored, derived files: the spec, its `## Remediation` history and the merged code keep
  everything worth keeping. Say how many files went.
- Feature closed — **recommend a `/clear`** before starting the next one; nothing from this session
  is needed again (spec `merged`, board updated, buffer cleared).

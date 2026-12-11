---
description: Interactively capture a frozen feature spec, or a short patch spec for a bug (kind: patch), or apply a review return, into specs/<id>.md.
argument-hint: [ticket id, feature, bug (description / stack trace) OR review report]
---

You run the **spec** step in the main thread — interactive, with the human. Pasted input below:

**$ARGUMENTS**

> Read `.claude/profile.json` first (the parsed `pipeline-profile` block; absent ⇒ read that block in `PIPELINE.md`): `contract` (mechanism/path — so §5 names the right schema types),
> `design.enabled` (whether §8 matters); then `PIPELINE.md` §Conventions. Use `specs/_template.md` as the section list.
>
> **Decision journal** (`<core>/pipeline/schema/decisions.md`): read `specs/_decisions.md` §Live if it exists — one
> line per standing decision, so it is cheap. It is the ONLY place the project's transverse rules
> live; a spec that contradicts one silently un-decides it. Absent ⇒ nothing to honour yet.
>
> **Kanban** (`<core>/pipeline/schema/kanban.md`): when the spec opens, run
> `<core>/pipeline/scripts/kanban-move.sh auto <feature_id> spec --title "<human title>"`; on freeze
> (`status: frozen`, Mode A), the same call with `ready`. `auto` resolves the board from the config itself and exits 0 with a
> `kanban: <reason>` line when there is none — so **never decide "no board is configured" without
> running it**.

> **A ticket id as the input** (one kebab-case word, e.g. `export-csv`): run `cohorte ticket show <id> --json`
> (one plain command per Bash call — no `&&`, `;`, `|`, redirect or `$(…)`: the gate and the permission rules read it whole). It exists ⇒ this spec is that ticket's: the ticket id **is** the `feature_id` (never
> derive another slug — it is the join key of the ticket, its card and every report), and its need,
> value, acceptance criteria and out-of-scope are the input of Mode A (its criteria become §9 DoD lines,
> worded as checks). After the freeze (Mode A step 6), link it to the company flow with
> `cohorte adopt <id> --json`: the flow now follows the feature — its next step (the build) is a
> checkpoint in `cohorte ui`, or `cohorte autopilot <id>` in a terminal; `/cohorte-build <id>` by hand
> works as before. Not found ⇒ it is not a ticket: treat the input as a described feature (or a bug, Mode P).
> A ticket of `type: bug` ⇒ Mode P, with the ticket id as the `feature_id`.

Detect the mode from the input:

- **A bug** (a ticket of `type: bug`, a symptom, a stack trace, "it used to work") ⇒ **Mode P**.
- **A review report** ⇒ **Mode B**.
- Anything else (a ticket, a described feature, a staged return, empty) ⇒ **Mode A**.

## Mode A — new spec (input is a ticket, a described feature, or empty)

1. If empty, look for a staged return in `specs/reports/*-brainstorm.md` (an older pipeline's output);
   one match ⇒ read it and confirm, several ⇒ ask which. None ⇒ ask for a ticket id or a description
   and wait. A feature that is still a vague idea belongs to `/cohorte-ticket` first.
2. **Take the `feature_id` from the ticket** (or a staged return's front-matter) — **never re-derive
   it**: it is the join key of the ticket, its kanban card `#<feature_id>` and every report. Only when
   there is none (a described feature) derive a kebab-case slug, and confirm it.
2b. **Size budget — a spec is a contract, not a novel.** Target ≤ ~300 lines; hard-think at 500.
   Every implementer re-reads the whole spec on every first build, so each extra line is paid
   `surfaces × dispatches` times. If the feature genuinely needs more, that's the signal it is TWO
   features: propose a split (e.g. `<id>-core` + `<id>-admin`, each independently shippable, the
   second consuming the first's contract) and let the human pick. Trim the usual bloat before
   writing: exhaustive UI walkthroughs (the design brief carries those), restated conventions
   (PIPELINE.md carries those), speculative edge cases nobody asked for.
3. Walk the human through each section of `specs/_template.md`, **section by section**, with focused
   questions. The critical one is **§5 API CONTRACT** — pin down every endpoint/interface (method, path,
   auth/role, request fields with types/validation, success envelope + data shape, and every error case),
   and name the exact schema/types that will live in the contract file (`contract.path/<id>.<ext>` in the
   profile's `mechanism`). Don't move on until frontend and backend could each build from it with zero
   further questions. _If `contract.enabled` is false, capture the interface precisely in prose instead._
4. Capture the **design brief** content (only if `design.enabled` / the feature has UI): screens,
   states, components, responsive notes — it will be authored to `specs/design/<id>.md` in step 6;
   spec §8 carries only a short summary + the pointer `> full brief: specs/design/<id>.md` (so
   non-design surfaces never re-read the full brief on every dispatch).
4b. **New-surface heads-up.** If the feature clearly introduces an area no existing `surfaces[].path`
   owns (a new service/app/top-level module), note it in the spec (a line in the relevant task section:
   `> needs new surface: <proposed key/path>`). Don't render agents here — `/cohorte-build` §1.5 auto-reconciles
   it. This is just so the human isn't surprised when `/cohorte-build` proposes a new agent.
4c. **Migrations → a way back.** If §4 adds or alters a migration (or the contract changes what is
   persisted), set `migrations: true` in the front-matter and fill `## Rollback` with the human —
   what to revert, what data is lost or irreversible, the exact down step on the dev DB
   (`commands.migrate_down` when it fits). `<core>/pipeline/schema/verify.md` §Migrations. Before the
   freeze, `<core>/pipeline/scripts/verify-run.sh rollback-check specs/<id>.md` must exit 0 —
   `/cohorte-ship` refuses the spec otherwise. Tag DoD lines only a running app can prove
   `· runtime: <check>` (see the template's §9 note), and drop the template's runtime lines that
   do not apply: `rollback` without `migrations: true`, and `e2e` when the profile has no
   `commands.e2e` (retag it `smoke`, or bare `· runtime` for a human check).
5. When the human validates, **freeze**: write `specs/<id>.md` (`status: frozen`, front-matter filled).
   Create the file — do not ask the human to. **Postcondition:** `grep -q '^status: frozen' specs/<id>.md`
   — if it fails the freeze didn't land; fix it before pointing the human at `/cohorte-build`.
5b. **Record the transverse decisions — the journal, not a summary.** Walk what the interview settled
   and keep ONLY the decisions that **outlive this feature**: a rule the next spec would otherwise
   re-litigate or contradict (auth model, id/naming scheme, where a kind of state lives, an error
   convention, a deliberate non-goal that binds future features). Typical yield: **0–3 lines**; zero
   is a normal, healthy outcome for a feature that decided nothing new — never invent lines to fill
   the section. Append them to `specs/_decisions.md` §Live (create the file from
   `<core>/templates/decisions.template.md` on first use), each exactly:
   `- <YYYY-MM-DD> · <area> · <decision> — because <reason> · <feature_id>`
   - **Never** duplicate what §5, `PIPELINE.md` §Conventions or the code already states — the journal
     carries the *non-obvious rule*, not the feature's content. A line that restates a spec section is
     a line every future `/cohorte-spec` pays for and learns nothing from.
   - **Contradicting an existing line** is allowed but never silent: tell the human which line this
     feature overrides, get their go-ahead, then append the new line with
     `· supersedes <YYYY-MM-DD> <area>` and move the old one to `## Superseded`.
   - Append with one `>>` Bash call, not a full-file rewrite (the file is append-only, and reading it
     back to re-write it is the one way to make a bounded file expensive).
6. Author the **design brief** — `specs/design/<id>.md`, rendered via
   `<core>/templates/design-brief.md`.
   _Only if `design.enabled` / the feature has UI; skip entirely for a backend-only feature._
   - **Write it to `specs/design/<id>.md`** (the authored artifact, versioned with the spec; spec §8
     holds the summary + pointer). Create the file — do not ask the human to. Keep it in the
     `specs/design/` subfolder, **not** `specs/<id>....md`: the `specs/*.md` glob that drives the
     kanban backfill and `/cohorte-check` is non-recursive, so a brief in the subfolder never gets mistaken
     for a spec (no phantom card, no bogus stage). Overwrite it on every freeze.
   - Print ONLY the path + a one-line summary — never echo the brief into chat (it would sit in this
     session's history; echo it only if the human asks). Tell the human: copy it from
     `specs/design/<id>.md` into the design tool (if any — typically a fresh design project for this
     feature), then run `/cohorte-build <id>` and hand its design gate the resulting page link(s) — a full
     `https://claude.ai/design/p/<projectId>?file=<file>` link carries its own project + page, no
     profile change needed. (They can also paste the links into the spec's `design_files` themselves.)
     **Recommend a `/clear` before `/cohorte-build`** — the frozen spec + `specs/design/<id>.md` are the whole
     handoff.
7. **Tell the human the next step** (with or without a design brief):
   - **Let it run on its own:** `cohorte adopt <id>` then `cohorte autopilot <id>` in a terminal — it builds,
     reviews and fixes, round after round, until nothing blocking is left, and stops to ask only when a
     human decision is needed.
   - **Step by step instead:** `/cohorte-build <id>`, then `/cohorte-review <id>` and `/cohorte-fix <id>`.
   Say it in the developer's language, in plain words — no pipeline jargon.

## Mode P — a bug: the short patch spec (`kind: patch`)

A bug is already specified by reality: pin it down, do not explore it. No brainstorm, no contract. Do
NOT read `specs/_decisions.md` — a fix decides nothing transverse.

1. **Settle the id first.** A bug ticket ⇒ its id. Otherwise derive `<slug>` from the symptom
   (`500-on-empty-cart`, not `bug-42`), confirm it; the `feature_id` is **`patch-<slug>`**, prefix
   included (spec filename, branch, card and every later command join on it). Then
   `<core>/pipeline/scripts/kanban-move.sh auto <feature_id> spec --title "[patch] <human title>"` and
   report what it printed. Picked an untagged Ideas card? Append `  #<feature_id>` to its line (one
   targeted Edit, located by `grep -n`) **before** the move, or it forks a second card.
2. **Triage — three questions, batched in ONE message**, only what you cannot infer: the **repro**
   (shortest deterministic path; none ⇒ ask whether to go find one or freeze it as a hypothesis — never
   invent one), the **expected behaviour** (often the whole spec), the **blast radius** (what must NOT
   change — §7 Out of scope). Then locate it yourself (retrieval provider, else grep the symptom's
   strings); report the suspected `file:line` in one line.
3. **Map onto surfaces** (`surfaces[].path`) — as many as the fix takes, one line each with why. If the
   fix needs **new** contract surface (a new endpoint, shared type, field crossing surfaces), stop: it
   is a feature — switch to Mode A. Changing an **existing** contract entry is fine: describe the delta
   in §5.
4. **Freeze** `specs/<feature_id>.md` from `<core>/templates/patch.template.md` (`kind: patch`,
   `status: frozen`). Create the file yourself. Budget **~60 lines**; one that wants 200 is a feature or
   a refactor — route it (Mode A, or `specs/refactor-backlog.md`). **§4 Regression test** names the test
   file and what fails today; **§5/§9 keep the feature numbering** (the reviewer and implementers name
   them verbatim — don't renumber). Postcondition: `grep -q '^status: frozen' specs/<feature_id>.md`,
   then `kanban-move.sh auto <feature_id> ready`, reporting what it printed.
5. **Hand off**: the path, the surfaces, the branch `<vcs.patch_branch_prefix><feature_id>` (`fix/` when
   the key is absent), then the same next step as Mode A step 7 (`/cohorte-build <feature_id>` — recommend
   a `/clear` first).

## Mode B — review return (input is a REVIEW REPORT)

1. Read the report — pasted as input, or (whenever nothing is pasted) read from
   `specs/reports/<id>.md`, where `/cohorte-review` stages its last report. Identify `feature_id` from its
   header; open `specs/<id>.md`.
2. Append each finding to the spec's **`## Remediation`**, one per line:
   `- [ ] <severity> · <file:line> · <spec-violation|quality|security|complexity> · <concrete fix>`
   (Keep prior items; add the new round under a dated/numbered subheading.)
3. If a finding implies the **contract** must change, update §5 and flag it so the lead re-authors the
   contract file.
4. Set `status: in-review`. Tell the human to run `/cohorte-build <id>` to re-dispatch fresh agents —
   or, to let the build → review → fix rounds run unattended, `cohorte adopt <id>` then
   `cohorte autopilot <id>` in a terminal.
   **Recommend a `/clear` before `/cohorte-build`** — the spec is the whole handoff.

In both modes the spec is the single source of truth; agents are stateless and read only it + the diff.

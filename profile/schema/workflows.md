## Workflows — deterministic multi-agent runs

Two scripts run under the Claude Code Workflow runtime instead of the lead reasoning out the
fan-out turn by turn:

- **The only implementation** — `<workflows>/cohorte-audit.js`: `/cohorte-audit` is a launcher that runs it,
  and stops (no conversational copy) when the session has no Workflow runtime.
- **An opt-in variant** — `cohorte-review.js`: the conversational `/cohorte-review` stays the default (it is
  what the autopilot's review stage and most people run) and the workflow runs when asked ("run the review
  workflow"). Both apply the one verdict rule of the `cohorte-review` agent (§Severity & verdict) and never
  restate it — `validate-core` checks it.

Both need Claude Code ≥ **2.1.154** with workflows enabled.
`/cohorte-doctor` reports which path a session will take. The interactive commands (`/cohorte-init-pipeline`,
`/cohorte-brainstorm`, `/cohorte-spec`) and the dispatch-only ones (`/cohorte-build`, `/cohorte-ship`) have **no** workflow variant on
purpose: they're interviews or already a single parallel dispatch — a script adds nothing. Running a feature
unattended is the autopilot's job (`cohorte autopilot <id>`), not a workflow's.

Shared design, both scripts:

- **Phase 0 is always `cohorte-profile-reader`** — workflow scripts have no filesystem or shell access, so a
  dedicated agent (`core/agents/cohorte-profile-reader.md`, haiku, read-only) returns the
  `yaml pipeline-profile` block as JSON — one Read of `<state>/profile.json` (already parsed by
  `<sync>`), falling back to parsing `PIPELINE.md` when that file is absent. Every later phase is parameterized from that object.
- **Mechanical phases run on haiku** (profile read, preflight, diff staging, report merging/writing);
  judgment phases dispatch the same pinned agents the commands use (`review` at sonnet, the surface
  implementers at their `surfaces[].model` tier) — the per-surface `model:` routing carries over.
- **Only the verdict comes back.** Bulk (diffs, reports, backlogs) is staged to the same disk
  buffers the commands use (`specs/reports/`, `specs/refactor-backlog.md`); the workflow's return is
  counts + verdict + paths.
- **A dead agent is never a clean result.** `agent()` resolves to `null` when a subagent dies, and a
  dead *reviewer* returns zero findings — byte-identical to a surface that is genuinely clean. Any
  script that derives a verdict from "how many findings came back" must first subtract the agents
  that never answered: `review.js` names them in `unreviewedSurfaces` and refuses to score
  `SHIP`. `scripts/test-workflows.mjs`
  pins this — it is the one invariant the structural checks in `validate-core.mjs` cannot see.
  The conversational commands enforce the same rule by roll call (§Dead agents, `<core>/pipeline/schema/dead-agents.md`); it was the workflows
  that had it first, and for three releases they had it **alone** — the same crash on the
  conversational path went unreported.
- **`review.js`** — preflight gate (aborts red, zero agents), the changed paths listed once and the
  hunks staged per touched surface (§Feature diff, `<core>/pipeline/schema/feature-diff.md` — an empty diff aborts, it is never a SHIP), one
  reviewer per surface in parallel (a dead one retried once), then an **adversarial cross-check**
  phase that tries to refute each CRITICAL/security finding before it can trigger a fix loop. The
  verdict — merged and per surface — is recomputed from the surviving findings by the review
  agent's one rule.
- **`audit.js`** — one auditor per domain (each surface + `shared`), concurrency capped by the
  runtime (~16), merged into `specs/refactor-backlog.md` — only the audited domains' sections are
  rewritten (§Deferred findings, `<core>/pipeline/schema/deferred.md`).
- **No input mid-run.** A workflow runs to completion without questions; anything interactive
  (contract changes, human decisions) belongs to the conversational path. The gate hook still
  fires on workflow subagents (see
  §Preflight, `<core>/pipeline/schema/preflight.md`) — in unattended runs its asks become denies. Know what that means for edits:
  workflow subagents run in **`acceptEdits` whatever the session mode**, so for the length of a
  run `hooks/gate.py` is the only brake on
  what agents write (the project hook also guards the gate's own files on `Write|Edit|MultiEdit|NotebookEdit`). That is stated here rather than discovered.
- **Permissions:** `/cohorte-init-pipeline` and `/cohorte-update-pipeline` extend the generated `settings.json`
  `allow` list with what workflow agents need (the quiet commands, the shipped
  `pipeline/scripts/*.sh`, read-only git incl. `git rev-parse`, and the retrieval provider's MCP
  tools) so a run never stalls mid-workflow on a permission prompt nobody is watching.

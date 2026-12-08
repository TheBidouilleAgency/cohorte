---
model: sonnet
description: Apply the refactor backlog for one or more domains via the surface implementer agents (TDD-first, parallel across independent surfaces), re-verify, then freeze a refactor spec for /cohorte-review → /cohorte-ship.
argument-hint: <domain…> (one or more surface keys, "shared", or "all")
---

You are the **lead**. Refactor domain **$ARGUMENTS** from the `/cohorte-audit` backlog by running **the refactor
workflow** — it is the only implementation of the refactor (4.3.0: the conversational copy was removed,
`<core>/pipeline/schema/workflows.md`).

1. **Run it**: the Workflow tool, workflow **`cohorte-refactor`**, with args `{"domains": [<the keys in
   $ARGUMENTS>]}`, or `{"domains": "all"}`. It reads the open `- [ ]` items of `specs/refactor-backlog.md`,
   refactors `shared` (the contract package) first and alone, then dispatches each surface's implementer in
   parallel (tests first, behavior preserved, migrations additive), verifies per domain with one retry round, then
   — gates green and at least one item cleared — freezes the round as ONE `kind: refactor` spec on its branch,
   moves the kanban card (`kanban-move.sh auto <id> ready`) and ticks the cleared items `· refactor:<id>`.
2. **No Workflow tool in this session** (Claude Code older than 2.1.154, or workflows disabled): **stop**. Say so
   in one line, and that `/cohorte-doctor` shows what is missing. Never refactor conversationally instead.
3. **Relay only its summary**: per domain, items cleared and remaining, and the spec id. Then tell the human the
   next step: `/cohorte-review <spec id>` → `/cohorte-ship <spec id>` (a refactor ships like a feature).
   A domain whose verify stayed red after the retry is reported, not shipped: say which items remain.

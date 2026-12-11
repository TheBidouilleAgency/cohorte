# Plan — Cohorte 1.0 (`@plica/cohorte`)

> Status: **decided by Enzo, 11 December 2026.** Replaces `split-plan.md` (three packages, 5.0) and
> `dedup-proposal.md`, both dropped. Tracked in Jira, project `COH`.

## What Cohorte is

Two uses, and the agents get better as the project grows.

1. **Product owner, PM, anyone non-technical**: create epics and tickets in plain language. The format is the
   same whatever the tracker; the tracker is chosen when Cohorte is set up in a project (Obsidian and Jira first,
   others later as providers).
2. **Lead developer, developer**:
   - hand an epic, a set of tickets or one ticket to an **orchestrator** that runs the sessions and subagents
     itself and asks the developer only when it must;
   - or take one ticket and drive it **step by step**.
3. **Continuous improvement**: every delivered ticket leaves a journal of what went wrong; a retro turns repeating
   patterns into rules (or automatic checks) the developer ratifies one by one; the agents read them, the
   reviewer cites them, and an ineffective rule is flagged. The product description and the project profile are
   kept up to date as features ship.

Anything that serves none of these leaves.

## Decisions

- **New package `@plica/cohorte`, starting at 1.0.0.** The repository moved to `plica-app/cohorte`. The old
  `cohorte` package (1.0.0 → 4.3.0) is deprecated on npm with a pointer to the new one. The command stays `cohorte`.
- **No compatibility**: no aliases for renamed commands, no migration code (1.x/2.x/4.x), no reading of old state.
  Projects are set up again from scratch. Old local state (`cohorte-ui/`) has been deleted.
- **`cohorte ui` is removed** (web dashboard, HTTP server, Docker, jobs). François is the screen; Cohorte stays
  usable alone in the terminal.
- **The autopilot stays and becomes the orchestrator.** It must be made solid before anything is added.
- **One version line, few releases**: a release is tested with a real model before it is published.
- **CHANGELOG restarts at 1.0.0**, linking to the old history; old tags stay.

## Commands (15)

| Command | For | Does | Replaces |
|---|---|---|---|
| `/cohorte-setup` | dev | Set Cohorte up in the project: stack, surfaces, ticket provider | `init-pipeline` |
| `/cohorte-update` | dev | Refresh Cohorte in the project | `update-pipeline` |
| `/cohorte-check` | dev | Check the installation, print the fix for each failure | `doctor` |
| `/cohorte-ticket` | PO | Epics and tickets in plain language, from an idea, an email, a bug | `po`, `intake`, `brainstorm` |
| `/cohorte-product` | PO | What the product does, in business language, kept up to date | `product-map` |
| `/cohorte-audit` | PO / lead | Audit the code and turn the findings into tickets | `audit` (no `refactor`) |
| `/cohorte-plan` | dev | Frame a ticket with the developer: spec and plan to approve | `lead` |
| `/cohorte-run` (`cohorte run`) | dev | The orchestrator: a ticket, an epic or a set, to the end | autopilot, `fleet`, `/cohorte-loop` |
| `/cohorte-spec` | dev | Freeze the spec; a bug gets a short spec | `spec`, `patch` |
| `/cohorte-build`, `-review`, `-fix`, `-verify`, `-ship` | dev | The steps, one at a time | unchanged |
| `/cohorte-learn` | lead | Turn the journal into rules, ratified one by one | `retro` (the journal is written automatically, `learn` disappears) |

Removed: `refactor`, `revert`, `align-ds`, `acceptance`, `vision`, `foundation`, `scaffold`, `new-project`,
`/cohorte-loop`, `cohorte ui`, `--panel`. (CP4 acceptance comes back only if the ticket flow needs it, as part of
`/cohorte-ticket`.)

## Tickets: one format, pluggable providers

- **Cohorte owns the format**: epic and ticket — title, business context, numbered acceptance criteria,
  dependencies, status, parent epic. Validated by code.
- **A provider maps it to a tracker**: create, read, update, list, change status, link. It declares what it
  supports (sprints, components…).
- **Two halves per provider**: code for the format and validation; an agent sheet for access (Jira through the
  Atlassian MCP — no credentials held by Cohorte).
- Chosen by `/cohorte-setup`, stored in the project's config. First providers: Obsidian/local Markdown (today's
  `tracker.ts`) and Jira. Linear, GitHub Issues, GitLab later, without touching the PO or the orchestrator.

## Order of work

1. **Clean-up** — new package, renames, removals, no migration code, `cohorte ui` gone. Smaller surface first, so
   the rest is solidified on what stays.
2. **A solid autopilot** — real-model end-to-end test (extends `scripts/ci/llm-e2e.sh`), decider validated or
   simplified, stream-json contract test, SIGKILLed driver detected, state writes that fail loudly.
3. **Tickets** — canonical format, provider interface, Obsidian and Jira providers, `/cohorte-ticket`.
4. **The orchestrator** — `cohorte run` on an epic or a set: dependencies, parallel worktrees, merge order,
   questions to the developer.
5. **Continuous improvement** — automatic journal, `/cohorte-learn` with ineffective-rule detection and automatic
   checks, rules in the project's agent profiles, product description and profile kept up to date.
6. **1.0.0** — clean repository (no dead code, docs, design notes or branches), README for the two uses, real-model
   test green, `@plica/cohorte@1.0.0` published, old `cohorte` deprecated.

François is out of scope until Cohorte 1.0 is done.

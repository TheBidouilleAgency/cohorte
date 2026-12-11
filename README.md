<div align="center">

<img src="https://raw.githubusercontent.com/plica-app/cohorte/main/assets/cohorte-banner.png" alt="Cohorte — multi-agent development pipeline for Claude Code" width="720">

[![npm version](https://img.shields.io/npm/v/@plica/cohorte?logo=npm&color=cb3837)](https://www.npmjs.com/package/@plica/cohorte)
[![node >=20](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![license: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue)](LICENSE)
[![docs](https://img.shields.io/badge/docs-plica--app.github.io%2Fcohorte-6f42c1)](https://plica-app.github.io/cohorte/)

**[Documentation](https://plica-app.github.io/cohorte/)**

</div>

Cohorte is a multi-agent development pipeline for [Claude Code](https://code.claude.com). Install it once
on your machine, run `/cohorte-setup` in a project, and it adapts to that project's stack. Everything it
generates (profile, agents, gate) is committed with the project.

It has two uses, and the agents get better as the project ships.

## 1. A product owner writes tickets in plain language

Anyone non-technical — a product owner, a PM, a client — talks to `/cohorte-ticket`. It never talks about
code: it challenges the idea, triages raw material (an email, a stack trace, a Slack thread), and proposes
**epics and tickets** in one canonical format (need, value, numbered acceptance criteria, out of scope,
parent epic, dependencies). The requester validates them (CP0). `/cohorte-product` keeps `PRODUCT.md` —
what the product does, in business words — so the product owner knows what already exists.

Tickets live in a **provider** chosen at setup: `markdown` (an Obsidian vault or local notes, the default)
or `jira` (through your own Atlassian MCP server — Cohorte holds no credential).

## 2. A developer hands the work to the orchestrator, or drives it step by step

**Hand it over.** `cohorte run <epic>` takes every ticket of an epic (or the tickets you name) in dependency
order, independent ones in parallel (`--parallel N`), each in its own worktree: the lead frames it (CP1),
the autopilot builds, reviews, fixes and verifies it, you sign off the result (CP3), the PR is opened and
merged in dependency order. It asks you only what waits on you, grouped. One ticket alone:
`cohorte take <id>` then `cohorte autopilot <id>`.

**Drive it yourself**, one command per step, in Claude Code:

```
/cohorte-plan <ticket> → /cohorte-spec → /cohorte-build <id> → /cohorte-review <id> → (/cohorte-fix <id>) → /cohorte-verify <id> → /cohorte-ship <id>
```

The spec is frozen to disk before any code; one stateless implementer per surface (API, web, mobile…)
works from a frozen contract; a read-only reviewer that never saw the conversation audits the result; a
committed gate hook refuses destructive commands for every agent.

## 3. Continuous improvement

Every ticket ends with `/cohorte-journal` (run automatically by the flow and by `/cohorte-ship`): each
finding, red check and correction is written with a stable motif. `/cohorte-learn` counts the motifs across
features and the team's committed history, proposes a rule for each repeating one, and you ratify them one
by one; adopted rules land in `PIPELINE.md` and the implementers' agents, and a rule that keeps being
violated is flagged ineffective. After each merge, the `PRODUCT.md` update and any drift of the project
profile are queued in `.claude/product-updates.md`, proposed by `/cohorte-product` and `/cohorte-update`.

## Install

Prerequisites: Node ≥ 20, Python ≥ 3.9 as `python3` (the gate hook), Claude Code.

```sh
npm i -g @plica/cohorte && cohorte install
```

Then, in Claude Code, in each project, once:

```
/cohorte-setup
```

It detects the stack, asks only the gaps (surfaces, commands, ticket provider…), and writes `PIPELINE.md`,
one agent per surface in `.claude/agents/`, the gate (`.claude/hooks/cohorte-gate.py`) and its settings.
Restart Claude Code after installing or updating. Update with `npm i -g @plica/cohorte@latest && cohorte update`,
then `/cohorte-update` in each project. Remove with `cohorte uninstall` (`--project` for one repo).

## Commands

| Command | Does |
| --- | --- |
| `/cohorte-setup` | Detect the stack, interview the gaps, generate `PIPELINE.md` and the surface agents. Once per project. |
| `/cohorte-update [path]` | Refresh the machine-wide core, re-wire this repo and reconcile its generated files. |
| `/cohorte-check` | Diagnose the installation and print the exact fix for each failure. |
| `/cohorte-ticket [request]` | The product owner: plain-language conversation → epics and ready-to-validate tickets. |
| `/cohorte-product` | Write `PRODUCT.md` — what the product does, in business language, from the code. |
| `/cohorte-audit [path\|domain]` | Audit the code against the conventions and TDD coverage; prioritized backlog, top items proposed as tickets. |
| `/cohorte-plan <ticket>` | The lead: frame a validated ticket with the developer, write the spec, post the plan to approve (CP1). |
| `/cohorte-spec [ticket\|bug\|report]` | Freeze a feature spec, a short patch spec for a bug, or apply a review return. |
| `/cohorte-build <id> [--readiness-only]` | Author the contract, dispatch one implementer per surface in parallel. |
| `/cohorte-review <id> \| --pr <num>` | Read-only review against the frozen spec (or of an incoming PR). |
| `/cohorte-fix <id>` | Apply a review report; re-dispatch only the surfaces with findings. |
| `/cohorte-verify <id>` | Run the app (migrations, dev server, smoke/e2e, screenshots); tick only evidenced runtime items. |
| `/cohorte-ship <id>` | At a SHIP verdict: commit, push, open the PR (with your confirmation), journal after the merge. |
| `/cohorte-fleet plan\|status\|sync` | Several features in parallel: overlap and merge order, one worktree each, post-merge rebase. |
| `/cohorte-journal <id> [merged\|abandoned]` | Write the feature's learning-journal entries (run by the flow and `/cohorte-ship`). |
| `/cohorte-learn [last <n>\|all]` | Count the journal's motifs, propose rules, ratify them one by one, re-render the agents. |

## CLI

```
cohorte install | update            install or refresh Cohorte on this machine
cohorte sync [project]              wire one repo (run by /cohorte-setup and /cohorte-update)
cohorte uninstall [--purge] | --project [project]
cohorte doctor [project] [--porcelain|--json]     the /cohorte-check checks; exits 1 on a bad one (CI)
cohorte specs  [project] [--porcelain|--json]     the spec board
cohorte metrics [project] [--days=N] [--since=ISO] [--runs] [--json]
cohorte version

cohorte ticket list|show <id>|create --title T …|move <id> <status>|pull [--epic KEY]|push <id>
cohorte run <epic|ticket…> [--parallel N]          the orchestrator; --status | --pause | --cancel | --resume
cohorte take <ticket> [--no-lead]                  worktree + feature record, the lead frames it → CP1
cohorte lead <ticket> --note TEXT                  reply to the lead
cohorte checkpoint <ticket> <action> [--note TEXT] CP1/CP2/CP3: approve | correct | continue | reframe | abandon
cohorte autopilot <ticket>                         build → review → fix → verify; --follow | --status | --pause | --cancel | --resume
cohorte merge <ticket>                             merge the PR → journal → done
cohorte adopt <spec-id>                            a spec from a plain session joins the flow
cohorte take-over <ticket>                         clear a stuck lease
cohorte watch [--all] [--interval MS] [--once] --json   one NDJSON line per change
```

Every flow verb takes `--project PATH`, `--json` (versioned, `schemas/`) and `--no-interactive`. A person's
decisions (CP0, CP3 ship, merge, abandon, take-over) need a `yes` typed at a terminal — an agent cannot make
them. `cohorte --help` and `cohorte ticket --help` give the details.

## Privacy

Cohorte sends nothing anywhere: no telemetry. The only network calls are the ones you can see (`git`, `gh`,
the MCP servers you wired, `claude`) plus a read-only version lookup on `registry.npmjs.org`
(`COHORTE_NO_VERSION_CHECK=1` turns it off).

## Development

`cd engine && npm ci && cd .. && npm run build:engine`, then `npm test` (every suite, hermetic, through
`scripts/test-all.mjs`). Layout: `bin/` the CLI, `lib/` install/sync/doctor, `engine/` the flow engine,
`core/` the commands, agents, gate and templates installed on the machine, `profile/` the profile template
and rulebook, `schemas/` the JSON contract.

## License

[AGPL-3.0](LICENSE).

# Tickets — the canonical format

Cohorte owns one format for epics and tickets, whatever tracker the project uses. A provider maps it to its
platform (today: Obsidian or local Markdown notes); the product owner's proposals, `cohorte ticket create` and the
orchestrator all check it with the same rules (`engine/shared/ticket-format.ts`).

## The fields

| Field | What it holds |
| --- | --- |
| `title` | One line, at most 200 characters. The id is derived from it (`export-as-csv`). |
| `type` | `epic`, `feature`, `bug` or `tech`. |
| `need` | The context in business words: who, and what for. For a bug, the symptom. |
| `value` | Why it is worth doing (time saved, risk removed). |
| `criteria` | Numbered acceptance criteria, in business language — `C1`, `C2`… |
| `outOfScope` | What this ticket deliberately does not do. |
| `parent` | The epic it belongs to. |
| `dependsOn` | The tickets that must be done first. The orchestrator orders and parallelises with it. |
| `priority`, `size`, `requester`, `status` | As on the board. |

## The rules

| Type | Required |
| --- | --- |
| `epic` | a title and its context (`need`); no parent |
| `feature` | a title; for the requester's validation (CP0): the need and at least one criterion |
| `bug` | a title; for CP0: the symptom (`need`) and what "fixed" looks like (criteria) |
| `tech` | a title |

A developer's own backlog ticket (`cohorte ticket create` without `--status validate`) may be terse. A proposal on
its way to the requester must be complete: `cohorte ticket create --status validate` refuses an incomplete one, and
a product-owner proposal that misses something is filed with a note saying what to complete.

`dependsOn` must name ticket ids, never the ticket itself; a loop of dependencies is refused by the orchestrator.

## In a note

```markdown
---
id: export-as-csv
title: "Export appointments as CSV"
type: feature
status: backlog
parent: billing
depends_on: [auth, export-base]
…
---
# Export appointments as CSV

## Need
## Value
## Acceptance criteria
- C1 — a CSV downloads
## Out of scope
```

```sh
cohorte ticket create --title "Billing" --type epic --need "Invoices for every appointment"
cohorte ticket create --title "Export as CSV" --type feature --parent billing --depends-on auth \
  --need "The office exports by hand" --criteria "a CSV downloads" --status validate
```

## Providers — where the team's tickets live

The flow always works on the local store (the project's Obsidian board, or local notes). A **provider** mirrors it to
the team's tracker. `/cohorte-setup` asks which one and writes it in the profile:

```yaml
tickets:
  provider: jira        # or markdown (the default)
  jira: { project: COH, site: acme }
```

| Provider | What `pull` / `push` do |
| --- | --- |
| `markdown` | nothing to mirror: the notes are the tracker |
| `jira` | an agent session reads and writes Jira through the Atlassian MCP server — Cohorte holds no credential (below) |

```sh
cohorte ticket pull --epic COH-3   # the epic and its tickets into the local store
cohorte ticket push export-as-csv  # one ticket to the tracker; its key (COH-17) is kept on the note
```

A ticket created or moved with `cohorte ticket` is pushed at once when the provider is remote.

### Jira

Each `pull` or `push` is one `claude -p` session (the `claude` on your PATH, or `COHORTE_CLAUDE_BIN`) that loads
**your** MCP servers and follows the installed `cohorte-tracker-jira` agent sheet. It replies with one fenced block the
engine parses: ` ```cohorte-tickets ` (pull: the issues in the canonical format, each with its `key`), ` ```cohorte-ticket-key `
(push: `{ "key": "COH-12" }`) or ` ```cohorte-tracker-error ` (`not-connected`, `failed`) — which fails the command.

| Jira | Cohorte |
| --- | --- |
| Epic · Story · Bug · Task | `epic` · `feature` · `bug` · `tech` |
| description sections Need / Value / Acceptance criteria / Out of scope | `need` · `value` · `criteria` · `outOfScope` |
| parent epic · "is blocked by" links | `parent` · `dependsOn` (local ids; a key not in the local store is dropped) |
| To Do · In Progress · In Review · Done · Won't Do | `backlog` · `building` · `pr` · `done` · `rejected` |

A pulled issue updates the local ticket with the same `key`, or creates one whose id comes from its title. While the
flow works on a ticket (framing → pr), its local status is kept unless Jira says done or rejected.

```yaml
tickets:
  provider: jira
  jira:
    project: COH                 # required
    site: acme                   # acme.atlassian.net — told to the agent
    mcp: [atlassian]             # optional: the MCP server name(s) to allow (default atlassian, claude_ai_Atlassian)
    model: sonnet                # optional
```

`COHORTE_TRACKER_TIMEOUT_MS` bounds one session (default 5 minutes).

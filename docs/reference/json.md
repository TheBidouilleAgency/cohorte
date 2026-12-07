# JSON outputs — the CLI's contract

Every `cohorte … --json` output is one JSON document whose first key names its schema and major version:

```json
{ "schema": "cohorte.ticket-list/1", "project": "/Users/me/app", "tracker": { … }, "tickets": [ … ], "adoptable": [ … ] }
```

This is what another tool — an editor panel, a desktop app, a dashboard, a CI script — reads. It does not need
cohorte's code: the JSON Schema of each output ships in the package (`schemas/<name>.json`, also
[on GitHub](https://github.com/TheBidouilleAgency/cohorte/tree/main/schemas)).

## The stability rule

- Match on the **name and the major**: `cohorte.ticket-list/1`.
- Within a major, fields are only ever **added** — never removed, renamed or retyped. Ignore what you do not know.
- A breaking change bumps the major and is announced in the CHANGELOG. cohorte emits one version of each output, so
  a consumer pinned to `/1` sees `/2` and should say so rather than guess.
- Human output (without `--json`) and stderr are not a contract.

## Reads write nothing

These are safe to poll. They take no lease, recover nothing, migrate nothing and register nothing — a project that is
not in the registry is read as it is, not added:

| Command | Schema |
|---|---|
| `cohorte specs [project] --json` | `cohorte.specs/1` |
| `cohorte doctor [project] --json` | `cohorte.doctor/1` (exit 1 when a check is `bad`; the JSON is printed either way) |
| `cohorte metrics [project] --json [--runs] [--days=N]` | `cohorte.metrics/1` |
| `cohorte ticket list [--status S] --json` (or `cohorte ticket --json`) | `cohorte.ticket-list/1` |
| `cohorte ticket show <id> --json` | `cohorte.ticket-show/1` |
| `cohorte autopilot <id> --status --json` | `cohorte.autopilot-status/1` |
| `<core>/pipeline/scripts/ship-check.sh <id> --json` (exit 0 all hold · 1 a condition fails · 3 only the person's confirmations are missing · 2 usage) | `cohorte.ship-check/1` |

`scripts/test-json.mjs` leaves a feature stranded mid-stage (what a restart would move to CP2), runs each of these,
and checks that not one byte of the state folder, the registry or the project changed.

Before 4.3.0, `ticket list|show` and `autopilot --status` registered the project and started an engine that
recovered stranded features on construction (taking leases, opening CP2). A writing verb still does — it is a driver
starting — but no read does.

## Verbs that change the state

| Command | Schema |
|---|---|
| `cohorte ticket create … --json`, `cohorte ticket move <id> <status> --json` | `cohorte.ticket/1` |
| `cohorte take`, `lead`, `checkpoint`, `autopilot`, `merge`, `adopt` `--json` — and `autopilot <id> --follow --json` | `cohorte.flow-step/1` |
| any of the driving verbs with `--detach --json` | `cohorte.detached/1` |
| `cohorte accept <id> ok\|not-quite --json` | `cohorte.acceptance/1` |
| `cohorte take-over <id> --json` | `cohorte.take-over/1` |
| `cohorte new-project … --json` | `cohorte.new-project/1` |
| any flow verb that fails, under `--json` | `cohorte.error/1` |

`cohorte.flow-step/1` says where the flow rests: `rest.waiting` (`cp1`, `cp2`, `cp3`, `lead`, `pr`, `acceptance`,
`nothing`, a phase…), `rest.code` (the exit code), `rest.reason`, and `next` — the command to type next, or null.

A failure under `--json` prints, on stdout:

```json
{ "schema": "cohorte.error/1", "error": { "kind": "person", "message": "…" }, "exit": 5 }
```

`kind` is `usage` (bad arguments), `person` (a person's decision asked of a pipe or an agent), `elsewhere` (another
process drives the feature) or `error`. The message is on stderr too.

## Exit codes (the flow verbs)

| Code | Meaning |
|---|---|
| 0 | nothing waits on the developer (a PR is open, acceptance is with the business, done, or detached) |
| 1 | error (`cohorte.error/1` under `--json`) |
| 2 | a checkpoint (CP1, CP2, CP3) or the lead waits on the developer |
| 3 | a question was parked: the run stopped and the feature is at CP2 (no terminal to ask it on) |
| 4 | another process (`cohorte ui`, another terminal, a detached drive) is driving this feature |
| 5 | a person's decision — CP0, shipping at CP3, merging, CP4, abandoning, a ticket straight to the backlog, take-over — was asked of something that is not a person (no terminal, or an agent of a cohorte run): refused, nothing done |

`specs` and `metrics` exit 0; `doctor` exits 1 when any check is `bad`.

## The shapes

The schema files are the reference; in short:

- **`cohorte.ticket-list/1`** — `project`, `tracker` (`kind`: `obsidian` | `local`, `dir`, `board`), `tickets[]` (each a
  ticket plus its `feature` or null), `adoptable[]` (specs written outside the flow: `id`, `title`, `status`,
  `worktree`, `branch`, `ticket`).
- **A ticket** — `id`, `title`, `type` (`feature` | `bug` | `tech`), `status` (`discussion`, `validate`, `backlog`,
  `framing`, `building`, `checkpoint`, `pr`, `acceptance`, `done`, `rejected`), `requester`, `priority`, `size`,
  `created`, `updated`, `need`, `value`, `criteria[]`, `outOfScope[]`, `pr`, `parent`, `acceptance`.
- **A feature** — `id`, `ticketId`, `title`, `phase` (`provisioning` … `done`, `abandoned`, `failed`), `checkpoint`
  (`kind`, `reason`, `openedAt`) or null, `stages[]` (`stage`, `model`, `status`, `costUsd`, `startedAt`, `endedAt`),
  `decisions[]`, `corrections[]`, `pr`, `worktree`, `branch`, `driver` (the process driving it, or absent), `costUsd`.
- **`cohorte.ticket-show/1`** — `ticket`, `feature`.
- **`cohorte.autopilot-status/1`** — `ticket`, `feature`, `waiting[]` (`run`, `stage`, `requestId`, `kind`: `question`
  | `permission`, `what`, `questions`), `drive` (a detached drive: `pid`, `log`, `running`, `tail[]`) or null, `rest`.
- **`cohorte.specs/1`** — `project`, `specs[]` (`id`, `title`, `status`, `branch`, `file`, `tone`).
- **`cohorte.doctor/1`** — `project`, `versions`, `profile`, `specs`, `checks[]` (`id`, `label`, `status`: `ok` | `warn`
  | `bad` | `skip`, `detail`, `fix`), `summary` (`ok`, `warn`, `bad`, `skip`).
- **`cohorte.metrics/1`** — `generatedAt`, `projectRoot`, `checkouts[]`, `pricesUpdated`, `totals`, `commands[]`, and
  `runs[]` with `--runs`.

## Other formats

`--porcelain` (`specs`, `doctor`) is one record per line with `U+001F` between fields, for shell scripts. `--panel`
(`specs`, `doctor`, `metrics`) is a rendering for a Francois extension panel, derived from the same data as `--json`;
it is not versioned — read `--json` instead.

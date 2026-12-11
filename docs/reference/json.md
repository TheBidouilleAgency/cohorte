# JSON outputs — the CLI's contract

Every `cohorte … --json` output is one JSON document whose first key names its schema and major version:

```json
{ "schema": "cohorte.ticket-list/1", "project": "/Users/me/app", "tracker": { … }, "tickets": [ … ], "adoptable": [ … ] }
```

This is what another tool — an editor panel, a desktop app, a dashboard, a CI script — reads. It does not need
cohorte's code: the JSON Schema of each output ships in the package (`schemas/<name>.json`, also
[on GitHub](https://github.com/plica-app/cohorte/tree/main/schemas)).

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
| `cohorte watch [--all] [--interval MS] [--once] --json` | `cohorte.watch-event/1`, one per line (NDJSON) |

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
| `cohorte take-over <id> --json` | `cohorte.take-over/1` |
| `cohorte run <epic\|id…> --json`, and `--status`, `--pause\|--cancel\|--resume` | `cohorte.run/1` |
| `cohorte autopilot <id> --pause\|--cancel --json`, and `--resume` when it withdraws a pause | `cohorte.autopilot-control/1` |
| any flow verb that fails, under `--json` | `cohorte.error/1` |

`cohorte.flow-step/1` says where the flow rests: `rest.waiting` (`cp1`, `cp2`, `cp3`, `lead`, `pr`, `lost` — the process driving it died,
`nothing`, a phase…), `rest.code` (the exit code), `rest.reason`, and `next` — the command to type next, or null.
`rest.answerAt: "terminal"` (also on the feature's `checkpoint`) marks a CP2 opened for a question or permission
that only a terminal running the feature may answer (a security, irreversible, cost or ship question, a
permission): continuing from a pipe or a page would only ask it again — show the person
`cohorte autopilot <id>` to run in a terminal instead.

A failure under `--json` prints, on stdout:

```json
{ "schema": "cohorte.error/1", "error": { "kind": "person", "message": "…" }, "exit": 5 }
```

`kind` is `usage` (bad arguments), `person` (a person's decision asked of a pipe or an agent), `elsewhere` (another
process drives the feature) or `error`. The message is on stderr too.

## `cohorte watch` — changes as they happen

Instead of polling the reads above every few seconds, a tool can keep one `cohorte watch --json` running. It builds
the same read-only engine (it writes nothing), compares the state every `--interval` ms (default 1000, at least 200)
and prints one JSON line per change, flushed as it goes:

| `type` | When | Fields |
|---|---|---|
| `hello` | first line: the whole state | `projects[]`, `features[]`, `tickets[]`, `waiting[]`, `runs[]`, `interval` |
| `feature` | a feature appears, changes phase or stage, gets a PR | `feature` (`id`, `ticketId`, `title`, `phase`, `checkpoint`, `stage`, `pr`, `driver`), `previous` |
| `checkpoint` | a checkpoint opens or closes | `feature` (its id), `state`: `opened` \| `closed`, `checkpoint` (`kind`, `reason`, `openedAt`) |
| `stage` | a stage starts or ends | `feature`, `stage`, `runId`, `model`, `status`, `costUsd`, `previous` |
| `ticket` | a ticket appears or changes status | `ticket` (`id`, `title`, `type`, `status`), `previous` |
| `waiting` | something starts or stops waiting on a person (CP0–CP3, a question, a permission, a PR) | `state`: `added` \| `resolved`, `item` (`kind`, `ref`, `feature`, `title`, `detail`, `at`) |
| `run` | a `cohorte run` starts, or one of its tickets changes state | `run` (`key`, `epic`, `state`, `running`, `order`, `tickets[]`: `id`, `state`, `phase`) |
| `error` | a project could not be read this tick (the watch goes on) | `message` |

Every line has `schema`, `type`, `at` and (but `hello`) `project` (`id`, `root`). `--project PATH` watches one
project (the default: the repo you are in); `--all` every registered project. `--once` prints `hello` and exits.
SIGINT / SIGTERM or a closed pipe end it, exit 0. `watch` samples the state: a state that lasts less than
`--interval` (a stage that fails at once, a checkpoint closed within the same second) may not show — the next line
says where things are now, and `hello` / `ticket show --json` give the whole state at any time. Without `--json` the same events are printed one per line for a person.

## Pause, cancel, resume

| Command | What it does | Exit |
|---|---|---|
| `cohorte autopilot <id> --pause` | files a request; the process that drives the feature applies it **when the stage in flight ends** (nothing is lost): the feature rests at CP2, "paused" | 0 (`state`: `requested`, or `applied` if no stage was in flight) · 1 when the feature is not in the autopilot |
| `cohorte autopilot <id> --cancel` | the driver **stops the stage in flight** (within a second) and rests the feature at CP2, "cancelled"; the command waits up to 15 s to report it | 0 (`applied`, or `requested` when no live process drives it — the next one applies it) · 1 as above |
| `cohorte autopilot <id> --resume` | a pause not applied yet is withdrawn (`state`: `withdrawn`); at CP2, it is **CP2 continue** — the same rules: typed at a terminal, or relayed from a pipe with `--note "<the developer's words>"`; `--detach` works | as `checkpoint continue`: 0, 2, 3, 4 · 1 when the feature is not paused |

A request filed and not applied yet shows as `control: {action, at, by}` on `autopilot <id> --status --json` (null
otherwise) and on the feature of `watch` events (a change of it is a `feature` event). The requests are files under
`<data>/cohorte-ui/control/` that only the feature's driver consumes — read them through these, not on disk; a checkpoint
decision clears a stale one. An agent of a cohorte run cannot pause, cancel or resume (exit 5), as it cannot move
the flow. These are not a person's decisions: stopping is always safe, and going on is CP2's continue.

## Exit codes (the flow verbs)

| Code | Meaning |
|---|---|
| 0 | nothing waits on the developer (a PR is open, acceptance is with the business, done, or detached) |
| 1 | error (`cohorte.error/1` under `--json`) |
| 2 | a checkpoint (CP1, CP2, CP3) or the lead waits on the developer |
| 3 | a question was parked: the run stopped and the feature is at CP2 (no terminal to ask it on) |
| 4 | another process (another terminal, a detached drive, a host) is driving this feature |
| 5 | a person's decision — CP0, shipping at CP3, merging, abandoning, a ticket straight to the backlog, take-over — was asked of something that is not a person (no terminal, or an agent of a cohorte run): refused, nothing done |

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
- **`cohorte.run/1`** — `run`: `key` (the epic id, or the ticket ids), `project`, `epic` or null, `order[]` (the
  dependency order), `parallel`, `state` (`running` | `waiting` — only the developer can move it | `done` |
  `stopped`), `running` and `pid` (a live orchestrator), `tickets[]` (`id`, `title`, `dependsOn`, `state`:
  `waiting` for a dependency to ship · `ready` · `running` · `you` (rests on the developer) · `shipped` · `done` ·
  `abandoned` · `failed`; `status` (the tracker's), `phase`, `checkpoint`, `pr`, `worktree`, `drive`, `waitingOn[]`,
  `startedAt`, `startedTick`, `error`), `waiting[]` (`kind`: `cp1` `cp2` `cp3` `lead` `question` `merge` `lost`,
  `ticket`, `reason`), `events[]`, `tracker` (`remote`: a remote provider took the statuses, `pushed`, `error`);
  plus `exit` on a run, `action` and `applied[]` on `--pause|--cancel|--resume`. The file behind it is
  `<data>/orchestrations/<project>/<key>.json` — read it through `--status`.
- **`cohorte.specs/1`** — `project`, `specs[]` (`id`, `title`, `status`, `branch`, `file`, `tone`).
- **`cohorte.doctor/1`** — `project`, `versions`, `profile`, `specs`, `checks[]` (`id`, `label`, `status`: `ok` | `warn`
  | `bad` | `skip`, `detail`, `fix`), `summary` (`ok`, `warn`, `bad`, `skip`).
- **`cohorte.metrics/1`** — `generatedAt`, `projectRoot`, `checkouts[]`, `pricesUpdated`, `totals`, `commands[]`, and
  `runs[]` with `--runs`.

## Other formats

`--porcelain` (`specs`, `doctor`) is one record per line with `U+001F` between fields, for shell scripts. 

# The company flow

The [feature cycle](/guide/feature-cycle) is a developer typing commands: `/cohorte-spec`, `/clear`,
`/cohorte-build`, `/clear`, `/cohorte-review`… The company flow is the same pipeline run the way a
company runs work: **the business asks, the developers build, the code host merges**. It runs from the terminal and from Claude Code sessions ([From the terminal](#from-the-terminal)), with
no `/clear` to type.

```
BUSINESS        │ DEVELOPER (with the lead)                                   │ BUSINESS
                │                                                             │
talk to the PO  │ take ─► frame ─► [CP1 Plan] ─► build→review→fix→verify ─►   │
   │            │                                    (autopilot)              │
[CP0 Ticket]    │                               (CP2 course check, only       │
   │            │                                on a signal)                 │
   ▼            │                                                             │
 backlog ───────┼──►                         [CP3 Ship] ─► PR ─► merge ───────┼─► done
```

Every agent run is a fresh `claude -p` session that the flow starts and feeds from disk — the
spec, the reports, the feature's record. Context is shed by the system at every stage, which is what
`/clear` did by hand.

## The roles

| Role | Talks with | Runs on (default) | Does |
| --- | --- | --- | --- |
| **Product owner** (`/cohorte-ticket`) | the business | `opus` | Discusses needs, value, UX, scope — never code. Proposes tickets. Read-only: the flow writes what it proposes. |
| **Lead** (`/cohorte-plan`) | the developer | `opus` | Frames a ticket with the developer who took it: approach, contract, the decisions they must own. Writes the spec, posts the plan. |
| **Autopilot** | nobody | per stage | Runs build → review → fix → verify, each in its own session, on its own model. Stops at a checkpoint or on a signal. |
| **Decider** | the autopilot's agents | `haiku`, then `sonnet` | Answers a mid-run question when what is already settled answers it. Hands the rest to the developer. |

## The checkpoints

| | Who | What they see | What they decide |
| --- | --- | --- | --- |
| **CP0 Ticket** | the requester | the ticket the PO drafted (need, value, business acceptance criteria, out of scope) | validate → backlog, or reject |
| **CP1 Plan** | the developer | the lead's plan: criteria, contract, work per surface, risks, assumptions | approve → the spec freezes and the autopilot starts |
| **CP2 Course check** | the developer | why the autopilot stopped | continue, correct the code, re-frame with the lead, abandon |
| **CP3 Ship** | the developer | the verdict, the Definition of Done, the implementers' assumptions, the diff, every decision taken on their behalf | ship (opens the PR), correct first, abandon |

**CP2 opens only on a signal** — the point is that a feature with a good plan goes from CP1 to CP3
without you: a stage failed twice, the spec is not ready, the review found a security issue (never
auto-fixed), the spec had reservations (checked once after the first build), the fix loop is out of
rounds or not making progress.

A ticket with nothing for the business to discuss — tech debt, an upgrade, a bug a developer found —
skips the PO and CP0: `cohorte ticket create --title …` puts it straight in the backlog.

## Questions during the run

Implementers never stop to wait. They build their recommended option, and list the decision in their
handoff with its **class** — `reversible · visible · behavior · contract · cost · security ·
irreversible`. The stage asks them through `AskUserQuestion`, and the decider takes it first:

- it answers **only from what is settled**: the plan validated at CP1, the spec, `specs/_decisions.md`,
  `PIPELINE.md` §Conventions, and your past answers — and it cites the source;
- its confidence is the **agreement of independent votes** (3 by default, each a one-turn, tool-less
  call that costs a fraction of a cent). Unanimous ⇒ settled. Split ⇒ the same question goes one model
  up. Still split, or no source ⇒ it is yours, with the decider's reading pre-selected;
- it **never** settles `behavior`, `contract`, `cost`, `security` or `irreversible` — whatever the votes;
- a `reversible` choice nothing written settles takes the asking agent's own recommendation (except at
  the `prudent` level).

The autonomy level (the project's settings, `~/.claude/cohorte-ui/settings/<project>.json`) sets how much it may settle: **prudent** (reversible choices backed by a
written decision), **balanced** (also visible ones, unanimous — the default), **autonomous** (also a
precedent in the code, 2 votes out of 3).

At CP3 every decision taken on your behalf is listed with its source. Shipping **confirms** them;
**"I would not have done that"** contests one. Both are remembered: the decider reads your answers,
confirmations and contests the next time — the more features go through, the fewer questions reach you.

## Learning

| Level | Written by | Read by |
| --- | --- | --- |
| Your preferences | the flow, from every answer, confirmation and contest | the decider, on every question |
| The journal (`.claude/journal/`, main checkout, gitignored) | `/cohorte-journal`, when a feature merges or is abandoned: findings, red checks, your corrections, contested decisions, implementer traps — as counted **motifs** | `/cohorte-learn` |
| Conventions (`PIPELINE.md` §Conventions) | `/cohorte-learn`, one rule at a time, **ratified by you**, with a stable id (`SH-004`, `BACKEND-002`) | every implementer (baked) and reviewer (cited by id) |
| Model routing | the feature record: every stage, its model, whether it finished, its cost | the flow: a failed stage retries one model up automatically |

A convention that keeps being broken is reported by `/cohorte-learn` as a rule that **does not work** —
reword it, turn it into a check, or retire it. A rejected proposal is recorded so it is not proposed again.

## Models

Each role has its model (the same settings file): the strongest where judgment is the product (the PO, the
lead), the mid one where a frozen spec already did the thinking (build, fix, review), the light one for
mechanical work and votes (verify, the decider's first round). The autopilot sends the expanded
command as the prompt, so the setting wins over the command's own `model:` — and passes the implementer
model to `/cohorte-build` and `/cohorte-fix`, which hand it to every implementer dispatch.

Every flow run loads **only the project's own MCP servers** (`.mcp.json`). A machine with many MCP
servers can carry 200k+ tokens of tool schemas into every session; the agents of this flow need none of them.

## Where tickets live

When the project has a board in your vault (`~/.claude/cohorte.config.yaml`, see [Kanban](/guide/kanban)),
each ticket is a note in a `Tickets/` folder next to the board, and its card links to it; every step moves
the card. Without a vault, tickets are kept on this machine. A **provider** (`tickets.provider` in the profile,
asked by `/cohorte-setup`) mirrors that local store to the team's tracker: `markdown` (the default) or `jira`
— `cohorte ticket pull [--epic KEY]` and `cohorte ticket push <id>`. See [Tickets](/reference/tickets).

## From the terminal

The `cohorte` CLI and the Claude Code commands work on the **same state** — the same tickets, feature
records, checkpoints and questions — so a ticket filed by `/cohorte-ticket` is on the board and a CP1
approved in a session can be followed in a terminal. Each verb takes `--project <path>` (default: the
repo you are in) and `--json`.

`cohorte autopilot <id> --pause` stops at CP2 when the stage in flight ends, `--cancel` stops it now, `--resume`
goes on; `cohorte watch --json` streams every change (one JSON line each) for a tool that shows the flow.

The reads — `ticket list`, `ticket show`, `autopilot <id> --status`, `watch` — change nothing (no lease, no recovery, no
registration), so any tool may poll them; every `--json` output is versioned (see
[JSON outputs](../reference/json.md)).

| Step | From a terminal | From a Claude Code session |
| --- | --- | --- |
| Talk to the PO, CP0 drafts | — (the chat is Claude Code itself) | `/cohorte-ticket` files what the requester confirms with `cohorte ticket create --status validate` |
| CP0 Validate / Reject | `cohorte ticket move <id> backlog` / `rejected` (you type `yes`) | `/cohorte-ticket` tells the requester the command — never runs it |
| New tech ticket | `cohorte ticket create --title … [--body-file …]` (you type `yes`: no CP0) | — |
| The board | `cohorte ticket list`, `cohorte ticket show <id>` | the same commands |
| Take it | `cohorte take <id>` (the lead frames it here, CP1 at the end) | `/cohorte-plan <id>` — takes it with `--no-lead`: the session is the lead |
| Reply to the lead | `cohorte lead <id> --note …` | the session itself |
| CP1 Approve | `cohorte checkpoint <id> approve [--detach]` — the spec freezes, the autopilot runs | `/cohorte-plan` relays your "approved": `cohorte checkpoint <id> approve --detach --note "<your words>"` |
| CP2 Continue / Correct / Re-frame / Abandon | `cohorte checkpoint <id> continue\|correct\|reframe\|abandon [--note …]` | continue / correct may be relayed with `--note` |
| Watch the autopilot, answer its questions | `cohorte autopilot <id>` (in the foreground), or `--follow` a detached one, `--status` | — |
| CP3 Ship / Correct | `cohorte checkpoint <id> approve` (you type `yes`) / `correct --note …` | — |
| Merge | `cohorte merge <id>` (you type `yes`) | — |
| A spec written outside the flow → **Adopt** | `cohorte adopt <id>` (also listed by `cohorte ticket list`) | `/cohorte-spec <ticket id>` reuses the ticket id and adopts the spec once frozen |
| A feature stuck on a vanished driver | `cohorte take-over <id>` (you type `yes`) | — |

**Who may decide.** A person's decisions — CP0, a ticket straight to the backlog, shipping at CP3,
merging, abandoning, taking over — are typed at a terminal (`yes`).
From a pipe (a script, a Claude Code session's Bash call) they are refused with exit code `5` and the
command to type. What a session relays for you — CP1 approve, CP2 continue/correct, a reply to the lead
— passes from a pipe with `--note "<your words>"`, and is recorded as relayed. An agent of a run cohorte
started (`COHORTE_RUN_ID` in its environment) may only read: `ticket list`, `ticket show`,
`autopilot --status`. The project's gate also denies any agent write under `~/.claude/cohorte-ui/`.

**Questions.** The decider answers first. What it hands over is asked in the terminal that runs the
autopilot (an answer given from elsewhere, such as `--follow`, is recorded as such and listed at CP3 with
the decider's). A **permission** an agent asks for is different: only the terminal that runs it may grant
it — never from elsewhere. A terminal that cannot ask (a script, a pipe) stops the run and parks the
feature at CP2 with the question in the reason (exit code 3); `cohorte autopilot <id>` in a terminal
resumes it.

**`--detach`** sends `take`, `lead`, `checkpoint`, `autopilot`, `merge` or `adopt` to a background
process of its own and returns at once: it holds the feature until its next checkpoint, logs under
`~/.claude/cohorte-ui/drives/`, and waits for answers from `cohorte autopilot <id> --follow`; a permission ask parks it at CP2 instead. That is how `/cohorte-plan` starts the autopilot
from a Claude Code session.

**Who drives.** While a run of a feature is in flight, the process that started it holds the feature's lease (a lock file naming that process by pid and start time); any other
refuses to move it (it says which process has it) until the run ends. Between runs, at a checkpoint or
with a PR open, any process may answer. A holder that died frees it by itself; one that hangs is cleared
with `cohorte take-over <id>`.

**Adopt** never runs the autopilot on the default branch: a spec only in the main checkout is refused —
take its ticket (`cohorte take <id> --no-lead` creates the worktree), move the spec there, approve CP1.

Exit codes: `0` nothing waits on you · `2` a checkpoint or the lead waits on you · `3` a question was
parked · `4` another process drives the feature · `5` a person's decision, refused here · `1` an error.

## A whole epic: `cohorte run`

`cohorte run <epic>` (or `cohorte run <id> <id>…`) drives every ticket of an epic — the tickets whose `parent` is
it — from take to merge:

- **Order.** The tickets' `depends_on` gives the order; a loop is refused, named (`a → b → a`), before anything
  starts.
- **Parallel.** Independent tickets go side by side, at most `--parallel N` in flight (default 2): each is taken in
  a background drive of its own (its worktree, the lead frames it), exactly as `cohorte take <id> --detach` would.
- **Dependencies.** A ticket starts once what it depends on has **shipped** — its PR is open: the dependent builds
  on a known plan without waiting for review. Merging follows the dependencies: a PR is offered to merge only once
  everything it depends on is merged.
- **Questions only when necessary.** The developer is asked, grouped across the tickets, only what waits on them:
  the CP1 plans, CP2, CP3 (shipping), the questions the decider handed over, a reply to the lead, a merge. The rest
  the decider settles and traces, as on a single ticket. A question only a terminal may answer (security,
  irreversible, cost, a permission) is driven in the foreground of `cohorte run`, so it is asked right there.
  With no terminal nothing is asked: the run starts what it can, waits for its drives to rest, and exits 2.
- **Seeing it.** `cohorte run --status [--json]` (the plan, each ticket's state, what waits on you) and
  `cohorte watch` (a `run` event per change); each ticket's drive logs under `drives/`, and
  `cohorte autopilot <id> --follow` attaches to one. `--pause`, `--cancel`, `--resume` apply to every ticket.
- **The tracker.** The flow moves each ticket's card as it goes (framing, building, pr, done); the run marks a
  ticket resting at CP2/CP3 `checkpoint`, and pushes each change to the project's remote tracker when it has one.

Stopping `cohorte run` (Ctrl-C) leaves its drives running; running it again picks the run up where it is.

## What stays a human's

Merging (cohorte opens the PR; you merge on the host, or with `cohorte merge <id>`), every
permission the project's gate asks, every `behavior`/`contract`/`security`/`cost`/`irreversible`
decision, and every rule that enters `PIPELINE.md`.

## Seen in Hameau (optional)

[Hameau](https://github.com/TheBidouilleAgency/hameau) is a local daemon that shows every Claude Code session of a
machine. cohorte does not need it and imports none of its code; when it is there, cohorte tells it what its sessions
are, through Hameau's public declaration protocol:

- every session cohorte launches carries `HAMEAU_TEAM=cohorte`, `HAMEAU_MISSION=<ticket> · <title>` and
  `HAMEAU_CONTROL` — `piloted` for an autopilot stage (cohorte answers or parks its questions), `observed` for a
  conversation a person answers (the PO, the lead);
- when a feature changes stage or checkpoint, cohorte runs `hameau mission --session <id> --title … --status …
  [--link <PR>]` — only if a `hameau` command is on your `PATH`, without waiting for it, and never failing because of it.

`COHORTE_HAMEAU=0` turns both off.

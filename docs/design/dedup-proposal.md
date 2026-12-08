# Proposal — fewer duplicates (lot 7)

> Status: **decided by Enzo on 7 December 2026** — 1: one driver per package, with a shared routing rule (after
> the split); 2: audit and refactor as workflows only; 3: review kept twice with one rulebook; entry chains
> documented. 2, 3 and the entry chains are done in 4.3.0 (PR "lot 7"); 1 comes with the split (lot 8).
> The text below is the proposal as it was put. Sources: the audit of
> 7 December 2026 (`audit-cohorte-coeur.md` §3, `audit-cohorte-flux.md` §6), the code at 4.2.0 and the 4.3.0 lots.

Three duplications are measured in the audit: two unattended drivers, three operations written twice (prose
command + JS workflow), and two entry chains to a frozen spec. Each costs the same thing: a verdict or routing rule
lives in two or three places and drifts.

## 1. Two drivers without a human: `/cohorte-loop` and `cohorte autopilot`

| | `/cohorte-loop` (`core/workflows/loop.js`, 741 lines) | `cohorte autopilot` (`ui/server/flow.ts` + `next.ts`, `bin/flow.js`) |
|---|---|---|
| Runs in | the Claude Code session that types it, through the Workflow tool (one script, subagents) | separate `claude -p` sessions, one per stage, driven by a Node engine (`cohorte ui` or a terminal) |
| Stages | build (if not on disk) → review → fix → review … | build → review → fix → … → verify → **CP3** → ship → learn → acceptance |
| Verify / ship | no — stops with a verdict; the human runs `/cohorte-verify` and `/cohorte-ship` | yes — verify in the loop, ship after the person's CP3 |
| Questions mid-run | none possible (workflow subagents cannot ask): a human decision **aborts** the loop (reconcile, contract change, NOT-READY) | `AskUserQuestion` → the decider's votes → handed to the person or parked at CP2 |
| Human steps | before it starts (frozen spec, a first `/cohorte-build`) | CP1, CP2, CP3, CP4 inside the flow; pause / cancel / resume (4.3.0) |
| Stops on | zero blocking findings, treading water, `maxRounds` | a checkpoint; escalates the model on failure |
| State | `specs/reports/<id>.loop.json` — **in the project** | `~/.claude/cohorte-ui/features/…` — **on the machine**, plus leases |
| Needs | Claude Code ≥ 2.1.154 with workflows | the dashboard's engine (`ui/dist-server`), tickets, a feature record (the company flow) |
| Context per stage | one session, subagents per phase | a fresh session per stage (the mechanical `/clear`) |
| Tests | `test-workflows.mjs` (agents stubbed, ≈ 200 checks) | `test-flow.mjs`, `test-cli-flow.mjs` (fake `claude`, ≈ 210 checks at 4.2.0) |
| Real use on this machine | 1 run (`capitaine-roro`, 23 Nov.) | 0 feature ever driven (audit of the flow, §6) |
| Coupling | calls the `cohorte-review` **workflow** as a child | runs the `cohorte-*` **commands** (prose) as prompts |

**What removing one would cost**

- Without `/cohorte-loop`: the core (spec → build → review → fix) has no unattended mode outside the company
  flow; a developer without tickets or the dashboard loses it. The review workflow loses its only caller that is not
  a human.
- Without `cohorte autopilot`: the company flow has no driver at all (CP1 → CP3 is the autopilot); verify and ship
  are no longer chained; the decider, `cohorte watch`'s stage events and pause / cancel (4.3.0, lot 6) lose their
  purpose.

**Proposal: one driver per package, not both in the core.** They do not serve the same person: `/cohorte-loop` is
the core's ("loop this feature while I do something else"), `autopilot` is the company flow's ("drive the ticket
from CP1 to CP3"). With the split of lot 8, `/cohorte-loop` stays in the core and `autopilot` goes with the company
flow; neither is deleted. What must not stay double is the **routing rule** (when to fix again, when to stop):
today `loop.js`'s reducer and `next.ts` encode "treading water" and the round limit separately. Step 2, after the
split: write that rule once in `profile/schema/` (a `loop-routing.md` both cite) and test both against the same
table of cases.

If only one may remain anywhere: keep **`/cohorte-loop`** — it is in the core, keeps its state in the project, has
been used, and its tests run without a fake model protocol. That would mean dropping the company flow's driver,
i.e. the company flow itself.

## 2. Review, audit, refactor: a prose command and a workflow each

| | Command (prose) | Workflow (JS) | Who calls the workflow |
|---|---|---|---|
| review | `cohorte-review.md`, 263 lines — **the default**, also what every autopilot review stage runs | `review.js`, 550 lines — opt-in; preflight gate, one reviewer per surface, adversarial cross-check | `/cohorte-loop` (child workflow), or a human who asks for it |
| audit | `cohorte-audit.md`, 74 lines | `audit.js`, 323 lines — one auditor per domain in parallel, backlog merged without losing `deferred:` | a human only |
| refactor | `cohorte-refactor.md`, 122 lines | `refactor.js`, 410 lines — big domains only, `shared` first, verify + one retry | a human only |

No usage of audit or refactor (either form) shows in the metrics of the two projects on this machine.

**Proposal**

- **audit and refactor → the workflow only.** The command becomes a launcher of a few lines ("run the
  `cohorte-audit` workflow with `{target}`") and refuses, like `/cohorte-loop` already does, when the Workflow runtime
  is missing — instead of degrading to a conversational copy. The workflows are the deterministic, tested half
  (backlog merge, parallelism); the prose duplicates them. Cost: audit/refactor need Claude Code with workflows
  (2.1.154+, already required by `/cohorte-loop`). Both move to the optional package anyway (lot 8).
- **review → keep both, for now, with one rulebook.** The command cannot go: the autopilot's review stage and most
  people run it. The workflow cannot go: `/cohorte-loop` calls it. The verdict rule (any security ⇒ BLOCK, else
  any CRITICAL ⇒ REVISE, else SHIP; `blocking` = CRITICAL + security; never SHIP with a surface unreviewed) already
  has one statement, in the `cohorte-review` agent's §Severity & verdict; the command restated it in passing. Keep
  the agent as the rulebook, make the command and `review.js` only cite it, and add a `validate-core` check that
  neither restates it. *(Corrected after the proposal was put: it first said "blocking = CRITICAL + HIGH + MEDIUM"
  and a new schema file — wrong on the rule, and unneeded.)* Revisit after the split: if the autopilot leaves the
  core, the core's review can become workflow-first like audit.

## 3. Two entry chains to a frozen spec

Both end at the same file, `specs/<id>.md` frozen; they differ by **who asks**.

| Chain | For | Steps | What exists afterwards |
|---|---|---|---|
| `intake → brainstorm → spec` (or `intake → patch`) | the developer is the one asking — their own idea, a bug, a stack trace, a mail they triage | `/cohorte-intake` sorts the raw input; `/cohorte-brainstorm` challenges an idea; `/cohorte-spec` freezes it (`/cohorte-patch` for a bug) | a spec in the repo; nothing on the machine |
| `po → (CP0) → lead` | someone else asks (the business, a client) and must validate | `/cohorte-po` talks with them and files tickets; they validate (CP0); `/cohorte-lead <ticket>` frames it with the developer and freezes the spec + plan (CP1) | tickets, a feature record, checkpoints — the company flow |

Bridges that already exist: `/cohorte-spec <ticket>` freezes a spec under a ticket's id; `cohorte adopt <id>` brings
a spec written in a plain session into the flow.

**Proposal:** no removal. Write this table in `docs/guide/` ("Where a feature starts") and make each chain's first
command say in one line when to use the other one. After the split, `intake`/`brainstorm` live in the optional
package and `po`/`lead` in the company flow, so the core only has `spec` and `patch` — the two doors that freeze.

## The question

1. **Drivers**: one per package (`/cohorte-loop` in the core, `autopilot` with the company flow) and a shared routing
   rule — or keep only one, and which?
2. **audit / refactor**: workflow only, the commands becoming launchers that need the Workflow runtime?
3. **review**: both kept with one rulebook until the split, then reconsidered?
4. **Entry chains**: document as above, no removal?

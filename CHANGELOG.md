# Changelog

Entries are shown by `/cohorte-update` ("What's new") after a core refresh. Keep them short, user-facing, most
recent first. One `## <version> — <YYYY-MM-DD>` section per release.

The package was `cohorte` on npm up to 4.3.0; it restarts as `@plica/cohorte` 1.0.0. The history of
`cohorte` 1.0.0 → 4.3.0 is in the
[CHANGELOG at v4.3.0](https://github.com/plica-app/cohorte/blob/v4.3.0/CHANGELOG.md).

## 1.0.0 — unreleased

A new start under a new package name, `@plica/cohorte` (the command stays `cohorte`): Cohorte is narrowed to two uses — a product owner writes tickets in plain
language, a developer hands them to an orchestrator or drives one step by step — and the agents improve as the
project ships. No compatibility with 4.x: projects are set up again. Plan: `docs/design/scope-1.0.md`.

- **`cohorte ui` is gone** (the web dashboard, its HTTP server, Docker status, dev servers). The flow engine stays,
  driven by the CLI; it moved to `engine/` (`npm run build:engine`).
- **Removed commands:** `/cohorte-refactor`, `/cohorte-revert`, `/cohorte-align-ds`, `/cohorte-acceptance`,
  `/cohorte-vision`, `/cohorte-foundation`, `/cohorte-scaffold`, the `/cohorte-loop` workflow, and the verbs
  `cohorte accept` and `cohorte new-project`. A merged feature is done after its journal (no CP4); a feature runs
  unattended with `cohorte autopilot`. `--panel` is removed: read `--json`.
- **Renamed commands** (no aliases): `/cohorte-init-pipeline` → `/cohorte-setup`, `/cohorte-update-pipeline` →
  `/cohorte-update`, `/cohorte-doctor` → `/cohorte-check`, `/cohorte-po` → `/cohorte-ticket`, `/cohorte-product-map` →
  `/cohorte-product`, `/cohorte-lead` → `/cohorte-plan`, `/cohorte-retro` → `/cohorte-learn`. The journal a merged
  feature leaves is written by `/cohorte-journal` (the former `/cohorte-learn`), run by the flow and by `/cohorte-ship`.
- **New package `@plica/cohorte`** (`npm i -g @plica/cohorte`), repository `plica-app/cohorte`. Development
  versions (`x.y.z-dev.N`) are never published; the gate recognises `npx @plica/cohorte …` like `npx cohorte …`.
- **State writes fail loudly.** A feature record or a decision-log line that cannot be written stops the transition
  with an error instead of being lost silently; a run file or a preference that cannot be saved is said on stderr.
- **A killed driver is seen at once.** When the process driving a feature dies mid-run (SIGKILL, a crash),
  `autopilot --status`, `ticket show` and `watch` say so right away (`rest.waiting: "lost"`, a `lost` item in what
  waits on you, `lost: true` on the feature); `cohorte autopilot <id>` resumes it from CP2.
- **Real-model checks, ready to run.** `scripts/ci/llm-e2e.sh` gains `LLM_E2E_MODE=autopilot` (ticket → take →
  CP1 → build → review → fix → verify → CP3 → ship, by the flow itself) and runs `claude` in a throwaway config only
  (it needs `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`). `scripts/ci/claude-contract.mjs` checks the stream-json
  protocol the autopilot reads; `cohorte doctor` reports the Claude Code version against the one last checked.
- **One ticket format** (`docs/reference/tickets.md`): epics (`--type epic`), dependencies (`--depends-on`,
  `depends_on:` in the note), and rules checked by code — a proposal for the requester's validation must carry its
  need and acceptance criteria; an incomplete product-owner proposal is filed with what to complete.
- **The autopilot runs unattended, proven with a real model.** `LLM_E2E_MODE=autopilot scripts/ci/llm-e2e.sh` now goes
  ticket → CP1 → build → review → fix → verify → CP3 → ship → push with a real `claude` (≈ $0.60). What it took:
  - **a feature branch no longer tracks the default branch** (`git worktree add --no-track`): a plain `git push`
    from it would have gone to `main` — the gate caught it;
  - **the pipeline scripts' allow rules matched nothing** (`Bash(<scripts>/:*)` is not a prefix of
    `<scripts>/x.sh`): one rule per script, plus `<sync>`, and Read rules for the core and the installed commands;
  - **a worktree inherits its main checkout's trust** — Claude Code ignored its allow rules otherwise;
  - **`$ARGUMENTS` is the feature id alone**: free text (a reason, a correction) reached shell lines;
  - **the engine resolves the path tokens** (`<core>`, `<state>`…) before an agent reads a command;
  - **a verify with nothing to run writes `SKIPPED`**, and the engine never restarts a verify that left no report
    (it looped);
  - **agents run one plain command per call** (no chains, no `git -C`, files edited with Edit/Write) — said to
    the autopilot's stages, the implementers and the release agent;
  - **after CP3 the ship stage may commit and push** without asking again; the gate still checks every call.
- **The decider is measured** (`scripts/ci/decider-eval.mjs`, `docs/design/decider-eval.md`): 11/12 right against
  9/12 for the plain "take the recommended option" rule, whose misses decide on the developer's behalf. It stays.
- **Ticket providers** (`tickets.provider` in the profile, asked by `/cohorte-setup`): the flow works on the local
  store, a provider mirrors it to the team's tracker. `cohorte ticket pull [--epic KEY]` / `cohorte ticket push <id>`;
  a remote provider is pushed on create and move. `markdown` (Obsidian / local notes) is the default.
- **The pipeline learns from every ticket (COH-25, COH-26, COH-27).** `/cohorte-journal` runs at the end of every
  ticket — the flow's learn stage, or `/cohorte-ship` once the merge is confirmed — and writes each finding, red
  check and correction with a stable motif, at most once per feature. `/cohorte-learn` counts motifs with
  `journal-count.sh` over the local journal and the new committed history `specs/_journal/` (so the count spans the
  whole team): a motif across two features or one blocking entry is a candidate, a convention violated despite
  existing is flagged ineffective; rules are ratified one by one with stable ids, rejected ones are recorded, and a
  rule for an implementer lands in its surface stanza and re-rendered agent. After a merge, `/cohorte-ship` queues
  the `PRODUCT.md` update and any technical-profile drift in `.claude/product-updates.md` — the product owner sees
  it, `/cohorte-product` and `/cohorte-update`'s new reconcile step 0 propose it; nothing is rewritten unconfirmed.
- **Ticket providers** (`tickets.provider` in the profile, asked by `/cohorte-setup`): the flow works on the local
  store, a provider mirrors it to the team's tracker. `cohorte ticket pull [--epic KEY]` / `cohorte ticket push <id>`;
  a remote provider is pushed on create and move. `markdown` (Obsidian / local notes) is the default.
- **Jira provider** (`tickets.provider: jira`, COH-19): `cohorte ticket pull --epic COH-3` brings an epic and its issues into the local store (keys kept, parent and "is blocked by" links as local ids, matched by key on later pulls); `ticket create|move|push` send the ticket to Jira and keep the returned key. Each operation is one `claude -p` session on the developer's own Atlassian MCP server, following the new fixed agent `cohorte-tracker-jira` — Cohorte holds no credential; a server not connected, a missing block or a timeout fails the command with a clear error.
- **Fewer entry commands: `/cohorte-ticket`, `/cohorte-spec`, `/cohorte-audit` produce the work (COH-20, COH-21).** `/cohorte-ticket` now also triages raw material (an email, a trace, a thread) and challenges the idea before writing it, never talks about code, and proposes epics and tickets in the canonical format (`parent`, `dependsOn`), filed with `cohorte ticket create --status validate` in a plain session; `/cohorte-intake` and `/cohorte-brainstorm` are gone. `/cohorte-spec` given a bug writes the short patch spec (`kind: patch`) `/cohorte-patch` wrote, and `/cohorte-patch` is gone. `/cohorte-audit` ends by proposing the backlog's top items as `tech` or `bug` tickets, filed to the backlog only once the developer confirms each.
- **`cohorte run <epic|ticket…>` — the orchestrator** (COH-22, COH-23, COH-24): an epic's tickets in dependency
  order (a loop is refused, named), independent ones in parallel (`--parallel N`, default 2) through the detached
  drives; a dependent starts once what it depends on has shipped, merges follow the dependencies. The developer is
  asked only what waits on them, grouped; `--status [--json]` (`cohorte.run/1`), `cohorte watch` (`run` events) and
  `--pause|--cancel|--resume` cover the whole run; a ticket at CP2/CP3 reads `checkpoint` on the board, and each
  status change goes to a remote tracker when the project has one.
- **A clean repository (COH-28).** The README and the docs describe the two uses and the current commands and
  verbs (one reference entry per command, `cohorte run` included); pages, design notes, templates and prose about
  what is gone (`cohorte ui`, the dashboard, removed and renamed commands) are removed, with a few unused exports
  and types; `cohorte --help` lists `cohorte run` and `ticket pull|push`.
- **No migration code.** Nothing reads or converts a 1.x–4.x install any more (machine-wide 2.x core, vendored
  cores, 2.x gate registrations and agent names, `.cohorte/gate-config.json`, `--runtime`/`--global`, the
  `telemetry:` scrub, local→vault ticket migration). Set a project up again with `/cohorte-setup`.

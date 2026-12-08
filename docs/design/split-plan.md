# Plan — separating the company flow (lot 8)

> Status: **Enzo's choices of 7 December 2026**: three packages (core, extras, company flow); namespaced names
> (`/cohorte:build`) accepted; npm stays primary in 5.0, the plugin alongside. Still to confirm with Antoine
> (question 4: what François depends on). Work starts after 4.3.0 is published, on a branch, 5.0.0-rc first. Sources: the audit of
> 7 December 2026 (`audit-cohorte-coeur.md` §3.3 and §7), the 4.3.0 lots, and the Claude Code plugin documentation
> (code.claude.com/docs/en/plugins/*, read on 7 December 2026: manifest, components, dependencies, marketplaces).

## Why

The core (spec → build → review → fix → verify → ship) is the tested, deterministic part. The company flow (tickets,
checkpoints CP0–CP4, autopilot, decider, `cohorte ui`) arrived in four days on top of it, has never driven a feature
end to end, and makes up half of the package. They serve different people: one developer in a terminal; a team where
the business requests and validates. Shipping them together means every core user installs and updates the dashboard,
and every change to the flow is a release of the core.

The reverse coupling is small: three mentions of the flow in the core's prose (`cohorte-build.md` "Model routing",
`cohorte-spec.md` lines 23–29), and the flow only **uses** the core (it runs `/cohorte-build`, `-review`, `-fix`,
`-verify`, `-ship` and reads their reports).

## The packages

| Package | What it holds | Depends on |
|---|---|---|
| **`cohorte`** — the core | commands `init-pipeline`, `update-pipeline`, `doctor`, `spec`, `patch`, `build`, `review`, `fix`, `verify`, `ship`; the `cohorte-loop` and `cohorte-review` workflows (the loop calls the review workflow); the agents `cohorte-review`, `cohorte-release`, `cohorte-profile-reader`, the implementer template; the gate; the shipped scripts (`feature-diff`, `preflight`, `verify-run`, `ship-check`, `kanban-move`, `phase-clock`, the worktree templates); `profile/`; the CLI `install`, `update`, `sync`, `uninstall`, `doctor`, `specs`, `metrics`; the JSON contract (`schemas/`, 4.3.0) | nothing |
| **`cohorte-extras`** — optional | `intake`, `brainstorm`, `audit`, `refactor`, `revert`, `retro`, `fleet`, `align-ds`; the `audit` and `refactor` workflows | the core (scripts, profile schema, gate) |
| **`cohorte-company`** — the company flow | `po`, `lead`, `acceptance`, `product-map`, `learn`, and project founding `vision`, `foundation`, `scaffold`; `cohorte ui`, the engine (`ui/`), the autopilot, the decider, the flow verbs (`ticket`, `take`, `lead`, `checkpoint`, `autopilot`, `merge`, `accept`, `adopt`, `new-project`, `take-over`, `watch`) and their schemas | the core (it runs its commands and reads its reports); `intake` from extras is **not** needed |

`learn` and `retro`: `learn` writes the journal from a feature record (flow), `retro` reads it — `retro` can read
plain review reports too (it did before 4.0.0), so it stays in extras and works with or without the flow.

The founding commands could be a fourth package; kept with the company flow because `new-project` and the
dashboard's Founding page are their only drivers.

## How they are distributed

Two channels, because two kinds of things ship:

1. **npm**, for what runs as a program: the CLI and its verbs, the gate, the dashboard. `cohorte` (core CLI) and
   `cohorte-company` (adds the flow verbs and `cohorte ui`: `npm i -g cohorte-company`, which depends on `cohorte`).
   The flow verbs are found by the core CLI as an optional plugin of its own (`cohorte ticket …` → "install
   cohorte-company" when absent), so the user keeps one `cohorte` command.
2. **A Claude Code plugin marketplace**, for what Claude Code loads: commands/skills, agents, workflows. One
   repository `TheBidouilleAgency/cohorte-plugins` with `.claude-plugin/marketplace.json` listing three plugins —
   `cohorte`, `cohorte-extras`, `cohorte-company` — `extras` and `company` declaring `dependencies: [{ name: "cohorte",
   version: "^5.0" }]` (semver ranges are supported, resolved against `cohorte--v5.0.0`-style tags).

What the plugin documentation implies, and what it changes:

- **Names become namespaced.** A plugin command `commands/build.md` in plugin `cohorte` is `/cohorte:build`; plugin
  skills are `/cohorte:<name>`, with a bare `/<name>` alias only when no other command has that name. So
  `/cohorte-build` becomes `/cohorte:build` (or stays `/cohorte-build` as a skill alias, not guaranteed). Every
  cross-reference in the prose, the flow's prompts (`expandCommand` reads `~/.claude/commands/cohorte-*.md` today),
  the docs and `validate-core` change. This is the largest cost of the move.
- **Agents become `cohorte:<name>`**; plugin agents ignore `permissionMode` and `hooks` in their front matter —
  check the three fixed agents do not rely on them.
- **The gate stays per project, not a plugin hook.** A plugin hook fires in every session where the plugin is
  enabled; cohorte's doctrine since 3.0 is that the gate is committed in each project (a teammate is protected
  without installing anything). Keep `cohorte sync` writing `.claude/hooks/cohorte-gate.py`. The plugin ships the
  gate file; `sync` copies it.
- **Scripts**: `${CLAUDE_PLUGIN_ROOT}` is substituted in command Markdown but is a version-specific cache path, and it
  is not in the Bash tool's environment; permission rules keyed on it would break at each update. A plugin's `bin/`
  is put on the Bash tool's `PATH` while it is enabled: ship the scripts there (`cohorte-feature-diff`,
  `cohorte-preflight`, …) and allow them by bare name. To verify before committing to it: the exact permission-rule
  form for those, and the gate's handling of bare script names (today it recognises the core's absolute paths).
- **Workflows ship in plugins** (`workflows/` at the plugin root), named `/<plugin>:<meta.name>` — the loop's child
  call `workflow('cohorte-review')` must be checked against the namespaced name.
- **Project enabling**: a repo can commit `enabledPlugins` and `extraKnownMarketplaces` in `.claude/settings.json`,
  but each collaborator still runs `claude plugin install … --scope project` once, after accepting the folder's
  trust dialog. `/cohorte-init-pipeline` can write both keys and print the install line.

Until the marketplace is verified on a real machine, **npm stays the primary channel** and the plugin is published
alongside, built from the same tree (a `build-plugin` step producing the plugin layout from `core/`).

## Migration of users

The split is a **major (5.0.0)**: commands leave the core package.

1. **4.3.x (now)**: nothing moves. Add to `cohorte doctor` a notice listing which installed commands will move to
   which package in 5.0, and to `update-pipeline`'s "What's new".
2. **5.0.0**: `cohorte update` installs the core only; it removes from `~/.claude/commands` the `cohorte-*` files it
   wrote that now belong to extras or company (by the manifest, as today), and prints the one line to get them back:
   `npm i -g cohorte-company` / `claude plugin install cohorte-extras@cohorte-plugins`.
3. **State is untouched**: `~/.claude/cohorte-ui/` (features, tickets, runs) stays where it is; `cohorte-company`
   reads it as 4.x wrote it (the records are versioned `v: 1`).
4. **Projects**: `.claude/pipeline.json` gains `packages: ["cohorte", "cohorte-company"]`; `doctor` reports a
   project that uses the flow on a machine without the package. Committed files (gate, agents, `PIPELINE.md`) do not
   change.
5. **The two projects on this machine** (`kervo` at core 4.0.0, `capitaine-roro` at 4.1.0) are first moved to 4.3.0
   (outside this plan: the brief keeps that for Enzo), then to 5.0 once it is out. `kervo` uses only the core;
   `capitaine-roro` used the founding commands once and has 7 tickets in the local store.
6. **The migration code of 1.x/2.x** (≈ 220 lines in `lib/install.js` and `lib/project.js`, the gate's aliases) is
   removed in 5.0 if both projects are on 4.x by then — the condition noted in the brief.

## What François depends on (answered by the François session, 7 December 2026 — Antoine has not decided yet)

- **François core** (native integration, `src-tauri/src/cohorte/`) calls only: `version`; `ticket list|create`,
  `take`, `lead`, `checkpoint`, `autopilot --status|--detach`, all with `--json --no-interactive --project`; the
  person-only decisions without `--json` in a PTY (`ticket move`, `checkpoint … abandon|approve|reframe`, `merge`,
  `accept`, `take-over`); `doctor <root> --json`; `metrics <root> --json --days=30`; and `watch --json` as a trigger.
  Never `--panel`, never `specs`.
- **The `francois-plugin-cohorte` extension** still calls `metrics --days=30 --panel`, `doctor --panel` and
  `specs --porcelain`. François hides it where its native integration finds Cohorte, but elsewhere it is the path,
  and extensions have no transform step: **`--panel` stays as long as that plugin exists.** To remove it in 5.0, the
  plugin must first move to `--json` (or be retired).
  **Decided (Enzo, 7 December 2026): the extension is retired.** `--panel` is deprecated in 4.3.0 (a stderr
  warning) and removed in 5.0 with the panel renderers of `bin/report.js`.
- **François accepts `>=4.2.0 <5.0.0` only** (`SUPPORTED_RANGE`). A cohorte 5.0 makes it show "cli-incompatible" and
  run nothing. A François release widening the range must ship with (or before) 5.0 — so the 5.0 JSON outputs keep
  the same names and majors (`cohorte.*/1`) unless a break is announced first, and François is told about 5.0.0-rc
  early.

## Order of work (after the decision)

1. Decide the names (`/cohorte:build` vs bare skills) — it drives everything else.
2. Move the three mentions of the flow in the core's prose behind "if the company flow is installed".
3. Split the repository's tree (`packages/core`, `packages/extras`, `packages/company`) in one repo, one CI, one
   version number — a monorepo keeps the cross-package tests (the flow suites run the core's commands).
4. `build-plugin`: generate the three plugin layouts and the marketplace from the tree; `claude plugin validate`.
5. Try the marketplace on a scratch machine profile (never on Enzo's real config): install, update, a project
   enabling it, the gate.
6. 5.0.0-rc on npm `next` and a marketplace tag; Enzo and Antoine try it; then 5.0.0.

## Decisions needed

1. **Enzo**: three packages as above (or core + one optional package holding extras and the company flow)?
2. **Enzo**: names — accept `/cohorte:build` (namespaced, documented) or keep `/cohorte-build` as bare skill aliases
   (shorter, not guaranteed)?
3. **Enzo**: npm stays primary and the plugin comes alongside — or plugin-first for the commands from 5.0?
4. **Antoine (François)**: answered in part above — the core uses `--json` only; the extension uses `--panel`.
   Retire the extension, or move it to `--json`, before 5.0? And release a François that accepts 5.x when 5.0.0-rc
   is out?
5. **Both**: is `cohorte ui` kept in `cohorte-company` (frozen), or retired once François or Plica shows the flow?

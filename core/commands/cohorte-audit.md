---
model: sonnet
description: Audit the existing codebase (or a domain) against PIPELINE.md conventions + TDD coverage; produce a prioritized refactor backlog.
argument-hint: [path or domain, default = whole repo]
---

You are the **lead**. Audit **$ARGUMENTS** (default: whole repo) by running **the audit workflow** — it is the
only implementation of the audit (4.3.0: the conversational copy was removed, `<core>/pipeline/schema/workflows.md`).

1. **Run it**: the Workflow tool, workflow **`cohorte-audit`**, with args `{"target": "$ARGUMENTS"}` — omit
   `target` when `$ARGUMENTS` is empty (whole repo). It reads the profile, runs the mechanical gates into
   `specs/reports/audit-gates.txt`, audits one domain per surface (+ `shared`) in parallel, and merges the
   prioritized backlog into `specs/refactor-backlog.md` — rewriting only the audited domains' sections and keeping
   their open `deferred:` lines and in-flight `refactor:<id>` ticks.
2. **No Workflow tool in this session** (Claude Code older than 2.1.154, or workflows disabled): **stop**. Say so
   in one line, and that `/cohorte-check` shows what is missing. Never audit conversationally instead — that
   would be a second, drifting copy of the same rules.
3. **Relay only its summary**: counts per domain and the top items (the backlog itself stays on disk). Then
   tell the human the backlog is in `specs/refactor-backlog.md`.
4. **Turn the top items into tickets — proposed, never filed unasked.** Read the backlog's top items (the
   highest-priority ones, at most ~5) and propose one ticket each, in the canonical format
   (`docs/reference/tickets.md`): `type: bug` for a correctness or security item, `type: tech` otherwise;
   `need` = what is wrong and what it costs (risk, slowness, defects), `value` = what fixing it removes,
   2–4 checkable `criteria`, `outOfScope`, `priority`, `size`; several items on one domain that only make
   sense together ⇒ one `tech` epic as their `parent`, and `--depends-on` where one must land first. Show
   them as a short list and ask the developer to confirm, drop or correct each. Filing straight to the backlog
   skips CP0, so it is the developer's decision and the CLI asks them to type it: for each confirmed ticket,
   give the one plain command (no `;`, `&&`, `|`, redirect or `$(…)`) for them to run in their terminal
   (or with `!` in this session) —
   `cohorte ticket create --status backlog --type <tech|bug> --title "<title>" --need "<need>" --value "<value>" --criteria "<c1>" --criteria "<c2>" --out-of-scope "<…>" --priority <high|medium|low> --size <S|M|L|?> --json`
   (`--parent <epic id>` / `--depends-on <id>` when set; file an epic first, its id is the children's parent).
   Never run it yourself — it refuses without the developer, by design.

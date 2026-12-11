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
   in one line, and that `/cohorte-doctor` shows what is missing. Never audit conversationally instead — that
   would be a second, drifting copy of the same rules.
3. **Relay only its summary**: counts per domain and the top items (the backlog itself stays on disk). Then
   tell the human the backlog is in `specs/refactor-backlog.md`, ready to become tickets.

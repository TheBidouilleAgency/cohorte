## Learning — the journal, the count, the ratified rules

The pipeline improves itself in three steps, each with one owner:

1. **Journal** — `/cohorte-journal <id> merged|abandoned` writes what the feature got wrong, at the end of every
   ticket. The flow runs it after a merge or an abandon (its `learn` stage); in a plain session `/cohorte-ship`
   §5 runs it once the merge is confirmed. It is idempotent: a feature that already has a journal file (local or
   archived) is not journaled twice.
2. **Count** — `/cohorte-learn` runs `<core>/pipeline/scripts/journal-count.sh` over the whole journal. A motif
   is a **candidate** when it spans **≥ 2 features**, or when one entry is **blocking**. A convention cited as
   violated despite existing is **ineffective**.
3. **Ratify** — the human takes each proposal one by one. Only what they ratify becomes law.

### Where the journal lives

| Path | Committed | Holds | Written by |
| --- | --- | --- | --- |
| `.claude/journal/<YYYY-MM-DD>-<id>.md` (main checkout) | no — `<sync>` gitignores it | this machine's entries no retro has processed yet | `/cohorte-journal` |
| `specs/_journal/<YYYY-MM>.md` | **yes** | every entry a retro processed, appended verbatim | `/cohorte-learn` |

Why two places: the raw journal is written at the end of each ticket on each developer's machine, before anyone
has checked it; the committed history is what lets the team **count across developers** — a motif that one
person hit once and a colleague hit once is a pattern only if both entries are counted in the same place. A retro
moves what it processed from the first to the second (the local file goes to `.claude/journal/processed/`), so an
entry is counted exactly once, and the shared history travels with the repo through ordinary commits.

### Entry format

```markdown
## <id>-<R1|CI1|H1|D1|V1|I1>

- surface: <surface key | cross-surface>
- source: review | verify | ci | correction | contested-decision | implementer
- severity: blocking | major | minor
- motif: <stable kebab-case category — reuse an existing one>
- what happened: <one or two sentences — the shape of the defect, never real data>
- rule that would have prevented it: <an imperative rule, or an automatic check, or "none">
- existing rule: <the §Conventions id that should have prevented it, or "none">
```

The suffix letter says the source: `R` review finding, `V` failing runtime check, `CI` red CI or preflight check,
`H` correction asked by the human, `D` contested decision, `I` implementer trap. The **motif** is the counting
key: list the motifs already used (`journal-count.sh .claude/journal specs/_journal`) and reuse one rather than
invent a synonym. **Never real data** — no names, contact details, customer data, credentials, tokens, URLs
carrying secrets, transcript or session excerpts: the entry describes the shape, and it may end up committed.

### Convention format

A ratified rule is one line in `PIPELINE.md` §Conventions, under `### Shared` or its `### Surface: <key>`:

```markdown
- **<ID>** — <imperative rule an implementer follows and a reviewer checks> _(<motif>×<n>, ratified <YYYY-MM-DD>)_
```

`<ID>` is `SH-<nnn>` (shared) or `<KEY>-<nnn>` (the surface key upper-cased). Next number = the highest of that
prefix + 1; an id is **never reused**, even after its rule is retired. A reworded rule keeps its id. The
reviewer cites the id when a rule is violated (`[BACKEND-003] <problem>`), which is how the journal's
`existing rule:` field — and so the ineffective-rule count — gets filled.

A rule meant for a surface's implementer goes in that surface's stanza: it is **baked into the rendered agent**
(`.claude/agents/<agent>.md`, `rendering.md` step 2) at the next re-render, which `/cohorte-learn` does itself. Never
hand-edit a rendered agent — reconcile regenerates it.

### Decisions lines

Every ratified, reworded, retired **and rejected** proposal leaves one line in `specs/_decisions.md` §Live
(`decisions.md`): `- <date> · conventions · <ID> <rule> — because <motif>×<n> · retro`, or
`- <date> · conventions · rejected: <rule> — because <reason> · retro`. A rejected rule is not proposed again
unless new evidence changes the case.

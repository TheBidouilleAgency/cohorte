# The decider, measured (COH-13)

Question: does the decider (`engine/src/decider.ts` — three haiku votes on what the spec, the plan, the project's
decisions, its conventions and the developer's past answers already settle) earn its place, or would a plain rule do?

The rule it was measured against: *a reversible or visible question with a `(Recommended)` option takes it; anything
else waits for the developer.*

`scripts/ci/decider-eval.mjs` asks both twelve questions whose right handling is known (11 December 2026, Claude Code
2.1.345, haiku, balanced autonomy, about a cent):

| | right | wrong — and how |
| --- | --- | --- |
| decider | 11/12 | 1: handed the date format to the developer although criterion C2 settles it (safe: it asks) |
| rule | 9/12 | 3: picked a column and a button label nothing settles, and took the agent's recommendation (joi) over the project's convention (zod) |

**Decision: keep the decider.** Its one miss is the safe kind (a question asked that could have been answered); the
rule's misses are the unsafe kind (a choice made on the developer's behalf that nothing backs, one of them against a
convention). Re-run the script when the decider's prompt or model changes.

The real-model runs of the autopilot (`scripts/ci/llm-e2e.sh`) asked the decider nothing on the toy feature: the eval
is what measures it, not the e2e.

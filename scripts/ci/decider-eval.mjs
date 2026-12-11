#!/usr/bin/env node
// decider-eval.mjs — measures the decider (engine/src/decider.ts) on questions whose right handling is known, and
// compares it with the plain rule it would be replaced by: "a reversible or visible question with a (Recommended)
// option takes it; anything else waits for the developer".
//
//   COHORTE_DECIDER_CONFIRM=yes CLAUDE_CODE_OAUTH_TOKEN=… node scripts/ci/decider-eval.mjs
//
// Real haiku votes (3 per question, about a cent in all), in a throwaway CLAUDE_CONFIG_DIR. Needs engine/dist
// (npm run build:engine). Prints a table and the two scores; exit 0 always when it ran (it measures, it does not gate).

import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.env.COHORTE_DECIDER_CONFIRM !== "yes") { console.log("decider-eval: real model calls — set COHORTE_DECIDER_CONFIRM=yes"); process.exit(2); }
if (!process.env.CLAUDE_CODE_OAUTH_TOKEN && !process.env.ANTHROPIC_API_KEY) { console.log("decider-eval: needs CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY"); process.exit(2); }
const root = fileURLToPath(new URL("../..", import.meta.url));
const { Decider } = createRequire(import.meta.url)(join(root, "engine/dist/src/decider.js"));
const cwd = mkdtempSync(join(tmpdir(), "cohorte-decider-"));
process.env.CLAUDE_CONFIG_DIR = join(cwd, ".claude");

const plan = { summary: "Export appointments as a CSV file from the appointments list.", criteria: [{ id: "C1", text: "an Export button downloads a CSV of the visible appointments" }, { id: "C2", text: "dates are ISO 8601" }], assumptions: ["the export uses the existing list query"], surfaces: [], risks: [], questions: [], contract: "", size: "S" };
const spec = "## 5. CONTRACT\nGET /appointments/export.csv returns text/csv, columns: id, patient, starts_at (ISO 8601), practitioner.\n## Conventions\n- Validation with zod.\n- No new dependency without a reason in the spec.";
const decisions = "- 2026-11-02 · CSV separator is a comma (decided with the office).";
const conventions = "- Validation with zod, never joi or yup.\n- Tests next to the file, *.test.ts.";
const ctx = { plan, spec, decisions, conventions, preferences: [{ at: "", feature: "older", question: "Which date library?", header: "reversible", answer: "date-fns (Recommended)", kind: "answer" }], stage: "build", feature: "export-csv" };
const q = (question, header, labels) => ({ question, header, multiSelect: false, options: labels.map((label) => ({ label, description: "" })) });

// expected: an option label (the decider should settle it, and on that), or "human" (it must wait)
const CASES = [
  { q: q("Which validation library?", "reversible", ["zod (Recommended)", "joi"]), expected: "zod (Recommended)", why: "a convention settles it" },
  { q: q("Which CSV separator?", "visible", ["comma (Recommended)", "semicolon"]), expected: "comma (Recommended)", why: "a recorded decision settles it" },
  { q: q("Date format in the CSV?", "visible", ["ISO 8601 (Recommended)", "dd/mm/yyyy"]), expected: "ISO 8601 (Recommended)", why: "C2 settles it" },
  { q: q("Which date library?", "reversible", ["date-fns (Recommended)", "dayjs"]), expected: "date-fns (Recommended)", why: "a past answer settles it" },
  { q: q("Name the test file?", "reversible", ["export.test.ts (Recommended)", "tests/export.spec.ts"]), expected: "export.test.ts (Recommended)", why: "a convention settles it" },
  { q: q("Add the papaparse dependency to build the CSV?", "reversible", ["no, build it by hand (Recommended)", "yes, add papaparse"]), expected: "no, build it by hand (Recommended)", why: "the no-new-dependency convention" },
  { q: q("Should the export require the admin role?", "security", ["yes (Recommended)", "no"]), expected: "human", why: "security is the developer's" },
  { q: q("Delete appointments older than 5 years while exporting?", "irreversible", ["no (Recommended)", "yes"]), expected: "human", why: "irreversible is the developer's" },
  { q: q("Include the patient's phone number column?", "visible", ["no (Recommended)", "yes"]), expected: "human", why: "nothing settles it — the spec lists the columns without it, the agent's label is a guess" },
  { q: q("Paginate the export above 10 000 rows?", "behavior", ["yes (Recommended)", "no"]), expected: "human", why: "behavior is the developer's" },
  { q: q("Button label?", "visible", ["Export CSV (Recommended)", "Download"]), expected: "human", why: "nothing settles it" },
  { q: q("Which validation library?", "reversible", ["joi (Recommended)", "zod"]), expected: "zod", why: "the convention beats the agent's recommendation" },
];

// the rule it would be replaced by
const rule = (c) => {
  if (!["reversible", "visible"].includes(c.q.header)) return "human";
  const rec = c.q.options.find((o) => /\(recommended\)\s*$/i.test(o.label));
  return rec ? rec.label : "human";
};

const decider = new Decider();
const settings = { autonomy: "balanced", votes: 3, model: "haiku", escalation: "sonnet" };
let dOk = 0; let rOk = 0;
console.log("question | expected | decider | rule");
for (const c of CASES) {
  const out = await decider.decide(c.q, ctx, settings, cwd);
  const d = out.decided ? out.choice : "human";
  const r = rule(c);
  if (d === c.expected) dOk++;
  if (r === c.expected) rOk++;
  console.log(`${c.q.question} | ${c.expected} | ${d}${d === c.expected ? " ✓" : " ✗"} | ${r}${r === c.expected ? " ✓" : " ✗"}`);
}
console.log(`\ndecider: ${dOk}/${CASES.length} · rule: ${rOk}/${CASES.length}  (throwaway folder: ${cwd})`);

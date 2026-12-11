#!/usr/bin/env node
// Behavioural tests for scripts/journal-count.sh — the counting half of /cohorte-learn.
//
// The retro's threshold (a motif across >= 2 features, or one blocking entry) and its "ineffective rule" signal
// (a convention cited as violated despite existing) are arithmetic: they live here, in code, not in the prose.
//
//   node scripts/test-journal-count.mjs

import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const SCRIPT = join(root, "scripts", "journal-count.sh");

let failures = 0;
const check = (name, cond, detail = "") => {
  if (cond) console.log(`  ✓ ${name}`);
  else { failures++; console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`); }
};

const entry = (id, motif, severity = "major", rule = "none") => [
  `## ${id}`, "", "- surface: backend", "- source: review", `- severity: ${severity}`, `- motif: ${motif}`,
  "- what happened: a route returned another tenant's rows.", "- rule that would have prevented it: none",
  `- existing rule: ${rule}`, "",
].join("\n");

const d = mkdtempSync(join(tmpdir(), "journal-count-"));
try {
  const local = join(d, ".claude", "journal");
  const shared = join(d, "specs", "_journal");
  mkdirSync(local, { recursive: true });
  mkdirSync(shared, { recursive: true });
  writeFileSync(join(local, "2026-12-01-FEAT-1.md"), [
    entry("FEAT-1-R1", "missing-authz-check"),
    entry("FEAT-1-R2", "missing-authz-check"),
    entry("FEAT-1-CI1", "flaky-e2e-wait"),
  ].join("\n"));
  writeFileSync(join(local, "2026-12-02-FEAT-2.md"), entry("FEAT-2-R1", "Missing-Authz-Check", "major", "BACKEND-002"));
  writeFileSync(join(shared, "2026-11.md"), [
    "# Journal — 2026-11", "",
    entry("OLD-7-H1", "secret-in-log", "blocking"),
    entry("OLD-8-R1", "untested-error-path", "minor", "SH-001, BACKEND-002"),
  ].join("\n"));

  const run = (...args) => spawnSync("sh", [SCRIPT, ...args], { encoding: "utf8" });
  const r = run(local, shared, join(d, "absent"));
  check("exits 0", r.status === 0, r.stderr);
  const lines = r.stdout.trim().split("\n");
  const motif = (m) => lines.find((l) => l.startsWith(`motif\t${m}\t`)) || "";

  check("a motif across two features is a candidate, case-folded",
    motif("missing-authz-check") === "motif\tmissing-authz-check\tfeatures=2\tentries=3\tblocking=0\tcandidate=yes\tviolated=BACKEND-002",
    motif("missing-authz-check"));
  check("one feature, non-blocking ⇒ not a candidate", /features=1\tentries=1\tblocking=0\tcandidate=no/.test(motif("flaky-e2e-wait")), motif("flaky-e2e-wait"));
  check("a single blocking entry is a candidate (the committed history counts)", /blocking=1\tcandidate=yes/.test(motif("secret-in-log")), motif("secret-in-log"));
  check("sorted by features, most first", lines[0].startsWith("motif\tmissing-authz-check\t"), lines[0]);
  check("a convention violated despite existing is listed as a rule line, across features",
    lines.includes("rule\tBACKEND-002\tfeatures=2\tentries=2") && lines.includes("rule\tSH-001\tfeatures=1\tentries=1"), r.stdout);
  check("motif lines come before rule lines", lines.findIndex((l) => l.startsWith("rule")) > lines.findLastIndex((l) => l.startsWith("motif")));

  const empty = run(join(d, "nothing-here"));
  check("an empty journal prints nothing and exits 0", empty.status === 0 && empty.stdout === "", empty.stdout);
  check("no argument is a usage error", run().status === 2);
} finally {
  rmSync(d, { recursive: true, force: true });
}

if (failures) { console.error(`\n${failures} journal-count check(s) failed`); process.exit(1); }
console.log("\njournal-count: all checks passed");

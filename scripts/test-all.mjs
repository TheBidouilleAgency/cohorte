#!/usr/bin/env node
// The test suite, hermetic. `npm test` runs this (after `pretest` builds the dashboard).
//
//   node scripts/test-all.mjs [--only a,b] [--list]
//
// Every script runs in its own process, with:
//   - HOME / USERPROFILE pointed at a throwaway folder, CLAUDE_CONFIG_DIR pointed at a protected "bait" folder
//     (every script must isolate it itself), and the variables a Claude Code session or a cohorte run leaves
//     behind removed — whatever the shell that started the suite had (`CLAUDE_CONFIG_DIR=~/.claude-perso npm test`
//     and plain `npm test` run the same);
//   - scripts/test-guard.cjs preloaded into every Node process it starts, which records any file-system call
//     under the real ~/.claude*, ~/.cohorte or the starting CLAUDE_CONFIG_DIR;
//   - a snapshot of cohorte's own files in those real folders, compared after the run (it catches a write by a
//     shell script or python, which the Node guard does not see).
// A script that fails does not hide the next ones: all run, then the summary, and the exit is 1 if any failed or
// if the real folders were touched.

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const engine = join(root, "engine");
const guard = join(root, "scripts", "test-guard.cjs");

const WIN = process.platform === "win32";
// [name, argv, cwd?, skipped-because?]
const SUITE = [
  ["validate-core", ["scripts/validate-core.mjs"]],
  ["install", ["scripts/test-install.mjs"]],
  ["gate", ["scripts/test-gate.mjs"]],
  ["ship-check", ["scripts/test-ship-check.mjs"], null, WIN && "POSIX shell"],
  ["lib", ["scripts/test-lib.mjs"]],
  ["workflows", ["scripts/test-workflows.mjs"]],
  ["kanban", ["scripts/test-kanban.mjs"], null, WIN && "POSIX shell locks"],
  ["journal-count", ["scripts/test-journal-count.mjs"], null, WIN && "POSIX shell"],
  ["metrics", ["scripts/test-metrics.mjs"]],
  ["e2e", ["scripts/test-e2e.mjs"]],
  ["verify", ["scripts/test-verify.mjs"], null, WIN && "POSIX dev-server lifecycle"],
  ["engine-unit", [join(engine, "node_modules", "vitest", "vitest.mjs"), "run"], engine],
  ["cli-flow", ["scripts/test-cli-flow.mjs"]],
  ["jira-provider", ["scripts/test-jira-provider.mjs"]],
  ["cli-run", ["scripts/test-cli-run.mjs"]],
  ["json", ["scripts/test-json.mjs"]],
];
// Later lots add their scripts here; a script listed above that does not exist is a failure, not a skip.

const argv = process.argv.slice(2);
if (argv.includes("--list")) { for (const [n] of SUITE) console.log(n); process.exit(0); }
const onlyArg = argv.find((a) => a.startsWith("--only=")) || (argv.includes("--only") ? `--only=${argv[argv.indexOf("--only") + 1]}` : null);
const only = onlyArg ? new Set(onlyArg.slice(7).split(",").filter(Boolean)) : null;
if (only) for (const n of only) if (!SUITE.some(([s]) => s === n)) { console.error(`test-all: unknown script ${n} (--list)`); process.exit(2); }

// ── the real folders nothing may touch ────────────────────────────────────────────────────────────────────
const realHome = homedir();
const realOr = (p) => { try { return realpathSync(p); } catch { return p; } };
const protect = new Set();
const addProtected = (p) => { if (!p) return; protect.add(resolve(p)); protect.add(realOr(resolve(p))); };
let homeEntries = [];
try { homeEntries = readdirSync(realHome); } catch { homeEntries = []; }
for (const n of homeEntries) if (n.startsWith(".claude") || n === ".cohorte") addProtected(join(realHome, n));
addProtected(join(realHome, ".claude"));
addProtected(join(realHome, ".claude.json"));
addProtected(join(realHome, ".cohorte"));
addProtected(process.env.CLAUDE_CONFIG_DIR);

// cohorte's own entries in a Claude config folder — what a leaking test would write
const OWN = ["cohorte", "cohorte-ui", "cohorte.projects.json", "cohorte.config.yaml", "settings.json"];
const OWN_PREFIXED = ["commands", "agents", "workflows"];
function snapshot() {
  const out = new Map();
  const walk = (p, depth) => {
    let st;
    try { st = lstatSync(p); } catch { return; }
    out.set(p, `${st.isDirectory() ? "d" : "f"}:${st.size}:${st.mtimeMs}`);
    if (st.isDirectory() && !st.isSymbolicLink() && depth < 6) {
      let names = [];
      try { names = readdirSync(p); } catch { return; }
      for (const n of names) walk(join(p, n), depth + 1);
    }
  };
  const cfgs = new Set([join(realHome, ".claude"), process.env.CLAUDE_CONFIG_DIR].filter(Boolean).map((p) => resolve(p)));
  for (const c of cfgs) {
    for (const n of OWN) walk(join(c, n), 0);
    for (const d of OWN_PREFIXED) {
      let names = [];
      try { names = readdirSync(join(c, d)); } catch { continue; }
      for (const n of names) if (n.startsWith("cohorte")) walk(join(c, d, n), 0);
    }
  }
  walk(join(realHome, ".cohorte"), 0);
  return out;
}

// ── the throwaway home ────────────────────────────────────────────────────────────────────────────────────
const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "cohorte-test-")));
const home = join(sandbox, "home");
const tripwire = join(sandbox, "tripwire.jsonl");
mkdirSync(home, { recursive: true });
writeFileSync(tripwire, "");

const SCRUB = /^(CLAUDE_CONFIG_DIR|CLAUDE_PROJECT_DIR|CLAUDECODE|CLAUDE_CODE_.*|COHORTE_RUN_ID|COHORTE_RUN_PROJECT|COHORTE_CONFIG|COHORTE_CLAUDE_BIN|COHORTE_KANBAN_.*)$/;
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !SCRUB.test(k)));
// CLAUDE_CONFIG_DIR is not left unset: it points at a bait folder, protected like the real ones. A script that
// does not isolate it itself (a defect an earlier suite had) reads the bait and fails — as it would have
// read the developer's real config on a machine where the variable is set.
const bait = join(sandbox, "claude-config-bait");
protect.add(bait);
Object.assign(env, {
  HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: bait,
  COHORTE_NO_VERSION_CHECK: "1",
  COHORTE_HAMEAU: "0", // never declare to a real Hameau daemon from a test; the flow suites use a fake one
  COHORTE_TEST_PROTECT: JSON.stringify([...protect]),
  COHORTE_TEST_TRIPWIRE: tripwire,
  NODE_OPTIONS: [process.env.NODE_OPTIONS || "", `--require=${/\s/.test(guard) ? JSON.stringify(guard) : guard}`].join(" ").trim(),
});
// npm, when a test starts one, keeps its cache where the developer has it (not a protected folder)
if (!env.npm_config_cache) env.npm_config_cache = join(realHome, ".npm");

// ── the guard is armed: a throwaway "protected" folder, read by a child, must show up ─────────────────────
{
  const bait = join(sandbox, "bait");
  const probeWire = join(sandbox, "probe.jsonl");
  writeFileSync(probeWire, "");
  const r = spawnSync(process.execPath, ["-e", `try { require("fs").readFileSync(${JSON.stringify(join(bait, "x"))}) } catch {}
    import("node:fs").then((m) => { try { m.existsSync(${JSON.stringify(join(bait, "y"))}) } catch {} })`],
  { env: { ...env, COHORTE_TEST_PROTECT: JSON.stringify([bait]), COHORTE_TEST_TRIPWIRE: probeWire }, encoding: "utf8" });
  const lines = readFileSync(probeWire, "utf8").trim().split("\n").filter(Boolean);
  if (r.status !== 0 || lines.length < 2) {
    console.error(`test-all: the read guard is not armed (status ${r.status}, ${lines.length} probe line(s)) — refusing to run unguarded\n${r.stderr || ""}`);
    process.exit(1);
  }
}

// ── run ───────────────────────────────────────────────────────────────────────────────────────────────────
const before = snapshot();
const results = [];
for (const [name, args, cwd, skip] of SUITE) {
  if (only && !only.has(name)) continue;
  if (skip) { console.log(`\n━━ ${name} — skipped on this platform (${skip})`); results.push({ name, ok: true, ms: 0, why: "skipped" }); continue; }
  const script = args[0].startsWith("/") || /^[A-Za-z]:/.test(args[0]) ? args[0] : join(root, args[0]);
  console.log(`\n━━ ${name} ${"━".repeat(Math.max(2, 60 - name.length))}`);
  if (!existsSync(script)) { console.error(`  ✗ ${script} does not exist`); results.push({ name, ok: false, ms: 0, why: "missing" }); continue; }
  const mark = readFileSync(tripwire, "utf8").length;
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [script, ...args.slice(1)], { cwd: cwd || root, env, stdio: "inherit" });
  const leaked = readFileSync(tripwire, "utf8").slice(mark).trim().split("\n").filter(Boolean);
  const ok = r.status === 0 && leaked.length === 0;
  results.push({ name, ok, ms: Date.now() - t0, why: r.status !== 0 ? `exit ${r.status ?? r.signal}` : leaked.length ? `touched the real config (${leaked.length})` : "" });
  if (leaked.length) {
    console.error(`  ✗ ${name} touched the real Claude/cohorte folders:`);
    for (const l of leaked.slice(0, 10)) { try { const v = JSON.parse(l); console.error(`      ${v.fn} ${v.path}  (${v.where})`); } catch { console.error(`      ${l}`); } }
  }
}
const after = snapshot();
const changed = [];
for (const [p, sig] of after) if (before.get(p) !== sig) changed.push(before.has(p) ? `changed  ${p}` : `created  ${p}`);
for (const p of before.keys()) if (!after.has(p)) changed.push(`removed  ${p}`);

// ── summary ───────────────────────────────────────────────────────────────────────────────────────────────
console.log(`\n━━ summary ${"━".repeat(54)}`);
for (const r of results) console.log(`  ${r.ok ? "✓" : "✗"} ${r.name.padEnd(14)} ${(r.ms / 1000).toFixed(1).padStart(6)}s${r.why ? `  ${r.why}` : ""}`);
if (changed.length) {
  console.error("  ✗ the real Claude/cohorte folders changed during the run:");
  for (const c of changed.slice(0, 20)) console.error(`      ${c}`);
}
const failed = results.filter((r) => !r.ok).length + (changed.length ? 1 : 0);
console.log(failed ? `\n${failed} failure(s)` : "\nall test scripts passed, nothing outside their scratch folders touched");
try { rmSync(sandbox, { recursive: true, force: true }); } catch { /* best effort */ }
if (process.env.GITHUB_STEP_SUMMARY) {
  try { appendFileSync(process.env.GITHUB_STEP_SUMMARY, results.map((r) => `- ${r.ok ? "✅" : "❌"} ${r.name} ${r.why}`).join("\n") + "\n"); } catch { /* not fatal */ }
}
process.exit(failed ? 1 : 0);

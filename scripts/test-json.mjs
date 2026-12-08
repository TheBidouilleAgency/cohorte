#!/usr/bin/env node
// The CLI's read contract: the reads write nothing, and every --json output carries its versioned schema and
// conforms to the file published in schemas/.
//
//   node scripts/test-json.mjs
//
// The reads (`ticket list`, `ticket show`, `autopilot --status`, `specs`, `doctor`, `metrics`) are what another
// tool polls. Before 4.3.0, `ticket list` registered the project and its engine "recovered" on construction —
// taking leases and moving a feature with no live driver to CP2. Here a feature is left exactly in that state, the
// reads run, and the store's fingerprint must not move; then one writing verb runs, to show the fingerprint would
// have caught it. The driving verbs' outputs are checked against their schemas in test-cli-flow.mjs.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadSchema, schemaName, validate } from "./ci/json-schema-lite.mjs";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("..", import.meta.url));
const cliPath = join(root, "bin", "cli.js");
const { MAJOR } = require(join(root, "lib", "schemas.js"));

let failures = 0;
const check = (name, cond, detail = "") => {
  if (cond) console.log(`  ✓ ${name}`);
  else { failures++; console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`); }
};

const home = realpathSync.native(mkdtempSync(join(tmpdir(), "cohorte-json-")));
const globalDir = join(home, ".claude");
const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: globalDir, COHORTE_NO_VERSION_CHECK: "1" };
delete env.COHORTE_RUN_ID;
const write = (p, s) => { mkdirSync(join(p, ".."), { recursive: true }); writeFileSync(p, s); };
const git = (cwd, ...a) => spawnSync("git", ["-C", cwd, ...a], { encoding: "utf8" });
const run = (args, project) => {
  const r = spawnSync(process.execPath, [cliPath, ...args, ...(project ? ["--project", project] : [])], { env, encoding: "utf8", cwd: project || home, timeout: 60000 });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* not json */ }
  return { code: r.status, json, out: r.stdout, err: r.stderr };
};
const project = (name) => {
  const p = join(home, name);
  mkdirSync(p);
  git(p, "init", "-q", "-b", "main");
  write(join(p, "PIPELINE.md"), `# ${name}\n\n\`\`\`yaml pipeline-profile\nname: ${name}\nvcs:\n  default_branch: main\n\`\`\`\n`);
  write(join(p, "specs", "f1.md"), "---\nfeature_id: f1\ntitle: First\nstatus: frozen\nbranch: feature/f1\n---\nbody\n");
  write(join(p, ".claude", "profile.json"), JSON.stringify({ name, vcs: { default_branch: "main", feature_branch_prefix: "feature/" } }));
  git(p, "add", "-A");
  git(p, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
  return p;
};

/** Every file under `dir` (but .git) with its size and content hash — what a write would change. */
function fingerprint(...dirs) {
  const out = [];
  const walk = (p) => {
    let st;
    try { st = lstatSync(p); } catch { return; }
    if (st.isDirectory()) { for (const n of readdirSync(p).sort()) if (n !== ".git") walk(join(p, n)); out.push(`${p}/`); return; }
    out.push(`${p} ${st.size} ${createHash("sha1").update(readFileSync(p)).digest("hex")}`);
  };
  for (const d of dirs) walk(d);
  return out.join("\n");
}
const diff = (a, b) => { const A = new Set(a.split("\n")); const B = new Set(b.split("\n")); return [...[...B].filter((x) => !A.has(x)).map((x) => `+ ${x}`), ...[...A].filter((x) => !B.has(x)).map((x) => `- ${x}`)].slice(0, 6).join("; "); };
const conforms = (label, json) => {
  const name = schemaName(json);
  check(`${label} carries a schema tag`, !!name, JSON.stringify(json)?.slice(0, 160));
  if (!name) return null;
  const errs = validate(loadSchema(name), json);
  check(`${label} conforms to schemas/${name}.json`, errs.length === 0, errs.slice(0, 5).join("; "));
  return name;
};

try {
  console.log("schemas/");
  {
    const files = readdirSync(join(root, "schemas")).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort();
    check("one file per output named in lib/schemas.js", JSON.stringify(files) === JSON.stringify(Object.keys(MAJOR).sort()), files.join(","));
    for (const n of files) {
      const s = loadSchema(n);
      check(`${n}.json declares $schema, $id and the tag ${`cohorte.${n}/${MAJOR[n]}`}`, !!s.$schema && s.$id.endsWith(`/schemas/${n}.json`) && s.properties?.schema?.const === `cohorte.${n}/${MAJOR[n]}`);
    }
    check("the files are what build-schemas writes", spawnSync(process.execPath, [join(root, "scripts", "build-schemas.mjs"), "--check"], { encoding: "utf8" }).status === 0);
  }

  const app = project("app");
  const other = project("other"); // never registered: a read must not register it

  console.log("set-up (writes)");
  const t1 = run(["ticket", "create", "--title", "Export as CSV", "--status", "validate", "--json"], app);
  check("ticket create --status validate --json (registers the project)", t1.code === 0 && t1.json?.ticket?.id, t1.err);
  conforms("ticket create --json", t1.json);
  const t2 = run(["ticket", "create", "--title", "Reminders", "--status", "validate", "--json"], app);
  const T2 = t2.json?.ticket?.id;
  const reg = JSON.parse(readFileSync(join(globalDir, "cohorte.projects.json"), "utf8"));
  const pid = createHash("sha1").update(reg.projects[0].root).digest("hex").slice(0, 10);
  // a feature left mid-stage with no driver — what recover() moves to CP2 when an engine starts
  const now = new Date().toISOString();
  const featFile = join(globalDir, "cohorte-ui", "features", pid, `${T2}.json`);
  write(featFile, JSON.stringify({ v: 1, id: T2, projectId: pid, ticketId: T2, title: "Reminders", worktree: null, branch: null, phase: "autopilot", checkpoint: null,
    leadRunId: null, currentRunId: null, stages: [{ stage: "build", runId: "r-gone", model: "sonnet", status: "running", costUsd: null, startedAt: now, endedAt: null }],
    rounds: 0, decisions: [], corrections: [], pr: null, plan: null, error: null, warning: null, createdAt: now, updatedAt: now, costUsd: 0,
    reservationsAck: false, lastBlocking: null, failures: {} }, null, 1));

  console.log("reads write nothing");
  const before = fingerprint(globalDir, app, other);
  const reads = [
    ["ticket list", ["ticket", "list", "--json"], app, "ticket-list"],
    ["ticket (no subcommand)", ["ticket", "--json"], app, "ticket-list"],
    ["ticket show", ["ticket", "show", T2, "--json"], app, "ticket-show"],
    ["autopilot --status", ["autopilot", T2, "--status", "--json"], app, "autopilot-status"],
    ["specs", ["specs", app, "--json"], null, "specs"],
    ["doctor", ["doctor", app, "--json"], null, "doctor"],
    ["metrics", ["metrics", app, "--json"], null, "metrics"],
    ["ticket list of an unregistered project", ["ticket", "list", "--json"], other, "ticket-list"],
  ];
  for (const [label, args, proj, want] of reads) {
    const r = run(args, proj);
    check(`${label} --json answers`, (r.code === 0 || (want === "doctor" && r.code === 1)) && !!r.json, `${r.code} ${r.err.slice(0, 200)}`);
    check(`${label} --json is ${`cohorte.${want}/${MAJOR[want]}`}`, conforms(`${label} --json`, r.json) === want);
    const now2 = fingerprint(globalDir, app, other);
    check(`${label} wrote nothing`, now2 === before, diff(before, now2));
  }
  const feat = JSON.parse(readFileSync(featFile, "utf8"));
  check("the stranded feature is still where it was (no recovery by a read)", feat.phase === "autopilot" && feat.checkpoint === null, feat.phase);
  check("no lease was taken", !existsSync(join(globalDir, "cohorte-ui", "leases")));
  check("the unregistered project is still unregistered", JSON.parse(readFileSync(join(globalDir, "cohorte.projects.json"), "utf8")).projects.length === 1);
  const ls = run(["ticket", "list", "--json"], app).json;
  check("ticket list shows the feature of a ticket", ls?.tickets?.find((t) => t.id === T2)?.feature?.phase === "autopilot");

  console.log("--panel (deprecated, removed in 5.0)");
  {
    const pn = run(["specs", app, "--panel"]);
    check("--panel still answers on stdout until 5.0", pn.code === 0 && pn.json && Array.isArray(pn.json.rows), pn.out.slice(0, 200));
    check("…and warns on stderr that it is deprecated", /--panel is deprecated and removed in 5\.0/.test(pn.err), pn.err);
    check("--json never warns", !/deprecated/.test(run(["specs", app, "--json"]).err));
  }

  console.log("errors under --json");
  const nf = run(["ticket", "show", "nope-999", "--json"], app);
  check("an unknown ticket exits 1", nf.code === 1, String(nf.code));
  check("…with a cohorte.error/1 document on stdout", conforms("ticket show <unknown> --json", nf.json) === "error" && nf.json.exit === 1 && /nope-999/.test(nf.json.error.message), nf.out);
  const us = run(["ticket", "frobnicate", "--json"], app);
  check("a usage error is kind usage, exit 1", us.code === 1 && us.json?.error?.kind === "usage", us.out);
  const pe = run(["ticket", "move", T2, "backlog", "--json"], app);
  check("a person's decision from a pipe is kind person, exit 5", pe.code === 5 && pe.json?.error?.kind === "person" && pe.json.exit === 5, pe.out);
  // (a refused writer is not a read: its engine starts as a driver's does, recovering stranded features first)

  console.log("the fingerprint does see a write");
  const w = run(["ticket", "create", "--title", "Third", "--status", "validate", "--json"], app);
  check("a writing verb runs", w.code === 0, w.err);
  check("…and the fingerprint moved", fingerprint(globalDir, app, other) !== before);
  check("…and a writing verb's engine still recovers the stranded feature (CP2), as before", JSON.parse(readFileSync(featFile, "utf8")).phase === "cp2");
} catch (e) {
  failures++;
  console.error(e);
} finally {
  try { rmSync(home, { recursive: true, force: true }); } catch { /* temp */ }
}

if (failures) { console.error(`\njson: ${failures} check(s) failed`); process.exit(1); }
console.log("\njson: all checks passed");

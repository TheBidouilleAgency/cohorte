#!/usr/bin/env node
// The orchestrator from a terminal — `cohorte run` (bin/flow-run.js) against the stand-ins for `claude` and `gh`:
//
//   an epic with two independent tickets and one that depends on the first → the dependency order, the two
//   independent ones started together (each taken, framed by the lead, at CP1), the dependent one waiting; no
//   terminal ⇒ nothing asked, exit 2 · `run --status --json` and `watch --once --json` show the run · --pause on
//   tickets not in the autopilot applies nothing · a dependency loop is refused, named · the remote-tracker hook.
//
//   node scripts/test-cli-run.mjs        (needs engine/dist: npm run build:engine)

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { standIns } from "./ci/flow-standins.mjs";
import { loadSchema, schemaName, validate } from "./ci/json-schema-lite.mjs";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("..", import.meta.url));
const registry = require(join(root, "lib/registry.js"));
const { createEngine } = require(join(root, "engine/dist/src/engine.js"));
const { pushTrackerStatus } = require(join(root, "bin/flow-run.js"));

if (process.platform === "win32") { console.log("cli run: skipped on Windows (shebang stand-ins)"); process.exit(0); }

let failures = 0;
const check = (name, cond, detail = "") => {
  if (cond) console.log(`  ✓ ${name}`);
  else { failures++; console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`); }
};

const { globalDir, proj } = standIns("cohorte-clirun-");
const env = { ...process.env, CLAUDE_CONFIG_DIR: globalDir, COHORTE_NO_VERSION_CHECK: "1" };
const cliPath = join(root, "bin", "cli.js");
const cli = (args) => {
  const r = spawnSync(process.execPath, [cliPath, ...args, "--project", proj], { env, input: "", encoding: "utf8", timeout: 120000 });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* not --json, or NDJSON */ }
  if (json && args.includes("--json")) {
    const name = schemaName(json);
    const errs = name ? validate(loadSchema(name), json) : ["no schema tag"];
    check(`cohorte ${args.filter((x) => x !== "--json").slice(0, 3).join(" ")} --json conforms to its schema`, !errs.length, errs.slice(0, 5).join("; "));
  }
  return { code: r.status, out: r.stdout, err: r.stderr, json };
};

const eng = createEngine({ globalDir, by: "ui" });
try {
  const pid = registry.add(globalDir, proj).project.id;
  const make = (b) => eng.flow.createTicket(pid, b);
  const epic = make({ title: "Billing", type: "epic", need: "Invoices the office sends today by hand" });
  const a = make({ title: "Invoice model", type: "tech", parent: epic.id });
  const b = make({ title: "Customer emails", type: "tech", parent: epic.id });
  const c = make({ title: "Send invoices", type: "tech", parent: epic.id, dependsOn: [a.id] });
  make({ title: "Unrelated", type: "tech" });

  console.log("an epic: order, parallel start, the dependent waits");
  {
    const r = cli(["run", epic.id, "--json"]);
    const run = r.json?.run;
    check("no terminal: the run starts what it can, then exits 2 — something waits on the developer", r.code === 2, `${r.code} ${r.err.slice(-600)}`);
    check("the epic's three tickets, in dependency order (the dependent after what it needs)", run && run.order.length === 3 && run.order.indexOf(c.id) > run.order.indexOf(a.id), JSON.stringify(run?.order));
    const row = (id) => run?.tickets.find((t) => t.id === id);
    check("the two independent tickets were started together (same tick)", row(a.id)?.startedTick != null && row(a.id).startedTick === row(b.id)?.startedTick, JSON.stringify([row(a.id)?.startedTick, row(b.id)?.startedTick]));
    check("each was taken and framed by the lead: CP1 waits for the developer", [a.id, b.id].every((id) => row(id)?.phase === "cp1" && row(id).state === "you"), JSON.stringify([row(a.id), row(b.id)].map((x) => x && [x.phase, x.state])));
    check("each in a worktree of its own", [a.id, b.id].every((id) => row(id)?.worktree && existsSync(row(id).worktree)) && row(a.id).worktree !== row(b.id).worktree);
    check("the dependent was not started: it waits for its dependency to ship", row(c.id)?.state === "waiting" && row(c.id).waitingOn.includes(a.id) && !eng.flow.features.get(pid, c.id), JSON.stringify(row(c.id)));
    check("what waits on the developer is grouped: both CP1 plans", run?.waiting.filter((w) => w.kind === "cp1").map((w) => w.ticket).sort().join() === [a.id, b.id].sort().join(), JSON.stringify(run?.waiting));
    check("the tracker moved each started ticket to framing", [a.id, b.id].every((id) => eng.flow.tracker(eng.flow.project(pid)).get(id).status === "framing"));
    check("the run has no remote tracker here (the hook is idle)", run?.tracker.remote === false);
    check("the run is not left running", run && run.running === false && run.pid === null);
  }

  console.log("run --status, watch, --pause");
  {
    const s = cli(["run", epic.id, "--status", "--json"]);
    check("run --status --json: the plan and where each ticket stands", s.code === 0 && s.json?.run.key === epic.id && s.json.run.tickets.length === 3 && s.json.run.state === "waiting", `${s.code} ${s.err}`);
    const latest = cli(["run", "--status"]);
    check("run --status with no ids: the latest run, as text", latest.code === 0 && latest.out.includes(`run ${epic.id}`) && /Waiting on you \(2\)/.test(latest.out), latest.out + latest.err);
    const w = cli(["watch", "--once", "--json"]);
    const hello = JSON.parse(w.out.split("\n")[0] || "null");
    check("cohorte watch shows the run", w.code === 0 && hello?.runs?.some((x) => x.key === epic.id && x.tickets.length === 3), w.out.slice(0, 300));
    const p = cli(["run", epic.id, "--pause", "--json"]);
    check("--pause applies to the run's tickets: none is in the autopilot, nothing applied", p.code === 0 && p.json?.action === "pause" && p.json.applied.length === 0, `${p.code} ${p.err}`);
    const again = cli(["run", epic.id, "--json"]);
    check("run again (resumable): nothing restarted, the dependent still waits", again.code === 2 && again.json?.run.tickets.find((t) => t.id === c.id)?.state === "waiting", `${again.code} ${again.err.slice(-300)}`);
    // the dependency ships (its PR is open): the dependent may start — within the parallelism
    const tr = eng.flow.tracker(eng.flow.project(pid));
    tr.update(a.id, { status: "pr" });
    const capped = cli(["run", epic.id, "--json"]);
    check("A shipped, but two tickets already in flight (--parallel 2): the dependent is ready, not started", capped.json?.run.tickets.find((t) => t.id === c.id)?.state === "ready" && !eng.flow.features.get(pid, c.id), JSON.stringify(capped.json?.run.tickets.find((t) => t.id === c.id)));
    const wider = cli(["run", epic.id, "--parallel", "3", "--json"]);
    const rc = wider.json?.run.tickets.find((t) => t.id === c.id);
    check("--parallel 3: the dependent starts once what it depends on has shipped", wider.code === 2 && rc?.phase === "cp1" && rc.waitingOn.length === 0, `${wider.code} ${JSON.stringify(rc)}`);
    check("the run is unknown when it never ran", cli(["run", "nothing-here", "--status"]).code === 1);
  }

  console.log("a dependency loop is refused");
  {
    const x = make({ title: "Loop one", type: "tech", dependsOn: ["loop-two"] });
    const y = make({ title: "Loop two", type: "tech", dependsOn: [x.id] });
    const r = cli(["run", x.id, y.id, "--json"]);
    check("refused (exit 1), the loop named", r.code === 1 && r.json?.error && /loop: loop-one → loop-two → loop-one/.test(r.json.error.message), `${r.code} ${r.err}`);
    check("nothing was taken", !eng.flow.features.get(pid, x.id) && !eng.flow.features.get(pid, y.id));
    check("an epic among ids is refused", cli(["run", epic.id, a.id]).code === 1);
    check("--parallel must be a whole number", cli(["run", epic.id, "--parallel", "0"]).code === 1);
  }

  console.log("the remote tracker hook (COH-24)");
  {
    const pushed = [];
    const flow = { provider: () => ({ capabilities: { remote: true }, push: async (t) => { pushed.push([t.id, t.status]); return { key: "K-1" }; } }) };
    const r = await pushTrackerStatus(flow, { id: "p" }, { id: "t1", status: "building" });
    check("a remote provider is pushed the ticket with its new status", r.remote === true && !r.error && pushed[0]?.join() === "t1,building", JSON.stringify(r));
    const local = { provider: () => ({ capabilities: { remote: false }, push: async () => { throw new Error("never"); } }) };
    check("a markdown provider (not remote): nothing pushed", (await pushTrackerStatus(local, { id: "p" }, { id: "t1", status: "pr" })).remote === false);
    const failing = { provider: () => ({ capabilities: { remote: true }, push: async () => { throw new Error("down"); } }) };
    const f = await pushTrackerStatus(failing, { id: "p" }, { id: "t1", status: "pr" });
    check("a failing remote never throws: recorded", f.remote === true && f.error === "down");
    check("no provider: nothing pushed", (await pushTrackerStatus({}, { id: "p" }, { id: "t1", status: "pr" })).remote === false);
  }
} finally {
  // the drives are background processes: give them nothing to outlive (they end at CP1 by themselves)
}

if (failures) { console.error(`\ncli run: ${failures} failure(s)`); process.exit(1); }
console.log("\ncli run: all good");
process.exit(0);

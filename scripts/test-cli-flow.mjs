#!/usr/bin/env node
// End-to-end test of the company flow from a terminal — the CLI verbs (bin/flow.js) against the stand-ins for
// `claude` and `gh`, WITH a second engine (a host such as François, in-process here) on the same state the whole time:
//
//   ticket create → take (worktree + lead → CP1) → checkpoint approve (freeze → build + decider → review → fix asks
//   a security question: no terminal ⇒ parked at CP2, exit 3) → autopilot --interactive (CP2 continue, the question
//   answered on stdin, the host refused meanwhile: 409) → CP3 (stdin closed ⇒ exit 2) → checkpoint approve (ship → PR)
//   → merge → journal → done
//
// After each verb the host is asked what it sees: a change made in the terminal is visible to it.
//
//   node scripts/test-cli-flow.mjs        (needs engine/dist: npm run build:engine)

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { standIns } from "./ci/flow-standins.mjs";
import { loadSchema, schemaName, validate } from "./ci/json-schema-lite.mjs";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("..", import.meta.url));
const registry = require(join(root, "lib/registry.js"));
const dist = join(root, "engine/dist/src");
const { createEngine, watchState } = require(join(dist, "engine.js"));
const { OpError } = require(join(dist, "ops.js"));
const { TrackerError } = require(join(dist, "tracker.js"));

if (process.platform === "win32") { console.log("cli flow: skipped on Windows (shebang stand-ins)"); process.exit(0); }

let failures = 0;
const check = (name, cond, detail = "") => {
  if (cond) console.log(`  ✓ ${name}`);
  else { failures++; console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 20000) => {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(80); }
  check(`(timeout) ${what}`, false, JSON.stringify(last));
  return null;
};

// Every --json result is checked against its published schema (schemas/<name>.json, lib/schemas.js) as it comes.
const seenSchemas = new Set();
const conforms = (args, json) => {
  const name = schemaName(json);
  if (!name) { check(`cohorte ${args.filter((a) => !a.startsWith("--project")).slice(0, 3).join(" ")} --json carries a schema`, false, JSON.stringify(json).slice(0, 200)); return; }
  seenSchemas.add(name);
  const errs = validate(loadSchema(name), json);
  if (errs.length) check(`cohorte ${args.slice(0, 3).join(" ")} --json conforms to ${json.schema}`, false, errs.slice(0, 5).join("; "));
};

const { home, globalDir, storePath, proj, ghState } = standIns("cohorte-cliflow-");
const env = { ...process.env, CLAUDE_CONFIG_DIR: globalDir, COHORTE_NO_VERSION_CHECK: "1" };
const cliPath = join(root, "bin", "cli.js");
/** One verb, to its end. stdin is a pipe (not a TTY) — what an agent's Bash call is: nothing is asked. */
const cli = (args, input = "", extra = {}) => {
  const r = spawnSync(process.execPath, [cliPath, ...args, "--project", proj], { env: { ...env, ...extra }, input, encoding: "utf8", timeout: 60000 });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* not --json */ }
  if (args.includes("--json")) conforms(args, json);
  return { code: r.status, out: r.stdout, err: r.stderr, json };
};
/** The JSON result at the end of a terminal's output (stdout and stderr are one stream there). */
const lastJson = (t) => { const i = t.lastIndexOf('{\n  "'); try { return JSON.parse(i >= 0 ? t.slice(i) : t); } catch { return null; } };
// A person at a terminal: the verb runs on a pseudo-terminal (scripts/ci/pty-run.py), `input` typed into it.
const PTY = join(root, "scripts", "ci", "pty-run.py");
const termArgs = (args, e = env) => ["python3", [PTY, process.execPath, cliPath, ...args], { env: e }];
const term = (args, input = "", e = env) => {
  const r = spawnSync("python3", [PTY, process.execPath, cliPath, ...args, ...(args.includes("--project") ? [] : ["--project", proj])], { env: e, input, encoding: "utf8", timeout: 90000 });
  const out = (r.stdout || "").replace(/\r/g, "");
  const json = lastJson(out);
  if (args.includes("--json") && json) conforms(args, json);
  return { code: r.status, out, err: out, json };
};

// The host: a second engine on the same files, driven in-process. call/post keep the shape of its old HTTP routes
// ({ status, json }) so each check reads as what a host does.
const host = createEngine({ globalDir, by: "ui" });
host.flow.start();
const projectOf = (pid) => registry.get(globalDir, pid);
const route = async (path, method, b) => {
  const parts = path.replace(/^\/api\//, "").split("/");
  if (parts[0] === "inbox") return { items: host.flow.inbox() };
  const p = projectOf(parts[1]); const f = host.flow;
  const [, , what, ref, action] = parts;
  if (what === "tickets" && !ref) return method === "GET" ? { tracker: f.tracker(p).info, tickets: f.tracker(p).list(), adoptable: f.adoptable(p.id) } : [201, { ticket: f.createTicket(p.id, b) }];
  if (what === "tickets" && !action) { const t = f.tracker(p).get(ref); return t ? { ticket: t } : [404, { error: "unknown ticket" }]; }
  if (what === "tickets" && action === "decide") return { ticket: f.decideTicket(p.id, ref, b.action) };
  if (what === "features" && !action) return f.features.get(p.id, ref) ? f.detail(p.id, ref) : [404, { error: "unknown feature" }];
  if (what === "features" && action === "checkpoint") return { feature: f.checkpoint(p.id, ref, b) };
  if (what === "features" && action === "lead") { f.replyLead(p.id, ref, b.text); return [202, { ok: true }]; }
  if (what === "runs") {
    const run = host.runs.get(ref);
    if (!run) return [404, { error: "no such run" }];
    if (!action) return host.runs.view(run, 0);
    const parked = run.pending.get(String(b.requestId));
    if (parked && !host.runs.mine(run) && parked.kind === "permission") return [409, { error: "a terminal runs this command" }];
    return host.runs.respond(run, String(b.requestId), b.behavior, b.answers) ? { ok: true } : [404, { error: "no such pending request" }];
  }
  if (what === "settings") { f.settings.set(p.id, b); return { settings: f.settings.get(p.id) }; }
  if (what === "adopt") return { feature: await f.adopt(p.id, b.id) };
  if (what === "po") return [202, { run: host.runs.view(f.startPO(p.id, b), 0) }];
  throw new Error(`test host: no route ${method} ${path}`);
};
const call = async (path, { method = "GET", body } = {}) => {
  try { const r = await route(path, method, body); return Array.isArray(r) ? { status: r[0], json: r[1] } : { status: 200, json: r }; }
  catch (e) { if (e instanceof OpError) return { status: e.code, json: { error: e.message } }; if (e instanceof TrackerError) return { status: 400, json: { error: e.message } }; throw e; }
};
const post = (path, body = {}) => call(path, { method: "POST", body });
// what the host hears of writes it did not make
const notices = [];
const unwatch = watchState(globalDir, (projectId) => notices.push({ type: "flow", projectId }), 500);

try {
  const id = registry.add(globalDir, proj).project.id;
  const P = `/api/projects/${id}`;
  const T = "export-appointments-as-csv";

  console.log("ticket");
  {
    const need = join(home, "need.md");
    writeFileSync(need, "The office exports appointments by hand every week.\n");
    const refused = cli(["ticket", "create", "--title", "Export appointments as CSV", "--type", "feature", "--json"]);
    check("straight to the backlog (no CP0) is a person's decision: refused from a pipe, exit 5, with the command to type", refused.code === 5 && /type it yourself in a terminal/.test(refused.err), `${refused.code} ${refused.err}`);
    const c = term(["ticket", "create", "--title", "Export appointments as CSV", "--body-file", need, "--criteria", "a CSV downloads", "--type", "feature", "--json"], "yes\n");
    check("ticket create at a terminal (yes) → backlog, id from the title", c.code === 0 && c.json?.ticket.id === T && c.json.ticket.status === "backlog" && c.json.ticket.type === "feature", c.err || c.out);
    const seen = (await call(`${P}/tickets`)).json.tickets.find((t) => t.id === T);
    check("the host lists it, with the body as the need", seen && /by hand every week/.test(seen.need) && seen.criteria[0] === "a CSV downloads", JSON.stringify(seen));
    const ls = cli(["ticket", "list", "--json"]);
    check("ticket list --json", ls.code === 0 && ls.json.tickets.some((t) => t.id === T), ls.err);
    const sh = cli(["ticket", "show", T]);
    check("ticket show (human)", sh.code === 0 && sh.out.includes("Export appointments as CSV") && sh.out.includes("C1 a CSV downloads"), sh.out + sh.err);
    check("ticket show of an unknown id → exit 1", cli(["ticket", "show", "nope"]).code === 1);
    const page = (await post(`${P}/tickets`, { title: "Upgrade the runtime", need: "EOL" })).json.ticket;
    check("ticket move from a pipe → refused (exit 5)", cli(["ticket", "move", page.id, "rejected"]).code === 5);
    check("…a `no` at the terminal does nothing", term(["ticket", "move", page.id, "rejected"], "no\n").code === 5 && (await call(`${P}/tickets/${page.id}`)).json.ticket.status === "backlog");
    const mv = term(["ticket", "move", page.id, "rejected", "--json"], "yes\n");
    check("a ticket filed on the host is moved from the terminal", mv.code === 0 && mv.json.ticket.status === "rejected", mv.err);
    check("…and the host sees the move", (await call(`${P}/tickets/${page.id}`)).json.ticket.status === "rejected");
    check("a bad status is refused", cli(["ticket", "move", page.id, "nowhere"]).code === 1);
    const asAgent = { COHORTE_RUN_ID: "deadbeef", COHORTE_RUN_PROJECT: id };
    check("an agent of a cohorte run may read (ticket list)", cli(["ticket", "list", "--json"], "", asAgent).code === 0);
    const ag = cli(["ticket", "create", "--title", "Sneaky", "--status", "validate"], "", asAgent);
    check("…but never move the flow (exit 5)", ag.code === 5 && /agent of a cohorte run/.test(ag.err), ag.err);
  }

  console.log("take → lead → CP1");
  {
    check("the host has no feature yet", (await call(`${P}/features/${T}`)).status === 404);
    await sleep(1700); // one watch period: the host has seen the project as it was
    const before = notices.length;
    const t = cli(["take", T, "--json"]);
    const f = t.json?.feature;
    check("take → exit 2: CP1 waits for the developer", t.code === 2 && t.json.rest.waiting === "cp1", `${t.code} ${t.err}`);
    check("the worktree is a sibling on feature/<id>, the feature id is the ticket id", f && f.id === T && f.worktree === join(home, `app-${T}`) && f.branch === `feature/${T}` && existsSync(f.worktree), JSON.stringify(f && { id: f.id, w: f.worktree }));
    check("the lead's plan is on the record, and its words were printed", f && f.plan && f.plan.summary.includes("export endpoint") && /lead: Here is the plan/.test(t.err), t.err.slice(0, 400));
    check("nothing in flight: the lease is released", f && !f.driver);
    const seen = (await call(`${P}/features/${T}`)).json;
    check("the host shows the feature at CP1", seen && seen.phase === "cp1" && seen.checkpoint.kind === "cp1", JSON.stringify(seen && seen.phase));
    check("the host can reach the lead run the CLI started", (await call(`${P}/runs/${f.leadRunId}`)).json?.meta?.role === "lead");
    check("the ticket moved to framing", (await call(`${P}/tickets/${T}`)).json.ticket.status === "framing");
    await until("the host got a change notice", async () => notices.slice(before).some((n) => n.type === "flow" && n.projectId === id));
    check("taking it twice → error", cli(["take", T]).code === 1);
  }

  console.log("checkpoint approve → autopilot until a question nobody can answer here");
  {
    check("CP1 approve from a pipe needs the developer's own words (--note)", cli(["checkpoint", T, "approve"]).code === 1);
    check("…and an agent of a run may not relay it", cli(["checkpoint", T, "approve", "--note", "ok"], "", { COHORTE_RUN_ID: "x" }).code === 5);
    const a = cli(["checkpoint", T, "approve", "--note", "Looks right, go", "--json"]);
    check("exit 3: a question was parked", a.code === 3 && a.json?.rest.waiting === "question", `${a.code} ${a.err.slice(-600)}`);
    check("one line per stage start and end", /▶ build · sonnet/.test(a.err) && /✓ build · done/.test(a.err) && /✓ review · done/.test(a.err) && /▶ fix/.test(a.err), a.err);
    check("the decider settled the build question (printed)", /decider: Which validation library\? → zod \(Recommended\)/.test(a.err), a.err);
    const f = a.json?.feature;
    check("parked at CP2, the question in the reason, the fix stage stopped", f && f.phase === "cp2" && /admin role/.test(f.checkpoint.reason) && f.stages.at(-1).stage === "fix" && f.stages.at(-1).status === "stopped", JSON.stringify(f && { p: f.phase, c: f.checkpoint, s: f.stages.at(-1) }));
    check("the spec was frozen by the lead", /status: frozen/.test(readFileSync(join(f.worktree, "specs", `${T}.md`), "utf8")));
    check("the relayed approval is on the record, as relayed, in the developer's words", f?.decisions.some((d) => d.by === "remote" && d.header === "checkpoint" && d.chosen === "approve" && /Looks right, go/.test(d.rationale)), JSON.stringify(f?.decisions));
    const seen = (await call(`${P}/features/${T}`)).json;
    check("the host (which had it at CP1) now shows CP2", seen.phase === "cp2" && seen.decisions.some((d) => d.by === "decider"), seen.phase);
    check("the host's inbox shows the CP2", (await call("/api/inbox")).json.items.some((i) => i.kind === "cp2" && i.ref === T));
  }

  console.log("autopilot at a terminal: CP2, the question, CP3 — the host refused meanwhile");
  {
    const [cmd, cargs, copts] = termArgs(["autopilot", T, "--json", "--project", proj]);
    const child = spawn(cmd, cargs, { ...copts, stdio: ["pipe", "pipe", "pipe"] });
    let err = ""; let out = "";
    child.stdout.on("data", (d) => { const t = String(d).replace(/\r/g, ""); err += t; out += t; });
    const exited = new Promise((r) => child.on("close", r));
    await until("the CP2 prompt", async () => /CP2 · .*\n[\s\S]*continue \| correct \| reframe \| abandon/.test(err));
    child.stdin.write("continue\n");
    await until("the security question, asked here", async () => /\? \[fix\] security · Should the export require the admin role\?/.test(err));
    check("its options and the decider's reading are shown", /1\) Yes \(Recommended\)/.test(err) && /handed to you/.test(err), err.slice(-500));
    const seen = (await call(`${P}/features/${T}`)).json;
    check("while the fix runs, the host sees the feature leased to the terminal", seen.phase === "autopilot" && seen.driver && seen.driver.by === "cli", JSON.stringify(seen.driver));
    const ab = await post(`${P}/features/${T}/checkpoint`, { action: "abandon" });
    check("…and refuses to move it (409)", ab.status === 409 && /another process/.test(ab.json.error), JSON.stringify(ab));
    check("…the lead too", (await post(`${P}/features/${T}/lead`, { text: "hi" })).status === 409);
    child.stdin.write("1\n");
    await until("the CP3 prompt", async () => /CP3 · review and verification are clean/.test(err));
    check("CP3 lists what was decided on the developer's behalf", /decided on your behalf[\s\S]*Which validation library\? → zod/.test(err), err.slice(-600));
    child.stdin.end(); // no answer: the verb stops there
    const code = await exited;
    const res = lastJson(out);
    check("stdin closed at CP3 → exit 2, resting at cp3", code === 2 && res?.rest.waiting === "cp3", `${code} ${out.slice(0, 200)}`);
    check("the human answer is a decision on the record", res?.feature.decisions.some((d) => d.by === "human" && d.chosen === "Yes (Recommended)"));
    check("review then verify ran after the fix", /✓ review · done[\s\S]*✓ verify · done/.test(err.slice(err.indexOf("admin role"))), err.slice(-800));
    const ui3 = (await call(`${P}/features/${T}`)).json;
    check("the host shows CP3, nothing in flight", ui3.phase === "cp3" && !ui3.driver, JSON.stringify({ p: ui3.phase, d: ui3.driver }));
    check("the ticket waits in To validate · dev", (await call(`${P}/tickets/${T}`)).json.ticket.status === "checkpoint");
  }

  console.log("CP3 approve → PR → merge → done");
  {
    const no = cli(["checkpoint", T, "approve", "--json"]);
    check("shipping (CP3 approve) from a pipe → refused, exit 5", no.code === 5 && /person's decision/.test(no.err), `${no.code} ${no.err}`);
    const s = term(["checkpoint", T, "approve", "--json"], "yes\n");
    check("ship → PR open: exit 0", s.code === 0 && s.json?.rest.waiting === "pr" && s.json.feature.pr?.number === 7, `${s.code} ${s.err.slice(-400)}`);
    check("the host shows the PR", (await call(`${P}/features/${T}`)).json.phase === "pr" && (await call(`${P}/tickets/${T}`)).json.ticket.pr === "#7");
    check("merge from a pipe → refused", cli(["merge", T]).code === 5);
    const m = term(["merge", T, "--json"], "yes\n");
    check("merge → journal → done: exit 0", m.code === 0 && m.json?.feature.phase === "done", `${m.code} ${JSON.stringify(m.json?.rest)} ${m.err.slice(-400)}`);
    check("the ticket is done", m.json?.ticket.status === "done", JSON.stringify(m.json?.ticket?.status));
    check("the learn stage ran", m.json?.feature.stages.some((st) => st.stage === "learn" && st.status === "done"));
    check("accept is not a verb any more", cli(["accept", T, "ok"]).code !== 0);
    const ui4 = (await call(`${P}/features/${T}`)).json;
    check("the host shows the feature done", ui4.phase === "done", ui4.phase);
  }

  console.log("the other way: the host's state in the terminal");
  {
    const t = (await post(`${P}/tickets`, { title: "Filed on the host", need: "x" })).json.ticket;
    const ls = cli(["ticket", "list", "--status", "backlog", "--json"]);
    check("a ticket filed on the host is listed by the CLI", ls.json?.tickets.some((x) => x.id === t.id));
    check("help lists the flow verbs", /cohorte autopilot <ticket>/.test(spawnSync(process.execPath, [cliPath, "--help"], { env, encoding: "utf8" }).stdout));
    const v = cli(["ticket", "create", "--title", "Remind patients", "--status", "validate", "--need", "No-shows cost an hour a day", "--value", "1 h/day",
      "--criteria", "a reminder goes out the day before", "--out-of-scope", "SMS", "--priority", "high", "--size", "S", "--requester", "Marie", "--json"]);
    check("ticket create --status validate: the PO's way, CP0 still applies", v.code === 0 && v.json?.ticket.status === "validate" && v.json.ticket.value === "1 h/day"
      && v.json.ticket.outOfScope[0] === "SMS" && v.json.ticket.priority === "high" && v.json.ticket.requester === "Marie", v.err || v.out);
    check("…the host's inbox shows the CP0", (await call("/api/inbox")).json.items.some((i) => i.kind === "cp0" && i.ref === v.json?.ticket.id));
    check("…and the requester validates it on the host", (await post(`${P}/tickets/${v.json?.ticket.id}/decide`, { action: "validate" })).json.ticket.status === "backlog");
  }

  console.log("--detach: a background drive — what the host may answer, what only a terminal may");
  {
    const S = "second-export";
    // prudent: the decider hands over the build's `visible` question too — one the host may answer
    await post(`${P}/settings`, { autonomy: "prudent" });
    term(["ticket", "create", "--title", "Second export", "--type", "feature"], "yes\n");
    const tk = cli(["take", S, "--json"]);
    check("take → CP1", tk.code === 2);
    // verify will ask a permission: only the terminal that runs it may grant one
    writeFileSync(join(tk.json.feature.worktree, "specs", "reports", ".ask-permission"), "");
    const t0 = Date.now();
    const d = cli(["checkpoint", S, "approve", "--detach", "--note", "approved, go", "--json"]);
    check("checkpoint approve --detach (CP1, relayed) returns at once, with its pid and log", d.code === 0 && d.json?.detached?.pid && existsSync(d.json.detached.log) && Date.now() - t0 < 15000, `${d.code} ${d.out} ${d.err}`);
    const log = d.json?.detached?.log;
    const item = await until("the build's visible question is in the host's inbox", async () => (await call("/api/inbox")).json.items.find((i) => i.kind === "question" && i.feature === S), 30000);
    const run = item && (await call(`${P}/runs/${item.ref}`)).json;
    const q = run?.pending?.[0];
    check("the host sees the parked question of a run another process drives", q && q.kind === "question" && /validation library/.test(q.questions[0].question) && !q.deciding, JSON.stringify(run?.pending));
    const st = cli(["autopilot", S, "--status", "--json"]);
    check("autopilot --status: the question it waits for, the drive running", st.code === 0 && st.json?.waiting.length === 1 && st.json.drive?.running === true, st.out.slice(0, 300));
    const r = q && await post(`${P}/runs/${item.ref}/respond`, { requestId: q.requestId, behavior: "allow", answers: { [q.questions[0].question]: ["zod (Recommended)"] } });
    check("the host answers it", r && r.status === 200, JSON.stringify(r?.json));
    const f2 = await until("the fix's SECURITY question parks the detached drive at CP2 — never answerable from elsewhere", async () => { const f = (await call(`${P}/features/${S}`)).json; return f.phase === "cp2" && !f.driver ? f : null; }, 30000);
    check("…marked answerAt: terminal (a host must not offer continue for it)", f2 && f2.checkpoint.answerAt === "terminal" && cli(["autopilot", S, "--status", "--json"]).json?.rest?.answerAt === "terminal", JSON.stringify(f2?.checkpoint));
    check("…the question in the reason, the fix stage stopped", f2 && /admin role/.test(f2.checkpoint.reason) && /only at the terminal/.test(f2.checkpoint.reason) && f2.stages.at(-1).stage === "fix" && f2.stages.at(-1).status === "stopped", JSON.stringify(f2 && { c: f2.checkpoint, s: f2.stages.at(-1) }));
    check("the host's answer is on the record as remote — not as the developer's own", f2 && f2.decisions.some((x) => x.by === "remote" && x.chosen === "zod (Recommended)") && !f2.decisions.some((x) => x.by === "human" && x.chosen === "zod (Recommended)"), JSON.stringify(f2?.decisions));
    const text = log ? readFileSync(log, "utf8") : "";
    check("its log has the stages, the wait and the stop", /▶ build/.test(text) && /\? waiting for an answer \(build\)/.test(text) && /! fix asks: .*admin role/.test(text), text.slice(-800));
    // at a terminal: CP2 continue, the security question, verify's permission — then CP3
    const at = term(["autopilot", S], "continue\n1\ny\n");
    check("at its terminal: the security question and the permission are answered there, then CP3", at.code === 2 && /Should the export require the admin role\?/.test(at.out) && /verify asks to run Bash: docker compose up -d/.test(at.out) && /■ CP3/.test(at.out), at.out.slice(-900));
    check("CP3 lists the remote answer among what was decided on the developer's behalf", /decided on your behalf[\s\S]*validation library\? → zod \(Recommended\) \(answered from elsewhere\)/.test(at.out), at.out.slice(-600));
    await post(`${P}/settings`, { autonomy: "balanced" });
    writeFileSync(ghState, JSON.stringify({ state: "OPEN" })); // the first feature's merge left the fake PR merged
    check("CP3 approve --detach from a pipe → refused", cli(["checkpoint", S, "approve", "--detach"]).code === 5);
    // the old confirm token is gone: a `--driven` call has no authority at all, whatever file or env it brings
    mkdirSync(join(globalDir, "cohorte-ui", "drives", "confirm"), { recursive: true });
    writeFileSync(join(globalDir, "cohorte-ui", "drives", "confirm", "ab.ok"), "");
    const forged = cli(["checkpoint", S, "approve", "--driven"], "", { COHORTE_CONFIRM_TOKEN: "ab" });
    check("a forged --driven CP3 approve → refused (exit 5)", forged.code === 5 && (await call(`${P}/features/${S}`)).json.phase === "cp3", forged.err);
    check("…a forged --driven ticket straight to the backlog too", cli(["ticket", "create", "--title", "Forged", "--status", "backlog", "--driven"], "", { COHORTE_CONFIRM_TOKEN: "ab" }).code === 5);
    // the host last saw it mid-autopilot (it missed CP3): the terminal's approval is on file, so the move is not flagged
    const cached = host.flow.features.get(id, S); cached.phase = "autopilot"; cached.checkpoint = null;
    const sh = term(["checkpoint", S, "approve", "--detach", "--json"], "yes\n");
    check("CP3 approve --detach at a terminal: the terminal applies it, the background ships", sh.code === 0, `${sh.code} ${sh.out.slice(-400)}`);
    const fo = cli(["autopilot", S, "--follow", "--json"]);
    check("autopilot --follow prints the drive until it ends, then where it rests", fo.code === 0 && fo.json?.rest.waiting === "pr" && /▶ ship/.test(fo.out + fo.err), `${fo.code} ${JSON.stringify(fo.json?.rest)} ${fo.err.slice(-600)}`);
    const seenS = (await call(`${P}/features/${S}`)).json;
    check("a CP3 the host did not see, approved at a terminal, is not flagged", !seenS.integrity && ["shipping", "pr"].includes(seenS.phase), JSON.stringify({ i: seenS.integrity, p: seenS.phase }));
    const fs2 = fo.json?.feature;
    const humanLog = readFileSync(join(globalDir, "cohorte-ui", "human", `${id}.jsonl`), "utf8");
    check("the ship approval is the developer's, on the record and in the decision log", fs2?.decisions.some((x) => x.by === "human" && /CP3/.test(x.question)) && /"feature":"second-export","kind":"cp3-approve","by":"cli"/.test(humanLog), humanLog.slice(-400));
  }

  console.log("adopt: work from a plain Claude Code session joins the flow");
  {
    const wt = join(home, "app-plain-spec");
    spawnSync("git", ["-C", proj, "worktree", "add", "-q", "-b", "feature/plain-spec", wt]);
    writeFileSync(join(wt, "specs", "plain-spec.md"), "---\nfeature_id: plain-spec\ntitle: Plain spec\nstatus: frozen\n---\n## 9. DoD\n- [ ] C1 works\n");
    writeFileSync(join(proj, "specs", "draft-one.md"), "---\nfeature_id: draft-one\ntitle: Draft one\nstatus: draft\n---\n");
    const ls = cli(["ticket", "list", "--json"]);
    const a = ls.json?.adoptable || [];
    check("ticket list shows the specs no feature follows (the worktree's)", a.some((x) => x.id === "plain-spec" && x.worktree === wt && x.status === "frozen") && a.some((x) => x.id === "draft-one"), JSON.stringify(a));
    check("…and so does the host", ((await call(`${P}/tickets`)).json.adoptable || []).some((x) => x.id === "plain-spec"));
    check("a draft is not adopted", cli(["adopt", "draft-one"]).code === 1);
    const ad = cli(["adopt", "plain-spec", "--json"]);
    check("adopt a frozen spec → CP2, continue builds it", ad.code === 2 && ad.json?.feature.phase === "cp2" && /continue runs build next/.test(ad.json.feature.checkpoint.reason) && ad.json.feature.worktree === wt, `${ad.code} ${ad.err} ${JSON.stringify(ad.json?.feature?.checkpoint)}`);
    check("…its ticket is created with the same id", ad.json?.ticket?.id === "plain-spec" && ad.json.ticket.status === "building", JSON.stringify(ad.json?.ticket));
    check("…the host shows the feature", (await call(`${P}/features/plain-spec`)).json.phase === "cp2");
    check("adopting it twice → error", cli(["adopt", "plain-spec"]).code === 1);
    // a frozen spec in the main checkout only: refused — the stages would run (and commit) on the default branch
    writeFileSync(join(proj, "specs", "main-only.md"), "---\nfeature_id: main-only\ntitle: Main only\nstatus: frozen\n---\n");
    const mo = cli(["adopt", "main-only"]);
    check("a spec only in the main checkout is not adopted (never on the default branch)", mo.code === 1 && /main checkout/.test(mo.err), mo.err);
    // reviewed and verified in a plain session, in its worktree: the host adopts it, straight to CP3
    const pw = join(home, "app-page-spec");
    spawnSync("git", ["-C", proj, "worktree", "add", "-q", "-b", "feature/page-spec", pw]);
    const R = (n, v) => writeFileSync(join(pw, "specs", "reports", n), JSON.stringify(v));
    mkdirSync(join(pw, "specs", "reports"), { recursive: true });
    writeFileSync(join(pw, "specs", "page-spec.md"), "---\nfeature_id: page-spec\ntitle: Page spec\nstatus: frozen\n---\n## 9. DoD\n- [x] C1 works\n");
    R("page-spec.readiness.json", { verdict: "READY" }); R("page-spec.build.json", { id: "page-spec", surfaces: { api: "ok" }, dead: [] });
    R("page-spec.verdict.json", { verdict: "SHIP", blocking: 0, severity: { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 }, unreviewed: [] }); R("page-spec.verify.json", { verdict: "PASS" });
    const pa = await post(`${P}/adopt`, { id: "page-spec" });
    check("the host's Adopt on a reviewed + verified spec → CP3", pa.status === 200 && pa.json.feature.phase === "cp3" && pa.json.feature.worktree === pw, JSON.stringify(pa.json));
    check("…and the CLI sees it", cli(["ticket", "show", "page-spec", "--json"]).json?.feature?.phase === "cp3");
    // a refused transition gives the lease back (replyLead used to keep it on every refusal)
    const lr = await post(`${P}/features/page-spec/lead`, { text: "hello" });
    check("a refused lead reply (not in a conversation) → 409, and the lease is released", lr.status === 409 && !existsSync(join(globalDir, "cohorte-ui", "leases", id, "page-spec.lock")), JSON.stringify(lr));
    check("…the CLI's too", cli(["lead", "page-spec", "--note", "x"]).code !== 0 && !existsSync(join(globalDir, "cohorte-ui", "leases", id, "page-spec.lock")));
    // adopting a shipped spec over a dead (abandoned) record the host has cached is not "changed outside cohorte"
    const rw = join(home, "app-revived");
    spawnSync("git", ["-C", proj, "worktree", "add", "-q", "-b", "feature/revived", rw]);
    writeFileSync(join(rw, "specs", "revived.md"), "---\nfeature_id: revived\ntitle: Revived\nstatus: frozen\n---\n");
    check("adopt revived → CP2", cli(["adopt", "revived"]).code === 2);
    check("…abandoned at a terminal", term(["checkpoint", "revived", "abandon", "--json"], "yes\n").json?.feature?.phase === "abandoned");
    check("the host has it abandoned", (await call(`${P}/features/revived`)).json.phase === "abandoned");
    writeFileSync(join(rw, "specs", "revived.md"), "---\nfeature_id: revived\ntitle: Revived\nstatus: shipped\n---\n");
    const rv = cli(["adopt", "revived", "--json"]);
    const seenR = (await call(`${P}/features/revived`)).json;
    check("re-adopted once shipped → waits at its PR, not flagged", rv.code === 0 && seenR.phase === "pr" && !seenR.integrity, `${rv.code} ${JSON.stringify({ p: seenR.phase, i: seenR.integrity })} ${rv.err.slice(-300)}`);
  }

  console.log("/cohorte-plan in a plain session: take --no-lead, the session freezes, checkpoint approve");
  {
    const L = "session-led";
    term(["ticket", "create", "--title", "Session led", "--type", "feature"], "yes\n");
    const t = cli(["take", L, "--no-lead", "--json"]);
    const wt = t.json?.feature?.worktree;
    check("take --no-lead: the worktree and the record, no lead run, exit 0", t.code === 0 && t.json.feature.phase === "framing" && !t.json.feature.leadRunId && wt && existsSync(wt), `${t.code} ${t.err}`);
    writeFileSync(join(wt, "specs", `${L}.md`), `---\nfeature_id: ${L}\ntitle: Session led\nstatus: draft\n---\n`);
    check("approve on a draft is refused", cli(["checkpoint", L, "approve", "--note", "go"]).code === 1);
    writeFileSync(join(wt, "specs", `${L}.md`), `---\nfeature_id: ${L}\ntitle: Session led\nstatus: frozen\n---\n## 9. DoD\n- [x] C1 works\n`);
    const a = cli(["checkpoint", L, "approve", "--note", "the developer said: approved", "--json"]);
    check("approve on the frozen spec starts the autopilot (here: parked at the fix question)", a.code === 3 && /▶ build/.test(a.err) && a.json?.feature.phase === "cp2", `${a.code} ${a.err.slice(-400)}`);
  }

  console.log("a record edited outside cohorte never ships");
  {
    // page-spec sits at CP3 (adopted above); the host has it cached. An agent rewrites its JSON: shipped, pending ship.
    const fpath = join(globalDir, "cohorte-ui", "features", id, "page-spec.json");
    const rec = JSON.parse(readFileSync(fpath, "utf8"));
    writeFileSync(fpath, JSON.stringify({ ...rec, phase: "shipping", checkpoint: null, pending: { stage: "ship", at: new Date().toISOString(), by: "cli" } }));
    const seen = (await call(`${P}/features/page-spec`)).json;
    check("the host flags it: changed outside cohorte", seen.integrity && /changed outside cohorte/.test(seen.integrity.reason), JSON.stringify(seen.integrity));
    const drv = cli(["autopilot", "page-spec", "--driven", "--json"]);
    check("…and a drive refuses to start the ship stage on it", drv.code !== 0 && !(cli(["ticket", "show", "page-spec", "--json"]).json?.feature?.stages || []).some((x) => x.stage === "ship"), `${drv.code} ${drv.err.slice(-300)}`);
    // an agent of a run that scrubs its env still runs below a cohorte run: the CLI walks its ancestry
    process.env.COHORTE_TEST_CLI = cliPath; process.env.COHORTE_TEST_PROJECT = proj;
    process.env.CLAUDE_CONFIG_DIR = globalDir;
    const po = await post(`${P}/po`, { text: "CALL_COHORTE please" });
    const out = await until("the agent tried the CLI", async () => { const v = (await call(`${P}/runs/${po.json.run.id}`)).json; const t = (v.events || []).map((e) => e.text || "").join("\n"); return /cli exit/.test(t) ? t : null; }, 20000);
    check("env scrubbed of COHORTE_RUN_ID, the CLI still refuses an agent of a run (its ancestry)", out && /cli exit 5 .*inside a cohorte run/.test(out), out);
    delete process.env.CLAUDE_CONFIG_DIR;
  }

  console.log("take-over: a stuck lease");
  {
    // a lease whose holder is gone: the pid of a live process, but not the one that took it (a reboot reused it)
    const leaseDir = join(globalDir, "cohorte-ui", "leases", id);
    mkdirSync(leaseDir, { recursive: true });
    writeFileSync(join(leaseDir, "plain-spec.lock"), JSON.stringify({ pid: process.pid, start: 1000, by: "cli", at: "2020-01-01T00:00:00Z", token: "x" }));
    check("a lease whose pid now names another process is stale: the host may act", (await post(`${P}/features/plain-spec/checkpoint`, { action: "reframe", text: "x" })).status !== 409);
    const sleeper = spawn("sleep", ["30"], { stdio: "ignore" });
    const startOf = require(join(dist, "proc.js")).startOf;
    await sleep(300);
    writeFileSync(join(leaseDir, "plain-spec.lock"), JSON.stringify({ pid: sleeper.pid, start: startOf(sleeper.pid), by: "cli", at: new Date().toISOString(), token: "y" }));
    const held = await post(`${P}/features/plain-spec/checkpoint`, { action: "continue" });
    check("a live holder (pid AND start time match) keeps it: 409", held.status === 409 && /take-over/.test(held.json.error), JSON.stringify(held));
    check("take-over from a pipe → refused", cli(["take-over", "plain-spec"]).code === 5);
    const to = term(["take-over", "plain-spec", "--json"], "yes\n");
    check("take-over at a terminal clears it", to.code === 0 && to.json?.was?.pid === sleeper.pid && !existsSync(join(leaseDir, "plain-spec.lock")), to.out.slice(-300));
    check("take-over also clears an integrity flag (a person looked)", !term(["take-over", "page-spec", "--json"], "yes\n").json?.feature?.integrity);
    sleeper.kill();
  }

  console.log("watch, pause, cancel, resume");
  {
    const W = "third-export";
    // watch: a read-only NDJSON stream, started before anything happens to the feature
    const lines = [];
    const watcher = spawn(process.execPath, [cliPath, "watch", "--json", "--interval", "250", "--project", proj], { env, stdio: ["ignore", "pipe", "pipe"] });
    let buf = "";
    watcher.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) lines.push(JSON.parse(l)); } });
    await until("watch says hello", async () => lines.find((x) => x.type === "hello"), 15000);
    await post(`${P}/settings`, { autonomy: "prudent" }); // the build's question is handed over: the stage stays in flight
    term(["ticket", "create", "--title", "Third export", "--type", "feature"], "yes\n");
    check("pause on a feature with no autopilot → exit 1", cli(["autopilot", "second-export", "--pause"]).code === 1);
    const tk = cli(["take", W, "--json"]);
    check("take → CP1", tk.code === 2, tk.err);
    // watch samples the state every --interval: let it see CP1 open before it closes (a person takes longer than 250 ms)
    await until("watch sees CP1 open", async () => lines.find((x) => x.type === "checkpoint" && x.feature === W && x.checkpoint.kind === "cp1" && x.state === "opened"), 15000);
    const d = cli(["checkpoint", W, "approve", "--detach", "--note", "go", "--json"]);
    check("CP1 approve --detach", d.code === 0 && d.json?.detached?.pid, d.err);
    await until("the build waits on its question", async () => (await call("/api/inbox")).json.items.find((i) => i.kind === "question" && i.feature === W), 30000);
    // pause: filed, applied when the stage in flight ends
    const pz = cli(["autopilot", W, "--pause", "--json"]);
    check("--pause while a stage runs: requested, not applied yet (exit 0)", pz.code === 0 && pz.json?.action === "pause" && pz.json.state === "requested", pz.out + pz.err);
    const sz = cli(["autopilot", W, "--status", "--json"]);
    check("…--status shows the pending request (control.action pause)", sz.json?.control?.action === "pause" && !!sz.json.control.at, JSON.stringify(sz.json?.control));
    await until("…and watch reports it on the feature", async () => lines.find((x) => x.type === "feature" && x.feature.id === W && x.feature.control?.action === "pause"), 10000);
    const rz = cli(["autopilot", W, "--resume", "--json"]);
    check("--resume before it applies: the pause is withdrawn", rz.code === 0 && rz.json?.state === "withdrawn", rz.out + rz.err);
    check("…the feature never left the autopilot", (await call(`${P}/features/${W}`)).json.phase === "autopilot");
    check("…and --status shows no pending request any more", cli(["autopilot", W, "--status", "--json"]).json?.control === null);
    // cancel: the driver (the detached process) stops the run at once
    const cz = cli(["autopilot", W, "--cancel", "--json"]);
    check("--cancel: applied by the driver, the feature at CP2 (exit 0)", cz.code === 0 && cz.json?.state === "applied" && cz.json.feature?.checkpoint?.kind === "cp2" && /cancelled/.test(cz.json.feature.checkpoint.reason), cz.out + cz.err);
    const fc = (await call(`${P}/features/${W}`)).json;
    check("…the stage in flight was stopped", fc.stages.at(-1).stage === "build" && fc.stages.at(-1).status === "stopped", JSON.stringify(fc.stages.at(-1)));
    check("--resume from a pipe without --note → refused, as CP2 continue is", cli(["autopilot", W, "--resume"]).code === 1);
    check("an agent of a cohorte run may not pause", cli(["autopilot", W, "--pause"], "", { COHORTE_RUN_ID: "r1" }).code === 5);
    // resume in the background: the build runs again and waits on its question; a pause now applies when it ends
    const rd = cli(["autopilot", W, "--resume", "--detach", "--note", "go on", "--json"]);
    check("--resume --detach --note: CP2 continue in the background", rd.code === 0 && rd.json?.detached?.pid, rd.out + rd.err);
    const item = await until("the second build waits on its question", async () => (await call("/api/inbox")).json.items.find((i) => i.kind === "question" && i.feature === W), 30000);
    const p2 = cli(["autopilot", W, "--pause", "--json"]);
    check("--pause: requested", p2.json?.state === "requested", p2.out + p2.err);
    const q = item && (await call(`${P}/runs/${item.ref}`)).json.pending?.[0];
    if (q) await post(`${P}/runs/${item.ref}/respond`, { requestId: q.requestId, behavior: "allow", answers: { [q.questions[0].question]: ["zod (Recommended)"] } });
    const fp = await until("the pause applies when the build ends: CP2, paused", async () => { const f = (await call(`${P}/features/${W}`)).json; return f.phase === "cp2" && /paused/.test(f.checkpoint?.reason || "") ? f : null; }, 30000);
    check("…the build finished (done), no review was started", fp && fp.stages.at(-1).stage === "build" && fp.stages.at(-1).status === "done", JSON.stringify(fp?.stages.at(-1)));
    await post(`${P}/settings`, { autonomy: "balanced" });
    const re = cli(["autopilot", W, "--resume", "--note", "go on", "--json"]);
    check("--resume --note: the autopilot goes on from the pause (review → fix; the fix's security question parks it: exit 3)", re.code === 3 && re.json?.feature?.stages.some((x) => x.stage === "review"), `${re.code} ${re.err.slice(-300)}`);
    await sleep(800);
    watcher.kill("SIGTERM");
    await new Promise((r) => watcher.once("exit", r));
    const evs = lines.filter((x) => x.project?.root === proj || x.type === "hello");
    const mine = (x) => x.feature === W || x.feature?.id === W || x.ticket?.id === W || x.item?.feature === W;
    check("watch: every line is a cohorte.watch-event/1", lines.length > 3 && lines.every((x) => x.schema === "cohorte.watch-event/1"), JSON.stringify(lines.slice(0, 2)));
    for (const x of lines) { const errs = validate(loadSchema("watch-event"), x); if (errs.length) { check(`watch ${x.type} conforms`, false, errs.join("; ")); break; } }
    seenSchemas.add("watch-event"); seenSchemas.add("autopilot-control");
    check("watch: the ticket appeared", evs.some((x) => x.type === "ticket" && x.ticket.id === W && x.previous === null));
    check("watch: CP1 opened, then closed", evs.some((x) => x.type === "checkpoint" && x.feature === W && x.checkpoint.kind === "cp1" && x.state === "opened") && evs.some((x) => x.type === "checkpoint" && x.feature === W && x.checkpoint.kind === "cp1" && x.state === "closed"));
    check("watch: the build stage ran, then was stopped", evs.some((x) => x.type === "stage" && x.feature === W && x.stage === "build" && x.status === "running") && evs.some((x) => x.type === "stage" && x.feature === W && x.stage === "build" && x.status === "stopped"));
    check("watch: the question waited, then no longer", evs.some((x) => x.type === "waiting" && x.state === "added" && x.item.kind === "question" && x.item.feature === W) && evs.some((x) => x.type === "waiting" && x.state === "resolved" && x.item.feature === W));
    check("watch: the cancel's CP2 opened", evs.some((x) => x.type === "checkpoint" && x.feature === W && x.checkpoint.kind === "cp2" && /cancelled/.test(x.checkpoint.reason)));
    check("watch: feature phases in order", evs.filter((x) => x.type === "feature" && mine(x)).map((x) => x.feature.phase).join(",").includes("cp1"), evs.filter((x) => x.type === "feature" && mine(x)).map((x) => x.feature.phase).join(","));
  }

  console.log("a driver killed mid-run (SIGKILL) is seen at once");
  {
    const K = "fourth-export";
    await post(`${P}/settings`, { autonomy: "prudent" }); // the build waits on its question: the drive stays in flight
    term(["ticket", "create", "--title", "Fourth export", "--type", "feature"], "yes\n");
    check("take → CP1", cli(["take", K, "--json"]).code === 2);
    const d = cli(["checkpoint", K, "approve", "--detach", "--note", "go", "--json"]);
    const pid = d.json?.detached?.pid;
    check("CP1 approve --detach", d.code === 0 && pid, d.err);
    await until("the build waits on its question", async () => (await call("/api/inbox")).json.items.find((i) => i.kind === "question" && i.feature === K), 30000);
    try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
    const st = await until("status says the driver is lost", async () => { const r = cli(["autopilot", K, "--status", "--json"]); return r.json?.rest?.waiting === "lost" ? r : null; }, 10000);
    check("autopilot --status: rest.waiting lost, with the command that resumes it", st && /died/.test(st.json.rest.reason) && st.code === 0, JSON.stringify(st?.json?.rest));
    check("…the inbox lists it as lost", (await call("/api/inbox")).json.items.some((i) => i.kind === "lost" && i.ref === K));
    const w = spawnSync(process.execPath, [cliPath, "watch", "--once", "--json", "--project", proj], { env, encoding: "utf8" });
    const hello = w.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((x) => x.type === "hello");
    check("…and watch reports the feature lost, no live driver", hello?.features.some((f) => f.id === K && f.lost === true && !f.driver), JSON.stringify(hello?.features?.find((f) => f.id === K)));
    const re = cli(["autopilot", K, "--json"]);
    check("cohorte autopilot recovers it to CP2", [2, 3].includes(re.code) && re.json?.feature?.phase === "cp2", `${re.code} ${JSON.stringify(re.json?.rest)}`);
    await post(`${P}/settings`, { autonomy: "balanced" });
  }

  console.log("ticket providers (markdown)");
  {
    const pl = cli(["ticket", "pull", "--json"]);
    check("ticket pull on a markdown project: the open tickets, provider markdown", pl.code === 0 && pl.json?.provider === "markdown" && pl.json.tickets.length > 0, pl.err);
    const ep = term(["ticket", "create", "--title", "Billing", "--type", "epic", "--need", "Invoices for every appointment", "--json"], "yes\n");
    check("an epic is filed", ep.code === 0 && ep.json?.ticket.type === "epic", ep.out.slice(-300));
    const ch = term(["ticket", "create", "--title", "Invoice PDF", "--type", "tech", "--parent", "billing", "--depends-on", "export-appointments-as-csv", "--json"], "yes\n");
    check("…a ticket under it, with a dependency", ch.code === 0 && ch.json?.ticket.parent === "billing" && ch.json.ticket.dependsOn[0] === "export-appointments-as-csv", ch.out.slice(-300));
    const pe = cli(["ticket", "pull", "--epic", "billing", "--json"]);
    check("ticket pull --epic: the epic and its tickets only", pe.code === 0 && pe.json?.tickets.map((t) => t.id).sort().join() === "billing,invoice-pdf", JSON.stringify(pe.json?.tickets?.map((t) => t.id)));
    const pu = cli(["ticket", "push", "billing", "--json"]);
    check("ticket push on markdown: nothing leaves, the key is the id", pu.code === 0 && pu.json?.ticket.id === "billing", pu.err);
    const bad = cli(["ticket", "create", "--title", "Incomplete", "--type", "feature", "--status", "validate", "--json"]);
    check("an incomplete proposal for CP0 is refused, saying what is missing", bad.code === 1 && /criterion/.test(bad.json?.error?.message || bad.err), bad.err);
  }

  console.log("json contract");
  for (const n of ["ticket", "ticket-list", "ticket-show", "flow-step", "autopilot-status", "autopilot-control", "detached", "take-over", "watch-event", "error"])
    check(`a ${n} output was produced and checked against schemas/${n}.json`, seenSchemas.has(n), [...seenSchemas].join(","));
} catch (e) {
  failures++;
  console.error(e);
} finally {
  unwatch();
  host.flow.stop(); host.jobs.stopAll(); host.runs.stopAll(); host.runs.flush();
  try { rmSync(home, { recursive: true, force: true }); } catch { /* temp */ }
}

if (failures) { console.error(`\ncli flow: ${failures} check(s) failed`); process.exit(1); }
console.log("\ncli flow: all checks passed");

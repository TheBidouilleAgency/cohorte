#!/usr/bin/env node
// The Jira provider (engine/src/providers/jira.ts) end to end through the CLI, against the fake `claude`
// (scripts/ci/flow-standins.mjs) answering as the cohorte-tracker-jira session would. Nothing talks to Jira.
//
//   ticket pull --epic COH-3 → local tickets with keys, parent and dependencies · ticket create → pushed, key kept ·
//   ticket push of a keyed ticket → an update · the MCP server not connected → a clear error, nothing written
//
//   node scripts/test-jira-provider.mjs        (needs engine/dist: npm run build:engine)

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { standIns } from "./ci/flow-standins.mjs";

if (process.platform === "win32") { console.log("jira provider: skipped on Windows (shebang stand-ins)"); process.exit(0); }

const root = fileURLToPath(new URL("..", import.meta.url));
let failures = 0;
const check = (name, cond, detail = "") => {
  if (cond) console.log(`  ok  ${name}`);
  else { failures++; console.error(`  FAIL ${name}${detail ? `\n       ${String(detail).slice(0, 600)}` : ""}`); }
};

const { home, globalDir, proj } = standIns("cohorte-jira-");
mkdirSync(join(globalDir, "agents"), { recursive: true });
copyFileSync(join(root, "core/agents/cohorte-tracker-jira.md"), join(globalDir, "agents/cohorte-tracker-jira.md"));
const profile = join(proj, ".claude", "profile.json");
writeFileSync(profile, JSON.stringify({ ...JSON.parse(readFileSync(profile, "utf8")), tickets: { provider: "jira", jira: { project: "COH", site: "acme" } } }));
const env = { ...process.env, CLAUDE_CONFIG_DIR: globalDir, COHORTE_NO_VERSION_CHECK: "1" };
const cli = (args, extra = {}) => {
  const r = spawnSync(process.execPath, [join(root, "bin", "cli.js"), ...args, "--project", proj], { env: { ...env, ...extra }, encoding: "utf8", timeout: 60000 });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* not --json */ }
  return { code: r.status, out: r.stdout, err: r.stderr, json };
};
const tasks = () => { try { return readFileSync(join(home, "jira-tasks.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const notes = () => (cli(["ticket", "list", "--json"]).json?.tickets || []).map((t) => [t.id, t.key, t.updated, t.status]);

try {
  console.log("pull");
  {
    const r = cli(["ticket", "pull", "--epic", "COH-3", "--json"]);
    const ts = r.json?.tickets || [];
    const by = (k) => ts.find((t) => t.key === k);
    check("ticket pull --epic COH-3 → exit 0, provider jira, three tickets (the keyless one dropped)", r.code === 0 && r.json?.provider === "jira" && ts.length === 3, r.err || r.out);
    check("ids come from the titles, keys are kept", by("COH-3")?.id === "billing" && by("COH-4")?.id === "send-invoices-by-email" && by("COH-5")?.id === "invoice-pdf", JSON.stringify(ts.map((t) => [t.id, t.key])));
    check("the parent epic key becomes the epic's local id", by("COH-4")?.parent === "billing" && by("COH-5")?.parent === "billing" && by("COH-3")?.parent === null);
    check("'is blocked by' COH-5 → dependsOn invoice-pdf; an unknown key (COH-99) is dropped", JSON.stringify(by("COH-4")?.dependsOn) === '["invoice-pdf"]' && JSON.stringify(by("COH-5")?.dependsOn) === "[]");
    check("criteria and status mapped", by("COH-4")?.criteria[0] === "an invoice is emailed" && by("COH-5")?.status === "building" && by("COH-3")?.type === "epic");
    const t = tasks()[0] || {};
    check("the session asked for the epic, with the project, the MCP server allowed and the user's MCP config loaded", /pull/.test(t.task) && /COH-3/.test(t.task) && /project: COH/.test(t.task) && /mcp__atlassian/.test(t.allowed || "") && t.strict === false, JSON.stringify(t));
    const again = cli(["ticket", "pull", "--epic", "COH-3", "--json"]);
    const ls = cli(["ticket", "list", "--json"]);
    check("pulling again updates by key — no duplicate", again.code === 0 && ls.json?.tickets.length === 3, JSON.stringify(ls.json?.tickets.map((x) => x.id)));
  }

  console.log("push");
  {
    const c = cli(["ticket", "create", "--title", "Export appointments as CSV", "--need", "The office exports by hand", "--criteria", "a CSV downloads", "--status", "validate", "--json"]);
    check("ticket create → pushed, the returned key stored on the ticket", c.code === 0 && c.json?.ticket.key === "COH-42", c.err || c.out);
    const shown = cli(["ticket", "show", "export-appointments-as-csv", "--json"]);
    check("…and kept in the local store", shown.json?.ticket.key === "COH-42", shown.out);
    const last = tasks().at(-1) || {};
    check("a ticket with no key is CREATED, with its canonical fields", /: push/.test(last.task) && /CREATE an issue in project COH/.test(last.task) && /a CSV downloads/.test(last.task), last.task);
    const p = cli(["ticket", "push", "send-invoices-by-email", "--json"]);
    const pt = tasks().at(-1) || {};
    check("ticket push of a keyed ticket UPDATES it, with its parent and blockers as keys", p.code === 0 && p.json?.ticket.key === "COH-4" && /UPDATE the issue COH-4/.test(pt.task) && /"parent": "COH-3"/.test(pt.task) && /"COH-5"/.test(pt.task), pt.task);
  }

  console.log("not connected");
  {
    const before = JSON.stringify(notes());
    const r = cli(["ticket", "pull", "--epic", "COH-3", "--json"], { JIRA_FAKE: "disconnected" });
    check("pull without the Atlassian MCP server → exit 1, a clear error", r.code === 1 && /Atlassian MCP server is not connected/.test(r.json?.error?.message || r.err), `${r.code} ${r.out} ${r.err}`);
    const c = cli(["ticket", "push", "billing", "--json"], { JIRA_FAKE: "disconnected" });
    check("push without it → exit 1, never a silent success", c.code === 1 && /not connected/.test(c.json?.error?.message || c.err), `${c.code} ${c.out} ${c.err}`);
    check("nothing changed locally", JSON.stringify(notes()) === before && before.length > 2, before);
  }

  console.log("misconfigured");
  {
    writeFileSync(profile, JSON.stringify({ name: "app", tickets: { provider: "jira", jira: {} } }));
    const r = cli(["ticket", "pull", "--json"]);
    check("provider jira with no project key → exit 1, says what to set", r.code === 1 && /tickets\.jira\.project/.test(r.json?.error?.message || r.err), r.err || r.out);
  }
} catch (e) {
  failures++;
  console.error(e);
} finally {
  try { rmSync(home, { recursive: true, force: true }); } catch { /* temp */ }
}

if (failures) { console.error(`\njira provider: ${failures} check(s) failed`); process.exit(1); }
console.log("\njira provider: all checks passed");

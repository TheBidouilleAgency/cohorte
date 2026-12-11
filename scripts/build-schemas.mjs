#!/usr/bin/env node
// Writes schemas/<name>.json — the JSON Schema of each versioned `--json` output (lib/schemas.js names them and
// their majors; docs/reference/json.md describes them). One source here so the shared shapes (a ticket, a feature,
// where the flow rests) are written once. validate-core checks the files on disk are what this writes, and
// scripts/test-json.mjs checks every real output against them.
//
//   node scripts/build-schemas.mjs          # write
//   node scripts/build-schemas.mjs --check  # exit 1 if a file differs (validate-core runs this)
//
// The schemas use a small subset of JSON Schema 2020-12 — type, properties, required, items, enum, const, minimum,
// maximum, anyOf, $ref to #/$defs — so any validator reads them, and the suite's own (scripts/test-json.mjs) is fifty lines.
// Objects are open (no additionalProperties: false): within a major, fields are only ever added.

import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const { MAJOR, id } = createRequire(import.meta.url)("../lib/schemas.js");
const BASE = "https://github.com/plica-app/cohorte/blob/main/schemas/";

const str = { type: "string" };
const strOrNull = { type: ["string", "null"] };
const int = { type: "integer" };
const num = { type: "number" };
const bool = { type: "boolean" };
const arr = (items) => ({ type: "array", items });
const obj = (properties, required = Object.keys(properties)) => ({ type: "object", properties, required });
const nullable = (s) => (s.$ref ? { anyOf: [s, { type: "null" }] } : { ...s, type: [].concat(s.type, "null") });
const ref = (n) => ({ $ref: `#/$defs/${n}` });

const TICKET_STATUS = ["discussion", "validate", "backlog", "framing", "building", "checkpoint", "pr", "done", "rejected"];
const PHASES = ["provisioning", "framing", "cp1", "freezing", "autopilot", "cp2", "cp3", "shipping", "pr", "merging", "closing", "done", "abandoned", "failed"];
const RUN_STATUS = ["running", "done", "failed", "stopped"];
/** cohorte run: the run as a whole, and each of its tickets. */
const RUN_STATE = ["running", "waiting", "done", "stopped"];
const RUN_TICKET_STATE = ["waiting", "ready", "running", "you", "shipped", "done", "abandoned", "failed"];

const ticketProps = {
  id: str, title: str, type: { enum: ["epic", "feature", "bug", "tech"] }, status: { enum: TICKET_STATUS },
  requester: str, priority: { enum: ["high", "medium", "low"] }, size: { enum: ["S", "M", "L", "?"] },
  created: str, updated: str, parent: strOrNull, pr: strOrNull,
  need: str, value: str, criteria: arr(str), outOfScope: arr(str), dependsOn: arr(str), key: strOrNull,
};
const DEFS = {
  ticket: obj(ticketProps, ["id", "title", "type", "status", "created", "updated"]),
  feature: obj({
    id: str, projectId: str, ticketId: str, title: str, worktree: strOrNull, branch: strOrNull,
    phase: { enum: PHASES },
    checkpoint: nullable(obj({ kind: { enum: ["cp1", "cp2", "cp3"] }, reason: str, openedAt: str, answerAt: { enum: ["terminal"] } }, ["kind", "reason", "openedAt"])),
    stages: arr(obj({ stage: str, runId: str, model: str, status: { enum: RUN_STATUS }, costUsd: { type: ["number", "null"] }, startedAt: str, endedAt: strOrNull },
      ["stage", "runId", "model", "status", "startedAt"])),
    rounds: int, decisions: arr({ type: "object" }), corrections: arr({ type: "object" }),
    pr: nullable(obj({ number: int, url: str, state: str }, ["number", "url"])),
    error: strOrNull, warning: strOrNull, createdAt: str, updatedAt: str, costUsd: num,
    driver: nullable(obj({ pid: int, by: { enum: ["ui", "cli"] }, at: str }, ["pid", "by"])),
  }, ["id", "projectId", "ticketId", "title", "phase", "checkpoint", "stages", "decisions", "createdAt", "updatedAt"]),
  rest: obj({ code: { type: "integer", minimum: 0, maximum: 5 }, waiting: str, reason: str, answerAt: { enum: ["terminal"] } }, ["code", "waiting"]),
  tracker: obj({ kind: { enum: ["obsidian", "local"] }, dir: str, board: strOrNull, reason: str }, ["kind", "dir"]),
};

const tag = (name) => ({ const: id(name) });
const SCHEMAS = {
  specs: {
    title: "cohorte specs --json — the spec board",
    ...obj({ schema: tag("specs"), project: str,
      specs: arr(obj({ id: str, title: str, status: str, branch: str, file: str, tone: { enum: ["neutral", "busy", "ok", "error", "warn"] } }, ["id", "title", "status", "branch", "file"])) }),
  },
  doctor: {
    title: "cohorte doctor --json — the /cohorte-check checks",
    ...obj({ schema: tag("doctor"), project: str, runtimes: arr({ type: "object" }), versions: { type: "object" },
      profile: { type: ["object", "null"] }, specs: arr({ type: "object" }),
      checks: arr(obj({ id: str, label: str, status: { enum: ["ok", "warn", "bad", "skip"] }, detail: str, fix: str }, ["id", "label", "status", "detail"])),
      summary: obj({ ok: int, warn: int, bad: int, skip: int }) }),
  },
  metrics: {
    title: "cohorte metrics --json — cost and runtime per command, from Claude Code's transcripts",
    ...obj({ schema: tag("metrics"), generatedAt: str, projectRoot: str, checkouts: arr(str), pricesUpdated: str,
      totals: { type: "object" }, commands: arr({ type: "object" }), runs: arr({ type: "object" }) },
    ["schema", "generatedAt", "projectRoot", "checkouts", "totals", "commands"]),
  },
  "ticket-list": {
    title: "cohorte ticket list --json — the project's tickets, each with its feature, and the specs that can be adopted",
    ...obj({ schema: tag("ticket-list"), project: str, tracker: ref("tracker"), provider: str,
      tickets: arr({ ...DEFS.ticket, properties: { ...DEFS.ticket.properties, feature: nullable(ref("feature")) } }),
      adoptable: arr(obj({ id: str, title: str, status: strOrNull, worktree: strOrNull, branch: strOrNull, ticket: bool })) }),
  },
  "ticket-show": {
    title: "cohorte ticket show <id> --json — a ticket and its feature",
    ...obj({ schema: tag("ticket-show"), ticket: ref("ticket"), feature: nullable(ref("feature")) }),
  },
  ticket: {
    title: "cohorte ticket create|move --json — the ticket as it is now",
    ...obj({ schema: tag("ticket"), ticket: ref("ticket") }),
  },
  "flow-step": {
    title: "take | lead | checkpoint | autopilot | merge | adopt --json (and autopilot --follow) — where the flow rests",
    ...obj({ schema: tag("flow-step"), rest: ref("rest"), next: strOrNull, ticket: nullable(ref("ticket")), feature: nullable(ref("feature")) },
      ["schema", "rest", "next", "feature"]),
  },
  "autopilot-status": {
    title: "cohorte autopilot <id> --status --json — where a feature stands and what it waits for",
    ...obj({ schema: tag("autopilot-status"), ticket: ref("ticket"), feature: nullable(ref("feature")),
      waiting: arr(obj({ run: str, stage: str, requestId: str, kind: { enum: ["question", "permission"] }, what: str, questions: { type: ["array", "null"] } }, ["run", "requestId", "kind", "what"])),
      drive: nullable(obj({ pid: int, log: str, running: bool, tail: arr(str) }, ["pid", "log", "running"])),
      rest: ref("rest"),
      control: nullable(obj({ action: { enum: ["pause", "cancel"] }, at: str, by: { enum: ["ui", "cli"] } })) },
    ["schema", "ticket", "feature", "waiting", "drive", "rest"]),
  },
  "autopilot-control": {
    title: "cohorte autopilot <id> --pause|--cancel|--resume --json — the request filed, applied, or withdrawn",
    ...obj({ schema: tag("autopilot-control"), action: { enum: ["pause", "cancel", "resume"] }, state: { enum: ["requested", "applied", "withdrawn"] },
      feature: nullable(ref("feature")), rest: ref("rest") }),
  },
  "watch-event": {
    title: "cohorte watch --json — one NDJSON line per change (the first line, type hello, is the whole state)",
    ...obj({ schema: tag("watch-event"), type: { enum: ["hello", "feature", "checkpoint", "stage", "ticket", "waiting", "run", "error"] }, at: str,
      project: obj({ id: str, root: str }),
      projects: arr(obj({ id: str, root: str })), features: arr({ type: "object" }), tickets: arr({ type: "object" }), waiting: arr({ type: "object" }), interval: int,
      feature: { type: ["object", "string"] }, previous: { type: ["object", "string", "null"] },
      state: { enum: ["opened", "closed", "added", "resolved"] },
      checkpoint: obj({ kind: { enum: ["cp1", "cp2", "cp3"] }, reason: str, openedAt: str }),
      stage: str, runId: str, model: str, status: str,
      ticket: obj({ id: str, title: str, status: { enum: TICKET_STATUS } }, ["id", "status"]),
      item: obj({ kind: str, ref: str, title: str, detail: str, at: str }, ["kind", "ref"]),
      runs: arr({ type: "object" }),
      run: obj({ key: str, epic: { type: ["object", "null"] }, state: { enum: RUN_STATE }, running: bool, order: arr(str),
        tickets: arr(obj({ id: str, state: { type: ["string", "null"] }, phase: { type: ["string", "null"] } }, ["id"])) }, ["key", "state", "tickets"]),
      message: str }, ["schema", "type", "at"]),
  },
  detached: {
    title: "<verb> --detach --json — the background drive started (or the verb ended at once)",
    ...obj({ schema: tag("detached"), detached: nullable(obj({ pid: int, log: str })), exitCode: int, log: str, feature: nullable(ref("feature")), next: str },
      ["schema", "detached", "feature"]),
  },
  "take-over": {
    title: "cohorte take-over <id> --json — the lease cleared",
    ...obj({ schema: tag("take-over"), feature: ref("feature"), was: { type: ["object", "null"] } }),
  },
  run: {
    title: "cohorte run <epic|ticket…> --json (and --status, --pause|--cancel|--resume) — the orchestrator's plan and progress",
    ...obj({ schema: tag("run"),
      run: obj({ key: str, project: obj({ id: str, root: str }), epic: nullable(obj({ id: str, title: str })), order: arr(str),
        parallel: { type: "integer", minimum: 1 }, startedAt: str, updatedAt: str, pid: { type: ["integer", "null"] }, running: bool,
        state: { enum: RUN_STATE }, counts: { type: "object" },
        tickets: arr(obj({ id: str, title: str, dependsOn: arr(str), state: { enum: RUN_TICKET_STATE }, status: { enum: [...TICKET_STATUS, null] },
          phase: { enum: [...PHASES, null] }, checkpoint: nullable(obj({ kind: { enum: ["cp1", "cp2", "cp3"] }, reason: str, answerAt: { enum: ["terminal"] } }, ["kind", "reason"])),
          pr: strOrNull, worktree: strOrNull, drive: nullable(obj({ pid: int, running: bool, log: str }, ["pid", "running"])),
          startedAt: strOrNull, startedTick: { type: ["integer", "null"] }, waitingOn: arr(str), error: strOrNull },
        ["id", "title", "dependsOn", "state", "status", "phase", "checkpoint", "waitingOn"])),
        waiting: arr(obj({ kind: str, ticket: str, reason: str, answerAt: { enum: ["terminal"] } }, ["kind", "ticket", "reason"])),
        events: arr(obj({ at: str, ticket: strOrNull, what: str })),
        tracker: obj({ remote: bool, pushed: { type: "object" }, error: str }, ["remote"]) },
      ["key", "project", "epic", "order", "parallel", "state", "tickets", "waiting", "events", "tracker"]),
      exit: { type: "integer", minimum: 0, maximum: 130 },
      action: { enum: ["pause", "cancel", "resume"] }, applied: arr(obj({ ticket: str, state: str })) },
    ["schema", "run"]),
  },
  "ship-check": {
    title: "<core>/pipeline/scripts/ship-check.sh <id> --json — every /cohorte-ship condition, checked from the files",
    ...obj({ schema: tag("ship-check"), id: str, ok: bool, exit: { type: "integer", minimum: 0, maximum: 3 }, branch: strOrNull,
      checks: arr(obj({ name: str, status: { enum: ["pass", "fail", "confirm", "skip"] }, detail: str }, ["name", "status"])),
      missing: arr(str), stamp: { type: ["object", "null"] } }, ["schema", "id", "ok", "exit", "checks", "missing"]),
  },
  error: {
    title: "any flow verb's failure under --json (stdout; the message is on stderr too)",
    ...obj({ schema: tag("error"), error: obj({ kind: { enum: ["usage", "person", "elsewhere", "error"] }, message: str }), exit: { type: "integer", minimum: 1, maximum: 5 } }),
  },
};

for (const n of Object.keys(MAJOR)) if (!SCHEMAS[n]) { console.error(`build-schemas: lib/schemas.js names ${n}, which has no schema here`); process.exit(1); }
for (const n of Object.keys(SCHEMAS)) if (!(n in MAJOR)) { console.error(`build-schemas: ${n} is not in lib/schemas.js`); process.exit(1); }

const render = (name) => {
  const s = SCHEMAS[name];
  const used = JSON.stringify(s);
  const defs = Object.fromEntries(Object.entries(DEFS).filter(([k]) => used.includes(`#/$defs/${k}`)));
  // a def used only inside another def (feature inside ticket-list's tickets) is reached through DEFS too
  for (const [k, v] of Object.entries(DEFS)) if (Object.values(defs).some((d) => JSON.stringify(d).includes(`#/$defs/${k}`))) defs[k] = v;
  const { title, ...body } = s;
  return JSON.stringify({ $schema: "https://json-schema.org/draft/2020-12/schema", $id: `${BASE}${name}.json`, title, ...body, ...(Object.keys(defs).length ? { $defs: defs } : {}) }, null, 2) + "\n";
};

const check = process.argv.includes("--check");
const dir = join(root, "schemas");
if (!check) mkdirSync(dir, { recursive: true });
let stale = 0;
for (const name of Object.keys(SCHEMAS)) {
  const f = join(dir, `${name}.json`);
  const text = render(name);
  if (check) { if (!existsSync(f) || readFileSync(f, "utf8") !== text) { console.error(`schemas/${name}.json is not what scripts/build-schemas.mjs writes — run it`); stale++; } }
  else writeFileSync(f, text);
}
if (check && stale) process.exit(1);
if (!check) console.log(`schemas/: ${Object.keys(SCHEMAS).length} files`);

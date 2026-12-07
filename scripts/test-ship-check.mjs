#!/usr/bin/env node
// Tests for scripts/ship-check.sh — /cohorte-ship's conditions, checked from files — and for the gate
// check that rests on its stamp (a `git push` / `gh pr create` of a branch with a spec).
//
// Every case builds a throwaway repo (os.tmpdir()) with a feature that passed review: spec with its
// review stamp, verdict.json, readiness.json, a green preflight stamp. Then one fact is broken at a
// time. Nothing is ever pushed: the gate is asked in hook mode (a payload on stdin), git never runs it.
//
//   node scripts/test-ship-check.mjs

import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadSchema, validate } from "./ci/json-schema-lite.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const SHIP = join(root, "scripts", "ship-check.sh");
const FDIFF = join(root, "scripts", "feature-diff.sh");
const PREFLIGHT = join(root, "scripts", "preflight.sh");
const GATE = join(root, "core", "hooks", "gate.py");

if (process.platform === "win32") { console.log("test-ship-check: skipped on Windows (POSIX shell)"); process.exit(0); }
const python = ["python3", "python"].find((c) => { try { return spawnSync(c, ["--version"], { stdio: "ignore" }).status === 0; } catch { return false; } });

let failures = 0;
const check = (name, cond, detail = "") => {
  if (cond) console.log(`  ✓ ${name}`);
  else { failures++; console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`); }
};

// A hermetic environment: our own HOME, no CLAUDE_CONFIG_DIR / CLAUDE_PROJECT_DIR of the caller's.
const tmps = [];
const home = realpathSync(mkdtempSync(join(tmpdir(), "ship-home-"))); tmps.push(home);
const ENV = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: "1", PYTHONDONTWRITEBYTECODE: "1" };
delete ENV.CLAUDE_CONFIG_DIR; delete ENV.CLAUDE_PROJECT_DIR; delete ENV.COHORTE_RUN_ID;
ENV.CLAUDE_CONFIG_DIR = join(home, ".claude");
writeFileSync(join(home, ".gitconfig"), "[user]\n\temail = t@t.t\n\tname = t\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n");

const git = (d, ...a) => execFileSync("git", a, { cwd: d, env: ENV, stdio: ["ignore", "pipe", "ignore"], encoding: "utf8" }).trim();
const W = (d, rel, body) => { mkdirSync(join(d, rel, ".."), { recursive: true }); writeFileSync(join(d, rel), body); };
const J = (d, rel, obj) => W(d, rel, JSON.stringify(obj, null, 2));

const ID = "orders";
const BRANCH = `feature/${ID}`;
const PROFILE = { vcs: { host: "github", default_branch: "main", feature_branch_prefix: "feature/", patch_branch_prefix: "fix/" },
  commands: {}, verify: { enabled: true }, release_notes: { enabled: false } };
const SHIP_VERDICT = { id: ID, phase: "review", ts: "2026-12-07T10:00:00Z", verdict: "SHIP", findings: 1, blocking: 0, security: 0, deferred: 0,
  unreviewed: [], severity: { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 1 }, surfaces: {}, blocking_items: [], fingerprint: "" };

function spec(d, fm = {}, dod = "- [x] orders are listed\n- [x] tests pass\n", extra = "") {
  const front = { status: "in-review", ...fm };
  const lines = Object.entries(front).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}: ${v}`);
  W(d, `specs/${ID}.md`, `---\n${lines.join("\n")}\n---\n# Orders\n\n## Acceptance criteria / DoD\n\n${dod}\n${extra}`);
}

// A feature that passed review, preflight and readiness — every condition green.
function fixture({ profile = PROFILE, gateCfg = { default_branch: "main", preflight: { enabled: true } } } = {}) {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "ship-"))); tmps.push(d);
  git(d, "init", "-q"); W(d, "README.md", "x\n"); W(d, ".gitignore", ".claude/preflight.ok\n.claude/ship.ok\nspecs/reports/\n");
  git(d, "add", "-A"); git(d, "commit", "-qm", "init"); git(d, "branch", "-M", "main");
  git(d, "remote", "add", "origin", join(d, "..", "no-such-remote.git"));
  git(d, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(d, "checkout", "-qb", BRANCH);
  J(d, ".claude/pipeline.json", { pipeline: "cohorte" });
  if (profile) J(d, ".claude/profile.json", profile);
  if (gateCfg) J(d, ".claude/gate-config.json", gateCfg);
  W(d, "src/orders.js", "export const list = () => [];\n");          // the feature: untracked, as until ship
  const base = git(d, "rev-parse", "HEAD");
  const digest = execFileSync("sh", [FDIFF, "--base", base, "--digest"], { cwd: d, env: ENV, encoding: "utf8" }).trim();
  spec(d, { reviewed_base: base, reviewed_digest: digest });
  J(d, `specs/reports/${ID}.verdict.json`, SHIP_VERDICT);
  J(d, `specs/reports/${ID}.readiness.json`, { id: ID, phase: "readiness", ts: "x", verdict: "READY", gaps: [], surfaces: ["backend"] });
  const pf = spawnSync("sh", [PREFLIGHT, `specs/reports/${ID}.preflight.txt`, "true"], { cwd: d, env: ENV, encoding: "utf8" });
  if (pf.status !== 0) throw new Error(`preflight.sh failed in the fixture: ${pf.stderr}`);
  return { d, base, digest };
}

function ship(d, ...args) {
  const r = spawnSync("sh", [SHIP, ...args], { cwd: d, env: ENV, encoding: "utf8" });
  let json = null;
  if (args.includes("--json")) {
    try { json = JSON.parse(r.stdout); } catch { /* reported by the caller */ }
    // every --json output conforms to the published schema (schemas/ship-check.json)
    if (json) { const errs = validate(loadSchema("ship-check"), json); if (errs.length) check(`ship-check ${args.join(" ")} --json conforms to schemas/ship-check.json`, false, errs.slice(0, 4).join("; ")); }
  }
  return { status: r.status, out: r.stdout, err: r.stderr, json };
}
const statusOf = (r, name) => r.json && (r.json.checks.find((c) => c.name === name) || {}).status;

// ── green ────────────────────────────────────────────────────────────────────
console.log("ship-check.sh — every condition holds");
{
  const { d } = fixture();
  const r = ship(d, ID, "--json");
  check("exit 0", r.status === 0, `${r.status}: ${r.out}${r.err}`);
  check("--json carries schema cohorte.ship-check/1", r.json && r.json.schema === "cohorte.ship-check/1", r.out.slice(0, 200));
  check("ok: true, missing: []", r.json && r.json.ok === true && r.json.missing.length === 0, JSON.stringify(r.json && r.json.missing));
  for (const name of ["spec", "branch", "verdict", "stamp", "freshness", "readiness", "preflight", "rollback", "dod"])
    check(`check ${name} ⇒ pass`, statusOf(r, name) === "pass", JSON.stringify(r.json && r.json.checks.find((c) => c.name === name)));
  check("verify ⇒ skip (runtime gate not configured)", statusOf(r, "verify") === "skip");
  const stamp = existsSync(join(d, ".claude", "ship.ok")) ? readFileSync(join(d, ".claude", "ship.ok"), "utf8").trim().split(/\s+/) : [];
  check("it wrote .claude/ship.ok: <epoch> <id> <branch> <digest>", stamp.length === 4 && stamp[1] === ID && stamp[2] === BRANCH && /^[0-9a-f]{40}/.test(stamp[3]), stamp.join(" "));
  check("the stamp digest is the preflight stamp's (same tree digest)",
    readFileSync(join(d, ".claude", "preflight.ok"), "utf8").trim().split(/\s+/)[2] === stamp[3]);
  const t = ship(d, ID);
  check("text mode: one line per check and `ship-check: OK`", t.status === 0 && /ship-check: OK/.test(t.out) && /✓ verdict/.test(t.out), t.out);
  const sub = spawnSync("sh", [SHIP, ID], { cwd: join(d, "src"), env: ENV, encoding: "utf8" });
  check("from a subfolder of the checkout ⇒ exit 0", sub.status === 0, sub.stdout + sub.stderr);
  const ns = fixture(); const n = ship(ns.d, ID, "--no-stamp");
  check("--no-stamp ⇒ exit 0, no stamp written", n.status === 0 && !existsSync(join(ns.d, ".claude", "ship.ok")), n.out);
  // the release note, written after the review, does not make the verdict stale
  const rn = fixture({ profile: { ...PROFILE, release_notes: { enabled: true, dir: ".changeset", filename: "<feature_id>.md" } } });
  W(rn.d, `.changeset/${ID}.md`, "---\n\"app\": minor\n---\nOrders.\n");
  const rr = ship(rn.d, ID, "--json");
  check("a release note written after the review ⇒ still fresh", rr.status === 0 && statusOf(rr, "freshness") === "pass", JSON.stringify(rr.json && rr.json.missing));
  const rf = fixture({ profile: { ...PROFILE } }); spec(rf.d, { kind: "refactor", reviewed_base: rf.base, reviewed_digest: rf.digest });
  rmSync(join(rf.d, "specs", "reports", `${ID}.readiness.json`));
  const rfr = ship(rf.d, ID, "--json");
  check("kind: refactor ⇒ readiness skipped, exit 0", rfr.status === 0 && statusOf(rfr, "readiness") === "skip", JSON.stringify(rfr.json && rfr.json.missing));
  const pa = fixture(); git(pa.d, "branch", "-m", `fix/${ID}`); spec(pa.d, { kind: "patch", reviewed_base: pa.base, reviewed_digest: pa.digest });
  check("kind: patch on fix/<id> ⇒ exit 0", ship(pa.d, ID).status === 0);
  const off = fixture({ gateCfg: { default_branch: "main", preflight: { enabled: false } } }); rmSync(join(off.d, ".claude", "preflight.ok"));
  const offr = ship(off.d, ID, "--json");
  check("preflight off in gate-config.json ⇒ preflight skipped, exit 0", offr.status === 0 && statusOf(offr, "preflight") === "skip", JSON.stringify(offr.json && offr.json.missing));
}

// ── red: one broken fact at a time ───────────────────────────────────────────
console.log("ship-check.sh — a failing condition is named, exit 1");
{
  const red = [
    ["verdict REVISE", "verdict", (f) => J(f.d, `specs/reports/${ID}.verdict.json`, { ...SHIP_VERDICT, verdict: "REVISE", blocking: 1 })],
    ["an aborted review", "verdict", (f) => J(f.d, `specs/reports/${ID}.verdict.json`, { id: ID, phase: "review", ts: "x", aborted: "preflight", verdict: "BLOCK", blocking: null })],
    ["an unreviewed surface", "verdict", (f) => J(f.d, `specs/reports/${ID}.verdict.json`, { ...SHIP_VERDICT, unreviewed: ["web"] })],
    ["a MEDIUM left", "verdict", (f) => J(f.d, `specs/reports/${ID}.verdict.json`, { ...SHIP_VERDICT, severity: { ...SHIP_VERDICT.severity, MEDIUM: 1 } })],
    ["a HIGH left", "verdict", (f) => J(f.d, `specs/reports/${ID}.verdict.json`, { ...SHIP_VERDICT, severity: { ...SHIP_VERDICT.severity, HIGH: 2 } })],
    ["no severity block", "verdict", (f) => J(f.d, `specs/reports/${ID}.verdict.json`, { ...SHIP_VERDICT, severity: undefined })],
    ["the verdict of another feature", "verdict", (f) => J(f.d, `specs/reports/${ID}.verdict.json`, { ...SHIP_VERDICT, id: "other" })],
    ["verdict.json absent", "verdict", (f) => rmSync(join(f.d, "specs", "reports", `${ID}.verdict.json`))],
    ["verdict.json not JSON", "verdict", (f) => W(f.d, `specs/reports/${ID}.verdict.json`, "{ nope")],
    ["no reviewed_digest in the spec", "stamp", (f) => spec(f.d, { reviewed_base: f.base })],
    ["code edited after the review", "freshness", (f) => W(f.d, "src/orders.js", "export const list = () => [1];\n")],
    ["a new file after the review", "freshness", (f) => W(f.d, "src/extra.js", "x\n")],
    ["readiness NOT-READY", "readiness", (f) => J(f.d, `specs/reports/${ID}.readiness.json`, { id: ID, verdict: "NOT-READY", gaps: ["contract|x|y"] })],
    ["readiness absent", "readiness", (f) => rmSync(join(f.d, "specs", "reports", `${ID}.readiness.json`))],
    ["no preflight stamp", "preflight", (f) => rmSync(join(f.d, ".claude", "preflight.ok"))],
    ["a preflight stamp for other code", "preflight", (f) => W(f.d, ".claude/preflight.ok", `${Math.floor(Date.now() / 1000)} x ${"0".repeat(40)}\n`)],
    ["migrations: true with no ## Rollback", "rollback", (f) => spec(f.d, { reviewed_base: f.base, reviewed_digest: f.digest, migrations: "true" }, undefined, "## Rollback\n\n- **Revert:** …\n")],
    ["on the wrong branch", "branch", (f) => git(f.d, "branch", "-m", "feature/other")],
    ["on the default branch", "branch", (f) => { git(f.d, "checkout", "-q", "main"); }],
    ["a detached HEAD", "branch", (f) => git(f.d, "checkout", "-q", "--detach")],
    ["a patch spec on feature/<id>", "branch", (f) => spec(f.d, { kind: "patch", reviewed_base: f.base, reviewed_digest: f.digest })],
    ["the spec is merged", "spec", (f) => spec(f.d, { status: "merged", reviewed_base: f.base, reviewed_digest: f.digest })],
    ["no spec", "spec", (f) => rmSync(join(f.d, "specs", `${ID}.md`))],
    ["verify FAIL", "verify", (f) => { J(f.d, ".claude/profile.json", { ...PROFILE, commands: { smoke: "curl -sf http://x" } });
      J(f.d, `specs/reports/${ID}.verify.json`, { id: ID, verdict: "FAIL", digest: f.digest, checks: [{ name: "smoke", status: "FAIL" }] }); }],
  ];
  for (const [label, name, breakIt] of red) {
    const f = fixture();
    W(f.d, ".claude/ship.ok", `1 ${ID} ${BRANCH} ${"f".repeat(40)}\n`);         // a stale stamp from an earlier pass
    breakIt(f);
    const r = ship(f.d, ID, "--json");
    check(`${label} ⇒ exit 1, \`${name}\` fails and is named in missing[]`,
      r.status === 1 && statusOf(r, name) === "fail" && r.json.missing.some((m) => m.startsWith(`${name}:`)),
      `${r.status} ${JSON.stringify(r.json && r.json.checks.filter((c) => c.status !== "pass"))}${r.err}`);
    check(`${label} ⇒ no ship stamp left behind`, !existsSync(join(f.d, ".claude", "ship.ok")));
  }
  const many = fixture(); rmSync(join(many.d, "specs", "reports", `${ID}.verdict.json`)); rmSync(join(many.d, ".claude", "preflight.ok"));
  const m = ship(many.d, ID);
  check("text mode names every failing check", m.status === 1 && /FAIL — verdict, preflight/.test(m.out), m.out);
}

// ── questions for the human: exit 3, then --confirmed ────────────────────────
console.log("ship-check.sh — what only the human can waive");
{
  const verifyOn = { ...PROFILE, commands: { smoke: "curl -sf http://localhost:3000/health" } };
  const v = fixture({ profile: verifyOn });
  const r = ship(v.d, ID, "--json");
  check("runtime gate configured, no verify.json ⇒ exit 3, verify: confirm", r.status === 3 && statusOf(r, "verify") === "confirm", `${r.status} ${r.out}`);
  check("…and no stamp", !existsSync(join(v.d, ".claude", "ship.ok")));
  const c = ship(v.d, ID, "--json", "--confirmed", "verify");
  check("--confirmed verify ⇒ exit 0 and a stamp", c.status === 0 && existsSync(join(v.d, ".claude", "ship.ok")), c.out);
  J(v.d, `specs/reports/${ID}.verify.json`, { id: ID, verdict: "PASS", digest: v.digest, checks: [] });
  check("verify PASS on the reviewed digest ⇒ exit 0 without --confirmed", ship(v.d, ID).status === 0);
  J(v.d, `specs/reports/${ID}.verify.json`, { id: ID, verdict: "PASS", digest: "0123456789abcdef", checks: [] });
  check("verify PASS on other code ⇒ exit 3", ship(v.d, ID).status === 3);
  J(v.d, `specs/reports/${ID}.verify.json`, { id: ID, verdict: "SKIPPED", checks: [] });
  check("verify SKIPPED ⇒ exit 3", ship(v.d, ID).status === 3);
  J(v.d, `specs/reports/${ID}.verify.json`, { id: ID, verdict: "FAIL", digest: v.digest, checks: [{ name: "smoke", status: "FAIL" }] });
  check("verify FAIL ⇒ exit 1 even with --confirmed verify", ship(v.d, ID, "--confirmed=verify").status === 1);
  const dod = fixture(); spec(dod.d, { reviewed_base: dod.base, reviewed_digest: dod.digest }, "- [x] orders are listed\n- [ ] mobile layout · runtime\n");
  const dr = ship(dod.d, ID, "--json");
  check("an open DoD item ⇒ exit 3, dod: confirm, naming it", dr.status === 3 && statusOf(dr, "dod") === "confirm" && /mobile layout/.test(JSON.stringify(dr.json)), dr.out);
  check("--confirmed dod ⇒ exit 0", ship(dod.d, ID, "--confirmed", "dod").status === 0);
  const both = fixture(); J(both.d, `specs/reports/${ID}.verdict.json`, { ...SHIP_VERDICT, verdict: "REVISE" });
  spec(both.d, { reviewed_base: both.base, reviewed_digest: both.digest }, "- [ ] x\n");
  check("a failure and a question ⇒ exit 1 (the failure wins)", ship(both.d, ID, "--confirmed", "dod").status === 1);
}

// ── usage ────────────────────────────────────────────────────────────────────
console.log("ship-check.sh — usage");
{
  const { d } = fixture();
  check("no id ⇒ exit 2", ship(d).status === 2);
  check("an unknown flag ⇒ exit 2", ship(d, ID, "--force").status === 2);
  check("--confirmed of something else ⇒ exit 2", ship(d, ID, "--confirmed", "verdict").status === 2);
  check("an id with a slash ⇒ exit 2", ship(d, "../x").status === 2);
  const out = realpathSync(mkdtempSync(join(tmpdir(), "ship-nogit-"))); tmps.push(out);
  check("outside a git checkout ⇒ exit 2", ship(out, ID).status === 2);
}

// ── the gate: a feature branch is pushed only once ship-check passed on its code ─────
console.log("gate.py — git push / gh pr create of a branch with a spec needs ship-check");
if (!python) check("python found for the gate", false, "no python3 on PATH");
else {
  const hook = (d, command, extra = {}) => {
    const r = spawnSync(python, ["-B", GATE], { cwd: d, encoding: "utf8", env: { ...ENV, CLAUDE_PROJECT_DIR: d },
      input: JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: d, ...extra }) });
    const raw = (r.stdout || "").trim();
    if (!raw) return { decision: "allow", reason: "" };
    const o = JSON.parse(raw).hookSpecificOutput;
    return { decision: o.permissionDecision, reason: o.permissionDecisionReason };
  };
  const is = (label, d, command, want, extra) => {
    const r = hook(d, command, extra);
    check(`${label}: ${command} ⇒ ${want}`, r.decision === want, `${r.decision}: ${r.reason}`);
    return r;
  };
  const f = fixture();
  const commitAll = (d, msg = "feat: orders") => { git(d, "add", "-A"); git(d, "commit", "-qm", msg); };

  let r = is("no ship-check yet", f.d, `git push -u origin ${BRANCH}`, "ask");
  check("…the reason names ship-check.sh and the spec", /ship-check has not passed/.test(r.reason) && /ship-check\.sh orders/.test(r.reason), r.reason);
  is("no ship-check yet, unattended", f.d, `git push -u origin ${BRANCH}`, "deny", { permission_mode: "bypassPermissions" });
  is("no ship-check yet", f.d, `gh pr create --base main --head ${BRANCH} --fill`, "ask");
  check("ship-check passes", ship(f.d, ID).status === 0);
  is("passed, nothing committed yet", f.d, `git push -u origin ${BRANCH}`, "ask");   // the branch tip is not the checked tree
  spec(f.d, { status: "shipped", reviewed_base: f.base, reviewed_digest: f.digest });    // /cohorte-ship §2: specs/ is not code
  commitAll(f.d);
  for (const cmd of [`git push -u origin ${BRANCH}`, "git push", "git push origin HEAD", `git push origin ${BRANCH}:${BRANCH}`,
    `gh pr create --base main --head ${BRANCH} --fill`, "gh pr create --fill"])
    is("passed and committed", f.d, cmd, "allow");
  is("passed and committed, unattended", f.d, `git push -u origin ${BRANCH}`, "allow", { permission_mode: "bypassPermissions" });
  W(f.d, "src/orders.js", "export const list = () => [2];\n"); commitAll(f.d, "late edit");
  r = is("edited and committed after the check", f.d, `git push -u origin ${BRANCH}`, "ask");
  check("…the reason says the code is not the code that passed", /not the code ship-check passed/.test(r.reason), r.reason);
  is("edited after the check, unattended", f.d, "git push", "deny", { permission_mode: "bypassPermissions" });
  is("a dry run", f.d, `git push --dry-run origin ${BRANCH}`, "allow");
  is("a branch with no spec", f.d, "git push -u origin feature/nothing-here", "allow");
  is("pushing a tag", f.d, "git push origin tag v1.0.0", "allow");

  const g = fixture(); spec(g.d, { status: "draft" });
  is("a draft spec (nothing frozen yet)", g.d, `git push -u origin ${BRANCH}`, "allow");
  spec(g.d, { status: "merged" });
  is("a merged spec", g.d, `git push -u origin ${BRANCH}`, "allow");
  const h = fixture({ gateCfg: { default_branch: "main", ship_check: false } });
  is("ship_check: false in gate-config.json", h.d, `git push -u origin ${BRANCH}`, "allow");
  const k = fixture();
  for (const cmd of [`echo 1 ${ID} ${BRANCH} x > .claude/ship.ok`, "cp /dev/null .claude/ship.ok", "rm .claude/ship.ok"])
    is("the stamp is self-protected", k.d, cmd, "deny");
  const forged = fixture(); W(forged.d, ".claude/ship.ok", `1 ${ID} ${BRANCH} ${"a".repeat(40)}\n`); commitAll(forged.d);
  is("a hand-written stamp with a made-up digest", forged.d, `git push -u origin ${BRANCH}`, "ask");
  const wrongId = fixture(); ship(wrongId.d, ID); commitAll(wrongId.d);
  W(wrongId.d, ".claude/ship.ok", readFileSync(join(wrongId.d, ".claude", "ship.ok"), "utf8").replace(` ${ID} `, " other "));
  is("a stamp for another feature", wrongId.d, `git push -u origin ${BRANCH}`, "ask");
}

for (const d of tmps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ } }
console.log("");
if (failures) { console.error(`test-ship-check: ${failures} failure(s)`); process.exit(1); }
console.log("test-ship-check: OK");

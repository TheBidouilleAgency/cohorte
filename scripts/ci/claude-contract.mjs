#!/usr/bin/env node
// claude-contract.mjs — checks that the installed `claude` still speaks the stream-json protocol the flow engine
// reads (engine/src/runs.ts): the same flags, one turn that asks a tool permission, answered over stdin.
//
//   COHORTE_CONTRACT_CONFIRM=yes CLAUDE_CODE_OAUTH_TOKEN=… node scripts/ci/claude-contract.mjs
//
// A real model call (a few cents, haiku). It runs in a throwaway folder with a throwaway CLAUDE_CONFIG_DIR — never
// your own config — so it needs a token (`claude setup-token`) or ANTHROPIC_API_KEY. Exit 0: every field runs.ts
// reads arrived in the shape it expects; exit 1: the protocol drifted (the list says where); exit 2: not run.

import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (process.env.COHORTE_CONTRACT_CONFIRM !== "yes") {
  console.log("claude-contract: a real model call — set COHORTE_CONTRACT_CONFIRM=yes to run it");
  process.exit(2);
}
if (!process.env.CLAUDE_CODE_OAUTH_TOKEN && !process.env.ANTHROPIC_API_KEY) {
  console.log("claude-contract: needs CLAUDE_CODE_OAUTH_TOKEN (claude setup-token) or ANTHROPIC_API_KEY");
  process.exit(2);
}

const dir = mkdtempSync(join(tmpdir(), "cohorte-contract-"));
const bin = process.env.COHORTE_CLAUDE_BIN || "claude";
// The flags engine/src/runs.ts passes — keep them in step.
const args = ["-p", "--output-format", "stream-json", "--input-format", "stream-json", "--permission-prompt-tool", "stdio", "--verbose",
  "--strict-mcp-config", "--model", "haiku", "--max-turns", "4"];
const child = spawn(bin, args, { cwd: dir, env: { ...process.env, CLAUDE_CONFIG_DIR: join(dir, ".claude") }, stdio: ["pipe", "pipe", "pipe"] });
const seen = { system: false, assistantText: false, toolUse: false, controlRequest: false, toolResult: false, result: null, sessionId: null };
const problems = [];
let buf = "";
const send = (v) => child.stdin.write(JSON.stringify(v) + "\n");

child.stdout.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let v;
    try { v = JSON.parse(line); } catch { problems.push(`a stdout line is not JSON: ${line.slice(0, 120)}`); continue; }
    if (v.session_id && !seen.sessionId) seen.sessionId = v.session_id;
    if (v.type === "system") seen.system = true;
    if (v.type === "assistant" && Array.isArray(v.message?.content)) {
      for (const b of v.message.content) {
        if (b.type === "text" && b.text) seen.assistantText = true;
        if (b.type === "tool_use" && b.id && b.name) seen.toolUse = true;
      }
    }
    if (v.type === "user" && Array.isArray(v.message?.content) && v.message.content.some((b) => b.type === "tool_result")) seen.toolResult = true;
    if (v.type === "control_request") {
      const req = v.request || {};
      if (req.subtype !== "can_use_tool" || !v.request_id || !req.tool_name) problems.push(`control_request shape: ${line.slice(0, 200)}`);
      seen.controlRequest = true;
      send({ type: "control_response", response: { subtype: "success", request_id: v.request_id, response: { behavior: "allow", updatedInput: req.input } } });
    }
    if (v.type === "result") { seen.result = v; child.stdin.end(); }
  }
});
let err = "";
child.stderr.on("data", (d) => { err += d; });
send({ type: "user", message: { role: "user", content: [{ type: "text", text: "Create the file contract.txt containing the word ok, with the Write tool — then reply with the single word done." }] } });
const timer = setTimeout(() => { problems.push("no result within 180 s"); child.kill(); }, 180000);

child.on("close", (code) => {
  clearTimeout(timer);
  const r = seen.result;
  if (!seen.system) problems.push("no system message (session start)");
  if (!seen.sessionId) problems.push("no session_id on any message");
  if (!seen.toolUse) problems.push("no assistant tool_use block");
  if (!seen.controlRequest) problems.push("the Write permission did not come as a control_request can_use_tool over stdout");
  if (!seen.toolResult) problems.push("no user tool_result after the permission was granted");
  if (!seen.assistantText) problems.push("no assistant text block");
  if (!r) problems.push(`no result message (exit ${code}) ${err.slice(-300)}`);
  else {
    if (r.is_error) problems.push(`result is_error: ${String(r.result).slice(0, 200)}`);
    if (typeof r.total_cost_usd !== "number") problems.push("result.total_cost_usd is not a number");
    if (typeof r.subtype !== "string") problems.push("result.subtype missing");
  }
  console.log(`(throwaway folder left at ${dir})`);
  if (problems.length) { console.error("claude-contract: the stream-json protocol drifted:\n  - " + problems.join("\n  - ")); process.exit(1); }
  console.log(`claude-contract: OK with ${bin} (cost $${r.total_cost_usd})`);
});

// The Jira provider — the local store mirrored to Jira through the developer's own Atlassian MCP server.
//
// Cohorte holds no credential and calls no Jira API: each pull or push is ONE `claude -p` session (the binary is
// COHORTE_CLAUDE_BIN, like the decider's) that loads the developer's MCP servers — no --strict-mcp-config here, the
// Atlassian server IS the point — and reads or writes Jira with it. What it is to do is the installed agent sheet
// `cohorte-tracker-jira` (core/agents/, appended to its system prompt); what it did comes back in a fenced block the
// engine parses (shared/blocks.ts): ```cohorte-tickets```, ```cohorte-ticket-key``` or ```cohorte-tracker-error```.
// No block, an error block, a timeout: a FlowError — a mirror never silently succeeds.

import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import type { Ticket } from '../../shared/api';
import { remoteTicketsOf, ticketKeyOf, trackerFailureOf, type RemoteTicket } from '../../shared/blocks';
import { ticketProblems } from '../../shared/ticket-format';
import { FlowError } from '../agents';
import type { Tracker } from '../tracker';
import type { ProviderCapabilities, TicketProvider } from '../providers';

export const JIRA_AGENT = 'cohorte-tracker-jira';
/** MCP server names the Atlassian server is usually registered under (`claude mcp add atlassian …`, claude.ai's connector). */
const MCP_SERVERS = ['atlassian', 'claude_ai_Atlassian', 'atlassian-remote'];
const IN_FLIGHT = ['framing', 'building', 'checkpoint', 'pr'];

export interface JiraConfig { project?: string; site?: string; mcp?: string[]; model?: string }
export interface AgentReply { text: string }
/** Runs one tracker session: the task in, its final text out. Injected by the tests; spawns `claude -p` by default. */
export type TrackerRunner = (task: string, system: string, opts: { cwd: string; allowed: string[]; model: string; timeoutMs: number }) => Promise<AgentReply>;

export const claudeRunner: TrackerRunner = (task, system, { cwd, allowed, model, timeoutMs }) => new Promise((resolve, reject) => {
  const bin = process.env.COHORTE_CLAUDE_BIN || 'claude';
  const args = ['-p', '--output-format', 'json', '--model', model, '--no-session-persistence', '--append-system-prompt', system,
    '--allowedTools', allowed.join(' ')];
  let out = ''; let err = ''; let timedOut = false;
  let child;
  try { child = spawn(bin, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, COHORTE_TRACKER: 'jira' } }); }
  catch (e) { reject(new FlowError(`could not start ${bin}: ${String((e as Error)?.message || e)}`)); return; }
  const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch { /* gone */ } }, timeoutMs);
  child.stdout.on('data', (d: Buffer) => { out += d; });
  child.stderr.on('data', (d: Buffer) => { err += d; });
  child.on('error', (e: Error) => { clearTimeout(timer); reject(new FlowError(`could not start ${bin}: ${e.message}`)); });
  child.on('close', (code: number | null) => {
    clearTimeout(timer);
    if (timedOut) { reject(new FlowError(`the Jira session took longer than ${Math.round(timeoutMs / 1000)}s — nothing was changed locally`)); return; }
    let text = out; let isError = false;
    try { const v = JSON.parse(out); if (typeof v.result === 'string') text = v.result; isError = v.is_error === true; } catch { /* plain text */ }
    if ((code !== 0 || isError) && !trackerFailureOf(text)) { reject(new FlowError(`the Jira session failed (exit ${code})${err.trim() ? `: ${err.trim().split('\n').slice(-1)[0]}` : ''}`)); return; }
    resolve({ text });
  });
  child.stdin.on('error', () => { /* closed early */ });
  child.stdin.end(task);
});

/** The agent sheet's body (frontmatter dropped), from the machine-wide install. */
export function agentSheet(globalDir: string): string {
  let text: string;
  try { text = fs.readFileSync(path.join(globalDir, 'agents', `${JIRA_AGENT}.md`), 'utf8'); }
  catch { throw new FlowError(`the ${JIRA_AGENT} agent is not installed — run \`cohorte install\` (or update cohorte)`, 400); }
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
}

export function pullTask(cfg: JiraConfig, epic?: string): string {
  return [
    `${JIRA_AGENT}: pull`,
    `Jira site: ${cfg.site || '(the one the Atlassian MCP server is connected to)'} · project: ${cfg.project}`,
    epic ? `Read the epic ${epic} and every issue under it (its child issues).` : `Read every open issue of project ${cfg.project} (not Done).`,
    'Reply with ONE ```cohorte-tickets``` block, as your sheet says.',
  ].join('\n');
}

export function pushTask(cfg: JiraConfig, t: Ticket, keys: { parent: string | null; blockedBy: string[] }): string {
  const ticket = { key: t.key || null, title: t.title, type: t.type, status: t.status, need: t.need, value: t.value, criteria: t.criteria, outOfScope: t.outOfScope, priority: t.priority, parent: keys.parent, blockedBy: keys.blockedBy };
  return [
    `${JIRA_AGENT}: push`,
    `Jira site: ${cfg.site || '(the one the Atlassian MCP server is connected to)'} · project: ${cfg.project}`,
    t.key ? `UPDATE the issue ${t.key} with this ticket.` : `CREATE an issue in project ${cfg.project} for this ticket.`,
    '```json', JSON.stringify(ticket, null, 2), '```',
    'Reply with ONE ```cohorte-ticket-key``` block, as your sheet says.',
  ].join('\n');
}

export class JiraProvider implements TicketProvider {
  readonly kind = 'jira';
  readonly capabilities: ProviderCapabilities = { epics: true, dependencies: true, sprints: true, remote: true };
  constructor(private tr: Tracker, private cfg: JiraConfig, private o: { globalDir: string; cwd: string; run?: TrackerRunner; timeoutMs?: number }) {
    if (!cfg.project || !/^[A-Z][A-Z0-9_]{0,19}$/.test(cfg.project)) throw new FlowError('tickets.provider is jira but tickets.jira.project (the Jira project key, e.g. COH) is missing or not a key — run /cohorte-setup');
  }

  private async ask(task: string): Promise<string> {
    const allowed = (this.cfg.mcp?.length ? this.cfg.mcp : MCP_SERVERS).map((s) => `mcp__${s}`);
    const timeoutMs = this.o.timeoutMs ?? (Number(process.env.COHORTE_TRACKER_TIMEOUT_MS) || 300000);
    const { text } = await (this.o.run || claudeRunner)(task, agentSheet(this.o.globalDir), { cwd: this.o.cwd, allowed, model: this.cfg.model || 'sonnet', timeoutMs });
    const failure = trackerFailureOf(text);
    if (failure) {
      throw new FlowError(failure.error === 'not-connected'
        ? `the Atlassian MCP server is not connected in Claude Code — connect it (claude mcp add, or the claude.ai connector), then retry${failure.message ? ` (${failure.message})` : ''}`
        : `Jira: ${failure.error}${failure.message ? ` — ${failure.message}` : ''}`);
    }
    return text;
  }

  async pull(scope: { epic?: string }): Promise<{ pulled: Ticket[] }> {
    const text = await this.ask(pullTask(this.cfg, scope.epic));
    const remote = remoteTicketsOf(text);
    if (!remote) throw new FlowError('the Jira session gave no ```cohorte-tickets``` block — nothing was pulled');
    return { pulled: upsert(this.tr, remote) };
  }

  async push(t: Ticket): Promise<{ key: string | null }> {
    const keyOfId = (id: string | null): string | null => (id ? this.tr.get(id)?.key || null : null);
    const text = await this.ask(pushTask(this.cfg, t, { parent: keyOfId(t.parent), blockedBy: t.dependsOn.map(keyOfId).filter((k): k is string => !!k) }));
    const key = ticketKeyOf(text);
    if (!key) throw new FlowError(`the Jira session gave no \`\`\`cohorte-ticket-key\`\`\` block — ${t.key ? `${t.key} may not be updated` : 'no issue key to keep'}`);
    return { key };
  }
}

/**
 * The tracker's tickets into the local store, matched by key: a known key updates its note (the local status is kept
 * while the flow is working on it), a new one gets a note whose id comes from its title. Parents and dependencies
 * arrive as keys and are written as local ids; a key the store does not hold is dropped. A ticket the canonical
 * format refuses is skipped (said on stderr), never half-written.
 */
export function upsert(tr: Tracker, remote: RemoteTicket[]): Ticket[] {
  const byKey = new Map<string, Ticket>();
  for (const t of tr.list()) if (t.key) byKey.set(t.key, t);
  const touched: Ticket[] = [];
  // epics first, so their tickets' parents resolve
  for (const r of [...remote].sort((a, b) => Number(b.type === 'epic') - Number(a.type === 'epic'))) {
    const fields = { title: r.title, type: r.type, need: r.need, value: r.value, criteria: r.criteria, outOfScope: r.outOfScope, priority: r.priority };
    const cur = byKey.get(r.key);
    const problems = ticketProblems({ ...fields, parent: null, dependsOn: [] });
    if (problems.length) { process.stderr.write(`cohorte: ${r.key} skipped — ${problems.join('; ')}\n`); continue; }
    const status = cur && IN_FLIGHT.includes(cur.status) && !['done', 'rejected'].includes(r.status) ? cur.status : r.status;
    const t = cur ? tr.update(cur.id, { ...fields, status, key: r.key }) : tr.create(fields, { status, key: r.key });
    if (!t) continue;
    byKey.set(r.key, t); touched.push(t);
  }
  // then the links, now that every key has a local id
  return touched.map((t) => {
    const r = remote.find((x) => x.key === t.key)!;
    const parent = r.parent ? byKey.get(r.parent)?.id || null : null;
    const dependsOn = r.dependsOn.map((k) => byKey.get(k)?.id).filter((id): id is string => !!id && id !== t.id);
    const ok = !ticketProblems({ id: t.id, title: t.title, type: t.type, need: t.need, parent: t.type === 'epic' ? null : parent, dependsOn }).length;
    return (ok ? tr.update(t.id, { parent: t.type === 'epic' ? null : parent, dependsOn }) : null) || t;
  });
}

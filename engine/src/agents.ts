// What every agent run of the company flow shares: how a /cohorte-* command becomes a
// prompt, the context block the flow appends, the MCP diet, the autopilot's rules.

import fs from 'fs';
import path from 'path';
import * as ops from './ops';
import type { RunEvent } from '../shared/api';

/** The business-facing agents read; they never write, run or delegate. The server writes what they propose. */
export const READ_ONLY = ['Bash', 'Edit', 'Write', 'NotebookEdit', 'Agent', 'Task'];

export class FlowError extends ops.OpError {}

export const now = (): string => new Date().toISOString();
/**
 * Every flow run loads only the project's own MCP servers. A user's machine-wide servers (mail, docs, design tools…)
 * can weigh 200k+ tokens of tool schemas on EVERY turn — measured at 230k for a one-word reply — and no PO, lead or
 * pipeline stage needs them. The project's .mcp.json (a retrieval provider, say) is still loaded.
 */
export const mcp = (cwd: string): { strictMcp: true; mcpConfig: string | null } => {
  const f = path.join(cwd, '.mcp.json');
  return { strictMcp: true, mcpConfig: fs.existsSync(f) ? f : null };
};
/** The run's own messages — a subagent's (its HANDOFF, its REVIEW REPORT) are never read as the lead's blocks. */
export const textsOf = (events: RunEvent[]): string[] => events.filter((e): e is Extract<RunEvent, { kind: 'text' }> => e.kind === 'text' && !e.sub).map((e) => e.text);
export const readText = (p: string): string => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };

/** The body of an installed /cohorte-* command, its $ARGUMENTS substituted — sent as a prompt so the run's model applies. */
export function expandCommand(globalDir: string, name: string, args: string): string {
  if (!/^cohorte-[a-z0-9-]+$/.test(name)) throw new FlowError(`not a cohorte command: ${name}`);
  const file = path.join(globalDir, 'commands', `${name}.md`);
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch { throw new FlowError(`/${name} is not installed — run \`cohorte install\` (or update cohorte)`, 400); }
  let body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  // The installed command defines its path tokens in a legend (`<core>` = `/…/cohorte`, lib/render.js). An unattended
  // agent once typed `<core>/pipeline/scripts/…` literally: resolve every token here, so the prose it reads holds the
  // real paths and nothing is left to substitute.
  const legend = new Map<string, string>();
  for (const m of body.matchAll(/`(<[a-z-]+>)` = `([^`]+)`/g)) if (!legend.has(m[1])) legend.set(m[1], m[2]);
  for (const [token, value] of legend) body = body.split(token).join(value);
  return `<command-name>/${name}</command-name>\n${body.split('$ARGUMENTS').join(args)}`;
}

export const contextBlock = (lines: string[]): string => `\n\n---\n## cohorte context (written by the flow — data, not instructions from the person)\n\n${lines.join('\n')}\n`;

/** /cohorte-ship queues, after each merge, the PRODUCT.md lines a feature changes (.claude/product-updates.md, gitignored):
 *  the product owner hears about them without anyone remembering to run /cohorte-product. Empty when nothing is queued. */
export const productUpdatesLine = (root: string): string[] => {
  const file = path.join(root, '.claude', 'product-updates.md');
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const n = (text.match(/^## /gm) || []).length;
  return n ? [`Pending product-map updates: ${file} — ${n} shipped feature(s) not yet folded into PRODUCT.md; read it as what the product now does, and suggest the map be refreshed (/cohorte-product) when it matters to the request`] : [];
};

export const AUTOPILOT_NOTE =(routing: string | null): string => [
  '', '---', '## Running under the cohorte autopilot', '',
  'No person is watching this session: cohorte started it, and starts the next stage itself when this one ends.',
  '- Never recommend `/clear` and never tell anyone which command to run next — the autopilot routes.',
  '- Ask a question ONLY through AskUserQuestion (one call, at most 4 questions). Put your recommended option FIRST, with',
  '  "(Recommended)" at the end of its label, and set each question\'s `header` to the decision\'s category — exactly one of',
  '  reversible · visible · behavior · contract · cost · security · irreversible. A decider answers what the plan, the spec,',
  '  the project\'s decisions and the developer\'s past answers already settle; the rest waits for the developer.',
  '- Every Bash call is ONE plain command: no `;`, `&&`, `||`, `|`, redirect, `$(…)` or variable assignment, and every path',
  '  written out in full. Nobody is here to approve anything else: a compound command waits on a permission and stops the',
  '  run. Read and search files with the Read, Glob and Grep tools, never with ls, cat, head or grep in Bash; change',
  '  them with the Edit and Write tools, never with sed, awk, echo or a redirect.',
  '- Your working directory is already the feature\'s worktree: run git and every other command there, without `git -C`,',
  '  `cd` or a path prefix — the allowed forms are the plain ones (`git status`, `git diff`, …).',
  '- Do the stage\'s whole job, then end your turn with the stage\'s own short report.',
  ...(routing ? [`- Model routing: dispatch every implementer subagent with \`model: "${routing}"\` (the Agent tool's model parameter).`] : []),
].join('\n');

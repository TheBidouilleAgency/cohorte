// What the flow does to a project's checkout: provision a feature's worktree.
//
// Rules:
//   - the command that runs is never caller-supplied: it is the project's own isolation script, or a fixed git
//     invocation;
//   - the project's gate (.claude/hooks/cohorte-gate.py --check) is asked first, like verify-run.sh does:
//     `deny` refuses, `ask` needs an explicit confirmation from the human.

import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import { parseProfileBlock, type Project } from './legacy';
import type { Jobs, Job } from './jobs';

export const FEATURE_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
export class OpError extends Error {
  code: number; needsConfirmation?: boolean; command?: string; reason?: string; untrusted?: boolean; fix?: string;
  constructor(message: string, code = 400, extra: Partial<Pick<OpError, 'needsConfirmation' | 'command' | 'reason' | 'untrusted' | 'fix'>> = {}) { super(message); this.code = code; Object.assign(this, extra); }
}

const git = (cwd: string, ...a: string[]) => spawnSync('git', ['-C', cwd, ...a], { encoding: 'utf8' });

export interface Profile { name?: string; vcs?: { feature_branch_prefix?: string; default_branch?: string }; isolation?: { compose_file?: string }; [k: string]: any }
export function readProfile(root: string): Profile {
  try { return JSON.parse(fs.readFileSync(path.join(root, '.claude', 'profile.json'), 'utf8')); } catch { /* fall through */ }
  try { return parseProfileBlock(fs.readFileSync(path.join(root, 'PIPELINE.md'), 'utf8')) || {}; } catch { return {}; }
}

// 'allow' | 'ask' | 'deny' + the gate's own words. No gate file ⇒ allow (nothing to ask).
export interface Verdict { verdict: 'allow' | 'ask' | 'deny'; reason: string }
export function gateVerdict(root: string, command: string, cwd?: string): Verdict {
  const gate = path.join(root, '.claude', 'hooks', 'cohorte-gate.py');
  if (!fs.existsSync(gate)) return { verdict: 'allow', reason: '' };
  const r = spawnSync('python3', [gate, '--check', '--cwd', cwd || root, '--', command], { encoding: 'utf8', timeout: 15000 });
  if (r.error) return { verdict: 'ask', reason: `the gate could not run (${r.error.message})` };
  const reason = (r.stdout || '').trim();
  // 3 = defer: no gate rule matched. Every command this server runs is its own (the profile's
  // commands.dev, the isolation scripts, a fixed docker/git invocation), never client-supplied, so
  // a defer is not a reason to ask; for pipeline scripts running handed commands it is (verify-run.sh).
  return { verdict: r.status === 0 || r.status === 3 ? 'allow' : r.status === 2 ? 'deny' : 'ask', reason };
}

export function isolationScripts(root: string): { create: boolean; remove: boolean } {
  const has = (n: string) => fs.existsSync(path.join(root, 'scripts', n));
  return { create: has('new-feature.sh'), remove: has('remove-feature.sh') };
}

export function confirm(verdict: Verdict, confirmed: boolean, command: string): void {
  if (verdict.verdict === 'deny') throw new OpError(`the project's gate refuses this command: ${verdict.reason}`, 403);
  if (verdict.verdict === 'ask' && !confirmed) {
    throw new OpError('the project gate asks for confirmation', 409, { needsConfirmation: true, command, reason: verdict.reason });
  }
}

export function createWorktree(jobs: Jobs, project: Project, feature: unknown, { confirmed = false } = {}): Job {
  if (typeof feature !== 'string' || !FEATURE_ID.test(feature)) throw new OpError('the feature id must be kebab-case (a-z, 0-9, -; at most 63 chars)');
  const root = project.root;
  const scripts = isolationScripts(root);
  const label = `worktree · ${feature}`;
  if (scripts.create) {
    const command = `scripts/new-feature.sh ${feature}`;
    confirm(gateVerdict(root, command, root), confirmed, command);
    return jobs.start({ projectId: project.id, kind: 'worktree-create', tag: feature, label, cwd: root, file: 'bash', args: ['scripts/new-feature.sh', feature] });
  }
  // No isolation script: a plain sibling worktree on a new branch, off the remote default branch when there is one.
  const profile = readProfile(root);
  const vcs = profile.vcs || {};
  const prefix = typeof vcs.feature_branch_prefix === 'string' ? vcs.feature_branch_prefix : 'feature/';
  const def = typeof vcs.default_branch === 'string' && vcs.default_branch ? vcs.default_branch : 'main';
  const base = git(root, 'rev-parse', '--verify', '-q', `origin/${def}`).status === 0 ? `origin/${def}` : 'HEAD';
  const dir = path.join(path.dirname(root), `${path.basename(root)}-${feature}`);
  if (fs.existsSync(dir)) throw new OpError(`${dir} already exists`, 409);
  return jobs.start({ projectId: project.id, kind: 'worktree-create', tag: feature, label, cwd: root,
    // --no-track: started from origin/<default>, the new branch would otherwise track it — and a plain `git push` from
    // the feature branch would go to the default branch (the gate rightly refused the ship's push).
    file: 'git', args: ['worktree', 'add', '--no-track', '-b', `${prefix}${feature}`, dir, base] });
}

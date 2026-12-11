// Child processes the flow starts besides agent runs: the worktree script or `git worktree add`, the merge (gh).
//
// A job is one command in one folder, in its own process group so that stopping it stops the whole tree. Output is
// kept in a bounded ring buffer. Nothing here accepts a command from a caller: callers pass the project's own
// isolation script or fixed git/gh invocations, after the project's gate had its say.

import crypto from 'crypto';
import { spawn, type ChildProcess } from 'child_process';
import type { JobStatus } from '../shared/api';

const MAX_LINES = 2000;
const MAX_LINE = 4000;
const KILL_GRACE_MS = 4000;

function killTree(child: ChildProcess | null, signal: NodeJS.Signals): void {
  if (!child || child.exitCode !== null || child.signalCode) return;
  if (!child.pid) return;
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-child.pid, signal);
  } catch { /* already gone */ }
}

export interface JobStartOpts {
  projectId: string; kind: string; label: string; cwd: string; tag?: string | null;
  command?: string; file?: string; args?: string[]; display?: string; env?: NodeJS.ProcessEnv;
}
export interface Job {
  id: string; projectId: string; kind: string; label: string; cwd: string; tag: string | null; command: string;
  status: JobStatus; pid: number | null; startedAt: string; endedAt: string | null; exitCode: number | null;
  lines: string[]; dropped: number; stopping: boolean; child: ChildProcess | null;
}

export class Jobs {
  jobs = new Map<string, Job>();
  onChange: (job: Job) => void = () => {};

  // opts: { projectId, kind, label, cwd, command (shell string) | file+args (+ display: what to show), tag, env }
  start(opts: JobStartOpts): Job {
    const id = crypto.randomBytes(4).toString('hex');
    const job: Job = {
      id, projectId: opts.projectId, kind: opts.kind, label: opts.label, cwd: opts.cwd, tag: opts.tag || null,
      command: opts.display || opts.command || [opts.file, ...(opts.args || [])].join(' '),
      status: 'starting', pid: null, startedAt: new Date().toISOString(), endedAt: null, exitCode: null,
      lines: [], dropped: 0, stopping: false, child: null,
    };
    const changed = (): void => this.onChange(job);
    const push = (chunk: unknown): void => {
      for (const raw of String(chunk).split(/\r?\n/)) {
        if (raw === '') continue;
        job.lines.push(raw.length > MAX_LINE ? `${raw.slice(0, MAX_LINE)}…` : raw);
      }
      if (job.lines.length > MAX_LINES) { const cut = job.lines.length - MAX_LINES; job.lines.splice(0, cut); job.dropped += cut; }
      changed();
    };
    const child = opts.command
      ? spawn(opts.command, { shell: true, cwd: opts.cwd, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...(opts.env || {}) } })
      : spawn(opts.file as string, opts.args || [], { cwd: opts.cwd, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...(opts.env || {}) } });
    job.child = child;
    job.pid = child.pid || null;
    job.status = 'running';
    child.stdout?.on('data', push);
    child.stderr?.on('data', push);
    child.on('error', (e: Error) => { push(`[cohorte] could not start: ${e.message}`); job.status = 'failed'; job.endedAt = new Date().toISOString(); changed(); });
    child.on('close', (code, signal) => {
      job.exitCode = code;
      job.endedAt = new Date().toISOString();
      job.status = job.stopping ? 'stopped' : code === 0 ? 'done' : 'failed';
      if (signal && !job.stopping) push(`[cohorte] killed by ${signal}`);
      changed();
    });
    this.jobs.set(id, job);
    return job;
  }

  isLive(job: Job): boolean { return job.status === 'running' || job.status === 'starting'; }

  find(projectId: string, kind: string, tag: string | null): Job | null {
    return [...this.jobs.values()].reverse().find((j) => j.projectId === projectId && j.kind === kind && j.tag === tag && this.isLive(j)) || null;
  }

  stop(job: Job): boolean {
    if (!this.isLive(job)) return false;
    job.stopping = true;
    killTree(job.child, 'SIGTERM');
    const t = setTimeout(() => killTree(job.child, 'SIGKILL'), KILL_GRACE_MS);
    t.unref();
    return true;
  }

  stopAll(): void {
    for (const j of this.jobs.values()) if (this.isLive(j)) { j.stopping = true; killTree(j.child, 'SIGTERM'); }
  }
}


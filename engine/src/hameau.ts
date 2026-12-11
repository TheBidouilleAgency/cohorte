// Optional declarations to Hameau (https://github.com/TheBidouilleAgency/hameau) — the local daemon that sees every
// Claude Code session of a machine. Cohorte never needs it and imports none of its code: it speaks Hameau's public,
// versioned declaration protocol (docs/spec/declarations.md, version 1.0) through its two documented ways in:
//
//   1. the environment of a session cohorte launches: HAMEAU_TEAM, HAMEAU_CONTROL, HAMEAU_MISSION (Hameau's hook
//      script reads them) — plain variables, harmless when Hameau is not installed;
//   2. `hameau mission --session <id> --title … --status … --link …` when a feature changes stage or checkpoint —
//      only when a `hameau` binary is on PATH, fire-and-forget: never awaited, never an error, killed after 5 s.
//
// COHORTE_HAMEAU=0 turns both off.

import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import type { RunMeta } from '../shared/api';

const TEAM = 'cohorte';
const off = (): boolean => process.env.COHORTE_HAMEAU === '0';
const clip = (s: string, n: number): string => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

/**
 * The variables a session cohorte launches carries. An autopilot stage is `piloted` (cohorte answers its questions
 * through the decider, or parks it); a conversation (the PO, the lead) is `observed`: a person answers it.
 */
export function hameauEnv(meta: RunMeta | undefined): Record<string, string> {
  if (off() || !meta) return {};
  const title = clip([meta.ticketId, meta.title].filter(Boolean).join(' · ') || meta.title || '', 120);
  const env: Record<string, string> = { HAMEAU_TEAM: TEAM, HAMEAU_CONTROL: meta.role === 'stage' ? 'piloted' : 'observed' };
  if (title) env.HAMEAU_MISSION = title;
  return env;
}

let cached: { path: string | null; for: string } | null = null;
/** The `hameau` executable on PATH, or null. Looked up once per PATH value. */
export function hameauBin(): string | null {
  const PATH = process.env.PATH || '';
  if (cached && cached.for === PATH) return cached.path;
  const exts = process.platform === 'win32' ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean) : [''];
  let found: string | null = null;
  for (const dir of PATH.split(path.delimiter)) {
    if (!dir) continue;
    for (const e of exts) {
      const f = path.join(dir, `hameau${e}`);
      try { fs.accessSync(f, fs.constants.X_OK); if (fs.statSync(f).isFile()) { found = f; break; } } catch { /* not here */ }
    }
    if (found) break;
  }
  cached = { path: found, for: PATH };
  return found;
}

export interface Mission { title: string; status?: string | null; link?: string | null }

/**
 * Tells Hameau what a session is doing now. Returns at once; false when nothing was sent (Hameau absent, turned off,
 * no session to name). `session`: the Claude Code session id (cohorte's run, or the session the CLI is called from).
 */
export function declareMission(session: string | null | undefined, m: Mission): boolean {
  if (off() || !session || !/^[0-9a-fA-F-]{8,64}$/.test(session)) return false;
  const bin = hameauBin();
  if (!bin) return false;
  const args = ['mission', '--session', session, '--title', clip(m.title, 120)];
  if (m.status) args.push('--status', clip(m.status, 120));
  if (m.link && /^https?:\/\//.test(m.link)) args.push('--link', m.link.slice(0, 300));
  try {
    const child = spawn(bin, args, { stdio: 'ignore', detached: process.platform !== 'win32', windowsHide: true, shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin) });
    child.on('error', () => { /* Hameau is optional */ });
    const t = setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, 5000);
    t.unref();
    child.on('exit', () => clearTimeout(t));
    child.unref();
    return true;
  } catch { return false; }
}

/** The status line a feature's phase reads as in Hameau. */
export function missionStatus(phase: string, checkpoint: { kind: string; reason: string } | null, stage?: string | null): string {
  if (checkpoint) return `${checkpoint.kind.toUpperCase()} — ${checkpoint.reason}`;
  if (phase === 'autopilot' && stage) return `autopilot · ${stage}`;
  return phase;
}

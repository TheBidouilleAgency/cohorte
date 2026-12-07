import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { declareMission, hameauBin, hameauEnv, missionStatus } from './hameau';

const SID = '0123abcd-4567-89ef-0123-456789abcdef';
let dir: string; let saved: NodeJS.ProcessEnv;
beforeEach(() => { saved = { ...process.env }; dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hameau-')); delete process.env.COHORTE_HAMEAU; });
afterEach(() => { process.env = saved; fs.rmSync(dir, { recursive: true, force: true }); });
const fake = (body: string): string => {
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'hameau'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return bin;
};
const posix = process.platform !== 'win32';

describe('hameau declarations (optional)', () => {
  it('env: a stage is piloted, a conversation observed, all in team cohorte', () => {
    expect(hameauEnv({ role: 'stage', featureId: 'f', ticketId: 'csv-export', stage: 'build', title: 'Export as CSV' })).toEqual({ HAMEAU_TEAM: 'cohorte', HAMEAU_CONTROL: 'piloted', HAMEAU_MISSION: 'csv-export · Export as CSV' });
    expect(hameauEnv({ role: 'lead', ticketId: 't', title: 'T' }).HAMEAU_CONTROL).toBe('observed');
    process.env.COHORTE_HAMEAU = '0';
    expect(hameauEnv({ role: 'stage', title: 'x' })).toEqual({});
  });
  it('without hameau on PATH nothing is spawned and nothing fails', () => {
    process.env.PATH = path.join(dir, 'empty');
    expect(hameauBin()).toBeNull();
    expect(declareMission(SID, { title: 'x', status: 'y' })).toBe(false);
  });
  it('no session to name: nothing sent', () => {
    process.env.PATH = fake('exit 0');
    expect(declareMission(null, { title: 'x' })).toBe(false);
    expect(declareMission('not a session', { title: 'x' })).toBe(false);
  });
  it.runIf(posix)('with hameau: the arguments, and a slow failing hameau is not waited for', async () => {
    const out = path.join(dir, 'args');
    process.env.PATH = fake(`printf '%s\\n' "$@" > "${out}"; sleep 3; exit 1`);
    const t0 = Date.now();
    expect(declareMission(SID, { title: 'csv · Export', status: 'CP3 — ready', link: 'https://example.test/pr/7' })).toBe(true);
    expect(Date.now() - t0).toBeLessThan(500);
    for (let i = 0; i < 50 && !fs.existsSync(out); i++) await new Promise((r) => setTimeout(r, 50));
    expect(fs.readFileSync(out, 'utf8').trim().split('\n')).toEqual(['mission', '--session', SID, '--title', 'csv · Export', '--status', 'CP3 — ready', '--link', 'https://example.test/pr/7']);
  });
  it('a non-http link is not sent', async () => {
    const out = path.join(dir, 'args2');
    process.env.PATH = fake(`printf '%s\\n' "$@" > "${out}"`);
    if (!posix) return;
    declareMission(SID, { title: 't', link: 'file:///etc/passwd' });
    for (let i = 0; i < 50 && !fs.existsSync(out); i++) await new Promise((r) => setTimeout(r, 50));
    expect(fs.readFileSync(out, 'utf8')).not.toContain('--link');
  });
  it('status wording', () => {
    expect(missionStatus('cp2', { kind: 'cp2', reason: 'a question' })).toBe('CP2 — a question');
    expect(missionStatus('autopilot', null, 'review')).toBe('autopilot · review');
    expect(missionStatus('pr', null)).toBe('pr');
  });
});

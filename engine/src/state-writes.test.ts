import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { FeatureStore, StateWriteError } from './features';
import { HumanLog } from './humanlog';
import type { Feature } from '../shared/api';

// A transition that cannot be written must fail, not look as if it happened (COH-16).
const unwritable = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cohorte-ro-'));
  fs.chmodSync(d, 0o555);
  return d;
};
const canTest = process.platform !== 'win32' && process.getuid?.() !== 0;

describe.skipIf(!canTest)('state writes fail loudly', () => {
  it('a feature record that cannot be written throws StateWriteError', () => {
    const dir = unwritable();
    const store = new FeatureStore(path.join(dir, 'features'));
    const f = { projectId: 'p1', id: 'f1', stages: [], phase: 'framing' } as unknown as Feature;
    expect(() => store.save(f)).toThrow(StateWriteError);
    fs.chmodSync(dir, 0o755); fs.rmSync(dir, { recursive: true, force: true });
  });
  it('a decision log line that cannot be written throws StateWriteError', () => {
    const dir = unwritable();
    const log = new HumanLog(path.join(dir, 'human'));
    expect(() => log.record('p1', { feature: 'f1', kind: 'cp3-approve', by: 'cli' })).toThrow(StateWriteError);
    fs.chmodSync(dir, 0o755); fs.rmSync(dir, { recursive: true, force: true });
  });
});

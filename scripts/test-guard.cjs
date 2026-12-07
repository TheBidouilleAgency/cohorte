'use strict';
// Preloaded into every Node process of the test suite (NODE_OPTIONS=--require, set by scripts/test-all.mjs).
// It records — never blocks — any file-system call that reaches the developer's real Claude Code or cohorte
// state: ~/.claude*, ~/.cohorte, and the CLAUDE_CONFIG_DIR the suite was started with. A test that reads or
// writes there is not hermetic: it can pass or fail on what this machine holds, and it can change it.
//
//   COHORTE_TEST_PROTECT   JSON array of absolute path prefixes nothing may touch
//   COHORTE_TEST_TRIPWIRE  the file each violation is appended to (one JSON line); test-all.mjs fails on any
//
// Recording instead of throwing: a throw can be swallowed by the code under test (many reads are wrapped in
// try/catch on purpose), a line in a file cannot.

const fs = require('fs');
const path = require('path');
const { fileURLToPath } = require('url');

let protect = [];
try { protect = JSON.parse(process.env.COHORTE_TEST_PROTECT || '[]').filter((p) => typeof p === 'string' && path.isAbsolute(p)); } catch { protect = []; }
const tripwire = process.env.COHORTE_TEST_TRIPWIRE;

if (protect.length && tripwire) {
  const append = fs.appendFileSync; // the original, captured before patching
  const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const roots = protect.map((p) => norm(path.resolve(p)));
  const hit = (target) => {
    let p = target;
    if (p instanceof URL) { try { p = fileURLToPath(p); } catch { return false; } }
    else if (Buffer.isBuffer(p)) p = p.toString();
    if (typeof p !== 'string' || !p) return false;
    const abs = norm(path.resolve(p));
    return roots.some((r) => abs === r || abs.startsWith(r + path.sep));
  };
  let reporting = false;
  const report = (fn, target) => {
    if (reporting) return;
    reporting = true;
    try {
      const where = (new Error().stack || '').split('\n').slice(3, 6).map((l) => l.trim()).join(' < ');
      append(tripwire, JSON.stringify({ fn, path: String(target), script: process.argv[1] || '', pid: process.pid, where }) + '\n');
    } catch { /* the tripwire must never break a test */ }
    reporting = false;
  };
  const wrap = (obj, name, args = [0]) => {
    const orig = obj[name];
    if (typeof orig !== 'function') return;
    const patched = function (...a) {
      for (const i of args) if (hit(a[i])) report(name, a[i]);
      return orig.apply(this, a);
    };
    Object.defineProperties(patched, Object.getOwnPropertyDescriptors(orig));
    obj[name] = patched;
  };
  const ONE = ['access', 'accessSync', 'appendFile', 'appendFileSync', 'chmod', 'chmodSync', 'createReadStream', 'createWriteStream',
    'existsSync', 'lstat', 'lstatSync', 'mkdir', 'mkdirSync', 'open', 'openSync', 'opendir', 'opendirSync', 'readdir', 'readdirSync',
    'readFile', 'readFileSync', 'readlink', 'readlinkSync', 'realpath', 'realpathSync', 'rm', 'rmSync', 'rmdir', 'rmdirSync', 'stat',
    'statSync', 'truncate', 'truncateSync', 'unlink', 'unlinkSync', 'utimes', 'utimesSync', 'watch', 'watchFile', 'writeFile', 'writeFileSync'];
  const TWO = ['copyFile', 'copyFileSync', 'cp', 'cpSync', 'link', 'linkSync', 'rename', 'renameSync', 'symlink', 'symlinkSync'];
  for (const n of ONE) wrap(fs, n);
  for (const n of TWO) wrap(fs, n, [0, 1]);
  if (fs.realpathSync && fs.realpathSync.native) wrap(fs.realpathSync, 'native');
  const P = ['access', 'appendFile', 'chmod', 'lstat', 'mkdir', 'open', 'opendir', 'readdir', 'readFile', 'readlink', 'realpath', 'rm',
    'rmdir', 'stat', 'truncate', 'unlink', 'utimes', 'writeFile'];
  for (const n of P) wrap(fs.promises, n);
  for (const n of ['copyFile', 'cp', 'link', 'rename', 'symlink']) wrap(fs.promises, n, [0, 1]);
  // `import { readFileSync } from "node:fs"` binds the ESM named exports: re-sync them with the patched module.
  try { require('module').syncBuiltinESMExports(); } catch { /* old Node: CJS callers are still covered */ }
}

'use strict';
// The flow engine runs from engine/dist, built from engine/src and engine/shared. The published package ships only
// the build; a git checkout has both — and its build can be older than its sources (a `git pull` or a branch switch
// does not rebuild it). Running a stale engine against current state files is worse than refusing: so a checkout
// records, at build time, a hash of the sources it built from (scripts/build-engine.mjs → dist/.build-stamp.json),
// and every flow verb checks it before loading.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const STAMP = '.build-stamp.json';
const DIST = 'dist';
/** What the build is made from (tests excluded: they change no build output). */
const SOURCES = ['src', 'shared', 'package.json', 'package-lock.json', 'tsconfig.json'];
const SKIP = /(^|[\\/])(node_modules|dist)([\\/]|$)|\.test\.ts$/;

function files(dir) {
  const out = [];
  const walk = (rel) => {
    const abs = path.join(dir, rel);
    let st;
    try { st = fs.statSync(abs); } catch { return; }
    if (st.isDirectory()) { for (const n of fs.readdirSync(abs).sort()) walk(path.join(rel, n)); return; }
    if (!SKIP.test(rel)) out.push(rel);
  };
  for (const s of SOURCES) walk(s);
  return out;
}

/** A hash of the engine's sources; null when this is not a checkout (the published package has no sources). */
function sourceHash(dir) {
  if (!fs.existsSync(path.join(dir, 'src'))) return null;
  const h = crypto.createHash('sha256');
  for (const rel of files(dir)) {
    h.update(rel.split(path.sep).join('/')); h.update('\0');
    h.update(fs.readFileSync(path.join(dir, rel))); h.update('\0');
  }
  return h.digest('hex');
}

function writeStamp(dir) {
  const hash = sourceHash(dir);
  if (fs.existsSync(path.join(dir, DIST))) {
    fs.writeFileSync(path.join(dir, DIST, STAMP), JSON.stringify({ sources: hash, builtAt: new Date().toISOString() }, null, 2) + '\n');
  }
  return hash;
}

/**
 * Whether the build may run. A published package (no sources) always may; a checkout may when its stamp names the
 * sources as they are now.
 * @returns {{ ok: boolean, checkout: boolean, reason?: string }}
 */
function freshness(dir) {
  const now = sourceHash(dir);
  if (now === null) return { ok: true, checkout: false };
  let stamp = null;
  try { stamp = JSON.parse(fs.readFileSync(path.join(dir, DIST, STAMP), 'utf8')); } catch { stamp = null; }
  if (!stamp || !stamp.sources) return { ok: false, checkout: true, reason: 'engine/dist was not built by `npm run build:engine` (no build stamp)' };
  if (stamp.sources !== now) return { ok: false, checkout: true, reason: `engine/dist is older than engine/ sources (built ${stamp.builtAt || '?'})` };
  return { ok: true, checkout: true };
}

/** Throws with the fix when a checkout's build is missing or stale. COHORTE_ALLOW_STALE_ENGINE=1 lets it run anyway. */
function assertFresh(dir) {
  if (process.env.COHORTE_ALLOW_STALE_ENGINE === '1') return;
  const f = freshness(dir);
  if (f.ok) return;
  throw new Error(`${f.reason} — this checkout would run an outdated engine.\n`
    + '       Run `npm run build:engine` here first (or COHORTE_ALLOW_STALE_ENGINE=1 to run it anyway). The published package ships it built.');
}

module.exports = { sourceHash, writeStamp, freshness, assertFresh, STAMP };

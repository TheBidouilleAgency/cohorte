'use strict';
// The dashboard and the flow engine run from ui/dist-server and ui/dist-web, built from ui/server, ui/shared and
// ui/web. The published package ships only the build; a git checkout has both — and its build can be older than its
// sources (a `git pull` or a branch switch does not rebuild it). Running a stale engine against current state files
// is worse than refusing: so a checkout records, at build time, a hash of the sources it built from
// (scripts/build-ui.mjs → <dist>/.build-stamp.json), and `cohorte ui` and every flow verb check it before loading.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const STAMP = '.build-stamp.json';
/** What the two builds are made from (tests excluded: they change no build output). */
const SOURCES = ['server', 'shared', 'web', 'package.json', 'package-lock.json', 'tsconfig.server.json', 'tsconfig.web.json', 'vite.config.ts'];
const SKIP = /(^|[\\/])(node_modules|dist-server|dist-web)([\\/]|$)|\.test\.tsx?$/;

function files(uiDir) {
  const out = [];
  const walk = (rel) => {
    const abs = path.join(uiDir, rel);
    let st;
    try { st = fs.statSync(abs); } catch { return; }
    if (st.isDirectory()) { for (const n of fs.readdirSync(abs).sort()) walk(path.join(rel, n)); return; }
    if (!SKIP.test(rel)) out.push(rel);
  };
  for (const s of SOURCES) walk(s);
  return out;
}

/** A hash of the dashboard's sources; null when this is not a checkout (the published package has no sources). */
function sourceHash(uiDir) {
  if (!fs.existsSync(path.join(uiDir, 'server'))) return null;
  const h = crypto.createHash('sha256');
  for (const rel of files(uiDir)) {
    h.update(rel.split(path.sep).join('/')); h.update('\0');
    h.update(fs.readFileSync(path.join(uiDir, rel))); h.update('\0');
  }
  return h.digest('hex');
}

function writeStamp(uiDir) {
  const hash = sourceHash(uiDir);
  const body = JSON.stringify({ sources: hash, builtAt: new Date().toISOString() }, null, 2) + '\n';
  for (const d of ['dist-server', 'dist-web']) {
    if (fs.existsSync(path.join(uiDir, d))) fs.writeFileSync(path.join(uiDir, d, STAMP), body);
  }
  return hash;
}

/**
 * Whether the build under `dist` (dist-server or dist-web) may run. A published package (no sources) always may;
 * a checkout may when its stamp names the sources as they are now.
 * @returns {{ ok: boolean, checkout: boolean, reason?: string }}
 */
function freshness(uiDir, dist = 'dist-server') {
  const now = sourceHash(uiDir);
  if (now === null) return { ok: true, checkout: false };
  let stamp = null;
  try { stamp = JSON.parse(fs.readFileSync(path.join(uiDir, dist, STAMP), 'utf8')); } catch { stamp = null; }
  if (!stamp || !stamp.sources) return { ok: false, checkout: true, reason: `ui/${dist} was not built by \`npm run build:ui\` (no build stamp)` };
  if (stamp.sources !== now) return { ok: false, checkout: true, reason: `ui/${dist} is older than ui/ sources (built ${stamp.builtAt || '?'})` };
  return { ok: true, checkout: true };
}

/** Throws with the fix when a checkout's build is missing or stale. COHORTE_ALLOW_STALE_UI=1 lets it run anyway. */
function assertFresh(uiDir, dist = 'dist-server') {
  if (process.env.COHORTE_ALLOW_STALE_UI === '1') return;
  const f = freshness(uiDir, dist);
  if (f.ok) return;
  throw new Error(`${f.reason} — this checkout would run an outdated engine.\n`
    + '       Run `npm run build:ui` here first (or COHORTE_ALLOW_STALE_UI=1 to run it anyway). The published package ships it built.');
}

module.exports = { sourceHash, writeStamp, freshness, assertFresh, STAMP };

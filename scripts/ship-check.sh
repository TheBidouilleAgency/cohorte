#!/bin/sh
':' //; SHIP_CHECK_DIR=$(cd "$(dirname "$0")" && pwd); export SHIP_CHECK_DIR; exec node - "$@" < "$0"
// ^ a sh/node polyglot: sh runs the line above, node reads this file from stdin (so no file extension or
//   package.json "type" can change how it loads) and sees that line as a string and a comment.
//
// ship-check.sh — the conditions of /cohorte-ship, checked from files instead of prose.
//
//   ship-check.sh <feature_id> [--json] [--confirmed verify,dod] [--no-stamp]
//
// Run from the feature's checkout (any subfolder). Every condition is read from disk:
//
//   spec         specs/<id>.md exists, its status is not merged/abandoned
//   branch       HEAD is on <prefix><id> (vcs.patch_branch_prefix for `kind: patch`, else
//                vcs.feature_branch_prefix), never the default branch
//   verdict      specs/reports/<id>.verdict.json: verdict SHIP, no `aborted`, `unreviewed` = [],
//                severity.HIGH = severity.MEDIUM = 0
//   stamp        the spec front-matter carries reviewed_base and reviewed_digest
//   freshness    feature-diff.sh --base <reviewed_base> --digest = reviewed_digest (the release note
//                file of release_notes, written after the review, is left out of the recomputation)
//   readiness    specs/reports/<id>.readiness.json: READY or RESERVATIONS (not for `kind: refactor`)
//   preflight    .claude/preflight.ok carries the content digest of this tree (the preflight ran green
//                on exactly this code) — skipped when gate-config.json turns the preflight off
//   rollback     verify-run.sh rollback-check: `migrations: true` needs a filled ## Rollback
//   verify       when the runtime gate is configured: specs/reports/<id>.verify.json is not FAIL; a PASS
//                whose digest is not reviewed_digest, SKIPPED or absent needs `--confirmed verify`
//   dod          every Acceptance criteria / DoD item ticked, or `--confirmed dod`
//
// `--confirmed` records that the HUMAN answered /cohorte-ship's question ("not verified at runtime —
// ship anyway?", "ship with open DoD items?"). It is the lead's to pass, on a yes it heard — never a
// way around a refusal.
//
// On success it writes <checkout>/.claude/ship.ok — `<epoch> <id> <branch> <tree digest>`, the digest
// preflight.sh computes (`.claude` and `specs` left out) — which the gate (.claude/hooks/cohorte-gate.py)
// checks before a `git push` / `gh pr create` of a branch with a spec: the pushed commit's tree must be
// the tree that passed. Local, gitignored, like preflight.ok. `--no-stamp` checks without writing it.
//
// Exit: 0 every condition holds · 1 a condition fails · 3 only human confirmations are missing (re-run
// with --confirmed after asking) · 2 usage or not a git checkout. `--json` prints
// {"schema":"cohorte.ship-check/1", id, ok, exit, branch, checks:[{name, status, detail}], missing:[…],
// stamp} — status is pass | fail | confirm | skip.

'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const SCHEMA = 'cohorte.ship-check/1';
const HERE = process.env.SHIP_CHECK_DIR || process.cwd();

function usage(msg) {
  if (msg) process.stderr.write(`ship-check: ${msg}\n`);
  process.stderr.write('usage: ship-check.sh <feature_id> [--json] [--confirmed verify,dod] [--no-stamp]\n');
  process.exit(2);
}

const argv = process.argv.slice(2);
let id = null, json = false, stamp = true;
const confirmed = new Set();
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--json') json = true;
  else if (a === '--no-stamp') stamp = false;
  else if (a === '--confirmed' || a.startsWith('--confirmed=')) {
    const v = a.includes('=') ? a.slice(a.indexOf('=') + 1) : argv[++i];
    if (!v) usage('--confirmed needs a list (verify,dod)');
    for (const c of v.split(',').map((s) => s.trim()).filter(Boolean)) {
      if (!['verify', 'dod'].includes(c)) usage(`--confirmed takes verify and/or dod, not ${c}`);
      confirmed.add(c);
    }
  } else if (a === '-h' || a === '--help') usage();
  else if (a.startsWith('-')) usage(`unknown flag ${a}`);
  else if (id === null) id = a;
  else usage(`unexpected argument ${a}`);
}
if (!id) usage();
if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) usage(`not a feature id: ${id}`);

const git = (args, opts = {}) => {
  const r = spawnSync('git', args, { cwd: opts.cwd || top, encoding: 'utf8', env: { ...process.env, ...(opts.env || {}), GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' } });
  return { status: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
};
let top = process.cwd();
const t = git(['rev-parse', '--show-toplevel'], { cwd: process.cwd() });
if (t.status !== 0) { process.stderr.write('ship-check: not inside a git work tree\n'); process.exit(2); }
top = t.out;
const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir']).out;
const mainCheckout = common && path.basename(common) === '.git' ? path.dirname(common) : top;

const readText = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const readJson = (p) => { const s = readText(p); if (s === null) return undefined; try { return JSON.parse(s); } catch { return null; } };
const firstFile = (rel) => [top, mainCheckout].map((d) => path.join(d, rel)).find((p) => fs.existsSync(p)) || null;

const checks = [];
const add = (name, status, detail) => checks.push({ name, status, detail });

// ── the spec and its front-matter ────────────────────────────────────────────
const specPath = path.join(top, 'specs', `${id}.md`);
const specText = readText(specPath);
const fm = {};
if (specText !== null) {
  const lines = specText.replace(/\r/g, '').split('\n');
  if (lines[0] === '---') {
    for (let i = 1; i < lines.length && lines[i] !== '---'; i++) {
      const m = /^([A-Za-z_][\w-]*):\s*(.*?)\s*(#.*)?$/.exec(lines[i]);
      if (m) fm[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}
if (specText === null) add('spec', 'fail', `specs/${id}.md not found in ${top}`);
else if (['merged', 'abandoned'].includes(fm.status)) add('spec', 'fail', `the spec is ${fm.status} — nothing to ship`);
else add('spec', 'pass', `specs/${id}.md (status: ${fm.status || 'none'})`);

const profile = readJson(path.join(mainCheckout, '.claude', 'profile.json')) ?? readJson(path.join(top, '.claude', 'profile.json')) ?? null;
const P = (p, dflt) => p.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), profile) ?? dflt;
const usable = (v) => typeof v === 'string' && v.trim() && !v.trim().startsWith('<') ? v.trim() : null;

// ── the branch ───────────────────────────────────────────────────────────────
const branch = git(['symbolic-ref', '-q', '--short', 'HEAD']).out || null;
const defaultBranch = usable(P('vcs.default_branch')) || 'main';
const prefix = fm.kind === 'patch' ? (usable(P('vcs.patch_branch_prefix')) || 'fix/') : usable(P('vcs.feature_branch_prefix'));
if (!branch) add('branch', 'fail', 'HEAD is detached — check out the feature branch');
else if (branch === defaultBranch || ['main', 'master'].includes(branch)) add('branch', 'fail', `on the default branch \`${branch}\` — a feature ships from its own branch`);
else if (prefix && branch !== `${prefix}${id}`) add('branch', 'fail', `on \`${branch}\`, expected \`${prefix}${id}\``);
else if (!prefix && branch.split('/').pop() !== id) add('branch', 'fail', `on \`${branch}\`, which does not name \`${id}\``);
else add('branch', 'pass', branch);

// ── the review verdict ───────────────────────────────────────────────────────
const verdictRel = `specs/reports/${id}.verdict.json`;
const verdict = readJson(path.join(top, verdictRel));
if (verdict === undefined) add('verdict', 'fail', `${verdictRel} is absent — no review ran on this checkout (/cohorte-review ${id})`);
else if (verdict === null || typeof verdict !== 'object') add('verdict', 'fail', `${verdictRel} is not valid JSON`);
else {
  const sev = verdict.severity && typeof verdict.severity === 'object' ? verdict.severity : null;
  const why = [];
  if (verdict.id !== undefined && verdict.id !== id) why.push(`it is the verdict of \`${verdict.id}\``);
  if (verdict.aborted) why.push(`the review aborted (${verdict.aborted})`);
  if (verdict.verdict !== 'SHIP') why.push(`verdict is ${JSON.stringify(verdict.verdict)}, not SHIP`);
  if (!Array.isArray(verdict.unreviewed)) why.push('`unreviewed` is missing');
  else if (verdict.unreviewed.length) why.push(`surfaces left unreviewed: ${verdict.unreviewed.join(', ')}`);
  if (!sev) why.push('`severity` is missing');
  else {
    if (Number(sev.HIGH || 0) !== 0) why.push(`${sev.HIGH} HIGH finding(s)`);
    if (Number(sev.MEDIUM || 0) !== 0) why.push(`${sev.MEDIUM} MEDIUM finding(s)`);
  }
  if (why.length) add('verdict', 'fail', `${why.join('; ')} — /cohorte-fix ${id}, then /cohorte-review ${id}`);
  else add('verdict', 'pass', 'SHIP, nothing unreviewed, no HIGH/MEDIUM');
}

// The release note /cohorte-ship §2b writes AFTER the review and the preflight: left out of what they certified.
const noteExcludes = [];
if (P('release_notes.enabled') === true && usable(P('release_notes.dir'))) {
  const fn = (usable(P('release_notes.filename')) || '<feature_id>.md').replace(/<feature_id>/g, id);
  noteExcludes.push(path.posix.join(P('release_notes.dir').replace(/\\/g, '/'), fn));
}

// ── the review stamp and its freshness ───────────────────────────────────────
const rBase = fm.reviewed_base, rDigest = fm.reviewed_digest;
if (!rBase || !rDigest) {
  add('stamp', 'fail', 'the spec carries no reviewed_base/reviewed_digest — the review did not certify this code');
  add('freshness', 'skip', 'no review stamp to compare with');
} else {
  add('stamp', 'pass', `reviewed_base ${rBase.slice(0, 12)}, reviewed_digest ${rDigest}`);
  const fd = path.join(HERE, 'feature-diff.sh');
  const spec = ['.', ...noteExcludes.map((n) => `:(exclude)${n}`)];
  const r = spawnSync('sh', [fd, '--base', rBase, '--digest', '--', ...spec], { cwd: top, encoding: 'utf8' });
  const now = (r.stdout || '').trim();
  if (r.status !== 0 || !now) add('freshness', 'fail', `feature-diff.sh could not recompute the digest (exit ${r.status}): ${(r.stderr || '').trim().split('\n').pop()}`);
  else if (now !== rDigest) add('freshness', 'fail', `the code changed since the review (digest ${now}, reviewed ${rDigest}) — the verdict is stale: /cohorte-review ${id}`);
  else add('freshness', 'pass', `digest ${now} = reviewed_digest`);
}

// ── readiness ────────────────────────────────────────────────────────────────
if (fm.kind === 'refactor') add('readiness', 'skip', 'a refactor spec has no readiness gate');
else {
  const rd = readJson(path.join(top, 'specs', 'reports', `${id}.readiness.json`));
  if (rd === undefined) add('readiness', 'fail', `specs/reports/${id}.readiness.json is absent — the build's readiness gate never ran (/cohorte-build ${id})`);
  else if (!rd || !['READY', 'RESERVATIONS'].includes(rd.verdict)) add('readiness', 'fail', `readiness verdict ${JSON.stringify(rd && rd.verdict)} — /cohorte-spec ${id}`);
  else add('readiness', 'pass', rd.verdict + (Array.isArray(rd.gaps) && rd.gaps.length ? ` (${rd.gaps.length} reservation(s))` : ''));
}

// ── the preflight stamp ──────────────────────────────────────────────────────
function treeDigest(rev, extra = []) {
  // The digest preflight.sh stamps (and gate.py checks): a git tree id, `.claude` and `specs` left out.
  // rev = null: the working tree (through a throwaway index); else that commit's tree.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cohorte-ship-'));
  const idx = path.join(dir, 'index');
  const env = { GIT_INDEX_FILE: idx };
  try {
    if (rev) {
      if (git(['read-tree', rev], { env }).status !== 0) return null;
    } else {
      const real = git(['rev-parse', '--path-format=absolute', '--git-path', 'index']).out;
      if (real && fs.existsSync(real)) {
        fs.copyFileSync(real, idx);
        const old = Date.now() / 1000 - 5;
        fs.utimesSync(idx, old, old);
      }
    }
    git(['rm', '--cached', '-r', '-q', '--ignore-unmatch', '--', '.claude', 'specs', ...extra], { env });
    if (!rev && git(['add', '-A', '--', '.', ':(exclude).claude', ':(exclude)specs', ...extra.map((e) => `:(exclude)${e}`)], { env }).status !== 0) return null;
    const w = git(['write-tree'], { env });
    return w.status === 0 && w.out ? w.out : null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const digestNow = treeDigest(null);
const gateCfg = readJson(path.join(mainCheckout, '.claude', 'gate-config.json')) || readJson(path.join(top, '.claude', 'gate-config.json')) || {};
if (gateCfg.preflight && gateCfg.preflight.enabled === false) add('preflight', 'skip', 'the preflight phase gate is off (gate-config.json)');
else {
  const stamps = [path.join(top, '.claude', 'preflight.ok'), path.join(mainCheckout, '.claude', 'preflight.ok')].filter((p, i, a) => a.indexOf(p) === i && fs.existsSync(p));
  const digests = stamps.map((p) => (readText(p) || '').trim().split(/\s+/)[2]).filter(Boolean);
  const preflightNow = noteExcludes.length ? treeDigest(null, noteExcludes) : digestNow;
  if (!stamps.length) add('preflight', 'fail', `no .claude/preflight.ok — the preflight never ran green here (/cohorte-review ${id} runs it)`);
  else if (!preflightNow) add('preflight', 'fail', 'the content digest of this tree could not be computed');
  else if (!digests.includes(preflightNow)) add('preflight', 'fail', 'the preflight stamp was made for other code (its digest is not this tree\'s) — re-run /cohorte-review');
  else add('preflight', 'pass', `stamp digest ${preflightNow.slice(0, 12)} = this tree${noteExcludes.length ? ' (release note aside)' : ''}`);
}

// ── migrations need a way back ───────────────────────────────────────────────
if (specText !== null) {
  const r = spawnSync('sh', [path.join(HERE, 'verify-run.sh'), 'rollback-check', specPath], { cwd: top, encoding: 'utf8' });
  if (r.status === 0) add('rollback', 'pass', (r.stdout || '').trim().split('\n').pop() || 'ok');
  else add('rollback', 'fail', `\`migrations: true\` with no filled ## Rollback — /cohorte-spec ${id} (${(r.stdout + r.stderr).trim().split('\n').pop()})`);
}

// ── the runtime gate ─────────────────────────────────────────────────────────
const cmd = (k) => usable(P(`commands.${k}`));
const verifyOn = P('verify.enabled') !== false && profile !== null
  && (cmd('smoke') || cmd('e2e') || (cmd('dev') && cmd('dev_ready')) || (fm.migrations === 'true' && cmd('migrate')));
if (!verifyOn) add('verify', 'skip', profile === null ? 'no .claude/profile.json — runtime gate not configured' : 'runtime gate not configured');
else {
  const v = readJson(path.join(top, 'specs', 'reports', `${id}.verify.json`));
  const ask = (why) => add('verify', confirmed.has('verify') ? 'pass' : 'confirm',
    `${why} — not verified at runtime${confirmed.has('verify') ? '; shipping confirmed by the human' : `: ask the human, or /cohorte-verify ${id}`}`);
  if (v && v.verdict === 'FAIL') add('verify', 'fail', `verify.json is FAIL (${(v.checks || []).filter((c) => c.status === 'FAIL').map((c) => c.name).join(', ') || v.reason || 'failed'}) — /cohorte-fix, then /cohorte-review and /cohorte-verify`);
  else if (v === undefined) ask('specs/reports/' + id + '.verify.json is absent');
  else if (!v) ask('verify.json is unreadable');
  else if (v.verdict === 'SKIPPED') ask('verify.json is SKIPPED');
  else if (v.verdict === 'PASS' && v.digest && v.digest === rDigest) add('verify', 'pass', 'PASS on the reviewed code');
  else ask(`verify.json is ${v.verdict} on other code (digest ${v.digest || 'none'})`);
}

// ── the DoD ──────────────────────────────────────────────────────────────────
if (specText !== null) {
  const lines = specText.replace(/\r/g, '').split('\n');
  let inside = false; const open = [];
  for (const l of lines) {
    if (/^#{1,3} /.test(l)) { inside = /acceptance criteria|definition of done|\bdod\b/i.test(l); continue; }
    if (inside && /^\s*[-*] \[ \]/.test(l)) open.push(l.replace(/^\s*[-*] \[ \]\s*/, '').slice(0, 80));
  }
  if (!open.length) add('dod', 'pass', 'every DoD item is ticked');
  else add('dod', confirmed.has('dod') ? 'pass' : 'confirm', `${open.length} open DoD item(s): ${open.slice(0, 3).join(' · ')}${open.length > 3 ? ' …' : ''}${confirmed.has('dod') ? ' — shipping confirmed by the human' : ' — ask the human'}`);
}

// ── verdict, stamp, output ───────────────────────────────────────────────────
const failed = checks.filter((c) => c.status === 'fail');
const toConfirm = checks.filter((c) => c.status === 'confirm');
const ok = !failed.length && !toConfirm.length;
const exit = failed.length ? 1 : toConfirm.length ? 3 : 0;
let stampInfo = null;
const stampPath = path.join(top, '.claude', 'ship.ok');
if (ok && stamp) {
  if (!digestNow) { add('stamp-write', 'fail', 'the tree digest could not be computed — no ship stamp written'); }
  else {
    fs.mkdirSync(path.dirname(stampPath), { recursive: true });
    fs.writeFileSync(stampPath, `${Math.floor(Date.now() / 1000)} ${id} ${branch} ${digestNow}\n`);
    stampInfo = { path: stampPath, digest: digestNow };
  }
} else if (!ok) {
  try { fs.rmSync(stampPath, { force: true }); } catch { /* a stale stamp must not survive a failed check */ }
}
const finalFailed = checks.filter((c) => c.status === 'fail');
const finalExit = finalFailed.length ? 1 : exit;
const missing = checks.filter((c) => c.status === 'fail' || c.status === 'confirm').map((c) => `${c.name}: ${c.detail}`);
if (json) {
  process.stdout.write(JSON.stringify({ schema: SCHEMA, id, ok: finalExit === 0, exit: finalExit, branch, checks, missing, stamp: stampInfo }, null, 2) + '\n');
} else {
  for (const c of checks) process.stdout.write(`${{ pass: '✓', fail: '✗', confirm: '?', skip: '·' }[c.status]} ${c.name.padEnd(10)} ${c.detail}\n`);
  process.stdout.write(finalExit === 0 ? `ship-check: OK — ${id} may ship (stamp ${stampInfo ? '.claude/ship.ok' : 'not written'})\n`
    : finalExit === 3 ? `ship-check: CONFIRM — ask the human about: ${toConfirm.map((c) => c.name).join(', ')}; on a yes, re-run with --confirmed ${toConfirm.map((c) => c.name).join(',')}\n`
      : `ship-check: FAIL — ${finalFailed.map((c) => c.name).join(', ')}\n`);
}
process.exit(finalExit);

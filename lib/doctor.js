'use strict';
// Programmatic port of the /cohorte-check checks (core/commands/cohorte-check.md), so
// `cohorte doctor` can report without a coding agent in the loop.
// Read-only: inspects files only. Checks that need a live process (MCP connectivity,
// git worktree state, DesignSync) are reported as `skip` with a note — the node server
// can't run them, and honest "not checked here" beats a false green.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { parseProfileBlock, profileJsonText } = require('./yaml');
const { versions } = require('./versions');
const identity = require('./identity');

// Shipped (non-surface) agent names, installed machine-wide. Never reported as stray surface agents.
const FIXED_AGENTS = new Set(['cohorte-review', 'cohorte-release', 'cohorte-profile-reader', 'cohorte-tracker-jira', 'implementer.template']);
const WORKFLOWS = ['cohorte-review.js', 'cohorte-audit.js'];
const GATE_FILE = path.join('.claude', 'hooks', 'cohorte-gate.py');
const PROFILE_JSON = path.join('.claude', 'profile.json');

// The spec lifecycle (profile/schema/spec-status.md).
const VALID_STATUS = ['draft', 'frozen', 'in-progress', 'in-review', 'shipped', 'merged', 'blocked', 'abandoned'];

// Artifacts the pipeline itself writes into specs/ that are NOT feature specs and have no
// front-matter status. `/cohorte-audit` writes specs/refactor-backlog.md by design, so scanning it
// as a spec made /cohorte-check warn about a file cohorte had just created — a false positive that
// fired in every project that had ever run /cohorte-audit. `_`-prefixed files (e.g. _template.md)
// are already skipped by the reader below.
const NON_SPEC_FILES = new Set(['refactor-backlog.md']);

const exists = p => { try { return fs.existsSync(p); } catch { return false; } };
const readText = p => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const readJson = p => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const isTrue = v => v === true;
const sameSet = (a, b) => {
  const A = new Set(a || []), B = new Set(b || []);
  if (A.size !== B.size) return false;
  for (const x of A) if (!B.has(x)) return false;
  return true;
};

// Paths are reported to a human looking at a repo: show them relative to it.
const rel = (projectRoot) => (p) => {
  const r = path.relative(projectRoot, p);
  return r && !r.startsWith('..') ? r : p;
};

function mk(id, label, status, detail, fix) {
  return fix ? { id, label, status, detail, fix } : { id, label, status, detail };
}

// --- individual checks -------------------------------------------------------

function checkCore(v, isProject) {
  if (v.installMode === 'none') {
    return mk('core', 'Core & pointer', 'bad', 'cohorte is not installed on this machine',
      'npm i -g @plica/cohorte && cohorte install');
  }
  if (isProject && v.pointer.present && v.pointer.core_version && v.pointer.core_version !== v.installedVersion) {
    return mk('core', 'Core & pointer', 'warn',
      `pointer says core ${v.pointer.core_version} but the installed core is ${v.installedVersion}`,
      'cohorte sync   (bumps .claude/pipeline.json — commit it)');
  }
  if (v.freshness === -1) {
    return mk('core', 'Core & pointer', 'warn',
      `core ${v.installedVersion} installed; npm latest is ${v.latest}`,
      'npm i -g @plica/cohorte@latest && cohorte update');
  }
  const tail = v.latest ? `, npm latest ${v.latest}` : '';
  return mk('core', 'Core & pointer', 'ok', `core ${v.installedVersion}${tail}`);
}

// A stored command that pipes into tail/head loses its exit status unless pipefail is set: the
// preflight and verify-run.sh set it, but an agent's own Bash call does not.
function maskedPipes(profile) {
  const out = [];
  const look = (where, v) => {
    if (typeof v === 'string' && /\|\s*(tail|head)\b/.test(v) && !/pipefail/.test(v)) out.push(where);
  };
  for (const [k, v] of Object.entries((profile && profile.commands) || {})) look(`commands.${k}`, v);
  for (const s of (profile && profile.surfaces) || []) {
    for (const k of ['test_cmd', 'test_quiet_cmd', 'lint_cmd', 'lint_quiet_cmd', 'typecheck_cmd', 'build_cmd']) look(`${s.key}.${k}`, s[k]);
  }
  return out;
}

function checkProfile(profile, hasPipelineMd) {
  if (!hasPipelineMd) {
    return mk('profile', 'Profile (PIPELINE.md)', 'bad', 'PIPELINE.md not found',
      '/cohorte-setup   (generate the project profile)');
  }
  if (!profile) {
    return mk('profile', 'Profile (PIPELINE.md)', 'bad',
      'PIPELINE.md present but its `yaml pipeline-profile` block is missing or unparseable',
      '/cohorte-setup   (or fix the fenced yaml block)');
  }
  const n = (profile.surfaces || []).length;
  const masked = maskedPipes(profile);
  if (masked.length) {
    return mk('profile', 'Profile (PIPELINE.md)', 'warn',
      `${masked.join(', ')} pipe(s) into tail/head without pipefail — an agent running it sees exit 0 on a red run`,
      'prefix it with `set -o pipefail; ` or use the runner\'s quiet flag (--reporter=dot, -q)');
  }
  return mk('profile', 'Profile (PIPELINE.md)', n ? 'ok' : 'warn',
    `${profile.name || 'unnamed'} · ${n} surface${n === 1 ? '' : 's'}`,
    n ? undefined : 'add at least one surface to §surfaces');
}

// `.claude/profile.json` is the parsed machine block agents read instead of the whole PIPELINE.md.
// The CONTENT decides freshness — compared byte for byte with what `cohorte sync` would write now,
// through the same serializer. Modification times alone cannot: git does not preserve them (a fresh
// clone can show the JSON "older" than PIPELINE.md while identical), and sync rightly leaves an
// identical file alone after a prose-only edit. mtime only names the likely cause of a mismatch.
function checkProfileJson(pipelineMd, projectRoot) {
  const want = pipelineMd != null ? profileJsonText(pipelineMd) : null;
  if (!want) return mk('profile-json', 'Profile cache (.claude/profile.json)', 'skip', 'no parseable profile block to cache');
  const file = path.join(projectRoot, PROFILE_JSON);
  const have = readText(file);
  if (have == null) {
    return mk('profile-json', 'Profile cache (.claude/profile.json)', 'warn',
      'missing — agents fall back to parsing PIPELINE.md themselves (slower, costlier)',
      'cohorte sync   (writes .claude/profile.json — commit it)');
  }
  // A Windows checkout with core.autocrlf rewrites line endings: that is not staleness.
  if (have.replace(/\r\n/g, '\n') !== want) {
    let older = false;
    try { older = fs.statSync(file).mtimeMs < fs.statSync(path.join(projectRoot, 'PIPELINE.md')).mtimeMs; } catch { /* unknown */ }
    return mk('profile-json', 'Profile cache (.claude/profile.json)', 'warn',
      older ? 'stale — PIPELINE.md was edited after the last sync; agents read the old machine block'
        : 'differs from a fresh parse of PIPELINE.md (hand-edited?) — agents read the wrong machine block',
      'cohorte sync   (regenerates .claude/profile.json — commit it)');
  }
  if (isTracked(projectRoot, PROFILE_JSON) === false) {
    return mk('profile-json', 'Profile cache (.claude/profile.json)', 'warn',
      'fresh, but not committed — teammates\' agents fall back to parsing PIPELINE.md',
      'git add .claude/profile.json && git commit');
  }
  return mk('profile-json', 'Profile cache (.claude/profile.json)', 'ok', 'matches PIPELINE.md');
}

function checkAgents(profile, projectRoot, globalDir) {
  if (!profile || !(profile.surfaces || []).length) {
    return mk('agents', 'Surfaces ↔ agents', 'skip', 'no surfaces to reconcile');
  }
  const agentsDir = path.join(projectRoot, '.claude', 'agents');
  const surfaceAgents = profile.surfaces.map(s => s.agent).filter(Boolean);
  const missing = surfaceAgents.filter(a => !exists(path.join(agentsDir, `${a}.md`)));
  let files = [];
  try { files = fs.readdirSync(agentsDir).filter(f => f.endsWith('.md')).map(f => f.slice(0, -3)); }
  catch { /* dir absent → handled by `missing` */ }
  const orphans = files.filter(f => !FIXED_AGENTS.has(f) && !surfaceAgents.includes(f));
  if (missing.length) {
    return mk('agents', 'Surfaces ↔ agents', 'bad',
      `surface(s) with no rendered agent in .claude/agents: ${missing.join(', ')}`,
      '/cohorte-update   (re-renders the surface agents)');
  }
  if (orphans.length) {
    return mk('agents', 'Surfaces ↔ agents', 'warn',
      `agent file(s) with no owning surface: ${orphans.join(', ')}`,
      'remove the stale agent file, or add its surface to PIPELINE.md');
  }
  return mk('agents', 'Surfaces ↔ agents', 'ok',
    `${surfaceAgents.length} surface agent(s) rendered in .claude/agents, no orphans`);
}

function checkGate(profile, projectRoot) {
  const stateDirs = [path.join(projectRoot, '.claude')];
  const gate = profile && profile.gate;
  if (!gate || (!gate.deny && !gate.ask && !gate.ask_on_default_branch && !gate.preflight)) {
    return mk('gate', 'Gate config', 'skip', 'no gate block in the profile');
  }
  const cfgPath = stateDirs.map(d => path.join(d, 'gate-config.json')).find(exists);
  const cfg = cfgPath ? readJson(cfgPath) : null;
  if (!cfg) {
    return mk('gate', 'Gate config', 'bad',
      `gate-config.json missing or unreadable (looked in ${stateDirs.map(rel(projectRoot)).join(', ')})`,
      '/cohorte-setup   (regenerate gate-config.json from the gate block)');
  }
  const drifted = [];
  if (!sameSet(cfg.deny, gate.deny)) drifted.push('deny');
  if (!sameSet(cfg.ask, gate.ask)) drifted.push('ask');
  if (!sameSet(cfg.ask_on_default_branch, gate.ask_on_default_branch)) drifted.push('ask_on_default_branch');
  if ((cfg.default_branch || 'main') !== (gate.default_branch || 'main')) drifted.push('default_branch');
  // The phase gate (1.3.0) lives in the same file: a profile that enables
  // gate.preflight with a pre-1.3.0 gate-config.json silently never fires it.
  const wantPf = gate.preflight || {};
  const havePf = (cfg.preflight && typeof cfg.preflight === 'object') ? cfg.preflight : {};
  if (!!wantPf.enabled !== !!havePf.enabled
      || !sameSet(wantPf.agents || ['cohorte-review'], havePf.agents || ['cohorte-review'])
      || Number(wantPf.max_age_minutes || 30) !== Number(havePf.max_age_minutes || 30)) {
    drifted.push('preflight');
  }
  if (drifted.length) {
    return mk('gate', 'Gate config', 'warn',
      `gate-config.json drifted from PIPELINE.md gate block (${drifted.join(', ')})`,
      `regenerate ${rel(projectRoot)(cfgPath)} to mirror the gate block`);
  }
  const branchGated = (gate.ask_on_default_branch || []).length;
  return mk('gate', 'Gate config', 'ok',
    `mirrors the profile (${(gate.deny || []).length} deny, ${(gate.ask || []).length} ask` +
    (branchGated ? `, ${branchGated} gated on ${gate.default_branch || 'main'}` : '') + ')');
}

// Local-only pipeline artifacts, under the project's `.claude` state dir. `preflight.ok` is the
// one that BREAKS things when versioned rather than merely being noise: the stamp names the tree
// it verified, committing it moves HEAD past that, and the committed copy then rides into every
// fresh clone and worktree — the phase gate either blocks a clean tree or greens one it never
// checked.
function localArtifacts(stateRels) {
  const out = [];
  for (const d of stateRels) {
    out.push({ path: `${d}/preflight.ok`, stamp: true,
      why: 'the phase-gate stamp — a versioned one breaks the gate in every clone and worktree' });
    out.push({ path: `${d}/pipeline-metrics.jsonl`,
      why: 'the per-dispatch metrics sink (local, append-only)' });
  }
  out.push({ path: 'specs/reports/',
    why: 'the /cohorte-review report buffer (derived, regenerated each run)' });
  return out;
}

// Does any .gitignore in play cover `rel`? Deliberately literal — it recognizes the exact
// path, its basename, a trailing-slash dir prefix and a `*.<ext>` glob, which is every form
// /cohorte-setup writes. Anything more clever would need a real gitignore engine.
function ignoreCovers(projectRoot, rel) {
  const base = rel.replace(/\/$/, '').split('/').pop();
  const ext = base.includes('.') ? '*' + base.slice(base.lastIndexOf('.')) : null;
  const files = [
    path.join(projectRoot, '.gitignore'),
    path.join(projectRoot, '.claude', '.gitignore'),
  ];
  for (const f of files) {
    const text = readText(f);
    if (!text) continue;
    for (let line of text.split('\n')) {
      line = line.trim();
      if (!line || line.startsWith('#')) continue;
      const p = line.replace(/^\/+/, '').replace(/\/+$/, '');
      if (!p) continue;
      if (p === rel.replace(/\/$/, '') || p === base || p === ext) return true;
      // A directory rule covers everything under it (`.claude/` ignores the stamp too).
      if (rel.startsWith(p + '/')) return true;
    }
  }
  return false;
}

function checkLocalArtifacts(projectRoot, stateRels) {
  const artifacts = localArtifacts(stateRels);
  const unignored = artifacts.filter(a => !ignoreCovers(projectRoot, a.path));
  if (!unignored.length) {
    return mk('artifacts', 'Local artifacts', 'ok',
      `${artifacts.length} local-only artifact path(s) all gitignored`);
  }
  const stamp = unignored.find(a => a.stamp);
  return mk('artifacts', 'Local artifacts', stamp ? 'bad' : 'warn',
    `not gitignored: ${unignored.map(a => a.path).join(', ')} — ${unignored[0].why}`,
    `add ${unignored.map(a => a.path).join(' + ')} to .gitignore`
    + (stamp ? `, then \`git rm --cached --ignore-unmatch ${stamp.path}\`` : ''));
}

// Our hook entries in one settings file: the project gate.
function gateEntries(settingsPath, isOurs) {
  const data = readJson(settingsPath);
  const list = data && data.hooks && Array.isArray(data.hooks.PreToolUse) ? data.hooks.PreToolUse : [];
  const out = [];
  for (const g of list) {
    for (const h of (g && Array.isArray(g.hooks) ? g.hooks : [])) {
      // Shell form keeps the whole line in `command`; exec form splits it into `command` + `args`.
      const line = [h && h.command, ...((h && Array.isArray(h.args)) ? h.args : [])].filter(Boolean).join(' ');
      if (h && isOurs(String(line).replace(/\\/g, '/'))) out.push({ matcher: String(g.matcher || ''), command: line });
    }
  }
  return out;
}

const matches = (matcher, name) => {
  if (!matcher || matcher === '*') return true;
  try { return new RegExp(`^(?:${matcher})$`).test(name); } catch { return false; }
};

function isTracked(projectRoot, rel) {
  const r = spawnSync('git', ['-C', projectRoot, 'ls-files', '--error-unmatch', '--', rel], { stdio: 'ignore' });
  return r.status === 0 ? true : r.status === 1 ? false : null;
}

function checkHooks(projectRoot) {
  const settingsPath = path.join(projectRoot, '.claude', 'settings.json');
  if (exists(settingsPath) && readJson(settingsPath) == null) {
    return mk('hooks', 'Gate hook', 'bad', '.claude/settings.json is not valid JSON — Claude Code ignores it, so no gate runs',
      'fix the JSON, then  cohorte sync');
  }
  const ours = gateEntries(settingsPath, c => c.includes('cohorte-gate.py'));
  const problems = [];
  let status = 'ok';
  const worst = (s) => { if (s === 'bad' || (s === 'warn' && status === 'ok')) status = s; };

  const shell = ours.filter(e => matches(e.matcher, 'Bash'));
  if (!shell.length) {
    worst('bad');
    problems.push('gate not registered in .claude/settings.json');
  } else {
    if (shell.length > 1) { worst('warn'); problems.push(`registered ${shell.length}× for Bash — it will double-prompt`); }
    if (!shell.some(e => matches(e.matcher, 'Agent'))) {
      worst('bad'); problems.push(`matcher "${shell[0].matcher}" does not cover Agent — the preflight phase gate never fires`);
    }
    if (!ours.some(e => matches(e.matcher, 'Write'))) { worst('warn'); problems.push('no Write|Edit registration — the gate files are not self-protected'); }
    const py = spawnSync('python3', ['-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 3)'], { stdio: 'ignore' });
    if (py.status !== 0) {
      worst('bad'); problems.push(py.status === 3 ? 'python3 is older than 3.9 — the gate cannot run'
        : 'python3 not found — the fail-closed gate refuses every Bash call');
    }
    if (!exists(path.join(projectRoot, GATE_FILE))) {
      worst('bad'); problems.push(`${GATE_FILE} is registered but missing — every Bash call is refused`);
    } else if (isTracked(projectRoot, GATE_FILE) === false) {
      worst('warn'); problems.push(`${GATE_FILE} is not committed — teammates get no gate`);
    }
  }

  if (problems.length) {
    const onlyUncommitted = problems.length === 1 && /not committed/.test(problems[0]);
    const blocked = problems.some((p) => /refuse|cannot run/.test(p));
    const fix = problems.some((p) => /python3/.test(p))
      ? 'install Python ≥ 3.9 as `python3` — until then Claude Code refuses every Bash call here'
      : blocked
        ? 'cohorte sync   — from a terminal, or `! cohorte sync` in Claude Code: inside a session every call is refused'
        : onlyUncommitted
      ? `git add ${GATE_FILE} .claude/settings.json && git commit`
        : 'cohorte sync   (copies and registers the project gate — then commit .claude/)';
    return mk('hooks', 'Gate hook', status, problems.join(' · '), fix);
  }
  return mk('hooks', 'Gate hook', 'ok', `registered once (${shell[0].matcher} + Write|Edit|MultiEdit|NotebookEdit), committed`);
}

// Claude Code ignores a project's permissions.allow until its folder is trusted (the dialog an
// interactive `claude` shows once). Under `claude -p` — CI, and tools such as francois that drive
// Claude Code headless — nothing ever shows that dialog, so every pipeline script and test command
// prompts (or is refused) instead of running. Hooks still run: the gate is unaffected. The answer
// lives on the user store (`<config>/.claude.json`, or `~/.claude.json` without CLAUDE_CONFIG_DIR),
// keyed by the git root and honoured from any ancestor folder.
function claudeUserStore(globalDir) {
  if (process.env.CLAUDE_CONFIG_DIR) return path.join(process.env.CLAUDE_CONFIG_DIR, '.claude.json');
  return path.join(require('os').homedir(), '.claude.json');
}

const realOr = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

// Trusted folders, as written and resolved (macOS: /var ⇄ /private/var, /tmp ⇄ /private/tmp).
function trustedBy(projects, dirs) {
  const trusted = new Map();
  for (const [k, node] of Object.entries(projects || {})) {
    if (node && node.hasTrustDialogAccepted === true) { trusted.set(path.resolve(k), k); trusted.set(realOr(k), k); }
  }
  for (const start of dirs) {
    for (let d = path.resolve(start); ; d = path.dirname(d)) {
      if (trusted.has(d)) return trusted.get(d);
      if (path.dirname(d) === d) break;
    }
  }
  return null;
}

function checkTrust(projectRoot, globalDir) {
  const store = readJson(claudeUserStore(globalDir));
  if (!store) return mk('trust', 'Folder trust', 'skip', 'no Claude Code user store found (never run on this machine?)');
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: projectRoot, encoding: 'utf8' });
  const root = top.status === 0 && top.stdout.trim() ? path.resolve(top.stdout.trim()) : path.resolve(projectRoot);
  const by = trustedBy(store.projects, [root, realOr(root), projectRoot]);
  if (by) {
    const self = [root, realOr(root), path.resolve(projectRoot)].some((d) => realOr(by) === realOr(d));
    return mk('trust', 'Folder trust', 'ok', self ? 'trusted' : `trusted through ${by}`);
  }
  const settings = readJson(path.join(projectRoot, '.claude', 'settings.json'));
  const n = (settings && settings.permissions && Array.isArray(settings.permissions.allow)) ? settings.permissions.allow.length : 0;
  return mk('trust', 'Folder trust', 'warn',
    `not trusted — under \`claude -p\` (CI, francois, scripts) Claude Code ignores the ${n} permissions.allow rule(s), so every pipeline script prompts or is refused (the gate itself still runs)`,
    `run \`claude\` once in ${root} (or a parent folder) and accept the trust dialog`);
}

// A feature's worktree is the same repository as its main checkout: when the developer trusted that checkout,
// trust the worktree too — Claude Code otherwise ignores its permissions.allow under `claude -p`, and the autopilot
// stalls on the first pipeline script. Never trusts a folder whose main checkout is not trusted. Returns whether
// it wrote. The user store is rewritten atomically, every other key kept.
function trustWorktree(worktree, mainRoot, globalDir) {
  if (checkTrust(worktree, globalDir).status !== 'warn') return false;
  if (checkTrust(mainRoot, globalDir).status !== 'ok') return false;
  const file = claudeUserStore(globalDir);
  const store = readJson(file);
  if (!store || typeof store !== 'object') return false;
  const projects = store.projects && typeof store.projects === 'object' ? store.projects : (store.projects = {});
  const key = path.resolve(worktree);
  projects[key] = { ...(projects[key] || {}), hasTrustDialogAccepted: true };
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2));
  fs.renameSync(tmp, file);
  return true;
}

function checkRetrieval(profile, projectRoot) {
  const provider = profile && profile.retrieval && profile.retrieval.provider;
  if (!provider || provider === 'none' || String(provider).startsWith('<')) {
    return mk('retrieval', 'Code retrieval', 'skip', 'provider: none');
  }
  // The profile alone isn't proof the provider was ever wired: /cohorte-setup
  // registers it at project scope in .mcp.json. Verify the entry exists on disk;
  // live connectivity still needs a session — note it, don't fake green.
  const mcp = readJson(path.join(projectRoot, '.mcp.json'));
  const servers = (mcp && mcp.mcpServers) || {};
  const wired = Object.keys(servers).some(k => k.toLowerCase().includes(String(provider).toLowerCase()));
  if (!wired) {
    return mk('retrieval', 'Code retrieval', 'warn',
      `profile says provider: ${provider} but .mcp.json has no matching server entry`,
      '/cohorte-setup or /cohorte-update   (re-wire the retrieval provider)');
  }
  return mk('retrieval', 'Code retrieval', 'ok',
    `provider: ${provider} — registered in .mcp.json (connectivity needs /cohorte-check in-session)`);
}

function checkDesign(profile, projectRoot) {
  const d = profile && profile.design;
  if (!d || !isTrue(d.enabled)) return mk('design', 'Design system', 'skip', 'design.enabled: false');
  const targets = [['ui_kit_path', d.ui_kit_path], ['tokens_path', d.tokens_path]];
  const missing = targets.filter(([, p]) => p && !exists(path.join(projectRoot, p))).map(([k]) => k);
  if (missing.length) {
    return mk('design', 'Design system', 'warn', `missing path(s): ${missing.join(', ')}`,
      'create the missing design paths or fix them in PIPELINE.md §design');
  }
  return mk('design', 'Design system', 'ok', `provider: ${d.provider} — DS paths present`);
}

function checkIsolation(profile, projectRoot) {
  const iso = profile && profile.isolation;
  if (!iso || !isTrue(iso.enabled)) return mk('isolation', 'Isolation', 'skip', 'isolation.enabled: false');
  const scripts = ['scripts/new-feature.sh', 'scripts/remove-feature.sh'];
  const problems = [];
  for (const rel of scripts) {
    const txt = readText(path.join(projectRoot, rel));
    if (txt == null) problems.push(`${rel} missing`);
    else if (/__[A-Z_]+__/.test(txt)) problems.push(`${rel} has unrendered __TOKEN__`);
  }
  if (problems.length) {
    return mk('isolation', 'Isolation', 'warn', problems.join('; '),
      '/cohorte-setup   (re-render the isolation scripts)');
  }
  return mk('isolation', 'Isolation', 'ok', 'feature scripts rendered (worktree state not checked here)');
}

// Workflows: audit runs only as a workflow, review has an opt-in variant. A machine without them still has the core cycle, so nothing here is ever 'bad'.
// Claude Code itself: the flow engine drives it through `claude -p --output-format stream-json` (engine/src/runs.ts),
// a protocol no one guarantees. CLAUDE_MIN is the floor every command needs; CLAUDE_CHECKED is the release the
// protocol was last checked against (scripts/ci/claude-contract.mjs) — newer is a warn, not a failure.
const CLAUDE_MIN = '2.1.154';
const CLAUDE_CHECKED = '2.1.345';
function checkClaude() {
  const bin = process.env.COHORTE_CLAUDE_BIN || 'claude';
  const r = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 10000 });
  const m = r.status === 0 && String(r.stdout).match(/(\d+\.\d+\.\d+)/);
  if (!m) return mk('claude', 'Claude Code', 'warn', `\`${bin} --version\` did not answer — the autopilot cannot run without it`, 'install Claude Code and put `claude` on PATH');
  const v = m[1];
  const cmp = (a, b) => { const x = a.split('.').map(Number); const y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1; return 0; };
  if (cmp(v, CLAUDE_MIN) < 0) return mk('claude', 'Claude Code', 'bad', `${v} is older than ${CLAUDE_MIN}, the version cohorte needs`, 'update Claude Code');
  if (cmp(v, CLAUDE_CHECKED) > 0) return mk('claude', 'Claude Code', 'warn', `${v} is newer than ${CLAUDE_CHECKED}, the last version the autopilot's protocol was checked against`,
    'COHORTE_CONTRACT_CONFIRM=yes node <cohorte>/scripts/ci/claude-contract.mjs   (a few cents) — or ignore until a run misbehaves');
  return mk('claude', 'Claude Code', 'ok', `${v} (protocol checked up to ${CLAUDE_CHECKED})`);
}

function checkWorkflows(globalDir, installMode) {
  if (installMode === 'none') return mk('workflows', 'Workflows', 'skip', 'no core installed');
  const dir = path.join(globalDir, 'workflows');
  const missing = WORKFLOWS.filter(s => !exists(path.join(dir, s)));
  if (missing.length) {
    return mk('workflows', 'Workflows', 'warn', `missing script(s) in ~/.claude/workflows: ${missing.join(', ')}`,
      'cohorte update');
  }
  if (!exists(path.join(globalDir, 'agents', 'cohorte-profile-reader.md'))) {
    return mk('workflows', 'Workflows', 'warn',
      'scripts present but the cohorte-profile-reader agent (their phase 0) is missing', 'cohorte update');
  }
  return mk('workflows', 'Workflows', 'ok',
    'scripts + cohorte-profile-reader installed — /cohorte-audit needs Claude Code ≥ 2.1.154 with ' +
    'workflows enabled (run /cohorte-check in-session to check the live half)');
}

function scanSpecs(projectRoot) {
  const dir = path.join(projectRoot, 'specs');
  const specs = [];
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => f.endsWith('.md') && !f.startsWith('_') && !NON_SPEC_FILES.has(f)); }
  catch { return specs; }
  for (const f of files) {
    const txt = readText(path.join(dir, f)) || '';
    const fm = txt.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    const body = fm ? fm[1] : '';
    const get = k => { const m = body.match(new RegExp(`^${k}:\\s*(.*)$`, 'm')); return m ? m[1].trim() : null; };
    const status = get('status');
    specs.push({
      file: f,
      id: get('feature_id') || f.replace(/\.md$/, ''),
      title: get('title'),
      status: status ? status.split('#')[0].trim() : null,
      branch: get('branch'),
    });
  }
  return specs;
}

// The author every commit in this repo would carry. Unset, git invents `<os user>@<hostname>` (enzo@Mac.lan): the
// commit lands, the code host cannot link it to an account, and the fix is a history rewrite + force-push.
function checkIdentity(projectRoot, offline) {
  const inRepo = spawnSync('git', ['-C', projectRoot, 'rev-parse', '--git-dir'], { stdio: 'ignore' }).status === 0;
  if (!inRepo) return mk('identity', 'Git identity', 'skip', 'not a git repository');
  const id = identity.readIdentity(projectRoot);
  if (id.status === 'ok') {
    return mk('identity', 'Git identity', 'ok', `${id.name} <${id.email}>${id.emailOrigin ? ` (from ${id.emailOrigin})` : ''}`);
  }
  const gh = offline ? null : identity.githubIdentity(projectRoot);
  const fix = gh ? `${identity.fixCommand(gh.name, gh.email)}   (your GitHub identity, this repo only)`
    : `${identity.fixCommand(id.name || 'Your Name', 'you@example.com')}   (this repo only — the email your code host knows)`;
  return mk('identity', 'Git identity', id.status === 'missing' ? 'bad' : 'warn',
    `${id.reason}${id.effective ? ` — commits would be authored "${id.effective}"` : ''}`, fix);
}

function checkSpecs(specs) {
  if (!specs.length) return mk('specs', 'Specs', 'skip', 'no specs yet');
  const bad = specs.filter(s => !VALID_STATUS.includes(s.status));
  const counts = {};
  for (const s of specs) counts[s.status || '?'] = (counts[s.status || '?'] || 0) + 1;
  const summary = VALID_STATUS.filter(st => counts[st]).map(st => `${counts[st]} ${st}`).join(', ');
  if (bad.length) {
    return mk('specs', 'Specs', 'warn',
      `invalid status in: ${bad.map(s => s.file).join(', ')}`,
      `set status to one of: ${VALID_STATUS.join(' · ')}`);
  }
  return mk('specs', 'Specs', 'ok', `${specs.length} spec(s) — ${summary}`);
}

// --- orchestrator ------------------------------------------------------------

async function state({ projectRoot, globalDir, cliVersion, offline }) {
  const v = await versions({ projectRoot, globalDir, cliVersion, offline });

  const pipelineMd = readText(path.join(projectRoot, 'PIPELINE.md'));
  const profile = pipelineMd ? parseProfileBlock(pipelineMd) : null;
  const specs = scanSpecs(projectRoot);
  const isProject = pipelineMd != null || v.pointer.present;

  const checks = [
    checkCore(v, isProject),
    checkProfile(profile, pipelineMd != null),
    checkProfileJson(pipelineMd, projectRoot),
    checkAgents(profile, projectRoot, globalDir),
    checkGate(profile, projectRoot),
    checkLocalArtifacts(projectRoot, ['.claude']),
    isProject ? checkHooks(projectRoot)
      : mk('hooks', 'Gate hook', 'skip', 'not a cohorte project yet (no PIPELINE.md / .claude/pipeline.json)'),
    isProject ? checkTrust(projectRoot, globalDir)
      : mk('trust', 'Folder trust', 'skip', 'not a cohorte project yet'),
    checkRetrieval(profile, projectRoot),
    checkDesign(profile, projectRoot),
    checkIsolation(profile, projectRoot),
    checkWorkflows(globalDir, v.installMode),
    offline ? mk('claude', 'Claude Code', 'skip', 'offline') : checkClaude(),
    checkIdentity(projectRoot, offline),
    checkSpecs(specs),
  ];

  const summary = { ok: 0, warn: 0, bad: 0, skip: 0 };
  for (const c of checks) summary[c.status]++;

  return {
    project: projectRoot,
    runtimes: v.installMode === 'none' ? [] : [{ id: 'claude', label: 'Claude Code', scope: 'global',
      capabilities: { subagents: true, hooks: true, workflows: true }, legacy: false }],
    versions: v,
    profile: profile ? {
      name: profile.name,
      one_liner: profile.one_liner,
      surfaces: (profile.surfaces || []).map(s => ({
        key: s.key, label: s.label, agent: s.agent, path: s.path,
        model: s.model, uses_design: s.uses_design, tools: s.tools,
      })),
    } : null,
    specs,
    checks,
    summary,
  };
}

module.exports = { state, scanSpecs, checkTrust, checkIdentity, trustWorktree };

'use strict';
// cohorte — the machine-wide install: commands, fixed agents, workflows and the generic core.
//
//   <globalDir> = ~/.claude (or $CLAUDE_CONFIG_DIR)
//     commands/cohorte-*.md          the slash commands
//     agents/cohorte-*.md            cohorte-review, cohorte-release, cohorte-profile-reader
//     workflows/cohorte-*.js         review / audit
//     cohorte/                       the generic core: pipeline/, templates/, hooks/gate.py, lib/{project,yaml}.js
//     cohorte/manifest.json          every file above, with the hash it was written with
//     cohorte.config.yaml            YOUR config (seeded once, never in the manifest)
//
// Ownership rules:
//   - nothing outside the manifest is ever deleted;
//   - a file we would overwrite that the user changed is backed up first;
//   - no hook is registered machine-wide — the gate lives in each project (lib/project.js);
//   - a settings.json that does not parse aborts the run instead of being reset.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const R = require('./render.js');
const { readJsonObject, ProjectError } = require('./project.js');

const pkgRoot = path.join(__dirname, '..');
const VERSION = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8')).version;
const MANIFEST = path.join('cohorte', 'manifest.json');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const readMaybe = (p) => { try { return fs.readFileSync(p); } catch { return null; } };
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
const toPosix = (p) => p.split(path.sep).join('/');

function walk(dir) {
  let out = [];
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name === '__pycache__' || e.name.endsWith('.pyc')) continue;
    const p = path.join(dir, e.name);
    out = e.isDirectory() ? out.concat(walk(p)) : out.concat([p]);
  }
  return out;
}

// Remove `dir` itself when empty — never anything inside it. For the user's shared dirs
// (commands/, agents/): an empty folder of theirs under them is not ours to delete.
function rmdirIfEmpty(dir) {
  try { if (!fs.readdirSync(dir).length) fs.rmdirSync(dir); } catch { /* absent or not empty */ }
}

function pruneEmpty(dir, stopAt) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) if (e.isDirectory()) pruneEmpty(path.join(dir, e.name), stopAt);
  if (dir === stopAt) return;
  try { if (!fs.readdirSync(dir).length) fs.rmdirSync(dir); } catch { /* not empty */ }
}

// --- what this version installs ------------------------------------------------
// rel path (under globalDir) → { content: Buffer|string, mode? }
function desiredFiles(globalDir) {
  const L = R.layout(globalDir);
  const files = new Map();
  const put = (rel, content, mode) => files.set(toPosix(rel), { content, mode });
  const core = path.join(pkgRoot, 'core');

  for (const f of fs.readdirSync(path.join(core, 'commands')).sort()) {
    if (!f.endsWith('.md')) continue;
    put(path.join('commands', f), R.renderCommand(fs.readFileSync(path.join(core, 'commands', f), 'utf8'), L));
  }
  for (const f of fs.readdirSync(path.join(core, 'agents')).sort()) {
    if (!f.endsWith('.md')) continue;
    const src = fs.readFileSync(path.join(core, 'agents', f), 'utf8');
    // The implementer is rendered per SURFACE later, by /cohorte-init-pipeline, into the
    // project's .claude/agents. Ship its rendered template, never an agent named after it.
    if (f.endsWith('.template.md')) put(path.join('cohorte', 'pipeline', f), R.renderAgent(src, L));
    else put(path.join('agents', f), R.renderAgent(src, L));
  }
  for (const f of fs.readdirSync(path.join(core, 'workflows')).sort()) {
    if (f.endsWith('.js')) put(path.join('workflows', `cohorte-${f}`), fs.readFileSync(path.join(core, 'workflows', f)));
  }
  put(path.join('cohorte', 'hooks', 'gate.py'), fs.readFileSync(path.join(core, 'hooks', 'gate.py')), 0o755);
  for (const f of walk(path.join(core, 'templates'))) {
    put(path.join('cohorte', 'templates', path.relative(path.join(core, 'templates'), f)), fs.readFileSync(f));
  }
  for (const f of ['PIPELINE.template.md', 'SCHEMA.md', 'cohorte.config.template.yaml']) {
    put(path.join('cohorte', 'pipeline', f), fs.readFileSync(path.join(pkgRoot, 'profile', f)));
  }
  // The rulebook, one file per topic: SCHEMA.md is only its index, and each prompt cites the
  // exact `<core>/pipeline/schema/<file>.md` it needs — so no command loads all of it.
  for (const f of fs.readdirSync(path.join(pkgRoot, 'profile', 'schema')).sort()) {
    if (f.endsWith('.md')) put(path.join('cohorte', 'pipeline', 'schema', f), fs.readFileSync(path.join(pkgRoot, 'profile', 'schema', f)));
  }
  // A `<x>.sh` with an `<x>.sh.template` sibling is rendered per project by
  // /cohorte-init-pipeline, so only the template ships; every other `.sh` is executable.
  const scripts = fs.readdirSync(path.join(pkgRoot, 'scripts'));
  for (const f of scripts.sort()) {
    const isTemplate = f.endsWith('.sh.template');
    const isShipped = f.endsWith('.sh') && !scripts.includes(`${f}.template`);
    if (!isTemplate && !isShipped) continue;
    put(path.join('cohorte', 'pipeline', 'scripts', f), fs.readFileSync(path.join(pkgRoot, 'scripts', f)),
      isShipped ? 0o755 : undefined);
  }
  put(path.join('cohorte', 'pipeline', 'CHANGELOG.md'), installedChangelog());
  put(path.join('cohorte', 'pipeline', 'VERSION'), VERSION + '\n');
  put(path.join('cohorte', 'lib', 'project.js'), fs.readFileSync(path.join(pkgRoot, 'lib', 'project.js')));
  // project.js requires its sibling yaml.js (lazily) to write .claude/profile.json.
  put(path.join('cohorte', 'lib', 'yaml.js'), fs.readFileSync(path.join(pkgRoot, 'lib', 'yaml.js')));
  // `node <core>/lib/project.js` must stay CommonJS even under a folder whose package.json says "type": "module".
  put(path.join('cohorte', 'lib', 'package.json'), '{ "type": "commonjs" }\n');
  return files;
}

// /cohorte-update-pipeline prints "What's new" from the installed changelog, between the old and the
// new version. Only the current major line is ever needed there, so the installed copy keeps its
// sections and points at the full history instead of shipping it into every machine's core.
function installedChangelog() {
  const full = fs.readFileSync(path.join(pkgRoot, 'CHANGELOG.md'), 'utf8');
  const major = VERSION.split('.')[0];
  const at = full.search(/^## \d+\.\d+\.\d+/m);
  const head = at === -1 ? full : full.slice(0, at);
  const sections = full.slice(at === -1 ? full.length : at).split(/^(?=## \d)/m);
  const keep = sections.filter((s) => s.startsWith(`## ${major}.`));
  return head + keep.join('') + `\n---\n\nOlder releases: https://github.com/plica-app/cohorte/blob/main/CHANGELOG.md\n`;
}

function readManifest(globalDir) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(globalDir, MANIFEST), 'utf8'));
    return m && typeof m.files === 'object' ? m : { files: {} };
  } catch { return { files: {} }; }
}

// --- config ---------------------------------------------------------------------------
async function seedConfig(globalDir, { ask } = {}, report) {
  const cfg = path.join(globalDir, 'cohorte.config.yaml');
  if (fs.existsSync(cfg)) return;
  let t = fs.readFileSync(path.join(pkgRoot, 'profile', 'cohorte.config.template.yaml'), 'utf8');
  if (ask) {
    const vault = await ask('    · absolute path to your shared Obsidian vault for the kanban mirror (Enter to skip): ');
    if (vault) {
      t = t.split('\n').map((line) => {
        const i = line.indexOf('# cfg:vault_path');
        if (i === -1) return line;
        const m = line.slice(0, i).match(/^(\s*[\w.]+:\s*)/);
        return m ? `${m[1]}"${vault}"  ${line.slice(i)}` : line;
      }).join('\n');
    }
  }
  fs.mkdirSync(globalDir, { recursive: true });
  fs.writeFileSync(cfg, t);
  report.push(`seeded ${R.displayPath(cfg)}`);
}

// --- install / update ----------------------------------------------------------------
async function install(globalDir, opts = {}) {
  const report = [];
  const warnings = [];
  // Refuse before touching anything if the settings file we may have to edit is broken.
  const settingsPath = path.join(globalDir, 'settings.json');
  if (fs.existsSync(settingsPath)) readJsonObject(settingsPath);

  const old = readManifest(globalDir);
  const want = desiredFiles(globalDir);
  const backupDir = path.join(globalDir, 'cohorte', 'backup', stamp());
  const manifest = { version: VERSION, files: {} };
  let written = 0;

  // Every change below is journaled (path + previous bytes, or null when the file is new), so an
  // error half-way — a full disk, a path that is a directory, a permission — puts the tree back as
  // it was instead of leaving half a release next to the previous manifest.
  const journal = [];
  const remember = (dest, prev) => journal.push({ dest, prev });
  let removed = 0;
  try {
    for (const [rel, { content, mode }] of want) {
      const dest = path.join(globalDir, rel);
      const buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
      const cur = readMaybe(dest);
      const newHash = sha(buf);
      if (cur && sha(cur) !== newHash) {
        const known = old.files[rel];
        // Modified since we wrote it, or a file we never wrote that sits on our name.
        if (!known || known !== sha(cur)) {
          const to = path.join(backupDir, rel);
          fs.mkdirSync(path.dirname(to), { recursive: true });
          fs.copyFileSync(dest, to);
          warnings.push(`${rel} differed from what cohorte installed — your copy is saved in ${R.displayPath(to)}`);
        }
      }
      if (!cur || sha(cur) !== newHash) {
        remember(dest, cur);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, buf);
        written++;
      }
      if (mode && process.platform !== 'win32') { try { fs.chmodSync(dest, mode); } catch { /* optional */ } }
      manifest.files[rel] = newHash;
    }

    // Files the previous version installed and this one does not: delete them when they are
    // exactly as we wrote them, keep (and say so) when the user changed them.
    for (const [rel, hash] of Object.entries(old.files)) {
      if (want.has(rel)) continue;
      const dest = path.join(globalDir, rel);
      const cur = readMaybe(dest);
      if (!cur) continue;
      if (sha(cur) === hash) { remember(dest, cur); fs.rmSync(dest); removed++; }
      else warnings.push(`kept ${rel}: no longer shipped, but you modified it`);
    }

  } catch (e) {
    for (const { dest, prev } of journal.reverse()) {
      try {
        if (prev === null || prev === undefined) fs.rmSync(dest, { force: true });
        else { fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, prev); }
      } catch { /* best effort — keep restoring the rest */ }
    }
    for (const d of ['cohorte', 'workflows']) pruneEmpty(path.join(globalDir, d));
    for (const d of ['commands', 'agents']) rmdirIfEmpty(path.join(globalDir, d));
    throw new ProjectError(`install failed and was rolled back (${journal.length} change(s) undone): ${e.message}`);
  }
  for (const d of ['cohorte', 'workflows']) pruneEmpty(path.join(globalDir, d), path.join(globalDir, d));

  fs.mkdirSync(path.join(globalDir, 'cohorte'), { recursive: true });
  fs.writeFileSync(path.join(globalDir, MANIFEST), JSON.stringify(manifest, null, 2) + '\n');
  await seedConfig(globalDir, opts, report);

  report.unshift(`${old.version ? `updated ${old.version} → ${VERSION}` : `installed ${VERSION}`}: `
    + `${want.size} files (${written} written${removed ? `, ${removed} retired file(s) removed` : ''})`);
  return { report, warnings, version: VERSION, previous: old.version || null };
}

// --- uninstall ----------------------------------------------------------------------------
function uninstall(globalDir, { purge = false } = {}) {
  const report = [];
  const warnings = [];
  const settingsPath = path.join(globalDir, 'settings.json');
  if (fs.existsSync(settingsPath)) readJsonObject(settingsPath);
  const m = readManifest(globalDir);
  let removed = 0;
  for (const [rel, hash] of Object.entries(m.files)) {
    const dest = path.join(globalDir, rel);
    const cur = readMaybe(dest);
    if (!cur) continue;
    if (sha(cur) === hash) { fs.rmSync(dest); removed++; }
    else warnings.push(`kept ${rel}: you modified it`);
  }
  fs.rmSync(path.join(globalDir, MANIFEST), { force: true });
  pruneEmpty(path.join(globalDir, 'cohorte'));
  // Empty dirs install created (commands/, agents/, workflows/): harmless to remove, and left
  // behind they make an uninstall look incomplete.
  pruneEmpty(path.join(globalDir, 'workflows'));
  for (const d of ['commands', 'agents']) rmdirIfEmpty(path.join(globalDir, d));
  if (removed) report.push(`removed ${removed} installed file(s)`);
  if (fs.existsSync(path.join(globalDir, 'cohorte'))) {
    warnings.push(`${R.displayPath(path.join(globalDir, 'cohorte'))} still holds backups or files you changed — review and delete it yourself`);
  }
  const cfg = path.join(globalDir, 'cohorte.config.yaml');
  if (fs.existsSync(cfg)) {
    if (purge) { fs.rmSync(cfg); report.push(`removed ${R.displayPath(cfg)}`); }
    else report.push(`kept your config ${R.displayPath(cfg)} (--purge removes it)`);
  }
  return { report, warnings };
}

module.exports = { install, uninstall, desiredFiles, VERSION, ProjectError };

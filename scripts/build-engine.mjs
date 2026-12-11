#!/usr/bin/env node
// Builds the flow engine (engine/): installs its build tooling, then compiles engine/src and engine/shared (tsc)
// into engine/dist — the only part of engine/ that ships. Run by `npm run build:engine`, by `prepack`, and by CI.
// It stamps the build with a hash of its sources, so a checkout never runs a build older than its sources
// (lib/engine-build.js).
//
//   node scripts/build-engine.mjs [--no-install]

import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { join } from "node:path";

const dir = fileURLToPath(new URL("../engine", import.meta.url));
const win = process.platform === "win32";
const install = !process.argv.includes("--no-install") || !existsSync(join(dir, "node_modules"));

// A user-level `allow-scripts` setting reaches child npm processes as npm_config_allow_scripts, which npm
// (11.x) rejects for project-scoped installs — and it is no business of this build.
const env = { ...process.env };
for (const k of Object.keys(env)) if (/^npm_config_allow[-_]scripts$/i.test(k)) delete env[k];

const step = (args) => {
  const r = spawnSync(win ? "npm.cmd" : "npm", args, { cwd: dir, stdio: "inherit", env, shell: win });
  if (r.status !== 0) { console.error(`\nbuild-engine: \`npm ${args.join(" ")}\` failed (${r.status ?? r.error?.message})`); process.exit(r.status || 1); }
};

if (install) step(["ci", "--no-audit", "--no-fund"]);
step(["run", "build"]);
// what the flow verbs check before loading a checkout's build (lib/engine-build.js)
createRequire(import.meta.url)("../lib/engine-build.js").writeStamp(dir);

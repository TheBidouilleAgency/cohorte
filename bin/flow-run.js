'use strict';
// cohorte run <epic|ticket…> — the orchestrator: every ticket of an epic (or of a list), from take to merge.
//
//   1. The tickets: an epic's children (the tickets whose `parent` is the epic, rejected ones aside), or the ids given.
//      Their order is dependencyOrder (engine/shared/ticket-format.ts); a loop is refused, named (exit 1).
//   2. Each ticket is driven by the detached-drive machinery of bin/flow.js (`--detach`/`--driven`): `take` (worktree +
//      the lead frames it → CP1, which waits for the developer), then — once the developer approves — the autopilot in
//      a background process of its own. Nothing here re-implements a run: the orchestrator starts drives and answers.
//   3. Parallelism: at most --parallel N tickets in flight (default 2) — started and not shipped yet. A ticket starts
//      once every ticket it depends on is SHIPPED (its PR is open, or it is merged): a dependent is built on what its
//      dependency's branch will bring, without waiting for review. Merging follows the dependencies: a PR is offered
//      to merge only once everything it depends on is merged (done).
//   4. The developer is asked only what waits on them, grouped across the tickets: CP1 plans, CP2, CP3 (shipping),
//      the questions a run handed over (the decider settles the rest and traces it), a reply to the lead, a merge.
//      A question that only a terminal may answer (security, irreversible, cost, a permission) is driven here, in the
//      foreground, so it is asked on this terminal. With no terminal (a pipe, --no-interactive) nothing is asked: the
//      run starts what it can, waits for its drives to rest, then exits 2 (something waits on you) or 0 (all done).
//   5. The run's plan and progress: <data>/orchestrations/<project>/<key>.json (key = the epic id, or the ids given),
//      rewritten at every change — what `cohorte run --status [--json]` and `cohorte watch` show.
//   6. Tracker statuses: the flow already moves each ticket (framing, building, pr, done) in the local store; the run
//      adds `checkpoint` while a ticket rests at CP2/CP3, and hands every change to the remote provider when the
//      project has one (pushTrackerStatus — the hook a Jira/Linear provider plugs into).
//
//   --pause | --cancel | --resume apply to every ticket of the run (autopilot --pause|--cancel|--resume on each).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SHIPPED = ['pr', 'merging', 'closing', 'done'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } }
function writeJson(f, v) { fs.mkdirSync(path.dirname(f), { recursive: true }); const tmp = `${f}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(v, null, 2)); fs.renameSync(tmp, f); }

/** Where a project's runs are recorded. */
const dirOf = (eng, p) => path.join(eng.dataDir, 'orchestrations', p.id);
/** The file name of a run: the epic id, or the ticket ids given (hashed when long). */
function keyOf(ids, epic) {
  if (epic) return epic;
  const k = [...ids].sort().join('+');
  return k.length <= 100 ? k : `tickets-${crypto.createHash('sha1').update(k).digest('hex').slice(0, 12)}`;
}
/** The run most recently written in this project (for `--status` with no ids). */
function latest(eng, p) {
  const dir = dirOf(eng, p);
  let best = null;
  try {
    for (const n of fs.readdirSync(dir)) {
      if (!n.endsWith('.json')) continue;
      const m = fs.statSync(path.join(dir, n)).mtimeMs;
      if (!best || m > best.m) best = { m, file: path.join(dir, n) };
    }
  } catch { /* none yet */ }
  return best ? best.file : null;
}

/**
 * COH-24 — the remote tracker hook. The local store is already moved by the flow; when the
 * project has a remote provider (`flow.provider(projectId)`, a Jira/Linear mirror), the new status is pushed to it.
 * Never throws: the remote is a mirror, a failure is recorded on the run and retried at the next change.
 */
async function pushTrackerStatus(flow, p, ticket) {
  let provider = null;
  try { provider = typeof flow.provider === 'function' ? flow.provider(p.id) : null; } catch (e) { return { remote: false, error: String(e && e.message || e) }; }
  // a provider mirrors the local store (engine/src/providers.ts): only a remote one has anything to push
  if (!provider || !provider.capabilities || !provider.capabilities.remote) return { remote: false };
  try { await provider.push(ticket); return { remote: true }; } catch (e) { return { remote: true, error: String(e && e.message || e) }; }
}

/** The tickets of the run: an epic's children, or the ids given; their order, or the loop that forbids one. */
function resolve(flow, p, ids) {
  const tr = flow.tracker(flow.project(p.id));
  const { dependencyOrder, dependencyLoop } = require(path.join(__dirname, '..', 'engine', 'dist', 'shared', 'ticket-format.js'));
  let epic = null; let tickets = [];
  if (ids.length === 1 && tr.get(ids[0])?.type === 'epic') {
    epic = tr.get(ids[0]);
    tickets = tr.list().filter((t) => t.parent === epic.id && t.type !== 'epic' && t.status !== 'rejected');
    if (!tickets.length) throw new Error(`the epic ${epic.id} has no tickets (a ticket joins it with --parent ${epic.id})`);
  } else {
    for (const id of ids) {
      const t = tr.get(id);
      if (!t) throw new Error(`no ticket ${id} in ${p.root}`);
      if (t.type === 'epic') throw new Error(`${id} is an epic — run it alone (cohorte run ${id}) to drive its tickets`);
      tickets.push(t);
    }
  }
  const order = dependencyOrder(tickets);
  if (!order) {
    const loop = dependencyLoop(tickets) || [];
    const e = new Error(`these tickets depend on each other in a loop: ${loop.join(' → ')} — fix their depends_on first`);
    e.loop = loop;
    throw e;
  }
  const byId = new Map(tickets.map((t) => [t.id, t]));
  return { epic, tickets: order.map((id) => byId.get(id)) };
}

/** Where each ticket stands, from the features and drives on disk (the source of truth; the run file is a summary). */
function survey(h, plan) {
  const { eng, p, drives, history, restOf, parked, whatOf } = h;
  const { flow } = eng;
  const tr = flow.tracker(flow.project(p.id));
  const shippedTicket = (id) => {
    const t = tr.get(id); const f = flow.features.get(p.id, id);
    if (!t && !f) return true; // nothing on record to wait for
    return (t && ['pr', 'done'].includes(t.status)) || (f && SHIPPED.includes(f.phase));
  };
  const mergedTicket = (id) => {
    const t = tr.get(id); const f = flow.features.get(p.id, id);
    if (!t && !f) return true;
    return (t && t.status === 'done') || (f && f.phase === 'done');
  };
  const rows = []; const waits = [];
  for (const id of plan.order) {
    const t = tr.get(id);
    const f = flow.features.get(p.id, id);
    const prev = plan.tickets.find((x) => x.id === id) || {};
    const info = readJson(path.join(drives, `${id}.json`));
    const driveLive = !!info && history.alive(info.pid, info.start);
    const elsewhere = !!f && flow.drivenElsewhere(f) && !flow.lostDriver(f);
    const deps = (t?.dependsOn || prev.dependsOn || []);
    const row = { id, title: t ? t.title : prev.title || id, dependsOn: deps, status: t ? t.status : null, phase: f ? f.phase : null,
      checkpoint: f && f.checkpoint ? { kind: f.checkpoint.kind, reason: f.checkpoint.reason, ...(f.checkpoint.answerAt ? { answerAt: f.checkpoint.answerAt } : {}) } : null,
      pr: f && f.pr ? f.pr.url : (t && t.pr) || null, worktree: f ? f.worktree : null,
      drive: info ? { pid: info.pid, running: driveLive, log: info.log } : null,
      startedAt: prev.startedAt || null, startedTick: prev.startedTick ?? null, waitingOn: [], state: 'waiting', error: prev.error || null };
    if ((t && t.status === 'done') || (f && f.phase === 'done')) row.state = 'done';
    else if ((t && t.status === 'rejected') || (f && f.phase === 'abandoned')) row.state = 'abandoned';
    else if (!f) {
      row.waitingOn = deps.filter((d) => !shippedTicket(d));
      row.state = row.waitingOn.length ? 'waiting' : 'ready';
    } else if (driveLive || elsewhere || flow.active(p.id, id)) {
      row.state = 'running';
      // a question a background run handed over (the decider passed on it): asked here, answered through the store
      for (const [r, x] of parked(eng, p, id)) {
        if (x.kind !== 'question') continue; // a permission parks the feature at CP2 (answered in the foreground)
        waits.push({ kind: 'question', ticket: id, reason: whatOf(x), run: r.id, requestId: x.requestId, stage: r.meta.stage || r.meta.role, _r: r, _x: x });
      }
    } else if (SHIPPED.includes(f.phase)) {
      row.state = 'shipped';
      const notMerged = deps.filter((d) => !mergedTicket(d));
      row.waitingOn = notMerged;
      if (f.phase === 'pr' && !notMerged.length) waits.push({ kind: 'merge', ticket: id, reason: `the PR is open${row.pr ? ` (${row.pr})` : ''} — merge it?` });
    } else {
      const rest = restOf(f, flow);
      if (rest.code === 1) { row.state = 'failed'; row.error = rest.reason || row.error; } else if (rest.code === 2 || rest.code === 3) {
        row.state = 'you';
        waits.push({ kind: rest.waiting, ticket: id, reason: rest.reason || '', ...(rest.answerAt ? { answerAt: rest.answerAt } : {}) });
      } else row.state = rest.waiting === 'framing' ? 'you' : 'running';
    }
    rows.push(row);
  }
  return { rows, waits };
}

const publicWait = (w) => Object.fromEntries(Object.entries(w).filter(([k]) => !k.startsWith('_')));

/** What the run reports (`cohorte.run/1`): the plan, each ticket where it stands, what waits on the developer. */
function summary(plan, rows, waits) {
  const counts = {};
  for (const r of rows) counts[r.state] = (counts[r.state] || 0) + 1;
  return { key: plan.key, project: plan.project, epic: plan.epic, order: plan.order, parallel: plan.parallel, startedAt: plan.startedAt, updatedAt: plan.updatedAt,
    pid: plan.pid ?? null, running: plan.running === true, state: plan.state, counts, tickets: rows, waiting: waits.map(publicWait), events: plan.events.slice(-30),
    tracker: plan.tracker };
}

function human(s, drives) {
  const L = [`run ${s.key}${s.epic ? ` (epic ${s.epic.id} — ${s.epic.title})` : ''} · ${s.state}${s.running ? ` (pid ${s.pid})` : ''} · parallel ${s.parallel}`];
  for (const r of s.tickets) {
    const where = r.state === 'waiting' ? `waits for ${r.waitingOn.join(', ')} to ship`
      : r.state === 'shipped' && r.waitingOn.length ? `${r.phase} · merges after ${r.waitingOn.join(', ')}`
        : `${r.phase || '-'}${r.checkpoint ? ` · ${r.checkpoint.kind.toUpperCase()}` : ''}`;
    L.push(`  ${r.state.padEnd(9)} ${r.id.padEnd(32)} ${where}${r.pr ? ` · ${r.pr}` : ''}${r.error ? ` · ${r.error}` : ''}`);
  }
  if (s.waiting.length) L.push('', `Waiting on you (${s.waiting.length}):`, ...s.waiting.map((w) => `  ${w.kind.padEnd(8)} ${w.ticket}: ${w.reason}`));
  if (drives) L.push('', `logs: ${drives}/<ticket>.log · follow one: cohorte autopilot <ticket> --follow`);
  return L.join('\n');
}

/** The run verb. `h`: what bin/flow.js lends it (engine, project, output, asker, the drive helpers). */
async function runVerb(h) {
  const { pos, o, eng, p, out, ask, drives, history, detach } = h;
  const { flow } = eng;
  const quiet = { ...out, result: () => {} }; // a drive started from here prints its own line, never a JSON document

  // --status: read-only — the run named, or the latest one
  if (o.status === true || o.pause || o.cancel || o.resume) {
    let file = null;
    if (pos.length) {
      const k = pos.length === 1 ? pos[0] : keyOf(pos, null);
      file = path.join(dirOf(eng, p), `${k}.json`);
    } else file = latest(eng, p);
    const plan = file && readJson(file);
    if (!plan) throw new Error(pos.length ? `no run of ${pos.join(' ')} in ${p.root} — start it with: cohorte run ${pos.join(' ')}` : `no run in ${p.root} yet — cohorte run <epic|ticket…>`);
    plan.running = !!plan.pid && history.alive(plan.pid, plan.pidStart);
    if (!plan.running && plan.state === 'running') plan.state = 'stopped';
    if (o.status === true) {
      const { rows, waits } = survey(h, plan);
      const s = summary(plan, rows, waits);
      out.result('run', { run: s }, human(s, drives));
      return 0;
    }
    // --pause | --cancel | --resume: every ticket of the run
    const action = o.pause ? 'pause' : o.cancel ? 'cancel' : 'resume';
    if ([o.pause, o.cancel, o.resume].filter(Boolean).length > 1) throw new h.UsageError('one of --pause, --cancel, --resume');
    const applied = [];
    for (const id of plan.order) {
      const f = flow.features.get(p.id, id);
      if (!f) continue;
      if (action !== 'resume') {
        if (f.phase === 'autopilot' && flow.requestControl(p.id, id, action)) applied.push({ ticket: id, state: 'requested' });
        continue;
      }
      if (f.phase === 'autopilot' && flow.clearControl(p.id, id)) { applied.push({ ticket: id, state: 'withdrawn' }); continue; }
      if (f.checkpoint?.kind === 'cp2' && !f.checkpoint.answerAt) {
        const code = await detach({ args: ['checkpoint', id, 'continue', '--note', o.note || 'resumed with cohorte run --resume'], id, p, eng, out: quiet, drives, history });
        applied.push({ ticket: id, state: code === 0 ? 'resumed' : `exit ${code}` });
      }
    }
    if (!plan.paused && action === 'pause') plan.paused = true;
    if (action === 'resume') plan.paused = false;
    plan.events.push({ at: new Date().toISOString(), ticket: null, what: `${action}: ${applied.map((a) => `${a.ticket} ${a.state}`).join(', ') || 'nothing to apply'}` });
    writeJson(file, plan);
    const { rows, waits } = survey(h, plan);
    out.result('run', { action, applied, run: summary(plan, rows, waits) },
      `${action}: ${applied.length ? applied.map((a) => `${a.ticket} ${a.state}`).join(' · ') : 'no ticket of the run is in the autopilot'}`);
    return 0;
  }

  if (!pos.length) throw new h.UsageError('cohorte run <epic|ticket…> — an epic id, or ticket ids');
  const parallel = o.parallel === undefined ? 2 : Number(o.parallel);
  if (!Number.isInteger(parallel) || parallel < 1) throw new h.UsageError('--parallel takes a whole number ≥ 1');
  const { epic, tickets } = resolve(flow, p, pos);
  const key = keyOf(tickets.map((t) => t.id), epic && epic.id);
  const file = path.join(dirOf(eng, p), `${key}.json`);
  const prev = readJson(file);
  if (prev && prev.pid && prev.pid !== process.pid && history.alive(prev.pid, prev.pidStart)) {
    throw new Error(`this run is already being driven (pid ${prev.pid}) — cohorte run ${pos.join(' ')} --status`);
  }
  const now = () => new Date().toISOString();
  const plan = {
    key, project: { id: p.id, root: p.root }, epic: epic ? { id: epic.id, title: epic.title } : null,
    order: tickets.map((t) => t.id), parallel, startedAt: prev?.startedAt || now(), updatedAt: now(),
    pid: process.pid, pidStart: history.startOf(process.pid), state: 'running', paused: false, tick: prev?.tick || 0,
    tickets: tickets.map((t) => ({ ...(prev?.tickets || []).find((x) => x.id === t.id), id: t.id, title: t.title, dependsOn: t.dependsOn || [] })),
    events: prev?.events || [], tracker: prev?.tracker || { remote: false, pushed: {} },
  };
  const event = (ticket, what) => { plan.events.push({ at: now(), ticket, what }); if (plan.events.length > 200) plan.events.splice(0, plan.events.length - 200); out.line(`${ticket ? `${ticket}: ` : ''}${what}`); };
  event(null, `${prev ? 'resumed' : 'started'} — ${plan.order.length} ticket(s), in this order: ${plan.order.join(', ')} · parallel ${parallel}`);
  const save = (rows) => {
    plan.updatedAt = now();
    for (const r of rows) {
      const t = plan.tickets.find((x) => x.id === r.id);
      if (t) Object.assign(t, { state: r.state, phase: r.phase, status: r.status, startedAt: r.startedAt, startedTick: r.startedTick, error: r.error });
    }
    writeJson(file, plan);
  };

  // COH-24: a ticket resting at CP2/CP3 reads `checkpoint` on the board; every status change goes to the remote
  const syncStatuses = async (rows) => {
    const tr = flow.tracker(flow.project(p.id));
    for (const r of rows) {
      let t = tr.get(r.id);
      if (!t) continue;
      if (r.checkpoint && ['cp2', 'cp3'].includes(r.checkpoint.kind) && t.status === 'building') {
        t = tr.update(t.id, { status: 'checkpoint' });
        void tr.move(t);
        r.status = 'checkpoint';
      }
      if (plan.tracker.pushed[t.id] !== t.status) {
        const res = await pushTrackerStatus(flow, p, t);
        plan.tracker.remote = res.remote;
        if (res.error) plan.tracker.error = `${t.id}: ${res.error}`;
        else { plan.tracker.pushed[t.id] = t.status; if (res.remote) delete plan.tracker.error; }
      }
    }
  };

  const seen = new Map(); // ticket → last state, for the event log
  let stop = false; let code = 0;
  const onInt = () => { if (stop) process.exit(130); stop = true; out.line('\n(stopping the run — its drives go on in the background; Ctrl-C again to quit at once)'); };
  process.on('SIGINT', onInt); process.on('SIGTERM', onInt);
  try {
    for (;;) {
      plan.tick++;
      let { rows, waits } = survey(h, plan);
      // start what may start, in the dependency order, within the parallelism
      const inFlight = rows.filter((r) => ['running', 'you'].includes(r.state)).length;
      let room = plan.paused ? 0 : parallel - inFlight;
      for (const r of rows) {
        if (room <= 0 || stop) break;
        if (r.state !== 'ready') continue;
        room--;
        r.startedAt = now(); r.startedTick = plan.tick;
        event(r.id, 'take — worktree, then the lead frames it (CP1 waits for you)');
        const t = plan.tickets.find((x) => x.id === r.id); Object.assign(t, { startedAt: r.startedAt, startedTick: r.startedTick });
        writeJson(file, plan);
        try {
          const c = await detach({ args: ['take', r.id], id: r.id, p, eng, out: quiet, drives, history });
          if (c === 1) { t.error = r.error = `take failed — see ${path.join(drives, `${r.id}.log`)}`; event(r.id, r.error); }
        } catch (e) { t.error = r.error = e.message; event(r.id, `take refused: ${e.message}`); }
      }
      ({ rows, waits } = survey(h, plan));
      for (const r of rows) { if (seen.get(r.id) !== `${r.state}|${r.phase}|${r.checkpoint?.kind || ''}`) { if (seen.has(r.id)) event(r.id, `${r.state}${r.phase ? ` · ${r.phase}` : ''}${r.checkpoint ? ` · ${r.checkpoint.kind.toUpperCase()}` : ''}`); seen.set(r.id, `${r.state}|${r.phase}|${r.checkpoint?.kind || ''}`); } }
      await syncStatuses(rows);
      const allEnded = rows.every((r) => ['done', 'abandoned'].includes(r.state));
      // a ready ticket keeps the run busy only while there is room for it (else it waits on what is in flight)
      const flying = rows.filter((r) => ['running', 'you'].includes(r.state)).length;
      const busy = rows.some((r) => r.state === 'running') || (rows.some((r) => r.state === 'ready') && !plan.paused && flying < parallel);
      plan.state = allEnded ? 'done' : waits.length && !busy ? 'waiting' : 'running';
      save(rows);
      if (allEnded) { code = 0; break; }
      if (stop) { code = 130; break; }

      if (waits.length && ask.interactive) {
        out.line(`\n${waits.length} thing(s) wait on you:`);
        for (const w of waits) out.line(`  ${w.kind.padEnd(8)} ${w.ticket}: ${w.reason}`);
        for (const w of waits) { if (stop) break; await answer(h, w, { quiet, event }); }
        continue;
      }
      if (!busy) {
        // nothing more moves without the developer (or everything that could start is blocked by a failure)
        if (!ask.interactive) { code = waits.length || rows.some((r) => r.state === 'you') ? 2 : rows.some((r) => r.state === 'failed') ? 1 : 2; break; }
        if (!waits.length) { code = rows.some((r) => r.state === 'failed') ? 1 : 2; break; }
      }
      await sleep(500);
    }
  } finally {
    process.removeListener('SIGINT', onInt); process.removeListener('SIGTERM', onInt);
    plan.pid = null;
    if (plan.state === 'running') plan.state = 'stopped';
    const { rows, waits } = survey(h, plan);
    save(rows);
    const s = summary(plan, rows, waits);
    out.result('run', { run: s, exit: code }, `\n${human(s, drives)}`);
  }
  return code;
}

/** One thing that waits on the developer, asked here; applied through the same paths as the single-ticket verbs. */
async function answer(h, w, { quiet, event }) {
  const { eng, p, out, ask, drives, history, detach, drive, confirm, ctx } = h;
  const { flow } = eng;
  const id = w.ticket;
  const f = flow.features.get(p.id, id);
  if (!f) return;
  const bg = (args) => detach({ args, id, p, eng, out: quiet, drives, history });
  try {
    if (w.kind === 'question') {
      const a = await ask.pending(w._r, w._x, new Promise((res) => { const t = setInterval(() => { if (!h.parked(eng, p, id).some(([, y]) => y.requestId === w._x.requestId)) { clearInterval(t); res('changed'); } }, 300); t.unref(); }));
      if (!a || a.cancelled) return;
      eng.runs.respond(w._r, w._x.requestId, a.behavior, a.answers);
      event(id, `answered (${w.stage}): ${w.reason}`);
      return;
    }
    if (w.kind === 'lead') {
      out.prompt(`\n? ${id} — the lead waits for your reply (${w.reason})\n  your reply (empty: later): `);
      const l = await h.reader.next();
      if (!l || !l.trim()) return;
      await bg(['lead', id, '--note', l.trim()]);
      event(id, 'replied to the lead');
      return;
    }
    if (w.kind === 'merge') {
      out.prompt(`\n? ${id} — ${w.reason} [merge/later]: `);
      const l = await h.reader.next();
      if (!l || !/^m(erge)?$/i.test(l.trim())) return;
      await confirm(`Merge the PR of ${id}`);
      flow.merge(p.id, id, { defer: true });
      await bg(['autopilot', id]);
      event(id, 'merging');
      return;
    }
    if (w.kind === 'lost') { await bg(['autopilot', id]); event(id, 'its driver died — resumed'); return; }
    if (!f.checkpoint) return;
    out.line(`\n— ${id}: ${f.title}`);
    const c = await ask.checkpoint(f);
    if (!c || c.cancelled) return;
    const kind = f.checkpoint.kind;
    const note = c.text || `${c.action} (cohorte run)`;
    if (kind === 'cp3' && c.action === 'approve') {
      await confirm(`CP3 — ship ${id} (opens the PR)`);
      flow.checkpoint(p.id, id, { action: 'approve', text: c.text, defer: true });
      await bg(['autopilot', id]);
    } else if (c.action === 'abandon' || c.action === 'reframe' || (kind === 'cp3' && c.action === 'correct') || (kind === 'cp2' && f.checkpoint.answerAt === 'terminal')) {
      // a person's decision, or a question only this terminal may answer: applied and driven here, in the foreground
      if (c.action === 'abandon') await confirm(`Abandon ${id}`);
      flow.checkpoint(p.id, id, { action: c.action, text: c.text });
      await drive(ctx, id, { mode: ['continue', 'correct'].includes(c.action) || kind === 'cp3' ? 'autopilot' : 'once' });
    } else {
      // CP1 approve/reply, CP2 continue/correct: relayed with the developer's words, run in the background
      await bg(['checkpoint', id, c.action, '--note', note]);
    }
    event(id, `${kind.toUpperCase()} ${c.action}`);
  } catch (e) { out.line(`  ${id}: ${e.message}`); }
}

/** What `cohorte watch` reads: the runs of a project, summarised (no drive is touched). */
function runsOf(eng, p, history) {
  const dir = dirOf(eng, p);
  const outv = [];
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { return outv; }
  for (const n of names) {
    const plan = readJson(path.join(dir, n));
    if (!plan) continue;
    const running = !!plan.pid && history.alive(plan.pid, plan.pidStart);
    outv.push({ key: plan.key, epic: plan.epic, state: running ? plan.state : plan.state === 'running' ? 'stopped' : plan.state, running, order: plan.order,
      tickets: (plan.tickets || []).map((t) => ({ id: t.id, state: t.state || null, phase: t.phase || null })) });
  }
  return outv;
}

module.exports = { runVerb, runsOf, resolve, keyOf, pushTrackerStatus };

// The company flow's agents never write tickets or plans themselves: they put them in a fenced
// block of their reply, and the server — which owns the tracker and the checkpoints — reads it. This keeps the
// business-facing agents read-only, and makes every artifact a human validates something the server parsed and
// can show as-is.
//
//   ```cohorte-ticket       one ticket proposal (PO)            → TicketProposal
//   ```cohorte-plan         the lead's plan, what CP1 validates → Plan
//
// Everything here is pure and total: malformed JSON or a missing field yields null or a default, never a throw.

import type { Plan, Priority, Size, TicketProposal, TicketType } from './api';

export type BlockKind = 'cohorte-ticket' | 'cohorte-plan';

/** Every ```<kind> block in `text`, parsed as JSON (blocks that do not parse are skipped). */
export function blocksOf(text: string, kind: BlockKind): unknown[] {
  const out: unknown[] = [];
  const re = new RegExp('```' + kind + '[^\\n]*\\n([\\s\\S]*?)\\n?```', 'g');
  for (const m of text.matchAll(re)) {
    try { out.push(JSON.parse(m[1])); } catch { /* skipped: the chat still shows the text */ }
  }
  return out;
}

/** The text with its machine blocks removed — what a person reads in the chat. */
export function stripBlocks(text: string): string {
  return text.replace(/```cohorte-(ticket|plan)[^\n]*\n[\s\S]*?\n?```/g, '').replace(/\n{3,}/g, '\n\n').trim();
}

const str = (v: unknown, max = 4000): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const list = (v: unknown, max = 40): string[] => (Array.isArray(v) ? v.map((x) => str(x, 1000)).filter(Boolean).slice(0, max) : []);
const oneOf = <T extends string>(v: unknown, all: readonly T[], dflt: T): T => (typeof v === 'string' && (all as readonly string[]).includes(v) ? (v as T) : dflt);
export const TYPES: readonly TicketType[] = ['epic', 'feature', 'bug', 'tech'];
export const PRIORITIES: readonly Priority[] = ['high', 'medium', 'low'];
export const SIZES: readonly Size[] = ['S', 'M', 'L', '?'];

export function slug(s: string, max = 48): string {
  const out = s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return out.slice(0, max).replace(/-+$/, '') || 'ticket';
}

export function toProposal(v: unknown): TicketProposal | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const title = str(o.title, 200);
  if (!title) return null;
  return {
    ref: slug(str(o.ref, 60) || title, 60), title, type: oneOf(o.type, TYPES, 'feature'),
    need: str(o.need), value: str(o.value), criteria: list(o.criteria), outOfScope: list(o.outOfScope ?? o.out_of_scope),
    priority: oneOf(o.priority, PRIORITIES, 'medium'), size: oneOf(o.size, SIZES, '?'), parent: str(o.parent, 100) || null,
    dependsOn: list(o.dependsOn ?? o.depends_on),
  };
}

export function toPlan(v: unknown): Plan | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const summary = str(o.summary);
  if (!summary) return null;
  const criteria = (Array.isArray(o.criteria) ? o.criteria : []).map((c, i) => {
    if (typeof c === 'string') return { id: `C${i + 1}`, text: c.trim() };
    const r = (c || {}) as Record<string, unknown>;
    return { id: str(r.id, 12) || `C${i + 1}`, text: str(r.text, 1000) };
  }).filter((c) => c.text).slice(0, 40);
  const surfaces = (Array.isArray(o.surfaces) ? o.surfaces : []).map((x) => {
    const r = (x || {}) as Record<string, unknown>;
    return { key: str(r.key, 60), tasks: list(r.tasks) };
  }).filter((x) => x.key).slice(0, 20);
  return { summary, criteria, contract: str(o.contract), surfaces, risks: list(o.risks), assumptions: list(o.assumptions), questions: list(o.questions), size: oneOf(o.size, SIZES, '?') };
}

/** The last parseable block of `kind` across a run's text events, in order. */
export function lastOf<T>(texts: string[], kind: BlockKind, conv: (v: unknown) => T | null): T | null {
  for (let i = texts.length - 1; i >= 0; i--) {
    const bs = blocksOf(texts[i], kind);
    for (let j = bs.length - 1; j >= 0; j--) { const t = conv(bs[j]); if (t) return t; }
  }
  return null;
}

/** Every proposal across texts, the LAST revision of each ref winning. */
export function proposalsOf(texts: string[]): TicketProposal[] {
  const by = new Map<string, TicketProposal>();
  for (const t of texts) for (const b of blocksOf(t, 'cohorte-ticket')) { const p = toProposal(b); if (p) { by.delete(p.ref); by.set(p.ref, p); } }
  return [...by.values()];
}

// ---------------------------------------------------------------------------------------------------------------
// The tracker agent's blocks (providers/jira.ts): what it read on the team's tracker, the key of what it wrote, or
// why it could not. Same rules: pure, total — anything malformed is dropped, never thrown.
//
//   ```cohorte-tickets        the tickets it read, in the canonical format, each with its `key`   → RemoteTicket[]
//   ```cohorte-ticket-key     the key of the issue it created or updated: { "key": "COH-12" }      → string
//   ```cohorte-tracker-error  it could not do it: { "error": "not-connected" | …, "message": "…" } → TrackerFailure

export type TrackerBlockKind = 'cohorte-tickets' | 'cohorte-ticket-key' | 'cohorte-tracker-error';

/** A tracker key: `COH-12` (Jira's project key, a dash, a number). */
export const TRACKER_KEY = /^[A-Z][A-Z0-9_]{0,19}-\d{1,9}$/;
const STATUS_NAMES = ['discussion', 'validate', 'backlog', 'framing', 'building', 'checkpoint', 'pr', 'done', 'rejected'] as const;
export type RemoteStatus = (typeof STATUS_NAMES)[number];

/** A ticket as the tracker holds it: the canonical fields, its key, its parent and dependencies as KEYS. */
export interface RemoteTicket {
  key: string; title: string; type: TicketType; status: RemoteStatus; need: string; value: string; criteria: string[];
  outOfScope: string[]; priority: Priority; parent: string | null; dependsOn: string[];
}
export interface TrackerFailure { error: string; message: string }

function rawBlocks(text: string, kind: TrackerBlockKind): unknown[] {
  const out: unknown[] = [];
  const re = new RegExp('```' + kind + '[ \\t]*\\n([\\s\\S]*?)\\n?```', 'g');
  for (const m of String(text ?? '').matchAll(re)) { try { out.push(JSON.parse(m[1])); } catch { /* skipped */ } }
  return out;
}
const keyOf = (v: unknown): string | null => { const k = str(v, 40).toUpperCase(); return TRACKER_KEY.test(k) ? k : null; };

export function toRemoteTicket(v: unknown): RemoteTicket | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const key = keyOf(o.key);
  const title = str(o.title, 200);
  if (!key || !title) return null;
  const deps = (Array.isArray(o.dependsOn ?? o.depends_on) ? (o.dependsOn ?? o.depends_on) as unknown[] : []).map(keyOf).filter((k): k is string => !!k && k !== key);
  const parent = keyOf(o.parent);
  return {
    key, title, type: oneOf(o.type, TYPES, 'feature'), status: oneOf(o.status, STATUS_NAMES, 'backlog'),
    need: str(o.need), value: str(o.value), criteria: list(o.criteria), outOfScope: list(o.outOfScope ?? o.out_of_scope),
    priority: oneOf(o.priority, PRIORITIES, 'medium'), parent: parent && parent !== key ? parent : null, dependsOn: [...new Set(deps)].slice(0, 40),
  };
}

/** The tickets of the LAST parseable ```cohorte-tickets``` array (a key seen twice: its last entry); null when none. */
export function remoteTicketsOf(text: string): RemoteTicket[] | null {
  const arrays = rawBlocks(text, 'cohorte-tickets').filter(Array.isArray) as unknown[][];
  if (!arrays.length) return null;
  const byKey = new Map<string, RemoteTicket>();
  for (const v of arrays[arrays.length - 1].slice(0, 500)) { const t = toRemoteTicket(v); if (t) byKey.set(t.key, t); }
  return [...byKey.values()];
}

/** The key of the last parseable ```cohorte-ticket-key``` block; null when none. */
export function ticketKeyOf(text: string): string | null {
  const bs = rawBlocks(text, 'cohorte-ticket-key');
  for (let i = bs.length - 1; i >= 0; i--) { const b = bs[i] as Record<string, unknown> | null; const k = b && typeof b === 'object' ? keyOf(b.key) : null; if (k) return k; }
  return null;
}

/** The agent's ```cohorte-tracker-error``` block, if it wrote one. */
export function trackerFailureOf(text: string): TrackerFailure | null {
  for (const b of rawBlocks(text, 'cohorte-tracker-error')) {
    if (!b || typeof b !== 'object') continue;
    const o = b as Record<string, unknown>;
    return { error: str(o.error, 60) || 'failed', message: str(o.message, 1000) };
  }
  return null;
}

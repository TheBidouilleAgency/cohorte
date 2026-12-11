// The canonical format of an epic or a ticket — the one Cohorte owns, whatever tracker the project uses. A provider
// (tracker.ts for Obsidian / local Markdown, more to come) maps it to its platform; this file says what a valid one
// is, so the product owner's proposals, `cohorte ticket create` and the orchestrator all check the same rules.
//
//   epic     a business goal that groups tickets: a title and its context (`need`); no criteria of its own, no
//            parent. Its tickets point at it with `parent`.
//   feature  something a user can do: the need, the value, numbered acceptance criteria in business language.
//   bug      something that does not work: the symptom in `need`, criteria = what "fixed" looks like.
//   tech     work with no business discussion (an upgrade, debt): criteria optional.
//
// `dependsOn` lists the tickets that must be done first (the orchestrator orders and parallelises with it).
// Pure and total: it never throws, it returns the list of what is wrong (empty = valid).

import type { Ticket, TicketType } from './api';

export const TICKET_TYPES: readonly TicketType[] = ['epic', 'feature', 'bug', 'tech'];
const ID = /^[a-z0-9][a-z0-9-]{0,62}$/;

export type TicketDraft = Partial<Pick<Ticket, 'id' | 'title' | 'type' | 'need' | 'value' | 'criteria' | 'outOfScope' | 'parent' | 'dependsOn'>>;

/**
 * What is wrong with a ticket, in words a product owner can act on. `strict`: a proposal on its way to the
 * requester (CP0) — features and bugs must carry their acceptance criteria; a developer's own backlog ticket may
 * come without them.
 */
export function ticketProblems(t: TicketDraft, { strict = false }: { strict?: boolean } = {}): string[] {
  const out: string[] = [];
  const title = typeof t.title === 'string' ? t.title.trim() : '';
  if (!title) out.push('a title is required');
  else if (title.length > 200) out.push('the title is longer than 200 characters');
  const type = t.type ?? 'feature';
  if (!TICKET_TYPES.includes(type)) out.push(`type must be one of ${TICKET_TYPES.join(', ')}`);
  const criteria = Array.isArray(t.criteria) ? t.criteria.filter((c) => typeof c === 'string' && c.trim()) : [];
  const need = typeof t.need === 'string' ? t.need.trim() : '';
  if (type === 'epic') {
    if (!need) out.push('an epic needs its context (need): the business goal it groups');
    if (t.parent) out.push('an epic has no parent');
  } else if (strict && (type === 'feature' || type === 'bug')) {
    if (!need) out.push(type === 'bug' ? 'a bug needs its symptom (need)' : 'a feature needs its need: who, and what for');
    if (!criteria.length) out.push('at least one acceptance criterion is required');
  }
  if (t.parent != null && !ID.test(String(t.parent))) out.push(`parent "${t.parent}" is not a ticket id`);
  const deps = Array.isArray(t.dependsOn) ? t.dependsOn : [];
  for (const d of deps) if (!ID.test(String(d))) out.push(`depends on "${d}", which is not a ticket id`);
  if (t.id && deps.includes(t.id)) out.push('a ticket cannot depend on itself');
  if (t.id && t.parent === t.id) out.push('a ticket cannot be its own parent');
  return out;
}

/** Ticket ids, in an order where every ticket comes after what it depends on; null when the dependencies loop. */
export function dependencyOrder(tickets: Pick<Ticket, 'id' | 'dependsOn'>[]): string[] | null {
  const ids = new Set(tickets.map((t) => t.id));
  const deps = new Map(tickets.map((t) => [t.id, (t.dependsOn || []).filter((d) => ids.has(d))]));
  const out: string[] = []; const state = new Map<string, 'visiting' | 'done'>();
  const visit = (id: string): boolean => {
    if (state.get(id) === 'done') return true;
    if (state.get(id) === 'visiting') return false;
    state.set(id, 'visiting');
    for (const d of deps.get(id) || []) if (!visit(d)) return false;
    state.set(id, 'done'); out.push(id);
    return true;
  };
  for (const t of tickets) if (!visit(t.id)) return null;
  return out;
}

/** The first dependency loop among `tickets`, as ids from a ticket back to itself (`a → b → a`); null when none. */
export function dependencyLoop(tickets: Pick<Ticket, 'id' | 'dependsOn'>[]): string[] | null {
  const ids = new Set(tickets.map((t) => t.id));
  const deps = new Map(tickets.map((t) => [t.id, (t.dependsOn || []).filter((d) => ids.has(d))]));
  const state = new Map<string, 'visiting' | 'done'>(); const stack: string[] = [];
  const visit = (id: string): string[] | null => {
    if (state.get(id) === 'done') return null;
    if (state.get(id) === 'visiting') return [...stack.slice(stack.indexOf(id)), id];
    state.set(id, 'visiting'); stack.push(id);
    for (const d of deps.get(id) || []) { const loop = visit(d); if (loop) return loop; }
    stack.pop(); state.set(id, 'done');
    return null;
  };
  for (const t of tickets) { const loop = visit(t.id); if (loop) return loop; }
  return null;
}

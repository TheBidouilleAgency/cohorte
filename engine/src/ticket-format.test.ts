import { describe, expect, it } from 'vitest';
import { dependencyLoop, dependencyOrder, ticketProblems } from '../shared/ticket-format';
import { parse, serialize } from './tracker';
import type { Ticket } from '../shared/api';

describe('the canonical ticket format', () => {
  it('a developer may file a terse ticket; a proposal for CP0 must be complete', () => {
    expect(ticketProblems({ title: 'Upgrade', type: 'feature' })).toEqual([]);
    expect(ticketProblems({ title: 'Export', type: 'feature' }, { strict: true })).toEqual(expect.arrayContaining([expect.stringMatching(/criterion/), expect.stringMatching(/need/)]));
    expect(ticketProblems({ title: 'Export', type: 'feature', need: 'by hand today', criteria: ['a CSV downloads'] }, { strict: true })).toEqual([]);
    expect(ticketProblems({ title: 'Crash', type: 'bug', criteria: ['no crash'] }, { strict: true })).toEqual([expect.stringMatching(/symptom/)]);
  });
  it('an epic needs its context and no parent; tech needs no criteria', () => {
    expect(ticketProblems({ title: 'Billing', type: 'epic' })).toEqual([expect.stringMatching(/context/)]);
    expect(ticketProblems({ title: 'Billing', type: 'epic', need: 'invoices', parent: 'x' })).toEqual([expect.stringMatching(/no parent/)]);
    expect(ticketProblems({ title: 'Bump node', type: 'tech' }, { strict: true })).toEqual([]);
  });
  it('rejects bad ids, a dependency on itself, an unknown type', () => {
    expect(ticketProblems({ id: 'a', title: 't', dependsOn: ['a', 'Bad Id'] })).toHaveLength(2);
    expect(ticketProblems({ title: 't', type: 'story' as never })).toEqual([expect.stringMatching(/type must be/)]);
  });
  it('orders tickets after what they depend on, and sees a loop', () => {
    expect(dependencyOrder([{ id: 'c', dependsOn: ['b'] }, { id: 'a', dependsOn: [] }, { id: 'b', dependsOn: ['a'] }])).toEqual(['a', 'b', 'c']);
    expect(dependencyOrder([{ id: 'a', dependsOn: ['b'] }, { id: 'b', dependsOn: ['a'] }])).toBeNull();
  });
  it('round-trips an epic and dependencies through the note format', () => {
    const t: Ticket = { id: 'csv', title: 'CSV', type: 'feature', status: 'backlog', requester: '', priority: 'medium', size: '?', created: '2026-12-11', updated: '2026-12-11T10:00:00.000Z',
      parent: 'billing', pr: null, conversation: null, need: 'n', value: '', criteria: ['c'], outOfScope: [], notes: '', feedback: [], dependsOn: ['auth', 'export-base'] };
    expect(parse(serialize(t), 'x')).toEqual(t);
    const e: Ticket = { ...t, id: 'billing', type: 'epic', parent: null, criteria: [], dependsOn: [] };
    expect(parse(serialize(e), 'x')).toEqual(e);
  });
  it('names a dependency loop, from a ticket back to itself', () => {
    expect(dependencyLoop([{ id: 'a', dependsOn: [] }, { id: 'b', dependsOn: ['a'] }])).toBeNull();
    expect(dependencyLoop([{ id: 'a', dependsOn: ['c'] }, { id: 'b', dependsOn: ['a'] }, { id: 'c', dependsOn: ['b'] }])).toEqual(['a', 'c', 'b', 'a']);
  });
});

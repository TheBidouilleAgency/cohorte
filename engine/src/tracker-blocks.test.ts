import { describe, expect, it } from 'vitest';
import { remoteTicketsOf, ticketKeyOf, toRemoteTicket, trackerFailureOf } from '../shared/blocks';

const fence = (kind: string, body: string): string => '```' + kind + '\n' + body + '\n```';

describe('the tracker agent blocks', () => {
  it('reads a cohorte-tickets array, normalising and dropping what is not a ticket', () => {
    const text = 'Read them.\n' + fence('cohorte-tickets', JSON.stringify([
      { key: 'coh-4', title: ' Send invoices ', type: 'story', status: 'In Progress', parent: 'COH-3', dependsOn: ['COH-5', 'nope', 'COH-4', 'COH-5'], criteria: ['a', '', 3] },
      { key: 'COH-3', title: 'Billing', type: 'epic', need: 'by hand', parent: 'COH-3' },
      { title: 'no key' }, { key: 'COH-6' }, 'junk', null,
    ]));
    const ts = remoteTicketsOf(text)!;
    expect(ts.map((t) => t.key)).toEqual(['COH-4', 'COH-3']);
    expect(ts[0]).toMatchObject({ title: 'Send invoices', type: 'feature', status: 'backlog', parent: 'COH-3', dependsOn: ['COH-5'], criteria: ['a'] });
    expect(ts[1].parent).toBeNull(); // not its own parent
  });
  it('is total: no block, broken JSON, a non-array → null; the last array wins', () => {
    expect(remoteTicketsOf('nothing here')).toBeNull();
    expect(remoteTicketsOf(fence('cohorte-tickets', '[{oops'))).toBeNull();
    expect(remoteTicketsOf(fence('cohorte-tickets', '{"key":"COH-1"}'))).toBeNull();
    expect(remoteTicketsOf(fence('cohorte-tickets', '[]'))).toEqual([]);
    expect(remoteTicketsOf(fence('cohorte-tickets', '[{"key":"A-1","title":"x"}]') + fence('cohorte-tickets', '[{"key":"B-2","title":"y"}]'))!.map((t) => t.key)).toEqual(['B-2']);
    expect(toRemoteTicket(undefined)).toBeNull();
    expect(remoteTicketsOf(undefined as unknown as string)).toBeNull();
  });
  it('reads the key of a push, the last valid one', () => {
    expect(ticketKeyOf(fence('cohorte-ticket-key', '{"key":"COH-12"}'))).toBe('COH-12');
    expect(ticketKeyOf(fence('cohorte-ticket-key', '{"key":"COH-12"}') + fence('cohorte-ticket-key', '{"key":"made up"}'))).toBe('COH-12');
    expect(ticketKeyOf(fence('cohorte-ticket-key', '{"key":12}'))).toBeNull();
    expect(ticketKeyOf('COH-12')).toBeNull();
  });
  it('reads a failure', () => {
    expect(trackerFailureOf(fence('cohorte-tracker-error', '{"error":"not-connected","message":"no tools"}'))).toEqual({ error: 'not-connected', message: 'no tools' });
    expect(trackerFailureOf(fence('cohorte-tracker-error', '{}'))).toEqual({ error: 'failed', message: '' });
    expect(trackerFailureOf(fence('cohorte-ticket-key', '{"key":"COH-1"}'))).toBeNull();
  });
});

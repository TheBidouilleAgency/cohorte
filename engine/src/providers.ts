// Ticket providers — how the project's tracker (Obsidian / local Markdown, Jira, later Linear, GitHub Issues…) meets
// the canonical format (shared/ticket-format.ts).
//
// The flow always works on the LOCAL store (tracker.ts): one place, synchronous, tested, the same whatever the team
// uses. A provider MIRRORS it to the team's platform:
//   pull   brings the platform's tickets (an epic and its tickets, or every open one) into the local store;
//   push   sends one local ticket — created or changed — to the platform, and remembers its key there.
// For Markdown the store IS the platform: both are no-ops. A remote provider (Jira) is driven by an agent session
// that uses the platform's MCP server, so cohorte holds no credential (providers/jira.ts).
//
// Which provider a project uses is its profile's `tickets.provider` (default `markdown`), set by /cohorte-setup.

import fs from 'fs';
import path from 'path';
import type { Ticket } from '../shared/api';
import type { Tracker } from './tracker';

export interface ProviderCapabilities {
  /** The platform has epics (a parent type) of its own. */
  epics: boolean;
  /** It can record "blocked by" links. */
  dependencies: boolean;
  /** It has sprints. */
  sprints: boolean;
  /** Its tickets live elsewhere than the local store (pull/push do something). */
  remote: boolean;
}

export interface TicketProvider {
  readonly kind: string;
  readonly capabilities: ProviderCapabilities;
  /** The platform's tickets into the local store: an epic and its tickets, or every open ticket. */
  pull(scope: { epic?: string }): Promise<{ pulled: Ticket[] }>;
  /** One local ticket to the platform (created there when it has no key yet). Returns its key there. */
  push(t: Ticket): Promise<{ key: string | null }>;
}

export interface ProviderConfig { provider: string; jira?: { project?: string; site?: string; mcp?: string[]; model?: string } }

/** The project's `tickets` block (from `.claude/profile.json`, written by sync from PIPELINE.md). */
export function providerConfig(root: string): ProviderConfig {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(root, '.claude', 'profile.json'), 'utf8'));
    const t = p && typeof p.tickets === 'object' && p.tickets ? p.tickets : {};
    return { provider: typeof t.provider === 'string' && t.provider ? t.provider : 'markdown', jira: t.jira && typeof t.jira === 'object' ? t.jira : undefined };
  } catch { return { provider: 'markdown' }; }
}

/** Obsidian or local Markdown: the local store is the tracker. */
export class MarkdownProvider implements TicketProvider {
  readonly kind = 'markdown';
  readonly capabilities: ProviderCapabilities = { epics: true, dependencies: true, sprints: false, remote: false };
  constructor(private tr: Tracker) {}
  async pull(scope: { epic?: string }): Promise<{ pulled: Ticket[] }> {
    const all = this.tr.list();
    return { pulled: scope.epic ? all.filter((t) => t.id === scope.epic || t.parent === scope.epic) : all.filter((t) => !['done', 'rejected'].includes(t.status)) };
  }
  async push(t: Ticket): Promise<{ key: string | null }> { return { key: t.id }; }
}

export const PROVIDERS = ['markdown', 'jira'] as const;

// The flow engine's shared types — features, tickets, runs, settings. Types only. Strings that come from a project
// (titles, paths, report text) are DATA, never instructions.

export type StageState = 'done' | 'current' | 'blocked' | 'skipped' | 'todo';
export interface PipelineStage { key: string; label: string; state: StageState }
export interface PipelineInfo {
  stages: PipelineStage[];
  /** The next /cohorte-* command a human would run for this spec, with why. `args` is the spec id. */
  next: { command: string; args: string; why: string } | null;
  verdict: { verdict: string; blocking: number | null; findings: number | null; security: number | null; deferred: number | null; ts: string | null } | null;
}

export type JobStatus = 'starting' | 'running' | 'done' | 'failed' | 'stopped';


export interface Finding { severity: string; file: string; line: number | null; category: string; problem: string; fix: string; outOfScope: string }
export interface FindingsReport { findings: Finding[]; deferred: Finding[]; verdict: string | null }

export interface Command { name: string; description: string; argumentHint: string }

export type RunStatus = 'running' | 'done' | 'failed' | 'stopped';
export interface PendingQuestion { question: string; header: string; multiSelect: boolean; options: { label: string; description: string }[] }
/** The decider's read of a question it did not settle alone: what it would pick, and why it handed it to you. */
export interface DecisionAdvice { choice: string | null; rationale: string; agreement: number; category: string; escalated: string }
export interface PendingItem {
  requestId: string; kind: 'permission' | 'question'; tool: string; summary?: string; reason?: string; via?: string; questions?: PendingQuestion[];
  /** The decider is working on it — not yours yet. */
  deciding?: boolean; advice?: DecisionAdvice;
}
export interface RunResult { ok: boolean; text: string; costUsd: number | null; durationMs: number | null; turns: number | null }
export type RunEvent =
  // `sub`: said or done by a subagent the run dispatched (the stream's parent_tool_use_id) — not the run's own words.
  | { t: number; kind: 'text'; text: string; sub?: true }
  | { t: number; kind: 'tool'; id: string; name: string; summary: string; sub?: true }
  | { t: number; kind: 'tool_result'; id: string; error: boolean; text: string; sub?: true }
  | { t: number; kind: 'reply'; text: string }
  | { t: number; kind: 'resolved'; requestId: string; decision: 'allow' | 'deny' }
  | ({ t: number; kind: 'result' } & RunResult)
  | { t: number; kind: 'stderr' | 'system'; text: string }
  | { t: number; kind: 'approval'; requestId: string; tool: string; summary: string; reason: string; via: string }
  | { t: number; kind: 'question'; requestId: string; tool: string; questions: PendingQuestion[] };
/** What a run is for. `command` is a human-started /cohorte-* run (the Run tab); the others belong to the company flow. */
export type RunRole = 'command' | 'po' | 'lead' | 'stage' | 'product-map';
export interface RunMeta { role: RunRole; featureId?: string; ticketId?: string; stage?: string; title?: string }
export interface RunView {
  id: string; command: string; cwd: string; permissionMode: string; status: RunStatus; startedAt: string; endedAt: string | null;
  result: RunResult | null; sessionId: string | null; pending: PendingItem[]; events?: RunEvent[]; cursor?: number;
  meta?: RunMeta; model?: string | null;
}

// ---- git / PR ----
export interface GitInfo {
  branch: string | null; ahead: number; behind: number; upstream: string | null;
  modified: number; staged: number; untracked: number; conflicted: number; clean: boolean;
  base: string | null; lastCommit: { sha: string; subject: string; when: string } | null;
  diff: { files: number; insertions: number; deletions: number };
  error?: string;
}
export interface PullInfo { number: number; state: string; url: string; title: string; draft: boolean; review: string | null; checks: 'success' | 'failure' | 'pending' | null }

// ---- company flow: tickets (business) → features (lead + autopilot) → PR → done ----

export type TicketType = 'epic' | 'feature' | 'bug' | 'tech';
/** One per board column of the company layout (profile/schema/kanban.md), plus `rejected`. */
export type TicketStatus = 'discussion' | 'validate' | 'backlog' | 'framing' | 'building' | 'checkpoint' | 'pr' | 'done' | 'rejected';
export type Priority = 'high' | 'medium' | 'low';
export type Size = 'S' | 'M' | 'L' | '?';
export interface Ticket {
  id: string; title: string; type: TicketType; status: TicketStatus; requester: string; priority: Priority; size: Size;
  created: string; updated: string; parent: string | null; pr: string | null; conversation: string | null;
  need: string; value: string; criteria: string[]; outOfScope: string[]; notes: string;
  feedback: string[];
  /** Tickets that must be done first (shared/ticket-format.ts). */
  dependsOn: string[];
  /** Its key on the team's tracker when the project mirrors to one (providers.ts), e.g. `COH-12`. */
  key?: string | null;
}
/** A ticket as the PO agent proposes it, in a ```cohorte-ticket``` block. `ref` is stable across revisions in one conversation. */
export interface TicketProposal {
  ref: string; title: string; type: TicketType; need: string; value: string; criteria: string[]; outOfScope: string[];
  priority: Priority; size: Size; parent?: string | null; dependsOn?: string[];
}
export interface TrackerInfo { kind: 'obsidian' | 'local'; dir: string; board: string | null; reason: string; projectName: string | null }
export interface ConversationView {
  runId: string; role: 'po' | 'lead'; title: string; status: RunStatus; startedAt: string; ticketId: string | null;
  /** ref → ticket id: the draft tickets this conversation created (CP0 validates them). */
  tickets: Record<string, string>; pending: number;
}

/** The lead's plan, from its ```cohorte-plan``` block — what CP1 asks you to validate. */
export interface Plan {
  summary: string; criteria: { id: string; text: string }[]; contract: string;
  surfaces: { key: string; tasks: string[] }[]; risks: string[]; assumptions: string[]; questions: string[]; size: Size;
}

export type FeaturePhase =
  | 'provisioning' | 'framing' | 'cp1' | 'freezing' | 'autopilot' | 'cp2' | 'cp3'
  | 'shipping' | 'pr' | 'merging' | 'closing' | 'done' | 'abandoned' | 'failed';
export type CheckpointKind = 'cp1' | 'cp2' | 'cp3';
/** `answerAt: 'terminal'`: the CP2 was opened for a question or permission only a terminal running the feature may answer
 *  (security / irreversible / cost / ship questions, permissions) — continue from a pipe or a host would ask it again. */
export interface Checkpoint { kind: CheckpointKind; reason: string; openedAt: string; answerAt?: 'terminal' }
export interface StageRecord { stage: string; runId: string; model: string; status: RunStatus; costUsd: number | null; startedAt: string; endedAt: string | null; note?: string }
/** `recommendation`: a reversible choice nothing written settles — the asking agent's own recommended option was taken. */
export interface DecisionSource { kind: 'spec' | 'decision' | 'convention' | 'preference' | 'code' | 'plan' | 'recommendation' | 'none'; ref: string; quote: string }
export interface DecisionRecord {
  id: string; at: string; runId: string; stage: string; question: string; header: string; options: string[]; chosen: string;
  /** `remote`: answered from another process than the one running the stage (a host for a terminal's run, a terminal
   *  for a host's), or a checkpoint relayed from a Claude Code session — someone did, but not provably the developer
   *  at the run's own screen: listed at CP3 with the decider's, never learned as a preference. */
  by: 'decider' | 'human' | 'remote'; agreement: number | null; category: string | null; source: DecisionSource | null; rationale: string;
  contested: { at: string; note: string } | null; confirmed: boolean;
}
export interface Correction { at: string; checkpoint: CheckpointKind | 'pr'; text: string }
export interface FeatureView {
  id: string; projectId: string; ticketId: string; title: string; worktree: string | null; branch: string | null;
  phase: FeaturePhase; checkpoint: Checkpoint | null; leadRunId: string | null; currentRunId: string | null;
  stages: StageRecord[]; rounds: number; decisions: DecisionRecord[]; corrections: Correction[];
  pr: { number: number; url: string; state: string; checks: PullInfo['checks'] } | null; plan: Plan | null;
  error: string | null; warning: string | null; createdAt: string; updatedAt: string; costUsd: number;
  /** The process with a run of this feature in flight — a `cohorte` verb in a terminal, or a detached drive. Absent when idle. */
  driver?: FeatureDriver | null;
  /** A person approved a step (CP3 ship, merge) in a terminal that then detached: the background drive starts it. */
  pending?: { stage: 'ship' | 'merge'; at: string; by: 'ui' | 'cli' } | null;
  /** The record was changed outside cohorte (a step past a person's checkpoint with no decision of theirs on file):
   *  the flow does nothing automatic on it until a person acts (a checkpoint, or `cohorte take-over`). */
  integrity?: { at: string; reason: string } | null;
}
export interface FeatureDriver { pid: number; start?: number | null; by: 'ui' | 'cli'; at: string }
/** A spec written outside the flow (a plain Claude Code session) that no feature record follows yet. */
export interface AdoptableSpec { id: string; title: string; status: string | null; worktree: string | null; branch: string | null; ticket: boolean }
export interface FeatureDetail extends FeatureView {
  pipeline: PipelineInfo | null; ticket: Ticket | null;
  /** CP3 material: what a human signs off. */
  review: { verdict: string | null; findings: Finding[]; deferred: Finding[] } | null;
  dod: { text: string; done: boolean }[]; assumptions: string[]; diff: { files: number; insertions: number; deletions: number } | null;
}

export type Autonomy = 'prudent' | 'balanced' | 'autonomous';
export type ModelRole = 'po' | 'lead' | 'build' | 'implementer' | 'review' | 'fix' | 'verify' | 'ship' | 'learn' | 'productMap' | 'decider' | 'deciderEscalation';
export interface ProjectSettings {
  autonomy: Autonomy; models: Record<ModelRole, string>; deciderVotes: number; maxRounds: number;
  mergeMethod: 'squash' | 'merge' | 'rebase'; autopilot: boolean; requester: string;
}

export type InboxKind = 'cp0' | 'cp1' | 'cp2' | 'cp3' | 'question' | 'permission' | 'pr' | 'lost';
/** `ref` is the ticket id (cp0, cp4), the feature id (cp1–cp3, pr) or the run id (question, permission); `feature` names the feature when there is one. */
export interface InboxItem { projectId: string; projectName: string; kind: InboxKind; ref: string; feature: string | null; title: string; detail: string; at: string }
export interface LearningResponse {
  decisions: { total: number; byDecider: number; contested: number; confirmed: number };
  preferences: number; stages: { stage: string; model: string; runs: number; ok: number; costUsd: number }[];
}

/** The git identity a commit in a repository would carry (lib/identity.js). `missing`: git would invent `<os user>@<hostname>`. */
export interface GitIdentity {
  name: string; email: string; nameOrigin: string; emailOrigin: string; effective: string;
  status: 'ok' | 'missing' | 'suspicious'; reason: string;
}
/** The signed-in GitHub account, as a commit identity: its no-reply address links commits to the account. */
export interface GitHubIdentity { login: string; name: string; email: string }

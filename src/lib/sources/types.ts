/** Shared, browser-safe contracts for the source workbench and durable workers. */
export type SourceState = 'active' | 'paused' | 'archived';
export type SourceProtocol = 'maccms-json' | 'maccms-xml';
export type SourceCompatibilityKind =
  | 'http-api'
  | 'tvbox-spider'
  | 'script'
  | 'relative-address'
  | 'invalid-address'
  | 'missing-address'
  | 'credential-url';

/** Static format support is not evidence that an endpoint or playback works. */
export interface SourceCompatibility {
  kind: SourceCompatibilityKind;
  supported: boolean;
  title: string;
  description: string;
  nextStep: string;
  endpointLabel: string;
  protocol?: SourceProtocol;
}

/** Retains the import format hint without executing or guessing from crawler ext. */
export interface SourceImportMetadata {
  type: string | number;
}
export type DiagnosticStatus = 'passed' | 'failed' | 'unknown';

export interface SourceOrigin {
  kind: 'manual' | 'builtin' | 'subscription' | 'directory';
  name: string;
  channelId?: string;
  url?: string;
  seenAt: number;
  sourceName?: string;
  missingSince?: number;
}

export interface DiagnosticStage {
  stage: 'connection' | 'protocol' | 'search' | 'detail' | 'media';
  status: DiagnosticStatus;
  message: string;
  durationMs?: number;
}

export interface SourceDiagnostic {
  version: number;
  status: DiagnosticStatus;
  checkedAt: number;
  expiresAt: number;
  vantage: 'server';
  /** Actual metadata format observed by this version's protocol check. */
  protocol?: SourceProtocol;
  stages: DiagnosticStage[];
  message: string;
  latencyMs?: number;
  sampleTitle?: string;
  sampleCount: number;
  /** Server metadata checks never claim that a browser displayed video. */
  playbackVerified: false;
}

export interface ManagedSource {
  key: string;
  name: string;
  api: string;
  detail?: string;
  from: 'config' | 'custom';
  state: SourceState;
  protocol: SourceProtocol;
  version: number;
  createdAt: number;
  updatedAt: number;
  origins: SourceOrigin[];
  diagnostic?: SourceDiagnostic;
  requiresCheck?: boolean;
  /** Preserves manual management intent while excluding incompatible legacy adapters. */
  unsupportedReason?: string;
  compatibility?: SourceCompatibility;
  importMetadata?: SourceImportMetadata;
}

export type CandidateState =
  | 'pending'
  | 'ready'
  | 'failed'
  | 'unsupported'
  | 'ignored'
  | 'connected';

export interface SourceCandidate {
  id: string;
  name: string;
  api: string;
  detail?: string;
  suggestedKey?: string;
  protocol?: SourceProtocol;
  state: CandidateState;
  version: number;
  existingKey?: string;
  message?: string;
  origins: SourceOrigin[];
  firstSeenAt: number;
  lastSeenAt: number;
  updatedAt: number;
  diagnostic?: SourceDiagnostic;
  compatibility?: SourceCompatibility;
  importMetadata?: SourceImportMetadata;
}

export interface ImportEntry {
  entryId: string;
  name: string;
  api: string;
  detail?: string;
  key?: string;
  kind: 'new' | 'duplicate' | 'update' | 'unsupported' | 'invalid';
  reason?: string;
  existingKey?: string;
  candidateId?: string;
  candidateVersion?: number;
  diagnostic?: SourceDiagnostic;
  protocol?: SourceProtocol;
  compatibility?: SourceCompatibility;
  importMetadata?: SourceImportMetadata;
}

export interface ImportPlan {
  id: string;
  createdAt: number;
  expiresAt: number;
  revision: number;
  entries: ImportEntry[];
  format: 'single' | 'text' | 'subscription' | 'candidates';
  channel?: { name: string; url: string };
}

export interface DiscoveryChannel {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  autoApprove: boolean;
  createdAt: number;
  updatedAt: number;
  version: number;
  lastCheckedAt?: number;
  lastSuccessAt?: number;
  nextCheckAt?: number;
  lastError?: string;
  lastCount?: number;
}

export interface SourceJobTarget {
  id: string;
  kind: 'source' | 'candidate' | 'channel';
  version: number;
  label: string;
}

export interface SourceJobResult {
  targetId: string;
  status: 'passed' | 'failed' | 'skipped';
  message: string;
  at: number;
}

export interface SourceJob {
  id: string;
  type: 'check' | 'discover';
  state:
    | 'queued'
    | 'running'
    | 'completed'
    | 'partial'
    | 'cancelled'
    | 'failed';
  targets: SourceJobTarget[];
  results: SourceJobResult[];
  total: number;
  completed: number;
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  finishedAt?: number;
  cancelRequested: boolean;
  leaseOwner?: string;
  leaseUntil?: number;
  message?: string;
  actor: string;
}

export interface SourceOperation {
  id: string;
  action: string;
  at: number;
  actor: string;
  summary: string;
  affectedKeys: string[];
  undoable: boolean;
  planId?: string;
  jobId?: string;
  undoneAt?: number;
  /** Versioned undo only touches records still at this operation's version. */
  before?: ManagedSource[];
  afterVersions?: Record<string, number>;
}

export interface SourceSettings {
  automaticDiscovery: boolean;
  automaticChecks: boolean;
  dailyCandidateLimit: number;
  dailyCheckLimit: number;
}

export interface SourceCatalog {
  schemaVersion: 1;
  /** Storage CAS revision changes for every write, including job progress. */
  schemaRevision: number;
  /** UI configuration revision changes only when management intent changes. */
  revision: number;
  createdAt: number;
  updatedAt: number;
  sources: ManagedSource[];
  candidates: SourceCandidate[];
  channels: DiscoveryChannel[];
  jobs: SourceJob[];
  operations: SourceOperation[];
  plans: ImportPlan[];
  settings: SourceSettings;
  usage: { date: string; checks: number; discovered: number };
  lastScheduledAt?: number;
}

export interface SourceManagerResponse {
  catalog: SourceCatalog;
  automation: {
    available: boolean;
    lastRunAt?: number;
    nextRunAt?: number;
    reason?: string;
  };
  operation?: SourceOperation;
  jobId?: string;
  plan?: ImportPlan;
}

export type SourceCommand = {
  action: string;
  operationId?: string;
  expectedRevision?: number;
  [key: string]: unknown;
};

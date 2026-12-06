import type {
  ManagedSource,
  SourceCandidate,
  SourceDiagnostic,
  SourceManagerResponse,
} from '@/lib/sources/types';

export function source(
  key: string,
  state: ManagedSource['state'] = 'active'
): ManagedSource {
  return {
    key,
    name: `来源${key.toUpperCase()}`,
    api: `https://${key}.example.com/api.php/provide/vod`,
    from: 'custom',
    state,
    protocol: 'maccms-json',
    version: 1,
    createdAt: 1,
    updatedAt: 1,
    origins: [{ kind: 'manual', name: '手动添加', seenAt: 1 }],
  };
}

export function diagnostic(version = 1): SourceDiagnostic {
  return {
    version,
    status: 'passed',
    checkedAt: Date.now(),
    expiresAt: Date.now() + 3600000,
    vantage: 'server',
    stages: [{ stage: 'protocol', status: 'passed', message: 'JSON 接口兼容' }],
    message: '接口检查通过',
    sampleCount: 1,
    playbackVerified: false,
  };
}

export function candidate(id = 'candidate-a'): SourceCandidate {
  return {
    id,
    name: '候选来源',
    api: 'https://candidate.example.com/api.php/provide/vod',
    state: 'pending',
    version: 1,
    protocol: 'maccms-json',
    origins: [{ kind: 'manual', name: '手动添加', seenAt: 1 }],
    firstSeenAt: 1,
    lastSeenAt: 1,
    updatedAt: 1,
  };
}

export function snapshot(revision = 1): SourceManagerResponse {
  return {
    catalog: {
      schemaVersion: 1,
      schemaRevision: revision,
      revision,
      createdAt: 1,
      updatedAt: 1,
      sources: [source('a'), source('b')],
      candidates: [],
      channels: [],
      jobs: [],
      operations: [],
      plans: [],
      settings: {
        automaticDiscovery: false,
        automaticChecks: false,
        dailyCandidateLimit: 30,
        dailyCheckLimit: 60,
      },
      usage: { date: '2026-12-06', checks: 0, discovered: 0 },
    },
    automation: { available: false },
  };
}

export function response(value: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => value,
  } as Response;
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** @jest-environment node */
/* eslint-disable @typescript-eslint/no-non-null-assertion -- fixtures are initialized in beforeEach */
import {
  appendJob,
  processSourceJob,
  scheduleSourceMaintenance,
  submitSourceJob,
} from '../jobs';
import { getSourceCatalog, mutateSourceCatalog } from '../repository';
import { applySourceCommand, previewImport } from '../service';
import type { SourceCatalog, SourceDiagnostic } from '../types';

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
let mockDocument: SourceCatalog | null;
const mockDiagnose = jest.fn();
const mockSend = jest.fn();
const mockFeed = jest.fn();
jest.mock('@/lib/config', () => ({
  getLegacySourceConfig: async () => [
    {
      key: 'old',
      name: '旧来源',
      api: 'https://video.example.com/api',
      from: 'config',
    },
  ],
}));
jest.mock('@/lib/db', () => ({
  getStorage: () => ({
    readDocument: async () => (mockDocument ? copy(mockDocument) : null),
    compareAndSetDocument: async (
      _name: string,
      revision: number | null,
      next: SourceCatalog
    ) => {
      if (
        revision === null
          ? mockDocument !== null
          : mockDocument?.schemaRevision !== revision
      )
        return { applied: false, document: mockDocument && copy(mockDocument) };
      mockDocument = {
        ...copy(next),
        schemaRevision: (mockDocument?.schemaRevision ?? 0) + 1,
      };
      return { applied: true, document: copy(mockDocument) };
    },
  }),
}));
jest.mock('../diagnostics', () => ({
  diagnoseSource: (...args: unknown[]) => mockDiagnose(...args),
}));
jest.mock('@vercel/queue', () => ({
  send: (...args: unknown[]) => mockSend(...args),
}));
jest.mock('../safe-fetch', () => ({
  ...jest.requireActual('../safe-fetch'),
  safeFetchText: (...args: unknown[]) => mockFeed(...args),
}));
const result = (version = 1): SourceDiagnostic => ({
  version,
  status: 'passed',
  checkedAt: Date.now(),
  expiresAt: Date.now() + 86400000,
  vantage: 'server',
  stages: [],
  sampleCount: 1,
  playbackVerified: false,
  message: '接口检查通过 · 播放未验证',
});
async function createCheck() {
  const catalog = await submitSourceJob(
    {
      action: 'check',
      keys: ['old'],
      operationId: 'check',
      expectedRevision: mockDocument?.revision ?? 0,
    },
    'admin'
  );
  return catalog.jobs[0].id;
}
beforeEach(async () => {
  process.env.NEXT_PUBLIC_STORAGE_TYPE = 'redis';
  process.env.VERCEL = '1';
  mockDocument = null;
  mockDiagnose.mockReset().mockResolvedValue(result());
  mockSend.mockReset().mockResolvedValue({ messageId: 'accepted' });
  await getSourceCatalog();
});

test('a queued job is durable, reports actual results and ignores redelivery after completion', async () => {
  const id = await createCheck();
  expect(mockDocument!.jobs[0].state).toBe('queued');
  await processSourceJob(id);
  expect(mockDocument!.jobs[0]).toMatchObject({
    state: 'completed',
    completed: 1,
  });
  expect(mockDocument!.sources[0].diagnostic?.playbackVerified).toBe(false);
  await processSourceJob(id);
  expect(mockDiagnose).toHaveBeenCalledTimes(1);
});

test('an in-flight result cannot overwrite a replaced source endpoint', async () => {
  const id = await createCheck();
  mockDiagnose.mockImplementation(async () => {
    await applySourceCommand(
      {
        action: 'edit',
        key: 'old',
        name: '旧来源',
        api: 'https://replacement.example.com/api',
        operationId: 'replace',
        expectedRevision: mockDocument!.revision,
      },
      'admin'
    );
    return result();
  });
  await processSourceJob(id);
  expect(mockDocument!.sources[0]).toMatchObject({
    api: 'https://replacement.example.com/api',
    state: 'paused',
    requiresCheck: true,
  });
  expect(mockDocument!.sources[0].diagnostic).toBeUndefined();
  expect(mockDocument!.jobs[0].results[0].status).toBe('skipped');
});

test('cancellation during a check prevents results and automatic follow-up writes', async () => {
  const id = await createCheck();
  mockDiagnose.mockImplementation(async () => {
    await submitSourceJob(
      {
        action: 'job',
        command: 'cancel',
        jobId: id,
        operationId: 'cancel',
        expectedRevision: mockDocument!.revision,
      },
      'admin'
    );
    return result();
  });
  await processSourceJob(id);
  expect(mockDocument!.jobs[0].state).toBe('cancelled');
  expect(mockDocument!.sources[0].diagnostic).toBeUndefined();
});

test('daily budget is enforced in the durable claim, before upstream work', async () => {
  await mutateSourceCatalog(
    (catalog) => {
      catalog.usage.checks = catalog.settings.dailyCheckLimit;
    },
    { management: false }
  );
  const id = await createCheck();
  await processSourceJob(id);
  expect(mockDiagnose).not.toHaveBeenCalled();
  expect(mockDocument!.jobs[0]).toMatchObject({
    state: 'failed',
    completed: 0,
  });
  expect(mockDocument!.jobs[0].message).toContain('每日检查上限');
});

test('a late cancel request does not rewrite a completed task as cancelled', async () => {
  const id = await createCheck();
  await processSourceJob(id);
  await submitSourceJob(
    {
      action: 'job',
      command: 'cancel',
      jobId: id,
      operationId: 'late-cancel',
      expectedRevision: mockDocument!.revision,
    },
    'admin'
  );
  expect(mockDocument!.jobs[0].state).toBe('completed');
  expect(mockDocument!.jobs[0].cancelRequested).toBe(false);
});

test('queue rejection is visible and preserves a retryable job rather than pretending it runs', async () => {
  mockSend.mockRejectedValue(new Error('queue unavailable'));
  await createCheck();
  expect(mockDocument!.jobs[0].state).toBe('failed');
  expect(mockDocument!.jobs[0].message).toContain('未确认');
  expect(mockDocument!.operations[0].summary).toContain('重试');
});

test('trusted auto-approval only adds a new checked candidate and does not revive archived identities', async () => {
  await previewImport(
    {
      action: 'preview',
      format: 'text',
      input: JSON.stringify([
        { key: 'old', name: '重复目录', api: 'https://video.example.com/api' },
        { key: 'fresh', name: '新来源', api: 'https://fresh.example.com/api' },
      ]),
      operationId: 'preview',
      expectedRevision: 0,
    },
    'admin'
  );
  await mutateSourceCatalog((catalog) => {
    const now = Date.now();
    catalog.sources[0].state = 'archived';
    catalog.channels.push({
      id: 'trusted',
      name: '可信订阅',
      url: 'https://feeds.example.com/list',
      enabled: true,
      autoApprove: true,
      version: 1,
      createdAt: now,
      updatedAt: now,
    });
    catalog.candidates.forEach((candidate) => {
      candidate.origins.push({
        kind: 'subscription',
        name: '可信订阅',
        channelId: 'trusted',
        url: 'https://feeds.example.com/list',
        seenAt: now,
      });
    });
  });
  const candidate = mockDocument!.candidates.find(
    (entry) => entry.suggestedKey === 'fresh'
  )!;
  const catalog = await submitSourceJob(
    {
      action: 'check',
      candidateIds: [candidate.id],
      operationId: 'new-check',
      expectedRevision: mockDocument!.revision,
    },
    'admin'
  );
  await processSourceJob(catalog.jobs[0].id);
  expect(
    mockDocument!.sources.find((entry) => entry.key === 'old')!.state
  ).toBe('archived');
  expect(
    mockDocument!.sources.filter((entry) => entry.key === 'old')
  ).toHaveLength(1);
  expect(
    mockDocument!.sources.find((entry) => entry.key === 'fresh')!.state
  ).toBe('active');
});

test('changing a subscription URL cannot transfer its automatic-approval trust to old candidates', async () => {
  await previewImport(
    {
      action: 'preview',
      format: 'single',
      input: 'https://fresh.example.com/api',
      operationId: 'preview',
      expectedRevision: 0,
    },
    'admin'
  );
  await mutateSourceCatalog((catalog) => {
    const now = Date.now();
    catalog.channels.push({
      id: 'channel',
      name: '订阅',
      url: 'https://new-feed.example.com/list',
      enabled: true,
      autoApprove: true,
      version: 2,
      createdAt: now,
      updatedAt: now,
    });
    catalog.candidates[0].origins.push({
      kind: 'subscription',
      name: '订阅',
      channelId: 'channel',
      url: 'https://old-feed.example.com/list',
      seenAt: now,
    });
  });
  const catalog = await submitSourceJob(
    {
      action: 'check',
      candidateIds: [mockDocument!.candidates[0].id],
      operationId: 'check-candidate',
      expectedRevision: mockDocument!.revision,
    },
    'admin'
  );
  await processSourceJob(catalog.jobs[0].id);
  expect(mockDocument!.sources).toHaveLength(1);
  expect(mockDocument!.candidates[0].state).toBe('ready');
});

test('a full task queue still re-dispatches existing jobs during daily maintenance', async () => {
  await mutateSourceCatalog(
    (catalog) => {
      for (let i = 0; i < 3; i++)
        appendJob(
          catalog,
          'check',
          [{ kind: 'source', id: 'old', version: 1, label: '旧来源' }],
          'admin'
        );
    },
    { management: false }
  );
  await scheduleSourceMaintenance();
  expect(mockDocument!.jobs).toHaveLength(3);
  expect(mockSend).toHaveBeenCalledTimes(3);
});

test('subscription rename and removal are observations that preserve local name and state', async () => {
  await mutateSourceCatalog((catalog) => {
    const now = Date.now();
    catalog.settings.automaticChecks = false;
    catalog.sources[0].state = 'paused';
    catalog.channels.push({
      id: 'feed',
      name: '订阅',
      url: 'https://feed.example.com/list',
      enabled: true,
      autoApprove: false,
      version: 1,
      createdAt: now,
      updatedAt: now,
    });
  });
  mockFeed.mockResolvedValue({
    text: JSON.stringify([
      { key: 'old', name: '上游新名称', api: 'https://video.example.com/api' },
    ]),
  });
  let catalog = await submitSourceJob(
    {
      action: 'discover',
      channelIds: ['feed'],
      operationId: 'sync-one',
      expectedRevision: mockDocument!.revision,
    },
    'admin'
  );
  await processSourceJob(catalog.jobs[0].id);
  expect(mockDocument!.sources[0]).toMatchObject({
    key: 'old',
    name: '旧来源',
    state: 'paused',
  });
  expect(
    mockDocument!.sources[0].origins.find(
      (origin) => origin.channelId === 'feed'
    )?.sourceName
  ).toBe('上游新名称');
  mockFeed.mockResolvedValue({ text: '[]' });
  catalog = await submitSourceJob(
    {
      action: 'discover',
      channelIds: ['feed'],
      operationId: 'sync-two',
      expectedRevision: mockDocument!.revision,
    },
    'admin'
  );
  await processSourceJob(
    catalog.jobs.find((job) => job.state === 'queued')!.id
  );
  expect(mockDocument!.sources[0].state).toBe('paused');
  expect(
    mockDocument!.sources[0].origins.find(
      (origin) => origin.channelId === 'feed'
    )?.missingSince
  ).toEqual(expect.any(Number));
});

test('distinct TVBox entries sharing a crawler identifier each consume the new-candidate budget', async () => {
  await mutateSourceCatalog((catalog) => {
    const now = Date.now();
    catalog.settings.automaticChecks = false;
    catalog.settings.dailyCandidateLimit = 2;
    catalog.channels.push({
      id: 'shared-spider-feed',
      name: '共享爬虫订阅',
      url: 'https://feed.example.com/tvbox',
      enabled: true,
      autoApprove: false,
      version: 1,
      createdAt: now,
      updatedAt: now,
    });
  });
  mockFeed.mockResolvedValue({
    text: JSON.stringify({
      sites: Array.from({ length: 5 }, (_, index) => ({
        key: `shared-${index}`,
        name: `爬虫站点 ${index}`,
        api: 'csp_Shared',
        type: 3,
      })),
    }),
  });
  const sync = async (operationId: string) => {
    const catalog = await submitSourceJob(
      {
        action: 'discover',
        channelIds: ['shared-spider-feed'],
        operationId,
        expectedRevision: mockDocument!.revision,
      },
      'admin'
    );
    await processSourceJob(
      catalog.jobs.find((job) => job.state === 'queued')!.id
    );
  };
  await sync('discover-shared-first');
  expect(mockDocument!.candidates).toHaveLength(2);
  expect(
    mockDocument!.candidates.map((candidate) => candidate.suggestedKey)
  ).toEqual(['shared-0', 'shared-1']);
  expect(mockDocument!.usage.discovered).toBe(2);
  expect(mockDocument!.jobs[0].results[0].message).toBe(
    '新增 2 个候选，3 项因每日上限暂缓'
  );
  await sync('discover-shared-again');
  expect(mockDocument!.candidates).toHaveLength(2);
  expect(mockDocument!.usage.discovered).toBe(2);
  expect(mockDocument!.usage.checks).toBe(0);
  expect(mockDiagnose).not.toHaveBeenCalled();
  mockFeed.mockResolvedValue({
    text: JSON.stringify({
      sites: [
        { key: 'shared-0', name: '爬虫站点 0', api: 'csp_Shared', type: 3 },
      ],
    }),
  });
  await sync('discover-shared-removed');
  expect(mockDocument!.candidates[0].origins[0].missingSince).toBeUndefined();
  expect(mockDocument!.candidates[1].origins[0].missingSince).toEqual(
    expect.any(Number)
  );
  expect(mockDocument!.candidates).toHaveLength(2);
  expect(mockDocument!.usage.discovered).toBe(2);
});

test('legacy spider entries are excluded from new checks and old queued entries consume no quota', async () => {
  const catalog = await mutateSourceCatalog((draft) => {
    draft.settings.automaticChecks = false;
    draft.sources.push({
      ...copy(draft.sources[0]),
      key: 'spider',
      api: 'csp_Legacy',
      name: '旧爬虫',
    });
  });
  const request = await submitSourceJob(
    {
      action: 'check',
      keys: ['old', 'spider'],
      operationId: 'compatible-only',
      expectedRevision: catalog.revision,
    },
    'admin'
  );
  expect(request.jobs[0].targets.map((target) => target.id)).toEqual(['old']);
  const queued = await mutateSourceCatalog(
    (draft) => {
      appendJob(
        draft,
        'check',
        [{ kind: 'source', id: 'spider', version: 1, label: '旧爬虫' }],
        '旧任务'
      );
    },
    { management: false }
  );
  const job = queued.jobs.find((entry) => entry.actor === '旧任务')!;
  await processSourceJob(job.id);
  expect(
    mockDocument!.jobs.find((entry) => entry.id === job.id)?.results[0].status
  ).toBe('skipped');
  expect(mockDocument!.usage.checks).toBe(0);
  expect(mockDiagnose).not.toHaveBeenCalled();
  expect(
    mockDocument!.sources.find((source) => source.key === 'spider')?.state
  ).toBe('active');
});

test.each([
  {
    api: 'https://fresh.example.com/spider.js',
    metadata: undefined,
    state: 'pending' as const,
  },
  {
    api: 'https://fresh.example.com/api',
    metadata: { type: 3 },
    state: 'pending' as const,
  },
  {
    api: 'https://fresh.example.com/api',
    metadata: undefined,
    state: 'unsupported' as const,
  },
])(
  'unsupported candidates ($api, $state, $metadata) are skipped once without automatic rescheduling or quota use',
  async ({ api, metadata, state }) => {
    const preview = await previewImport(
      {
        action: 'preview',
        format: 'single',
        input: 'https://fresh.example.com/api',
        operationId: 'preview-legacy-candidate',
        expectedRevision: 0,
      },
      'admin'
    );
    const legacy = await mutateSourceCatalog((draft) => {
      draft.settings.automaticChecks = true;
      draft.candidates[0].api = api;
      draft.candidates[0].importMetadata = metadata;
      draft.candidates[0].state = state;
    });
    const candidate = legacy.candidates[0];
    expect(preview.candidates[0].state).toBe('pending');
    const selected = await submitSourceJob(
      {
        action: 'check',
        keys: ['old'],
        candidateIds: [candidate.id],
        operationId: 'skip-unsupported-candidate',
        expectedRevision: legacy.revision,
      },
      'admin'
    );
    expect(selected.jobs[0].targets.map((target) => target.id)).toEqual([
      'old',
    ]);
    const queued = await mutateSourceCatalog(
      (draft) => {
        draft.jobs = [];
        appendJob(
          draft,
          'check',
          [
            {
              kind: 'candidate',
              id: candidate.id,
              version: 1,
              label: '旧脚本候选',
            },
          ],
          '旧任务'
        );
      },
      { management: false }
    );
    mockSend.mockClear();
    await processSourceJob(queued.jobs[0].id);
    expect(mockDocument!.jobs).toHaveLength(1);
    expect(mockDocument!.jobs[0].results[0].status).toBe('skipped');
    expect(mockDocument!.usage.checks).toBe(0);
    expect(mockDiagnose).not.toHaveBeenCalled();
    expect(mockSend).not.toHaveBeenCalled();
  }
);

/** @jest-environment node */
/* eslint-disable @typescript-eslint/no-non-null-assertion -- fixtures are initialized before assertions */
import { classifyEntry, endpointIdentity, parseSourceInput } from '../model';
import { getSourceCatalog, mutateSourceCatalog } from '../repository';
import { applySourceCommand, previewImport } from '../service';
import type { SourceCandidate, SourceCatalog, SourceCommand } from '../types';

let mockDocument: SourceCatalog | null = null;
let mockWrites = 0;
const mockFeed = jest.fn();
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
jest.mock('@/lib/config', () => ({
  getLegacySourceConfig: jest.fn(async () => [
    {
      key: 'old',
      name: '原有来源',
      api: 'https://video.example.com/api.php/provide/vod/',
      from: 'config',
    },
    {
      key: 'paused',
      name: '原有暂停',
      api: 'https://paused.example.com/api',
      from: 'custom',
      disabled: true,
    },
  ]),
}));
jest.mock('@/lib/db', () => ({
  getStorage: () => ({
    readDocument: async () => (mockDocument ? clone(mockDocument) : null),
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
        return {
          applied: false,
          document: mockDocument && clone(mockDocument),
        };
      mockDocument = {
        ...clone(next),
        schemaRevision: (mockDocument?.schemaRevision ?? 0) + 1,
      };
      mockWrites++;
      return { applied: true, document: clone(mockDocument) };
    },
  }),
}));
jest.mock('../safe-fetch', () => ({
  ...jest.requireActual('../safe-fetch'),
  safeFetchText: (...args: unknown[]) => mockFeed(...args),
}));
let seq = 0;
const command = (value: SourceCommand): SourceCommand => ({
  operationId: `operation-${++seq}`,
  expectedRevision: mockDocument?.revision ?? 0,
  ...value,
});

beforeEach(() => {
  process.env.NEXT_PUBLIC_STORAGE_TYPE = 'redis';
  mockDocument = null;
  mockWrites = 0;
  mockFeed.mockReset();
  seq = 0;
});

async function seedLegacyHttpCandidate(
  overrides: Partial<SourceCandidate> = {}
) {
  await getSourceCatalog();
  await mutateSourceCatalog((catalog) => {
    catalog.candidates.push({
      id: 'legacy-http',
      name: '原有候选',
      api: 'https://legacy-reimport.example.com/api',
      state: 'unsupported',
      version: 4,
      origins: [],
      firstSeenAt: 1,
      lastSeenAt: 1,
      updatedAt: 1,
      diagnostic: {
        version: 4,
        status: 'passed',
        checkedAt: Date.now(),
        expiresAt: Date.now() + 60000,
        vantage: 'server',
        protocol: 'maccms-json',
        stages: [],
        message: '旧检查结果',
        sampleCount: 1,
        playbackVerified: false,
      },
      ...overrides,
    });
  });
}

test('migrates existing keys and disabled intent exactly once, without sharing snapshots', async () => {
  const first = await getSourceCatalog();
  expect(first.sources.map((source) => [source.key, source.state])).toEqual([
    ['old', 'active'],
    ['paused', 'paused'],
  ]);
  first.sources[0].name = 'unsaved';
  const second = await getSourceCatalog();
  expect(second.sources[0].name).toBe('原有来源');
  expect(mockWrites).toBe(1);
});

test('endpoint identity retains credentials-in-query and semantic parameters while deduplicating request controls', () => {
  expect(
    endpointIdentity(
      'https://video.example.com/api.php/provide/vod/?token=a&ac=list&pg=3'
    )
  ).toBe(
    endpointIdentity('https://video.example.com/api.php/provide/vod?token=a')
  );
  expect(endpointIdentity('https://video.example.com/api?token=a')).not.toBe(
    endpointIdentity('https://video.example.com/api?token=b')
  );
  expect(
    parseSourceInput(
      '{sites:[{key:"spider",name:"爬虫",api:"csp_X",type:3}]}'
    )[0].kind
  ).toBe('unsupported');
  expect(parseSourceInput('http://127.1/api')[0].kind).toBe('invalid');
});

test('preview includes archived duplicates and stages address changes instead of replacing them', async () => {
  await getSourceCatalog();
  await applySourceCommand(
    command({ action: 'state', keys: ['old'], state: 'archived' }),
    'admin'
  );
  const preview = await previewImport(
    command({
      action: 'preview',
      format: 'text',
      input: JSON.stringify([
        { name: '重复', api: 'https://video.example.com/api.php/provide/vod' },
        {
          key: 'paused',
          name: '订阅名称',
          api: 'https://changed.example.com/api',
        },
      ]),
    }),
    'admin'
  );
  expect(preview.plans[0].entries.map((entry) => entry.kind)).toEqual([
    'duplicate',
    'update',
  ]);
  expect(preview.sources[0].state).toBe('archived');
  expect(preview.sources[1].api).toBe('https://paused.example.com/api');
  expect(preview.sources[1].name).toBe('原有暂停');
});

test('explicit XML can be previewed while encoded JAR and script endpoints remain unsupported', async () => {
  const catalog = await getSourceCatalog();
  for (const api of [
    'https://video.example.com/api?at=xml',
    'https://video.example.com/feed.xml',
  ]) {
    const entry = parseSourceInput(api)[0];
    expect(entry).toMatchObject({ kind: 'new', protocol: 'maccms-xml' });
    expect(classifyEntry(entry, catalog).kind).toBe('new');
  }
  for (const api of [
    'https://video.example.com/spider%2Ejar?version=2',
    'https://video.example.com/crawler.js?version=2',
  ]) {
    const entry = parseSourceInput(api)[0];
    expect(entry.kind).toBe('unsupported');
    expect(classifyEntry({ ...entry, kind: 'new' }, catalog).kind).toBe(
      'unsupported'
    );
  }
  expect(
    parseSourceInput('https://video.example.com/unknown-api')[0].kind
  ).toBe('new');
});

test('TVBox type0 and type1 retain their format hints while type3 and ext remain nonexecutable', async () => {
  await getSourceCatalog();
  const preview = await previewImport(
    command({
      action: 'preview',
      format: 'text',
      input: JSON.stringify({
        sites: [
          { key: 'xml', api: 'https://xml.example.com/api', type: 0 },
          { key: 'json', api: 'https://json.example.com/api', type: '1' },
          {
            key: 'spider',
            api: 'https://spider.example.com/api?at=xml',
            type: 3,
            ext: { api: 'https://do-not-guess.example.com/api' },
          },
        ],
      }),
    }),
    'admin'
  );
  expect(preview.plans[0].entries.map((entry) => entry.kind)).toEqual([
    'new',
    'new',
    'unsupported',
  ]);
  expect(preview.candidates[0]).toMatchObject({
    protocol: 'maccms-xml',
    importMetadata: { type: 0 },
  });
  expect(preview.candidates[1]).toMatchObject({
    protocol: 'maccms-json',
    importMetadata: { type: '1' },
  });
  expect(preview.candidates[2]).toMatchObject({
    state: 'unsupported',
    api: 'https://spider.example.com/api?at=xml',
    importMetadata: { type: 3 },
    compatibility: { supported: false },
  });
  expect(preview.candidates[2]).not.toHaveProperty('ext');
  const plan = preview.plans[0];
  const committed = await applySourceCommand(
    command({
      action: 'commit',
      planId: plan.id,
      entryIds: [plan.entries[0].entryId],
      state: 'paused',
    }),
    'admin'
  );
  expect(
    committed.sources.find((source) => source.key === 'xml')
  ).toMatchObject({
    protocol: 'maccms-xml',
    importMetadata: { type: 0 },
    state: 'paused',
  });
});

test('same crawler identifier retains separate original entries and reimport does not undo an ignored decision', async () => {
  await getSourceCatalog();
  const input = JSON.stringify({
    sites: [
      { key: 'a', name: '原站 A', api: 'csp_Shared', type: 3 },
      { key: 'b', name: '原站 B', api: 'csp_Shared', type: 3 },
    ],
  });
  let preview = await previewImport(
    command({ action: 'preview', format: 'text', input }),
    'admin'
  );
  expect(preview.candidates).toHaveLength(2);
  const firstId = preview.candidates[0].id;
  await mutateSourceCatalog((catalog) => {
    catalog.candidates[0].state = 'ignored';
  });
  preview = await previewImport(
    command({ action: 'preview', format: 'text', input }),
    'admin'
  );
  expect(preview.candidates).toHaveLength(2);
  expect(preview.candidates[0]).toMatchObject({
    id: firstId,
    state: 'ignored',
    suggestedKey: 'a',
  });
});

test.each([0, 1])(
  'manual type %s reimport repairs an ambiguous legacy candidate and requires new evidence before activation',
  async (type) => {
    await seedLegacyHttpCandidate();
    const preview = await previewImport(
      command({
        action: 'preview',
        format: 'text',
        input: JSON.stringify({
          sites: [
            {
              name: '原有候选',
              api: 'https://legacy-reimport.example.com/api',
              type,
            },
          ],
        }),
      }),
      'admin'
    );
    expect(preview.candidates).toHaveLength(1);
    expect(preview.candidates[0]).toMatchObject({
      id: 'legacy-http',
      state: 'pending',
      version: 5,
      importMetadata: { type },
      protocol: type === 0 ? 'maccms-xml' : 'maccms-json',
    });
    expect(preview.candidates[0].diagnostic).toBeUndefined();
    const plan = preview.plans[preview.plans.length - 1];
    const entry = plan.entries[0];
    expect(entry).toMatchObject({
      kind: 'new',
      candidateId: 'legacy-http',
      candidateVersion: 5,
    });
    await expect(
      applySourceCommand(
        command({
          action: 'commit',
          planId: plan.id,
          entryIds: [entry.entryId],
          state: 'active',
        }),
        'admin'
      )
    ).rejects.toMatchObject({ code: 'CHECK_REQUIRED' });
    const committed = await applySourceCommand(
      command({
        action: 'commit',
        planId: plan.id,
        entryIds: [entry.entryId],
        state: 'paused',
      }),
      'admin'
    );
    expect(
      committed.sources.find((source) => source.api === entry.api)
    ).toMatchObject({
      state: 'paused',
      requiresCheck: true,
      importMetadata: { type },
      protocol: type === 0 ? 'maccms-xml' : 'maccms-json',
    });
  }
);

test.each(['ignored', 'connected'] as const)(
  'manual type0 reimport preserves a %s candidate decision',
  async (state) => {
    await seedLegacyHttpCandidate({ state });
    const preview = await previewImport(
      command({
        action: 'preview',
        format: 'text',
        input: JSON.stringify({
          sites: [
            {
              name: '原有候选',
              api: 'https://legacy-reimport.example.com/api',
              type: 0,
            },
          ],
        }),
      }),
      'admin'
    );
    expect(preview.candidates).toHaveLength(1);
    expect(preview.candidates[0]).toMatchObject({
      id: 'legacy-http',
      state,
      version: 4,
    });
    expect(preview.candidates[0].importMetadata).toBeUndefined();
  }
);

test('a subscription type0 hint cannot repair an unsupported candidate on the administrator’s behalf', async () => {
  await seedLegacyHttpCandidate();
  mockFeed.mockResolvedValue({
    text: JSON.stringify({
      sites: [
        {
          name: '原有候选',
          api: 'https://legacy-reimport.example.com/api',
          type: 0,
        },
      ],
    }),
  });
  const preview = await previewImport(
    command({
      action: 'preview',
      format: 'subscription',
      input: 'https://subscription.example.com/catalog.json',
    }),
    'admin'
  );
  expect(preview.candidates[0]).toMatchObject({
    id: 'legacy-http',
    state: 'unsupported',
    version: 4,
  });
  expect(preview.candidates[0].importMetadata).toBeUndefined();
});

test('manual reimport does not overwrite a conflicting retained type hint', async () => {
  await seedLegacyHttpCandidate({ importMetadata: { type: 1 } });
  const preview = await previewImport(
    command({
      action: 'preview',
      format: 'text',
      input: JSON.stringify({
        sites: [
          {
            name: '原有候选',
            api: 'https://legacy-reimport.example.com/api',
            type: 0,
          },
        ],
      }),
    }),
    'admin'
  );
  expect(preview.candidates).toHaveLength(1);
  expect(preview.candidates[0]).toMatchObject({
    id: 'legacy-http',
    state: 'unsupported',
    version: 4,
    importMetadata: { type: 1 },
  });
});

test('accepts the full 266-entry input and bounds larger imports at 500 entries', () => {
  const rows = Array.from({ length: 501 }, (_, index) => ({
    key: `key-${index}`,
    name: `Source ${index}`,
    api: `https://api.example.com/vod/${index}`,
  }));
  expect(parseSourceInput(JSON.stringify(rows.slice(0, 266)))).toHaveLength(
    266
  );
  expect(parseSourceInput(JSON.stringify(rows.slice(0, 500)))).toHaveLength(
    500
  );
  expect(() => parseSourceInput(JSON.stringify(rows))).toThrow('500');
});

test('commit requires current passed evidence for active, allows paused, and replay is idempotent', async () => {
  await getSourceCatalog();
  let catalog = await previewImport(
    command({
      action: 'preview',
      format: 'single',
      input: 'https://new.example.com/api',
      name: '新来源',
    }),
    'admin'
  );
  const plan = catalog.plans[0];
  const request = command({
    action: 'commit',
    planId: plan.id,
    entryIds: [plan.entries[0].entryId],
    state: 'active',
  });
  await expect(applySourceCommand(request, 'admin')).rejects.toMatchObject({
    code: 'CHECK_REQUIRED',
  });
  catalog = await applySourceCommand({ ...request, state: 'paused' }, 'admin');
  expect(catalog.sources).toHaveLength(3);
  const writes = mockWrites;
  const replay = await applySourceCommand(
    { ...request, state: 'paused' },
    'admin'
  );
  expect(replay.sources).toHaveLength(3);
  expect(mockWrites).toBe(writes);
});

test('bulk operations are atomic and stale management revisions cannot overwrite newer intent', async () => {
  await getSourceCatalog();
  await expect(
    applySourceCommand(
      command({ action: 'state', keys: ['old', 'missing'], state: 'archived' }),
      'admin'
    )
  ).rejects.toThrow();
  expect(mockDocument!.sources[0].state).toBe('active');
  const stale = command({ action: 'state', keys: ['old'], state: 'archived' });
  await applySourceCommand(
    command({ action: 'state', keys: ['paused'], state: 'active' }),
    'admin'
  );
  await expect(applySourceCommand(stale, 'admin')).rejects.toMatchObject({
    code: 'REVISION_CONFLICT',
  });
  expect(mockDocument!.sources[0].state).toBe('active');
});

test('background result writes do not invalidate management revision and archive restore is paused', async () => {
  await getSourceCatalog();
  const request = command({
    action: 'state',
    keys: ['old'],
    state: 'archived',
  });
  await mutateSourceCatalog(
    (catalog) => {
      catalog.usage.checks++;
    },
    { management: false }
  );
  await applySourceCommand(request, 'admin');
  const restored = await applySourceCommand(
    command({ action: 'state', keys: ['old'], state: 'active' }),
    'admin'
  );
  expect(restored.sources[0].state).toBe('paused');
});

test('address replacement keeps identity, pauses recommendation, and cannot be resumed unchecked', async () => {
  await getSourceCatalog();
  const catalog = await applySourceCommand(
    command({
      action: 'edit',
      key: 'old',
      name: '原有来源',
      api: 'https://replacement.example.com/api',
    }),
    'admin'
  );
  expect(catalog.sources[0]).toMatchObject({
    key: 'old',
    state: 'paused',
    requiresCheck: true,
  });
  await expect(
    applySourceCommand(
      command({ action: 'state', keys: ['old'], state: 'active' }),
      'admin'
    )
  ).rejects.toMatchObject({ code: 'CHECK_REQUIRED' });
});

test('undo never overwrites a later edit, and partial visible-list reorder cannot drop hidden sources', async () => {
  await getSourceCatalog();
  const first = command({ action: 'state', keys: ['old'], state: 'paused' });
  await applySourceCommand(first, 'admin');
  await applySourceCommand(
    command({
      action: 'edit',
      key: 'old',
      name: '手动名称',
      api: 'https://video.example.com/api.php/provide/vod/',
    }),
    'admin'
  );
  await expect(
    applySourceCommand(
      command({ action: 'undo', targetOperationId: first.operationId }),
      'admin'
    )
  ).rejects.toMatchObject({ code: 'UNDO_CONFLICT' });
  await expect(
    applySourceCommand(command({ action: 'reorder', keys: ['old'] }), 'admin')
  ).rejects.toMatchObject({ status: 409 });
  expect(mockDocument!.sources).toHaveLength(2);
});

test('editing an archived source preserves the archive and undo removes newly added optional fields', async () => {
  await getSourceCatalog();
  const edit = command({
    action: 'edit',
    key: 'old',
    name: '原有来源',
    api: 'https://video.example.com/api.php/provide/vod/',
    detail: 'https://details.example.com',
  });
  await applySourceCommand(edit, 'admin');
  let catalog = await applySourceCommand(
    command({ action: 'undo', targetOperationId: edit.operationId }),
    'admin'
  );
  expect(catalog.sources[0].detail).toBeUndefined();
  expect(catalog.sources[0].requiresCheck).toBeUndefined();
  await applySourceCommand(
    command({ action: 'state', keys: ['old'], state: 'archived' }),
    'admin'
  );
  catalog = await applySourceCommand(
    command({
      action: 'edit',
      key: 'old',
      name: '归档来源',
      api: 'https://another.example.com/api',
    }),
    'admin'
  );
  expect(catalog.sources[0].state).toBe('archived');
});

test('stale passed evidence cannot be used to activate a new source through paused import', async () => {
  await getSourceCatalog();
  let catalog = await previewImport(
    command({
      action: 'preview',
      format: 'single',
      input: 'https://new.example.com/api',
    }),
    'admin'
  );
  const plan = catalog.plans[0];
  await mutateSourceCatalog(
    (draft) => {
      draft.candidates[0].diagnostic = {
        version: 1,
        status: 'passed',
        checkedAt: 1,
        expiresAt: 2,
        vantage: 'server',
        stages: [],
        sampleCount: 1,
        message: 'old',
        playbackVerified: false,
      };
    },
    { management: false }
  );
  catalog = await applySourceCommand(
    command({
      action: 'commit',
      planId: plan.id,
      entryIds: [plan.entries[0].entryId],
      state: 'paused',
    }),
    'admin'
  );
  const key = catalog.sources[2].key;
  await expect(
    applySourceCommand(
      command({ action: 'state', keys: [key], state: 'active' }),
      'admin'
    )
  ).rejects.toMatchObject({ code: 'CHECK_REQUIRED' });
});

test('manual preview updates the actual candidate and rejects an older preview after details change', async () => {
  await getSourceCatalog();
  const first = await previewImport(
    command({
      action: 'preview',
      format: 'text',
      input: JSON.stringify([
        {
          api: 'https://new.example.com/api',
          name: '名称A',
          detail: 'https://a.example.com/',
        },
      ]),
    }),
    'admin'
  );
  const oldPlan = first.plans[0];
  const second = await previewImport(
    command({
      action: 'preview',
      format: 'text',
      input: JSON.stringify([
        {
          api: 'https://new.example.com/api',
          name: '名称B',
          detail: 'https://b.example.com/',
        },
      ]),
    }),
    'admin'
  );
  const plan = second.plans[1];
  expect(plan.entries[0]).toMatchObject({
    name: '名称B',
    detail: 'https://b.example.com/',
    candidateVersion: 2,
  });
  await expect(
    applySourceCommand(
      command({
        action: 'commit',
        planId: oldPlan.id,
        entryIds: [oldPlan.entries[0].entryId],
        state: 'paused',
      }),
      'admin'
    )
  ).rejects.toMatchObject({ status: 409 });
  const committed = await applySourceCommand(
    command({
      action: 'commit',
      planId: plan.id,
      entryIds: [plan.entries[0].entryId],
      state: 'paused',
    }),
    'admin'
  );
  expect(committed.sources[2]).toMatchObject({
    name: '名称B',
    detail: 'https://b.example.com/',
  });
});

test('undoing a newly imported source archives it instead of destroying its playback identity', async () => {
  await getSourceCatalog();
  const catalog = await previewImport(
    command({
      action: 'preview',
      format: 'single',
      input: 'https://new.example.com/api',
    }),
    'admin'
  );
  const plan = catalog.plans[0];
  const create = command({
    action: 'commit',
    planId: plan.id,
    entryIds: [plan.entries[0].entryId],
    state: 'paused',
  });
  const added = await applySourceCommand(create, 'admin');
  const key = added.sources[2].key;
  const undone = await applySourceCommand(
    command({ action: 'undo', targetOperationId: create.operationId }),
    'admin'
  );
  expect(undone.sources.find((source) => source.key === key)?.state).toBe(
    'archived'
  );
  expect(undone.sources).toHaveLength(3);
});

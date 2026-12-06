/** @jest-environment node */
/* eslint-disable @typescript-eslint/no-non-null-assertion -- storage fixtures are initialized before each test */
import { getSourceCatalog, mutateSourceCatalog } from '../repository';
import { applySourceCommand, previewImport } from '../service';
import type { SourceCatalog } from '../types';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
let mockDocument: SourceCatalog | null;
let mockWrites = 0;

jest.mock('@/lib/config', () => ({
  getLegacySourceConfig: async () => [
    {
      key: 'http',
      name: 'HTTP 接口',
      api: 'https://video.example/api',
      from: 'config',
    },
    ...Array.from({ length: 214 }, (_, index) => ({
      key: `extension-${index}`,
      name: `历史扩展 ${index}`,
      api: `csp_Legacy${index}`,
      from: 'custom',
    })),
  ],
}));

jest.mock('@/lib/db', () => ({
  getStorage: () => ({
    readDocument: async () => mockDocument && clone(mockDocument),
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

beforeEach(async () => {
  process.env.NEXT_PUBLIC_STORAGE_TYPE = 'redis';
  mockDocument = null;
  mockWrites = 0;
  await getSourceCatalog();
});

test('archives over 200 legacy entries atomically and undoes them without changing identities or other sources', async () => {
  const keys = mockDocument!.sources
    .filter((source) => source.key !== 'http')
    .map((source) => source.key);
  const command = {
    action: 'state',
    operationId: 'archive-legacy',
    expectedRevision: 0,
    keys,
    state: 'archived',
  };
  const archived = await applySourceCommand(command, 'admin');
  expect(mockWrites).toBe(2);
  expect(
    archived.sources.filter((source) => source.state === 'archived')
  ).toHaveLength(214);
  expect(archived.sources[0]).toMatchObject({
    key: 'http',
    state: 'active',
    version: 1,
  });
  expect(archived.operations[0]).toMatchObject({
    affectedKeys: keys,
    undoable: true,
  });
  await applySourceCommand(command, 'admin');
  expect(mockWrites).toBe(2);

  const undone = await applySourceCommand(
    {
      action: 'undo',
      operationId: 'undo-legacy',
      expectedRevision: archived.revision,
      targetOperationId: 'archive-legacy',
    },
    'admin'
  );
  expect(mockWrites).toBe(3);
  expect(
    undone.sources
      .filter((source) => source.state === 'paused')
      .map((source) => source.key)
  ).toEqual(keys);
  expect(undone.sources[0]).toMatchObject({
    key: 'http',
    state: 'active',
    version: 1,
  });
  expect(undone.sources).toHaveLength(215);
  expect(undone.usage.checks).toBe(0);
});

test('a missing member rejects the entire batch without partially archiving existing sources', async () => {
  const before = clone(mockDocument);
  await expect(
    applySourceCommand(
      {
        action: 'state',
        operationId: 'invalid-batch',
        expectedRevision: 0,
        keys: [...mockDocument!.sources.map((source) => source.key), 'missing'],
        state: 'archived',
      },
      'admin'
    )
  ).rejects.toMatchObject({ status: 409 });
  expect(mockDocument).toEqual(before);
  expect(mockWrites).toBe(1);
});

test('an oversized batch is rejected before any source or operation is written', async () => {
  const before = clone(mockDocument);
  await expect(
    applySourceCommand(
      {
        action: 'state',
        operationId: 'oversized-batch',
        expectedRevision: 0,
        keys: Array.from({ length: 501 }, (_, index) => `extension-${index}`),
        state: 'archived',
      },
      'admin'
    )
  ).rejects.toMatchObject({ status: 400 });
  expect(mockDocument).toEqual(before);
  expect(mockWrites).toBe(1);
});

test.each(['https://replacement.example/api', 'https://video.example/api'])(
  'manual endpoint repair (%s) clears imported adapter metadata and requires a fresh check',
  async (api) => {
    const before = await mutateSourceCatalog((catalog) => {
      catalog.sources[0].importMetadata = { type: 3 };
    });
    const repaired = await applySourceCommand(
      {
        action: 'edit',
        operationId: 'repair-adapter',
        expectedRevision: before.revision,
        key: 'http',
        name: '修复后的接口',
        api,
      },
      'admin'
    );
    expect(repaired.sources[0]).toMatchObject({
      key: 'http',
      api,
      state: 'paused',
      requiresCheck: true,
      compatibility: { supported: true },
    });
    expect(repaired.sources[0].importMetadata).toBeUndefined();
    expect(repaired.sources[0].unsupportedReason).toBeUndefined();
    await expect(
      applySourceCommand(
        {
          action: 'state',
          operationId: 'premature-enable',
          expectedRevision: repaired.revision,
          keys: ['http'],
          state: 'active',
        },
        'admin'
      )
    ).rejects.toMatchObject({ code: 'CHECK_REQUIRED' });
  }
);

test('a name-only edit preserves the original XML format hint', async () => {
  const before = await mutateSourceCatalog((catalog) => {
    catalog.sources[0].importMetadata = { type: 0 };
  });
  const renamed = await applySourceCommand(
    {
      action: 'edit',
      operationId: 'rename-xml',
      expectedRevision: before.revision,
      key: 'http',
      name: 'XML 接口新名称',
      api: 'https://video.example/api',
    },
    'admin'
  );
  expect(renamed.sources[0]).toMatchObject({
    state: 'active',
    importMetadata: { type: 0 },
    protocol: 'maccms-xml',
  });
});

test('a preview with over 200 compatible entries can be connected in one atomic batch', async () => {
  const preview = await previewImport(
    {
      action: 'preview',
      operationId: 'preview-large-import',
      expectedRevision: 0,
      format: 'text',
      input: JSON.stringify(
        Array.from({ length: 201 }, (_, index) => ({
          key: `fresh-${index}`,
          name: `新接口 ${index}`,
          api: `https://fresh-${index}.example/api`,
          type: index % 2,
        }))
      ),
    },
    'admin'
  );
  const plan = preview.plans[0];
  expect(plan.entries).toHaveLength(201);
  const result = await applySourceCommand(
    {
      action: 'commit',
      operationId: 'commit-large-import',
      expectedRevision: preview.revision,
      planId: plan.id,
      entryIds: plan.entries.map((entry) => entry.entryId),
      state: 'paused',
    },
    'admin'
  );
  expect(result.sources).toHaveLength(416);
  expect(
    result.sources.filter((source) => source.key.startsWith('fresh-'))
  ).toHaveLength(201);
  expect(
    result.sources.find((source) => source.key === 'fresh-0')
  ).toMatchObject({
    state: 'paused',
    protocol: 'maccms-xml',
    importMetadata: { type: 0 },
  });
  expect(
    result.sources.find((source) => source.key === 'fresh-1')
  ).toMatchObject({
    state: 'paused',
    protocol: 'maccms-json',
    importMetadata: { type: 1 },
  });
  expect(result.usage.checks).toBe(0);
  expect(mockWrites).toBe(3);
});

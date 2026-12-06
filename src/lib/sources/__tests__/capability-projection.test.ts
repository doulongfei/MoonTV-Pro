/** @jest-environment node */
import {
  availableApiSites,
  getAvailableApiSites,
  getDetailApiSite,
} from '@/lib/config';
import { getStorage } from '@/lib/db';

import { getSourceCatalog, initialSourceCatalog } from '../repository';
import type { ManagedSource, SourceCatalog } from '../types';

jest.mock('@/lib/db', () => ({ getStorage: jest.fn() }));
jest.mock('@/lib/runtime', () => ({ api_site: {}, cache_time: 60 }));

const source = (
  key: string,
  api: string,
  state: ManagedSource['state'] = 'active'
): ManagedSource => ({
  key,
  api,
  state,
  name: key,
  from: 'custom',
  protocol: 'maccms-json',
  version: 2,
  createdAt: 1,
  updatedAt: 1,
  origins: [],
});
const catalog = (sources: ManagedSource[]): SourceCatalog => ({
  schemaVersion: 1,
  schemaRevision: 7,
  revision: 3,
  createdAt: 1,
  updatedAt: 1,
  sources,
  candidates: [],
  channels: [],
  jobs: [],
  operations: [],
  plans: [],
  settings: {
    automaticDiscovery: false,
    automaticChecks: true,
    dailyCandidateLimit: 20,
    dailyCheckLimit: 100,
  },
  usage: { date: '2026-12-06', checks: 0, discovered: 0 },
});
const read = jest.fn();
const cas = jest.fn();
const adminRead = jest.fn();

beforeEach(() => {
  process.env.NEXT_PUBLIC_STORAGE_TYPE = 'redis';
  jest.clearAllMocks();
  (getStorage as jest.Mock).mockReturnValue({
    readDocument: read,
    compareAndSetDocument: cas,
    getAdminConfig: adminRead,
  });
});
afterEach(() => {
  delete process.env.NEXT_PUBLIC_STORAGE_TYPE;
});

it('projects incompatible legacy sources without changing stored state, identity or revisions', async () => {
  const stored = catalog([
    source('keep-key', 'csp_Legacy'),
    {
      ...source('repaired', 'https://api.example/unknown'),
      unsupportedReason: 'old derived reason',
    },
  ]);
  stored.sources.forEach(Object.freeze);
  Object.freeze(stored.sources);
  Object.freeze(stored);
  read.mockResolvedValue(stored);
  const projected = await getSourceCatalog();
  expect(projected).toMatchObject({ schemaRevision: 7, revision: 3 });
  expect(projected.sources[0]).toMatchObject({
    key: 'keep-key',
    api: 'csp_Legacy',
    state: 'active',
    version: 2,
    unsupportedReason: expect.any(String),
  });
  expect(projected.sources[1].unsupportedReason).toBeUndefined();
  expect(stored.sources[0]).not.toHaveProperty('unsupportedReason');
  expect(stored.sources[1].unsupportedReason).toBe('old derived reason');
  expect(cas).not.toHaveBeenCalled();
});

it('applies the same capability projection during initial migration without changing manual disabled intent', async () => {
  adminRead.mockResolvedValue({
    UserConfig: { AllowRegister: false, Users: [] },
    SiteConfig: {},
    SourceConfig: [
      {
        key: 'csp-key',
        name: 'Legacy',
        api: 'csp_XPath',
        from: 'custom',
        disabled: false,
      },
      {
        key: 'paused-key',
        name: 'Paused',
        api: 'https://api.example/vod?at=xml',
        from: 'config',
        disabled: true,
      },
    ],
  });
  const initial = await initialSourceCatalog();
  expect(initial.sources).toEqual([
    expect.objectContaining({
      key: 'csp-key',
      state: 'active',
      unsupportedReason: expect.any(String),
    }),
    expect.objectContaining({
      key: 'paused-key',
      state: 'paused',
      unsupportedReason: expect.any(String),
    }),
  ]);
  expect(cas).not.toHaveBeenCalled();
});

it('searches only compatible active sources while retaining unknown HTTP endpoints and existing detail-state behavior', async () => {
  read.mockResolvedValue(
    catalog([
      source('legacy', 'csp_Legacy'),
      source('xml', 'https://api.example/vod?at=xml'),
      source('unknown', 'https://unknown.example/unfamiliar'),
      source('paused', 'https://api.example/paused', 'paused'),
      source('archived', 'https://api.example/archived', 'archived'),
    ])
  );
  expect((await getAvailableApiSites()).map((site) => site.key)).toEqual([
    'unknown',
  ]);
  expect(await getDetailApiSite('paused')).toMatchObject({
    state: 'paused',
    site: { key: 'paused' },
  });
  expect(await getDetailApiSite('archived')).toEqual({ state: 'archived' });
  expect(
    availableApiSites({
      SourceConfig: [
        { key: 'legacy', api: 'csp_Legacy' },
        { key: 'unknown', api: 'https://unknown.example/anything' },
      ],
    } as never).map((site) => site.key)
  ).toEqual(['unknown']);
});

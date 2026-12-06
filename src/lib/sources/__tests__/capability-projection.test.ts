/** @jest-environment node */
import {
  availableApiSites,
  getAvailableApiSites,
  getDetailApiSite,
} from '@/lib/config';
import { getStorage } from '@/lib/db';

import { getSourceCatalog, initialSourceCatalog } from '../repository';
import type {
  ManagedSource,
  SourceCandidate,
  SourceCatalog,
  SourceDiagnostic,
} from '../types';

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
      protocol: 'maccms-xml',
      compatibility: expect.objectContaining({ supported: true }),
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
    'xml',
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

it('reopens only previously unsupported XML candidates without writing or undoing ignored/connected decisions', async () => {
  const stored = catalog([]);
  const candidate = (
    id: string,
    state: SourceCandidate['state'],
    api = 'https://api.example/vod?at=xml'
  ): SourceCandidate => ({
    id,
    name: id,
    api,
    state,
    version: 4,
    origins: [],
    firstSeenAt: 1,
    lastSeenAt: 2,
    updatedAt: 3,
  });
  stored.candidates = [
    candidate('xml', 'unsupported'),
    candidate('ignored', 'ignored'),
    candidate('connected', 'connected'),
    {
      ...candidate('typed-spider', 'unsupported'),
      importMetadata: { type: 3 },
    },
    candidate('unknown-http', 'unsupported', 'https://api.example/unknown'),
  ];
  stored.candidates.forEach(Object.freeze);
  Object.freeze(stored.candidates);
  Object.freeze(stored);
  read.mockResolvedValue(stored);

  const projected = await getSourceCatalog();
  expect(projected.candidates.map((entry) => entry.state)).toEqual([
    'pending',
    'ignored',
    'connected',
    'unsupported',
    'unsupported',
  ]);
  expect(projected.candidates[0]).toMatchObject({
    id: 'xml',
    version: 4,
    updatedAt: 3,
    protocol: 'maccms-xml',
    compatibility: { supported: true },
  });
  expect(projected.candidates[3]).toMatchObject({
    compatibility: { kind: 'tvbox-spider', supported: false },
    importMetadata: { type: 3 },
  });
  expect(projected).toMatchObject({ schemaRevision: 7, revision: 3 });
  expect(stored.candidates[0].state).toBe('unsupported');
  expect(stored.candidates[0]).not.toHaveProperty('compatibility');
  expect(cas).not.toHaveBeenCalled();
});

it('uses the observed protocol only while evidence still belongs to the current version and has not expired', async () => {
  const evidence: SourceDiagnostic = {
    version: 2,
    status: 'passed',
    protocol: 'maccms-xml',
    checkedAt: Date.now(),
    expiresAt: Date.now() + 60000,
    vantage: 'server',
    stages: [],
    message: '协议已验证',
    sampleCount: 1,
    playbackVerified: false,
  };
  const stored = catalog([
    {
      ...source('observed', 'https://api.example/unknown'),
      diagnostic: evidence,
    },
    {
      ...source('expired', 'https://api.example/unknown'),
      diagnostic: { ...evidence, expiresAt: 1 },
    },
    {
      ...source('changed', 'https://api.example/unknown'),
      diagnostic: { ...evidence, version: 1 },
    },
    {
      ...source('actual-json', 'https://api.example/vod?at=xml'),
      diagnostic: { ...evidence, protocol: 'maccms-json' },
    },
  ]);
  stored.candidates = [
    {
      id: 'checked-candidate',
      name: 'Checked',
      api: 'https://api.example/unknown',
      state: 'ready',
      version: 2,
      origins: [],
      firstSeenAt: 1,
      lastSeenAt: 1,
      updatedAt: 1,
      diagnostic: evidence,
    },
  ];
  read.mockResolvedValue(stored);
  const projected = await getSourceCatalog();
  expect(projected.sources.map((entry) => entry.protocol)).toEqual([
    'maccms-xml',
    'maccms-json',
    'maccms-json',
    'maccms-json',
  ]);
  expect(projected.candidates[0]).toMatchObject({
    state: 'ready',
    protocol: 'maccms-xml',
    version: 2,
  });
  expect(stored.sources[0].protocol).toBe('maccms-json');
  expect(cas).not.toHaveBeenCalled();
});

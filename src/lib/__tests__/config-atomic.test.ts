/** @jest-environment node */
import type { AdminConfig } from '../admin.types';
import {
  ConfigConflictError,
  getConfig,
  getConfigFresh,
  getLegacySourceConfig,
  invalidateConfigCache,
  resetConfig,
  updateAdminConfig,
} from '../config';
import { getStorage } from '../db';

jest.mock('../db', () => ({ getStorage: jest.fn() }));
jest.mock('../runtime', () => ({
  api_site: { builtin: { name: 'Builtin', api: 'https://api.example' } },
  cache_time: 60,
}));

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const fixture = (): AdminConfig => ({
  schemaRevision: 3,
  SiteConfig: {
    SiteName: 'Custom site',
    Announcement: 'notice',
    SearchDownstreamMaxPage: 2,
    SiteInterfaceCacheTime: 60,
    ImageProxy: '',
  },
  UserConfig: {
    AllowRegister: false,
    Users: [{ username: 'manager', role: 'admin', banned: true }],
  },
  SourceConfig: [
    {
      key: 'legacy',
      name: 'Legacy',
      api: 'https://legacy.example',
      from: 'custom',
      disabled: true,
    },
  ],
});

let stored: AdminConfig | null;
const read = jest.fn();
const cas = jest.fn();
const users = jest.fn();

describe('isolated, conditional administrator configuration', () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_STORAGE_TYPE = 'upstash';
    stored = fixture();
    invalidateConfigCache();
    read.mockReset().mockImplementation(async () => copy(stored));
    users.mockReset().mockResolvedValue([]);
    cas
      .mockReset()
      .mockImplementation(
        async (_name: string, expected: number | null, next: AdminConfig) => {
          const matches =
            expected === null
              ? stored === null
              : stored !== null && expected === (stored.schemaRevision ?? 0);
          if (matches)
            stored = {
              ...copy(next),
              schemaRevision: (stored?.schemaRevision ?? 0) + 1,
            };
          return { applied: matches, document: copy(stored) };
        }
      );
    (getStorage as jest.Mock).mockReturnValue({
      getAdminConfig: read,
      getAllUsers: users,
      compareAndSetDocument: cas,
    });
  });
  afterEach(() => {
    invalidateConfigCache();
    delete process.env.NEXT_PUBLIC_STORAGE_TYPE;
  });

  it('reads immutable private snapshots without writing defaults, changing bans or overriding registration policy', async () => {
    const snapshot = await getConfig();
    expect(() => {
      snapshot.UserConfig.Users[0].banned = false;
    }).toThrow();
    expect(() => {
      snapshot.SourceConfig.push(fixture().SourceConfig[0]);
    }).toThrow();
    expect(snapshot.UserConfig.AllowRegister).toBe(false);
    expect(stored).toEqual(fixture());
    expect(cas).not.toHaveBeenCalled();
    expect(users).not.toHaveBeenCalled();
  });

  it('does not poison cached configuration when a draft write fails', async () => {
    const before = await getConfig();
    cas.mockRejectedValueOnce(new Error('storage unavailable'));
    await expect(
      updateAdminConfig(
        (draft) => {
          draft.SiteConfig.SiteName = 'Unsaved';
        },
        { expectedRevision: 3 }
      )
    ).rejects.toThrow('storage unavailable');
    expect((await getConfig()).SiteConfig.SiteName).toBe('Custom site');
    expect(before.SiteConfig.SiteName).toBe('Custom site');
    expect(stored?.UserConfig.Users[0].banned).toBe(true);
  });

  it('rejects a concurrent whole-document overwrite; a deliberate retry preserves the other change', async () => {
    const results = await Promise.allSettled([
      updateAdminConfig(
        (draft) => {
          draft.SiteConfig.SiteName = 'Saved';
        },
        { expectedRevision: 3 }
      ),
      updateAdminConfig(
        (draft) => {
          draft.UserConfig.Users[0].banned = false;
        },
        { expectedRevision: 3 }
      ),
    ]);
    expect(
      results.filter((result) => result.status === 'fulfilled')
    ).toHaveLength(1);
    const failure = results.find(
      (result) => result.status === 'rejected'
    ) as PromiseRejectedResult;
    expect(failure.reason).toBeInstanceOf(ConfigConflictError);
    expect(stored?.SiteConfig.SiteName).toBe('Saved');
    expect(stored?.UserConfig.Users[0].banned).toBe(true);
    await updateAdminConfig(
      (draft) => {
        draft.UserConfig.Users[0].banned = false;
      },
      { expectedRevision: 4 }
    );
    expect(stored?.SiteConfig.SiteName).toBe('Saved');
    expect(stored?.UserConfig.Users[0].banned).toBe(false);
  });

  it('uses fresh permissions even while the viewing snapshot is cached', async () => {
    await getConfig();
    if (stored) stored.UserConfig.Users[0].role = 'user';
    expect((await getConfigFresh()).UserConfig.Users[0].role).toBe('user');
    expect((await getConfig()).UserConfig.Users[0].role).toBe('admin');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('cannot replace a legacy document created while initialization was collecting usernames', async () => {
    stored = null;
    users.mockImplementationOnce(async () => {
      stored = { ...fixture(), schemaRevision: undefined };
      return ['new-account'];
    });
    const snapshot = await getConfigFresh();
    expect(cas).toHaveBeenCalledWith('admin-config', null, expect.any(Object));
    expect(snapshot.UserConfig.Users).toEqual(fixture().UserConfig.Users);
    expect(snapshot.SiteConfig.SiteName).toBe('Custom site');
  });

  it('resets only site settings and provides a nonmutating legacy migration input', async () => {
    const sources = await getLegacySourceConfig();
    expect(sources.map((source) => source.key)).toEqual(['legacy', 'builtin']);
    expect(stored?.SourceConfig).toEqual(fixture().SourceConfig);
    sources[0].disabled = false;
    expect(stored?.SourceConfig[0].disabled).toBe(true);
    const reset = await resetConfig({ expectedRevision: 3 });
    expect(reset.UserConfig).toEqual(fixture().UserConfig);
    expect(reset.SourceConfig).toEqual(fixture().SourceConfig);
    expect(reset.schemaRevision).toBe(4);
    expect(cas).toHaveBeenCalledTimes(1);
  });
});

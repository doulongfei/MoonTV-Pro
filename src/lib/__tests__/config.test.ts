/** @jest-environment node */
/* eslint-env jest */
import { getConfig, invalidateConfigCache } from '../config';
import { getStorage } from '../db';

jest.mock('../db', () => ({ getStorage: jest.fn() }));
jest.mock('../runtime', () => ({ api_site: {}, cache_time: 60 }));

const config = (name: string) => ({
  SiteConfig: {
    SiteName: name,
    Announcement: 'test',
    SearchDownstreamMaxPage: 1,
    SiteInterfaceCacheTime: 60,
    ImageProxy: '',
  },
  UserConfig: { AllowRegister: false, Users: [] },
  SourceConfig: [],
});
const getAdminConfig = jest.fn();
const originalStorage = process.env.NEXT_PUBLIC_STORAGE_TYPE;
const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

describe('bounded configuration shared by playback metadata requests', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    process.env.NEXT_PUBLIC_STORAGE_TYPE = 'upstash';
    invalidateConfigCache();
    getAdminConfig.mockReset();
    (getStorage as jest.Mock).mockReturnValue({ getAdminConfig });
  });
  afterEach(() => {
    invalidateConfigCache();
    jest.useRealTimers();
    if (originalStorage === undefined)
      delete process.env.NEXT_PUBLIC_STORAGE_TYPE;
    else process.env.NEXT_PUBLIC_STORAGE_TYPE = originalStorage;
  });

  it('coalesces cold reads without cancelling other consumers', async () => {
    let release: (value: ReturnType<typeof config>) => void = () => undefined;
    getAdminConfig.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      })
    );
    const controller = new AbortController();
    const first = getConfig(controller.signal);
    const cancelled = expect(first).rejects.toMatchObject({
      name: 'AbortError',
    });
    const second = getConfig();
    await flush();
    expect(getAdminConfig).toHaveBeenCalledTimes(1);
    controller.abort();
    await cancelled;
    release(config('loaded'));
    expect((await second).SiteConfig.SiteName).toBe('loaded');
    await getConfig();
    expect(getAdminConfig).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('times out a hung SDK read and ignores its late result after retry', async () => {
    let release: (value: ReturnType<typeof config>) => void = () => undefined;
    getAdminConfig.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      })
    );
    const first = getConfig();
    const timedOut = expect(first).rejects.toMatchObject({
      name: 'TimeoutError',
    });
    await flush();
    jest.advanceTimersByTime(6000);
    await timedOut;
    getAdminConfig.mockResolvedValue(config('new'));
    expect((await getConfig()).SiteConfig.SiteName).toBe('new');
    release(config('stale'));
    await flush();
    expect((await getConfig()).SiteConfig.SiteName).toBe('new');
    expect(getAdminConfig).toHaveBeenCalledTimes(2);
  });

  it('invalidating configuration prevents an old in-flight read from restoring it', async () => {
    let release: (value: ReturnType<typeof config>) => void = () => undefined;
    getAdminConfig.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      })
    );
    const old = getConfig();
    const cancelled = expect(old).rejects.toMatchObject({ name: 'AbortError' });
    await flush();
    invalidateConfigCache();
    await cancelled;
    getAdminConfig.mockResolvedValue(config('updated'));
    expect((await getConfig()).SiteConfig.SiteName).toBe('updated');
    release(config('retired'));
    await flush();
    expect((await getConfig()).SiteConfig.SiteName).toBe('updated');
  });

  it('does not commit an SDK result invalidated between promise resolution and continuation', async () => {
    let release: (value: ReturnType<typeof config>) => void = () => undefined;
    const sdk = new Promise<ReturnType<typeof config>>((resolve) => {
      release = resolve;
    });
    getAdminConfig.mockReturnValueOnce(sdk).mockResolvedValue(config('fresh'));
    const old = getConfig();
    const cancelled = expect(old).rejects.toMatchObject({ name: 'AbortError' });
    await flush();
    // This callback runs after the SDK wrapper resolves, before loadConfig resumes.
    void sdk.then(() => invalidateConfigCache());
    release(config('stale'));
    await cancelled;
    expect((await getConfig()).SiteConfig.SiteName).toBe('fresh');
    expect(getAdminConfig).toHaveBeenCalledTimes(2);
  });
});

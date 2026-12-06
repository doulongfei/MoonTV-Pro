import { act, renderHook, waitFor } from '@testing-library/react';

import type { SourceCommand } from '@/lib/sources/types';
import { useSourceManager } from '@/hooks/useSourceManager';

import { SourceRequestError } from '@/components/admin/sources/request';
import {
  deferred,
  response,
  snapshot,
} from '@/components/admin/sources/testing/fixtures';

describe('source management requests', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('does not replace a saved snapshot with an earlier read that finishes later', async () => {
    const stale = deferred<Response>();
    const saved = snapshot(3);
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(response(snapshot()))
      .mockImplementationOnce(() => stale.promise)
      .mockResolvedValueOnce(response(saved));
    global.fetch = fetchMock;
    const { result } = renderHook(() => useSourceManager());
    await waitFor(() => expect(result.current.access).toBe('ready'));
    let read!: Promise<unknown>;
    act(() => {
      read = result.current.refresh();
    });
    await act(async () => {
      await result.current.execute({
        action: 'state',
        keys: ['a'],
        state: 'paused',
      });
    });
    await act(async () => {
      stale.resolve(response(snapshot(2)));
      await read;
    });
    expect(result.current.data?.catalog.revision).toBe(3);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('settles a forbidden request without entering an endless loading state', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue(response({ error: 'denied' }, 403));
    const { result } = renderHook(() => useSourceManager());
    await waitFor(() => expect(result.current.access).toBe('forbidden'));
    expect(result.current.error).toBe('此页面仅供管理员使用。');
    expect(result.current.data).toBeNull();
  });

  it('recovers a committed preview receipt after its POST response is lost', async () => {
    let posted: SourceCommand | undefined;
    const confirmed = snapshot(2);
    const plan = {
      id: 'plan-one',
      createdAt: 1,
      expiresAt: Date.now() + 10000,
      revision: 1,
      entries: [],
      format: 'single' as const,
    };
    confirmed.catalog.plans = [plan];
    global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posted = JSON.parse(init.body as string);
        throw new TypeError('connection lost after commit');
      }
      if (posted) {
        confirmed.catalog.operations = [
          {
            id: posted.operationId as string,
            action: 'preview',
            at: 1,
            actor: 'admin',
            summary: '候选已保存',
            affectedKeys: [],
            undoable: false,
            planId: plan.id,
          },
        ];
        return response(confirmed);
      }
      return response(snapshot());
    });
    const { result } = renderHook(() => useSourceManager());
    await waitFor(() => expect(result.current.access).toBe('ready'));
    await act(async () => {
      const saved = await result.current.execute({
        action: 'preview',
        format: 'single',
        input: 'https://example.com/api',
      });
      expect(saved.plan?.id).toBe('plan-one');
    });
    expect(result.current.uncertain).toBeNull();
    expect(result.current.notice).toContain('已核对保存结果');
    expect(
      (global.fetch as jest.Mock).mock.calls.filter(
        ([, init]) => init.method === 'POST'
      )
    ).toHaveLength(1);
  });

  it('locks unrelated mutations while uncertain and safely retries the same operation ID', async () => {
    const writes: SourceCommand[] = [];
    global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.method !== 'POST') return response(snapshot());
      writes.push(JSON.parse(init.body as string));
      if (writes.length === 1) throw new TypeError('offline');
      return response(snapshot(2));
    });
    const { result } = renderHook(() => useSourceManager());
    await waitFor(() => expect(result.current.access).toBe('ready'));
    await act(async () => {
      await expect(
        result.current.execute({
          action: 'state',
          keys: ['a'],
          state: 'paused',
        })
      ).rejects.toBeInstanceOf(SourceRequestError);
    });
    expect(result.current.uncertain).not.toBeNull();
    await expect(
      result.current.execute({ action: 'reorder', keys: ['b', 'a'] })
    ).rejects.toThrow('上一项保存结果');
    await act(async () => {
      await result.current.retryPending();
    });
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(writes[0]);
    expect(result.current.uncertain).toBeNull();
  });

  it('refreshes on a revision conflict but returns the error for the caller to retain its draft', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(response(snapshot()))
      .mockResolvedValueOnce(
        response({ error: 'conflict', code: 'REVISION_CONFLICT' }, 409)
      )
      .mockResolvedValueOnce(response(snapshot(2)));
    const { result } = renderHook(() => useSourceManager());
    await waitFor(() => expect(result.current.access).toBe('ready'));
    await act(async () => {
      await expect(
        result.current.execute({ action: 'edit', key: 'a', name: '我的草稿' })
      ).rejects.toThrow('修改已保留');
    });
    expect(result.current.data?.catalog.revision).toBe(2);
    expect(result.current.error).toContain('配置已更新');
  });

  it('does not start a receipt request after the page has unmounted', async () => {
    const write = deferred<Response>();
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(response(snapshot()))
      .mockImplementationOnce(() => write.promise);
    global.fetch = fetchMock;
    const { result, unmount } = renderHook(() => useSourceManager());
    await waitFor(() => expect(result.current.access).toBe('ready'));
    let pending!: Promise<unknown>;
    act(() => {
      pending = result.current
        .execute({ action: 'state' })
        .catch((error) => error);
    });
    unmount();
    write.reject(new TypeError('connection lost'));
    await pending;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

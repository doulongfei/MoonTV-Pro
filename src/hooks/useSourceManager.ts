'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import type {
  ImportPlan,
  SourceCommand,
  SourceManagerResponse,
} from '@/lib/sources/types';

import {
  requestSourceManager,
  sourceOperationId,
  SourceRequestError,
} from '@/components/admin/sources/request';

export type SourceActionResponse = SourceManagerResponse & {
  plan?: ImportPlan;
};
type AccessState =
  | 'loading'
  | 'ready'
  | 'failed'
  | 'unauthorized'
  | 'forbidden';
type PendingOperation = { command: SourceCommand; message: string };

export function useSourceManager() {
  const [data, setData] = useState<SourceManagerResponse | null>(null);
  const [access, setAccess] = useState<AccessState>('loading');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [uncertain, setUncertain] = useState<PendingOperation | null>(null);
  const mounted = useRef(false);
  const latest = useRef<SourceManagerResponse | null>(null);
  const mutation = useRef(false);
  const pending = useRef<PendingOperation | null>(null);
  const readGeneration = useRef(0);
  const readers = useRef(new Set<AbortController>());

  const apply = useCallback((response: SourceManagerResponse) => {
    if (!mounted.current) return;
    if (
      !latest.current ||
      response.catalog.schemaRevision >= latest.current.catalog.schemaRevision
    ) {
      latest.current = response;
      setData(response);
    }
    setAccess('ready');
  }, []);

  const showError = useCallback((cause: unknown) => {
    if (!mounted.current) return;
    const message =
      cause instanceof Error ? cause.message : '暂时无法完成操作。';
    setError(message);
    if (cause instanceof SourceRequestError && cause.status === 401) {
      setAccess('unauthorized');
    } else if (cause instanceof SourceRequestError && cause.status === 403) {
      setAccess('forbidden');
    } else if (!latest.current) {
      setAccess('failed');
    }
  }, []);

  const refresh = useCallback(
    async (operationId?: string): Promise<SourceManagerResponse | null> => {
      const generation = ++readGeneration.current;
      const controller = new AbortController();
      readers.current.add(controller);
      try {
        const response = await requestSourceManager<SourceManagerResponse>(
          undefined,
          { signal: controller.signal, operationId }
        );
        if (mounted.current && generation === readGeneration.current) {
          apply(response);
          setError(null);
        }
        return response;
      } catch (cause) {
        if (
          mounted.current &&
          generation === readGeneration.current &&
          !(cause instanceof DOMException && cause.name === 'AbortError')
        ) {
          showError(cause);
        }
        return null;
      } finally {
        readers.current.delete(controller);
      }
    },
    [apply, showError]
  );

  const reconcile = useCallback(
    async (command: SourceCommand): Promise<SourceActionResponse | null> => {
      const response = await refresh(command.operationId);
      const operation = response?.catalog.operations.find(
        (entry) => entry.id === command.operationId
      );
      if (!response || !operation) return null;
      const plan = operation.planId
        ? response.catalog.plans.find((entry) => entry.id === operation.planId)
        : undefined;
      if (mounted.current) {
        pending.current = null;
        setUncertain(null);
        setError(null);
        setNotice(`${operation.summary}（已核对保存结果）`);
      }
      return { ...response, operation, jobId: operation.jobId, plan };
    },
    [refresh]
  );

  const execute = useCallback(
    async (input: SourceCommand): Promise<SourceActionResponse> => {
      if (mutation.current) throw new Error('另一个操作正在保存，请稍候。');
      if (
        pending.current &&
        pending.current.command.operationId !== input.operationId
      ) {
        throw new Error('上一项保存结果尚未确认，请先核对结果。');
      }
      const command: SourceCommand = {
        ...input,
        expectedRevision:
          input.expectedRevision ?? latest.current?.catalog.revision,
        operationId: input.operationId ?? sourceOperationId(),
      };
      mutation.current = true;
      setBusy(input.action);
      setError(null);
      setNotice(null);
      // A read started before a write may not replace the write's snapshot.
      ++readGeneration.current;
      try {
        const response = await requestSourceManager<SourceActionResponse>(
          command
        );
        if (mounted.current) {
          apply(response);
          pending.current = null;
          setUncertain(null);
          setNotice(response.operation?.summary ?? '操作已完成。');
        }
        return response;
      } catch (cause) {
        if (!mounted.current) throw cause;
        if (cause instanceof SourceRequestError && cause.uncertain) {
          const waiting = {
            command,
            message: '尚未确认保存结果，正在核对。输入和修改已保留。',
          };
          if (mounted.current) {
            pending.current = waiting;
            setUncertain(waiting);
            setNotice(waiting.message);
          }
          const confirmed = await reconcile(command);
          if (confirmed) return confirmed;
          if (mounted.current) {
            const message =
              '保存结果仍未确认。请再次核对，或使用同一次操作安全重试。';
            pending.current = { command, message };
            setUncertain({ command, message });
            setNotice(message);
          }
        } else if (
          cause instanceof SourceRequestError &&
          cause.status === 409
        ) {
          await refresh();
        }
        showError(cause);
        throw cause;
      } finally {
        mutation.current = false;
        if (mounted.current) setBusy(null);
      }
    },
    [apply, reconcile, refresh, showError]
  );

  const confirmPending = useCallback(async () => {
    const command = pending.current?.command;
    if (!command || mutation.current) return null;
    return reconcile(command);
  }, [reconcile]);

  const retryPending = useCallback(async () => {
    const command = pending.current?.command;
    if (!command || mutation.current) return null;
    const confirmed = await reconcile(command);
    return confirmed ?? execute(command);
  }, [execute, reconcile]);

  useEffect(() => {
    mounted.current = true;
    const activeReaders = readers.current;
    void refresh();
    return () => {
      mounted.current = false;
      activeReaders.forEach((controller) => controller.abort());
      activeReaders.clear();
    };
  }, [refresh]);

  const running = data?.catalog.jobs.some(
    (job) => job.state === 'queued' || job.state === 'running'
  );
  useEffect(() => {
    if (access !== 'ready') return;
    const check = () => {
      if (document.visibilityState !== 'hidden' && !mutation.current) {
        void refresh();
      }
    };
    const timer = setInterval(check, running ? 3000 : 30000);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [access, refresh, running]);

  return {
    data,
    access,
    error,
    notice,
    busy,
    uncertain,
    refresh,
    execute,
    confirmPending,
    retryPending,
    dismissNotice: () => setNotice(null),
  };
}

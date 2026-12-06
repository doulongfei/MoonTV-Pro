import { getLegacySourceConfig } from '@/lib/config';
import { getStorage } from '@/lib/db';
import {
  awaitWithSignal,
  createRequestScope,
  throwIfAborted,
} from '@/lib/request-control';

import { analyzeImportedSourceCompatibility } from './capability';
import { SourceRequestError } from './model';
import type {
  SourceCatalog,
  SourceDiagnostic,
  SourceOperation,
  SourceProtocol,
} from './types';

export const SOURCE_DOCUMENT = 'source-catalog';
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

export async function initialSourceCatalog(
  signal?: AbortSignal
): Promise<SourceCatalog> {
  const legacy = await getLegacySourceConfig(signal);
  const now = Date.now();
  return validateCatalog({
    schemaVersion: 1,
    schemaRevision: 0,
    revision: 0,
    createdAt: now,
    updatedAt: now,
    sources: legacy.map((source) => ({
      key: source.key,
      name: source.name,
      api: source.api,
      detail: source.detail,
      from: source.from,
      state: source.disabled ? 'paused' : 'active',
      protocol: 'maccms-json',
      version: 1,
      createdAt: now,
      updatedAt: now,
      origins: [
        {
          kind: source.from === 'config' ? 'builtin' : 'manual',
          name: '原有配置',
          seenAt: now,
        },
      ],
    })),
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
    usage: {
      date: new Date(now).toISOString().slice(0, 10),
      checks: 0,
      discovered: 0,
    },
  });
}

function observedProtocol(record: {
  version: number;
  diagnostic?: SourceDiagnostic;
}): SourceProtocol | undefined {
  const diagnostic = record.diagnostic;
  if (
    diagnostic &&
    diagnostic.version === record.version &&
    diagnostic.expiresAt > Date.now() &&
    (diagnostic.protocol === 'maccms-json' ||
      diagnostic.protocol === 'maccms-xml')
  )
    return diagnostic.protocol;
  return undefined;
}

function validateCatalog(value: SourceCatalog): SourceCatalog {
  if (
    value.schemaVersion !== 1 ||
    !Array.isArray(value.sources) ||
    !Array.isArray(value.jobs) ||
    !Array.isArray(value.candidates) ||
    !Array.isArray(value.channels) ||
    !Array.isArray(value.operations) ||
    !Array.isArray(value.plans) ||
    !Number.isSafeInteger(value.revision) ||
    !value.settings ||
    !value.usage
  ) {
    throw new SourceRequestError(
      '来源配置格式不兼容，已保留原数据，请联系管理员',
      503,
      'CATALOG_INVALID'
    );
  }
  // Capability is derived from the current address. Do not change the saved
  // management state, identity or revisions, and do not mutate an SDK snapshot.
  return {
    ...value,
    sources: value.sources.map((source) => {
      const compatibility = analyzeImportedSourceCompatibility(
        source.api,
        source.importMetadata
      );
      return {
        ...source,
        compatibility,
        protocol:
          observedProtocol(source) || compatibility.protocol || source.protocol,
        unsupportedReason: compatibility.supported
          ? undefined
          : compatibility.description,
      };
    }),
    candidates: value.candidates.map((candidate) => {
      const compatibility = analyzeImportedSourceCompatibility(
        candidate.api,
        candidate.importMetadata
      );
      // Old XML entries were blocked before XML parsing was available. Reopen
      // only that format decision; manual ignored/connected states stay intact.
      const reopenXml =
        candidate.state === 'unsupported' &&
        compatibility.supported &&
        compatibility.protocol === 'maccms-xml';
      return {
        ...candidate,
        compatibility,
        protocol: compatibility.supported
          ? (!reopenXml && observedProtocol(candidate)) ||
            compatibility.protocol
          : undefined,
        ...(reopenXml
          ? {
              state: 'pending' as const,
              diagnostic: undefined,
              message: '已支持 XML 接口，等待服务端检查；尚未验证播放。',
            }
          : {}),
      };
    }),
  };
}

export async function getSourceCatalog(
  signal?: AbortSignal
): Promise<SourceCatalog> {
  if (
    (process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage') === 'localstorage'
  )
    return initialSourceCatalog(signal);
  const scope = createRequestScope(signal, 6000);
  try {
    const storage = getStorage();
    const existing = await awaitWithSignal(
      storage.readDocument<SourceCatalog>(SOURCE_DOCUMENT),
      scope.signal
    );
    throwIfAborted(scope.signal);
    if (existing) return validateCatalog(existing);
    const initial = await initialSourceCatalog(scope.signal);
    throwIfAborted(scope.signal);
    const result = await awaitWithSignal(
      storage.compareAndSetDocument(SOURCE_DOCUMENT, null, initial),
      scope.signal
    );
    if (!result.document)
      throw new SourceRequestError('来源配置初始化失败，请重试', 503);
    return validateCatalog(result.document);
  } finally {
    scope.dispose();
  }
}

export interface SourceMutationOptions {
  expectedRevision?: number;
  operationId?: string;
  signal?: AbortSignal;
  management?: boolean;
}

/** No cached mutable objects: CAS retries merge worker progress with administrative intent. */
export async function mutateSourceCatalog(
  mutator: (catalog: SourceCatalog) => void,
  options: SourceMutationOptions = {}
): Promise<SourceCatalog> {
  if (
    (process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage') === 'localstorage'
  ) {
    throw new SourceRequestError(
      '来源管理需要持久化存储',
      503,
      'STORAGE_REQUIRED'
    );
  }
  const scope = createRequestScope(options.signal, 10000);
  try {
    for (let attempt = 0; attempt < 8; attempt++) {
      const current = await getSourceCatalog(scope.signal);
      throwIfAborted(scope.signal);
      if (
        options.operationId &&
        current.operations.some(
          (operation) => operation.id === options.operationId
        )
      )
        return current;
      if (
        options.expectedRevision !== undefined &&
        current.revision !== options.expectedRevision
      ) {
        throw new SourceRequestError(
          '来源已在其他窗口更新。请刷新后重试，当前编辑内容会保留。',
          409,
          'REVISION_CONFLICT'
        );
      }
      const draft = clone(current);
      throwIfAborted(scope.signal);
      mutator(draft);
      draft.updatedAt = Date.now();
      if (options.management !== false) draft.revision += 1;
      draft.operations = draft.operations.slice(-100);
      draft.operations.slice(0, -10).forEach((operation) => {
        delete operation.before;
        delete operation.afterVersions;
        operation.undoable = false;
      });
      draft.plans = draft.plans
        .filter((plan) => plan.expiresAt > Date.now())
        .slice(-20);
      const activeJobs = draft.jobs.filter(
        (job) => job.state === 'queued' || job.state === 'running'
      );
      draft.jobs = [
        ...draft.jobs
          .filter((job) => job.state !== 'queued' && job.state !== 'running')
          .slice(-30),
        ...activeJobs,
      ];
      if (Buffer.byteLength(JSON.stringify(draft)) > 3 * 1024 * 1024)
        throw new SourceRequestError(
          '来源配置达到存储上限，请先减少候选或订阅内容',
          409
        );
      throwIfAborted(scope.signal);
      const result = await awaitWithSignal(
        getStorage().compareAndSetDocument(
          SOURCE_DOCUMENT,
          current.schemaRevision,
          draft
        ),
        scope.signal
      );
      if (result.applied && result.document)
        return validateCatalog(result.document);
    }
    throw new SourceRequestError(
      '当前有其他任务正在更新来源，请稍后重试',
      409,
      'REVISION_CONFLICT'
    );
  } finally {
    scope.dispose();
  }
}

export function recordOperation(
  catalog: SourceCatalog,
  operation: SourceOperation
): void {
  catalog.operations.push(operation);
}

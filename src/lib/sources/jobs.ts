import { randomUUID } from 'node:crypto';

import { RECOMMENDED_SOURCES } from '@/lib/recommended_sources';

import { analyzeImportedSourceCompatibility } from './capability';
import { diagnoseSource } from './diagnostics';
import {
  classifyEntry,
  findMatchingSourceCandidate,
  mergeOrigins,
  parseSourceInput,
  sameEndpoint,
  sourceFromCandidate,
  SourceRequestError,
  upsertCandidate,
} from './model';
import {
  getSourceCatalog,
  mutateSourceCatalog,
  recordOperation,
} from './repository';
import { safeFetchText } from './safe-fetch';
import { operationOptions } from './service';
import type {
  SourceCatalog,
  SourceCommand,
  SourceDiagnostic,
  SourceJob,
  SourceJobTarget,
} from './types';

export const SOURCE_TOPIC = 'moontv-source-jobs';
const alive = (job: SourceJob) =>
  job.state === 'queued' || job.state === 'running';
function resetBudget(catalog: SourceCatalog) {
  const date = new Date().toISOString().slice(0, 10);
  if (catalog.usage.date !== date)
    catalog.usage = { date, checks: 0, discovered: 0 };
}
function targets(
  catalog: SourceCatalog,
  command: SourceCommand
): SourceJobTarget[] {
  if (command.action === 'discover') {
    const selected = command.channelIds;
    if (
      selected !== undefined &&
      (!Array.isArray(selected) ||
        selected.some((id) => typeof id !== 'string'))
    )
      throw new SourceRequestError('请选择有效的订阅');
    const channels = catalog.channels.filter(
      (channel) =>
        channel.enabled &&
        (!selected || (selected as string[]).includes(channel.id))
    );
    const result = channels.map(
      (channel): SourceJobTarget => ({
        kind: 'channel',
        id: channel.id,
        version: channel.version,
        label: channel.name,
      })
    );
    if (!selected)
      result.unshift({
        kind: 'channel',
        id: 'builtin-directory',
        version: 1,
        label: '公开目录候选',
      });
    return result;
  }
  for (const key of ['keys', 'candidateIds'])
    if (
      command[key] !== undefined &&
      (!Array.isArray(command[key]) ||
        (command[key] as unknown[]).some((id) => typeof id !== 'string'))
    )
      throw new SourceRequestError('请选择有效的检查对象');
  const keys = command.keys as string[] | undefined;
  const candidates = command.candidateIds as string[] | undefined;
  const selected = keys || candidates;
  return [
    ...catalog.sources
      .filter(
        (source) =>
          source.state !== 'archived' &&
          analyzeImportedSourceCompatibility(source.api, source.importMetadata)
            .supported &&
          (!selected || keys?.includes(source.key))
      )
      .map(
        (source): SourceJobTarget => ({
          kind: 'source',
          id: source.key,
          version: source.version,
          label: source.name,
        })
      ),
    ...catalog.candidates
      .filter(
        (candidate) =>
          candidate.protocol &&
          analyzeImportedSourceCompatibility(
            candidate.api,
            candidate.importMetadata
          ).supported &&
          !['ignored', 'connected', 'unsupported'].includes(candidate.state) &&
          candidates?.includes(candidate.id)
      )
      .map(
        (candidate): SourceJobTarget => ({
          kind: 'candidate',
          id: candidate.id,
          version: candidate.version,
          label: candidate.name,
        })
      ),
  ];
}
export function appendJob(
  catalog: SourceCatalog,
  type: SourceJob['type'],
  selected: SourceJobTarget[],
  actor: string
): SourceJob {
  if (catalog.jobs.filter(alive).length >= 3)
    throw new SourceRequestError(
      '已有 3 个维护任务，请等待完成或取消后再开始',
      409,
      'JOB_LIMIT'
    );
  if (!selected.length) throw new SourceRequestError('没有可处理的对象');
  if (selected.length > 300)
    throw new SourceRequestError('单个任务最多处理 300 个来源，请分批选择');
  const now = Date.now();
  const job: SourceJob = {
    id: randomUUID(),
    type,
    state: 'queued',
    targets: selected,
    results: [],
    total: selected.length,
    completed: 0,
    createdAt: now,
    updatedAt: now,
    cancelRequested: false,
    actor,
  };
  catalog.jobs.push(job);
  return job;
}

export async function submitSourceJob(
  command: SourceCommand,
  actor: string,
  signal?: AbortSignal
): Promise<SourceCatalog> {
  const options = operationOptions(command, signal);
  let catalog = await mutateSourceCatalog(
    (draft) => {
      let job: SourceJob;
      if (command.action === 'job') {
        const previous = draft.jobs.find((entry) => entry.id === command.jobId);
        if (!previous) throw new SourceRequestError('任务不存在', 404);
        if (command.command === 'cancel') {
          const running = alive(previous);
          if (running) {
            previous.cancelRequested = true;
            previous.updatedAt = Date.now();
            if (
              previous.state === 'queued' ||
              (previous.leaseUntil ?? 0) < Date.now()
            ) {
              previous.state = 'cancelled';
              previous.finishedAt = Date.now();
            }
          }
          recordOperation(draft, {
            id: options.operationId,
            action: 'job',
            actor,
            at: Date.now(),
            summary: running
              ? '已请求取消，正在执行的单项检查结束后停止'
              : '任务已经结束，无需取消',
            affectedKeys: [],
            undoable: false,
            jobId: previous.id,
          });
          return;
        }
        if (command.command !== 'retry' || alive(previous))
          throw new SourceRequestError('当前任务不可重试', 409);
        const failed = previous.targets.filter(
          (target) =>
            !previous.results.some(
              (result) =>
                result.targetId === target.id && result.status === 'passed'
            )
        );
        // Bind retries to the latest endpoint versions, never stale captured addresses.
        const selection: SourceCommand =
          previous.type === 'discover'
            ? {
                action: 'discover',
                channelIds: failed
                  .filter((item) => item.id !== 'builtin-directory')
                  .map((item) => item.id),
              }
            : {
                action: 'check',
                keys: failed
                  .filter((item) => item.kind === 'source')
                  .map((item) => item.id),
                candidateIds: failed
                  .filter((item) => item.kind === 'candidate')
                  .map((item) => item.id),
              };
        const retryTargets = targets(draft, selection);
        if (failed.some((target) => target.id === 'builtin-directory'))
          retryTargets.unshift({
            kind: 'channel',
            id: 'builtin-directory',
            version: 1,
            label: '公开目录候选',
          });
        job = appendJob(draft, previous.type, retryTargets, actor);
      } else
        job = appendJob(
          draft,
          command.action === 'discover' ? 'discover' : 'check',
          targets(draft, command),
          actor
        );
      recordOperation(draft, {
        id: options.operationId,
        action: command.action,
        actor,
        at: Date.now(),
        summary: `已创建${job.type === 'check' ? '检查' : '发现'}任务，共 ${
          job.total
        } 项`,
        affectedKeys: [],
        undoable: false,
        jobId: job.id,
      });
    },
    { ...options, management: false }
  );
  const operation = catalog.operations.find(
    (entry) => entry.id === options.operationId
  );
  const job = catalog.jobs.find((entry) => entry.id === operation?.jobId);
  if (job && alive(job)) {
    try {
      await enqueueSourceJob(job);
    } catch {
      catalog = await mutateSourceCatalog(
        (draft) => {
          const current = draft.jobs.find((entry) => entry.id === job.id);
          // The queue might have accepted the message despite a response timeout.
          if (current?.state === 'queued') {
            current.message = '后台队列暂未确认接收，已保存任务；稍后可重试';
            current.state = 'failed';
            current.finishedAt = Date.now();
          }
          const receipt = draft.operations.find(
            (entry) => entry.id === options.operationId
          );
          if (receipt)
            receipt.summary =
              '任务已保存，后台未确认接收，请查看任务详情后重试';
        },
        { management: false }
      );
    }
  }
  return catalog;
}

export async function enqueueSourceJob(job: SourceJob): Promise<void> {
  if (process.env.VERCEL !== '1' && process.env.NODE_ENV !== 'development')
    throw new SourceRequestError(
      '当前环境未配置后台队列',
      503,
      'QUEUE_UNAVAILABLE'
    );
  const { send } = await import('@vercel/queue');
  await send(
    SOURCE_TOPIC,
    { jobId: job.id },
    { idempotencyKey: `${job.id}:${job.completed}`, retentionSeconds: 86400 }
  );
}

/** One bounded item per delivery. The queue owns lifetime; the catalog owns progress and idempotence. */
export async function processSourceJob(jobId: string): Promise<void> {
  const owner = randomUUID();
  let claim: SourceJobTarget | undefined;
  let busy = false;
  const claimed = await mutateSourceCatalog(
    (catalog) => {
      claim = undefined;
      busy = false;
      const job = catalog.jobs.find((entry) => entry.id === jobId);
      if (!job || !alive(job)) return;
      const now = Date.now();
      if (job.cancelRequested) {
        job.state = 'cancelled';
        job.finishedAt = now;
        job.updatedAt = now;
        return;
      }
      if (
        (job.leaseUntil ?? 0) > now ||
        catalog.jobs.filter(
          (entry) => entry.id !== jobId && (entry.leaseUntil ?? 0) > now
        ).length >= 2
      ) {
        busy = true;
        return;
      }
      claim = job.targets.find(
        (target) => !job.results.some((result) => result.targetId === target.id)
      );
      if (!claim) {
        finish(job);
        return;
      }
      resetBudget(catalog);
      const checkedRecord =
        claim.kind === 'source'
          ? catalog.sources.find((entry) => entry.key === claim?.id)
          : claim.kind === 'candidate'
          ? catalog.candidates.find((entry) => entry.id === claim?.id)
          : undefined;
      const countCheck =
        job.type === 'check' &&
        checkedRecord &&
        checkedRecord.version === claim.version &&
        analyzeImportedSourceCompatibility(
          checkedRecord.api,
          checkedRecord.importMetadata
        ).supported &&
        !['archived', 'ignored', 'connected', 'unsupported'].includes(
          checkedRecord.state
        );
      if (
        countCheck &&
        catalog.usage.checks >= catalog.settings.dailyCheckLimit
      ) {
        job.message = '已达到每日检查上限，已完成结果保留；明日可重试剩余项';
        job.state = job.completed ? 'partial' : 'failed';
        job.finishedAt = now;
        claim = undefined;
        return;
      }
      if (countCheck) catalog.usage.checks++;
      job.state = 'running';
      job.startedAt ||= now;
      job.updatedAt = now;
      job.leaseOwner = owner;
      job.leaseUntil = now + 90000;
    },
    { management: false }
  );
  if (busy) throw new Error('Source job is leased');
  if (!claim) return;
  const target = claim as SourceJobTarget;
  const job = claimed.jobs.find((entry) => entry.id === jobId);
  if (!job) return;
  let diagnostic: SourceDiagnostic | undefined;
  let discovered: ReturnType<typeof parseSourceInput> | undefined;
  let failure: string | undefined;
  let skipped: string | undefined;
  try {
    if (job.type === 'check') {
      const source =
        target.kind === 'source'
          ? claimed.sources.find((entry) => entry.key === target.id)
          : claimed.candidates.find((entry) => entry.id === target.id);
      if (
        !source ||
        source.version !== target.version ||
        ['archived', 'ignored', 'connected', 'unsupported'].includes(
          source.state
        )
      )
        skipped = '来源状态或地址已变化，跳过旧检查';
      else {
        const compatibility = analyzeImportedSourceCompatibility(
          source.api,
          source.importMetadata
        );
        if (!compatibility.supported)
          skipped = `${compatibility.title}：${compatibility.description}`;
        else diagnostic = await diagnoseSource(source);
      }
    } else if (target.id === 'builtin-directory') {
      discovered = parseSourceInput(JSON.stringify(RECOMMENDED_SOURCES));
    } else {
      const channel = claimed.channels.find((entry) => entry.id === target.id);
      if (!channel || !channel.enabled || channel.version !== target.version)
        skipped = '订阅已更新或暂停，跳过本次同步';
      else
        discovered = parseSourceInput(
          (
            await safeFetchText(channel.url, {
              timeoutMs: 10000,
              maxBytes: 512 * 1024,
            })
          ).text
        );
    }
  } catch (error) {
    failure = error instanceof Error ? error.message.slice(0, 180) : '处理失败';
  }

  const next = await mutateSourceCatalog(
    (catalog) => {
      const current = catalog.jobs.find((entry) => entry.id === jobId);
      if (
        !current ||
        current.leaseOwner !== owner ||
        current.results.some((result) => result.targetId === target.id)
      )
        return;
      const now = Date.now();
      let message = failure || skipped || '已完成';
      let status: 'passed' | 'failed' | 'skipped' = failure
        ? 'failed'
        : skipped
        ? 'skipped'
        : 'passed';
      if (current.cancelRequested) {
        current.state = 'cancelled';
        current.finishedAt = now;
        current.leaseUntil = 0;
        current.updatedAt = now;
        return;
      }
      if (diagnostic) {
        const source =
          target.kind === 'source'
            ? catalog.sources.find((entry) => entry.key === target.id)
            : catalog.candidates.find((entry) => entry.id === target.id);
        if (
          !source ||
          source.version !== target.version ||
          ['archived', 'ignored', 'connected', 'unsupported'].includes(
            source.state
          ) ||
          !analyzeImportedSourceCompatibility(source.api, source.importMetadata)
            .supported
        ) {
          status = 'skipped';
          message = '来源已变化，检查结果未覆盖新配置';
        } else {
          source.diagnostic = diagnostic;
          message = diagnostic.message;
          status = diagnostic.status === 'passed' ? 'passed' : 'failed';
          if ('key' in source) {
            if (diagnostic.status === 'passed') source.requiresCheck = false;
          } else {
            const candidate = source;
            candidate.state =
              diagnostic.status === 'passed'
                ? 'ready'
                : diagnostic.status === 'unknown'
                ? 'pending'
                : 'failed';
            candidate.updatedAt = now;
            const trusted = candidate.origins.some((origin) =>
              catalog.channels.some(
                (channel) =>
                  channel.id === origin.channelId &&
                  channel.url === origin.url &&
                  channel.enabled &&
                  channel.autoApprove
              )
            );
            if (
              trusted &&
              diagnostic.status === 'passed' &&
              !candidate.existingKey &&
              catalog.sources.length < 500 &&
              !catalog.sources.some(
                (entry) =>
                  sameEndpoint(entry.api, candidate.api) ||
                  entry.key === candidate.suggestedKey
              )
            ) {
              const source = sourceFromCandidate(
                candidate,
                catalog,
                'active',
                now
              );
              catalog.sources.push(source);
              candidate.state = 'connected';
              candidate.existingKey = source.key;
              catalog.revision++;
              recordOperation(catalog, {
                id: randomUUID(),
                action: 'autoApprove',
                actor: '自动维护',
                at: now,
                summary: `可信订阅的新来源已接入：${source.name}`,
                affectedKeys: [source.key],
                undoable: true,
                before: [],
                afterVersions: { [source.key]: source.version },
              });
            }
          }
        }
      }
      const channel = catalog.channels.find((entry) => entry.id === target.id);
      if (discovered) {
        if (
          target.id !== 'builtin-directory' &&
          (!channel || !channel.enabled || channel.version !== target.version)
        ) {
          status = 'skipped';
          message = '订阅已变化，未应用旧同步结果';
        } else {
          resetBudget(catalog);
          let count = 0;
          let deferred = 0;
          const seenCandidateIds = new Set<string>();
          const baseOrigin = {
            kind:
              target.id === 'builtin-directory'
                ? ('directory' as const)
                : ('subscription' as const),
            name: target.label,
            channelId: channel?.id,
            url: channel?.url,
            seenAt: now,
            missingSince: undefined,
          };
          for (const entry of discovered) {
            const origin = { ...baseOrigin, sourceName: entry.name };
            const classified = classifyEntry(entry, catalog);
            const existingCandidate = findMatchingSourceCandidate(
              catalog,
              classified
            );
            const known = !!existingCandidate;
            if (existingCandidate) seenCandidateIds.add(existingCandidate.id);
            if (classified.kind === 'duplicate') {
              const source = catalog.sources.find(
                (item) => item.key === classified.existingKey
              );
              if (source)
                source.origins = mergeOrigins(source.origins, [origin]);
              continue;
            }
            if (
              !known &&
              (catalog.usage.discovered >=
                catalog.settings.dailyCandidateLimit ||
                catalog.candidates.length >= 1000)
            ) {
              deferred++;
              continue;
            }
            const candidate = upsertCandidate(catalog, classified, origin, now);
            if (candidate) seenCandidateIds.add(candidate.id);
            if (candidate && !known) {
              count++;
              catalog.usage.discovered++;
            }
          }
          message = `新增 ${count} 个候选${
            deferred ? `，${deferred} 项因每日上限暂缓` : ''
          }`;
          if (channel) {
            for (const record of [...catalog.sources, ...catalog.candidates]) {
              if (
                'id' in record
                  ? seenCandidateIds.has(record.id)
                  : discovered.some((entry) =>
                      sameEndpoint(entry.api, record.api)
                    )
              )
                continue;
              record.origins.forEach((origin) => {
                if (
                  origin.channelId === channel.id &&
                  origin.url === channel.url
                )
                  origin.missingSince ||= now;
              });
            }
            channel.lastSuccessAt = now;
            channel.lastCount = count;
            channel.lastError = undefined;
          }
        }
      }
      if (channel && channel.version === target.version) {
        channel.lastCheckedAt = now;
        channel.nextCheckAt = now + 86400000;
        if (failure) channel.lastError = failure;
      }
      current.results.push({ targetId: target.id, status, message, at: now });
      current.completed = current.results.length;
      current.updatedAt = now;
      current.leaseUntil = 0;
      current.leaseOwner = undefined;
      if (current.completed >= current.total) finish(current);
    },
    { management: false }
  );
  const current = next.jobs.find((entry) => entry.id === jobId);
  if (current && alive(current)) await enqueueSourceJob(current);
  // Discovery is cheap metadata work. Queue checks separately so close-page and daily budgets are consistent.
  if (
    current &&
    !alive(current) &&
    current.state !== 'cancelled' &&
    next.settings.automaticChecks
  )
    await scheduleCandidateChecks();
}

function finish(job: SourceJob) {
  const failed = job.results.filter(
    (entry) => entry.status === 'failed'
  ).length;
  job.state = job.cancelRequested
    ? 'cancelled'
    : failed
    ? failed === job.total
      ? 'failed'
      : 'partial'
    : 'completed';
  job.finishedAt = Date.now();
  job.updatedAt = Date.now();
  job.leaseUntil = 0;
}
async function scheduleCandidateChecks(): Promise<void> {
  let id: string | undefined;
  const catalog = await mutateSourceCatalog(
    (draft) => {
      id = undefined;
      resetBudget(draft);
      if (draft.jobs.some((job) => alive(job) && job.type === 'check')) return;
      const candidates = draft.candidates.filter(
        (candidate) =>
          candidate.protocol &&
          analyzeImportedSourceCompatibility(
            candidate.api,
            candidate.importMetadata
          ).supported &&
          ['pending', 'failed', 'ready'].includes(candidate.state) &&
          (!candidate.diagnostic || candidate.diagnostic.expiresAt < Date.now())
      );
      const available = Math.max(
        0,
        draft.settings.dailyCheckLimit - draft.usage.checks
      );
      if (
        !candidates.length ||
        !available ||
        draft.jobs.filter(alive).length >= 3
      )
        return;
      id = appendJob(
        draft,
        'check',
        candidates.slice(0, available).map((candidate) => ({
          kind: 'candidate',
          id: candidate.id,
          version: candidate.version,
          label: candidate.name,
        })),
        '自动维护'
      ).id;
    },
    { management: false }
  );
  const job = catalog.jobs.find((entry) => entry.id === id);
  if (job) await enqueueSourceJob(job);
}

export async function scheduleSourceMaintenance(): Promise<SourceCatalog> {
  const catalog = await mutateSourceCatalog(
    (draft) => {
      const now = Date.now();
      resetBudget(draft);
      // Cron retries on the same day re-dispatch durable jobs instead of duplicating them.
      if (
        draft.lastScheduledAt &&
        new Date(draft.lastScheduledAt).toISOString().slice(0, 10) ===
          draft.usage.date
      )
        return;
      draft.lastScheduledAt = now;
      if (
        draft.settings.automaticDiscovery &&
        draft.jobs.filter(alive).length < 3 &&
        !draft.jobs.some((job) => alive(job) && job.type === 'discover')
      )
        appendJob(
          draft,
          'discover',
          targets(draft, { action: 'discover' }),
          '每日维护'
        );
      if (
        draft.settings.automaticChecks &&
        !draft.jobs.some((job) => alive(job) && job.type === 'check')
      ) {
        const available = Math.max(
          0,
          draft.settings.dailyCheckLimit - draft.usage.checks
        );
        const candidates = targets(draft, { action: 'check' })
          .filter((target) => {
            const source = draft.sources.find(
              (entry) => entry.key === target.id
            );
            return !source?.diagnostic || source.diagnostic.expiresAt < now;
          })
          .slice(0, available);
        if (candidates.length && draft.jobs.filter(alive).length < 3)
          appendJob(draft, 'check', candidates, '每日维护');
      }
    },
    { management: false }
  );
  for (const job of catalog.jobs.filter(alive)) await enqueueSourceJob(job);
  if (catalog.settings.automaticChecks) await scheduleCandidateChecks();
  return getSourceCatalog();
}

import { randomUUID } from 'node:crypto';

import {
  analyzeImportedSourceCompatibility,
  analyzeSourceCompatibility,
} from './capability';
import {
  classifyEntry,
  cleanName,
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
import { safeFetchText, validatePublicUrl } from './safe-fetch';
import type {
  ImportEntry,
  ImportPlan,
  SourceCatalog,
  SourceCommand,
  SourceOperation,
  SourceState,
} from './types';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const states = ['active', 'paused', 'archived'];
function string(value: unknown, name: string, max = 200): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new SourceRequestError(`${name}格式不正确`);
  return value.trim();
}
function ids(value: unknown, max = 500): string[] {
  if (
    !Array.isArray(value) ||
    value.length > max ||
    value.some((id) => typeof id !== 'string' || !id || id.length > 200)
  )
    throw new SourceRequestError('请选择有效的来源');
  return Array.from(new Set(value)) as string[];
}
function validateState(value: unknown): SourceState {
  if (!states.includes(value as string))
    throw new SourceRequestError('无效的来源状态');
  return value as SourceState;
}
export function operationOptions(command: SourceCommand, signal?: AbortSignal) {
  const operationId = string(command.operationId, '操作编号', 100);
  if (
    !Number.isSafeInteger(command.expectedRevision) ||
    Number(command.expectedRevision) < 0
  )
    throw new SourceRequestError(
      '缺少来源版本，请刷新后重试',
      409,
      'REVISION_REQUIRED'
    );
  return {
    operationId,
    expectedRevision: Number(command.expectedRevision),
    signal,
  };
}

export async function previewImport(
  command: SourceCommand,
  actor: string,
  signal?: AbortSignal
): Promise<SourceCatalog> {
  const options = operationOptions(command, signal);
  const existing = await getSourceCatalog(signal);
  if (existing.operations.some((op) => op.id === options.operationId))
    return existing;
  if (
    !['single', 'text', 'subscription', 'candidates'].includes(
      command.format as string
    )
  )
    throw new SourceRequestError('请选择有效的导入方式');
  let entries: ImportEntry[];
  let channel: ImportPlan['channel'];
  if (command.format === 'candidates') {
    const candidateIds = ids(command.candidateIds);
    entries = candidateIds.map((id) => {
      const candidate = existing.candidates.find((entry) => entry.id === id);
      if (!candidate)
        throw new SourceRequestError('候选已不存在，请刷新列表', 409);
      return {
        entryId: id,
        candidateId: id,
        name: candidate.name,
        api: candidate.api,
        detail: candidate.detail,
        key: candidate.suggestedKey,
        kind: candidate.state === 'unsupported' ? 'unsupported' : 'new',
        diagnostic: candidate.diagnostic,
        importMetadata: candidate.importMetadata,
        compatibility: candidate.compatibility,
        protocol: candidate.protocol,
      };
    });
  } else {
    let input = string(command.input, '导入内容', 512 * 1024);
    if (command.format === 'subscription') {
      const url = validatePublicUrl(input).toString();
      input = (
        await safeFetchText(url, {
          signal,
          timeoutMs: 10000,
          maxBytes: 512 * 1024,
        })
      ).text;
      channel = { name: cleanName(command.name, new URL(url).hostname), url };
    }
    entries = parseSourceInput(input, cleanName(command.name));
  }
  const planId = randomUUID();
  return mutateSourceCatalog(
    (catalog) => {
      const now = Date.now();
      const classified = entries.map((entry) => {
        const result = classifyEntry(entry, catalog);
        const candidate = upsertCandidate(
          catalog,
          result,
          {
            kind: channel ? 'subscription' : 'manual',
            name: channel?.name || '手动导入',
            url: channel?.url,
            seenAt: now,
          },
          now
        );
        if (
          candidate &&
          command.format !== 'subscription' &&
          command.format !== 'candidates' &&
          candidate.state !== 'connected'
        ) {
          const changedDetails = candidate.detail !== result.detail;
          if (changedDetails || candidate.name !== result.name) {
            candidate.version++;
            candidate.name = result.name;
            candidate.detail = result.detail;
            candidate.updatedAt = now;
            if (changedDetails) {
              candidate.diagnostic = undefined;
              if (!['ignored', 'unsupported'].includes(candidate.state))
                candidate.state = 'pending';
            } else if (candidate.diagnostic)
              candidate.diagnostic.version = candidate.version;
          }
        }
        return {
          ...result,
          ...(candidate
            ? {
                name: candidate.name,
                api: candidate.api,
                detail: candidate.detail,
              }
            : {}),
          candidateId: candidate?.id,
          candidateVersion: candidate?.version,
          diagnostic: candidate?.diagnostic,
        };
      });
      catalog.plans.push({
        id: planId,
        createdAt: now,
        expiresAt: now + 24 * 60 * 60 * 1000,
        revision: catalog.revision,
        entries: classified,
        format: command.format as ImportPlan['format'],
        channel,
      });
      recordOperation(catalog, {
        id: options.operationId,
        action: 'preview',
        actor,
        at: now,
        summary: `已保存 ${classified.length} 条导入预览`,
        affectedKeys: [],
        undoable: false,
        planId,
      });
    },
    { ...options, management: false }
  );
}

export async function applySourceCommand(
  command: SourceCommand,
  actor: string,
  signal?: AbortSignal
): Promise<SourceCatalog> {
  const options = operationOptions(command, signal);
  return mutateSourceCatalog((catalog) => {
    const now = Date.now();
    const operation: SourceOperation = {
      id: options.operationId,
      action: command.action,
      actor,
      at: now,
      summary: '',
      affectedKeys: [],
      undoable: false,
    };
    const touch = (key: string) => {
      const source = catalog.sources.find((entry) => entry.key === key);
      if (!source)
        throw new SourceRequestError('来源已不存在，请刷新后重试', 409);
      operation.before ||= [];
      operation.before.push(clone(source));
      operation.affectedKeys.push(key);
      source.version += 1;
      source.updatedAt = now;
      if (source.diagnostic) source.diagnostic.version = source.version;
      return source;
    };
    switch (command.action) {
      case 'commit': {
        const plan = catalog.plans.find((entry) => entry.id === command.planId);
        if (!plan || plan.expiresAt < now)
          throw new SourceRequestError(
            '导入预览已过期，请重新预览',
            409,
            'PLAN_EXPIRED'
          );
        const selected = ids(command.entryIds);
        if (!selected.length)
          throw new SourceRequestError('请至少选择一个来源');
        const state = validateState(command.state);
        if (state === 'archived')
          throw new SourceRequestError('新来源只能接入为允许推荐或暂停推荐');
        let count = 0;
        for (const id of selected) {
          const entry = plan.entries.find((row) => row.entryId === id);
          if (!entry)
            throw new SourceRequestError('预览内容已变化，请重新预览', 409);
          const current = classifyEntry(entry, catalog);
          if (current.kind === 'duplicate') continue;
          if (current.kind !== 'new')
            throw new SourceRequestError(
              '选中的来源包含不支持或待确认的变更，请先处理',
              409
            );
          const candidate = catalog.candidates.find(
            (row) => row.id === entry.candidateId
          );
          if (
            !candidate ||
            !sameEndpoint(candidate.api, entry.api) ||
            candidate.version !== entry.candidateVersion ||
            candidate.detail !== entry.detail
          )
            throw new SourceRequestError('候选已变化，请重新预览', 409);
          if (
            candidate.state === 'ignored' ||
            candidate.state === 'unsupported'
          )
            throw new SourceRequestError(
              '请先恢复被忽略的候选，或选择兼容的来源',
              409
            );
          const checked =
            candidate.diagnostic?.status === 'passed' &&
            candidate.diagnostic.version === candidate.version &&
            candidate.diagnostic.expiresAt >= now;
          if (state === 'active' && !checked) {
            throw new SourceRequestError(
              '启用前请先完成检查；也可以先以暂停推荐状态接入',
              409,
              'CHECK_REQUIRED'
            );
          }
          if (catalog.sources.length >= 500)
            throw new SourceRequestError('最多管理 500 个来源');
          const source = sourceFromCandidate(candidate, catalog, state, now);
          source.requiresCheck = !checked;
          catalog.sources.push(source);
          operation.affectedKeys.push(source.key);
          candidate.state = 'connected';
          candidate.existingKey = source.key;
          candidate.updatedAt = now;
          count++;
        }
        if (command.saveChannel && plan.channel) {
          const channel = catalog.channels.find(
            (entry) => entry.url === plan.channel?.url
          );
          if (!channel) {
            if (catalog.channels.length >= 20)
              throw new SourceRequestError('最多添加 20 个订阅');
            catalog.channels.push({
              id: randomUUID(),
              ...plan.channel,
              enabled: true,
              autoApprove: false,
              createdAt: now,
              updatedAt: now,
              version: 1,
            });
          }
        }
        operation.summary = `已接入 ${count} 个来源${
          selected.length > count
            ? `，跳过 ${selected.length - count} 个重复项`
            : ''
        }`;
        if (count) {
          operation.undoable = true;
          operation.before = [];
        }
        break;
      }
      case 'state': {
        const keys = ids(command.keys, 500);
        if (!keys.length) throw new SourceRequestError('请先选择来源');
        const desired = validateState(command.state);
        for (const key of keys) {
          const source = touch(key);
          const state =
            source.state === 'archived' && desired === 'active'
              ? 'paused'
              : desired;
          if (
            state === 'active' &&
            source.requiresCheck &&
            (source.diagnostic?.status !== 'passed' ||
              source.diagnostic.expiresAt < now)
          )
            throw new SourceRequestError(
              '地址变更后请先重新检查，再恢复使用',
              409,
              'CHECK_REQUIRED'
            );
          source.state = state;
        }
        operation.undoable = true;
        operation.summary = `已更新 ${keys.length} 个来源状态`;
        break;
      }
      case 'edit': {
        const key = string(command.key, '来源编号');
        const source = touch(key);
        const name = string(command.name, '名称', 100);
        const api = validatePublicUrl(
          string(command.api, '接口地址', 4096)
        ).toString();
        const detail = command.detail
          ? validatePublicUrl(
              string(command.detail, '详情地址', 4096)
            ).toString()
          : undefined;
        if (
          catalog.sources.some(
            (entry) => entry.key !== key && sameEndpoint(entry.api, api)
          )
        )
          throw new SourceRequestError(
            '这个接口已属于另一个来源，请直接管理已有来源',
            409,
            'DUPLICATE_SOURCE'
          );
        const apiChanged = !sameEndpoint(source.api, api);
        const reclassified =
          !!source.importMetadata &&
          !analyzeImportedSourceCompatibility(source.api, source.importMetadata)
            .supported &&
          analyzeSourceCompatibility(api).supported;
        const changed = apiChanged || reclassified || source.detail !== detail;
        // A manually supplied direct endpoint replaces an imported adapter hint.
        // It must still pass a fresh check before it can be recommended.
        if (apiChanged || reclassified) source.importMetadata = undefined;
        source.name = name;
        source.api = api;
        source.detail = detail;
        if (changed) {
          if (source.state !== 'archived') source.state = 'paused';
          source.diagnostic = undefined;
          source.requiresCheck = true;
        }
        operation.undoable = true;
        operation.summary = changed
          ? '地址已替换并暂停推荐，请检查后恢复使用'
          : '来源资料已保存';
        break;
      }
      case 'reorder': {
        const keys = ids(command.keys, 500);
        if (
          keys.length !== catalog.sources.length ||
          keys.some(
            (key) => !catalog.sources.some((entry) => entry.key === key)
          )
        )
          throw new SourceRequestError(
            '来源列表已变化，请刷新后再保存排序',
            409
          );
        const map = new Map(
          catalog.sources.map((source) => [source.key, source])
        );
        catalog.sources = keys.map((key) => {
          const source = map.get(key);
          if (!source)
            throw new SourceRequestError('来源已变化，请刷新后重试', 409);
          return source;
        });
        operation.summary = '推荐顺序已保存';
        break;
      }
      case 'undo': {
        const target = catalog.operations.find(
          (entry) => entry.id === command.targetOperationId
        );
        if (!target?.undoable || target.undoneAt || !target.before)
          throw new SourceRequestError('这项操作不能撤销', 409);
        for (const key of target.affectedKeys) {
          const source = catalog.sources.find((entry) => entry.key === key);
          if (!source || source.version !== target.afterVersions?.[source.key])
            throw new SourceRequestError(
              '来源已被后续操作修改，不能覆盖；请在详情中调整',
              409,
              'UNDO_CONFLICT'
            );
        }
        for (const key of target.affectedKeys.filter(
          (key) => !target.before?.some((before) => before.key === key)
        )) {
          const source = catalog.sources.find((entry) => entry.key === key);
          if (source) {
            source.state = 'archived';
            source.version++;
            source.updatedAt = now;
          }
        }
        for (const before of target.before) {
          const source = catalog.sources.find(
            (entry) => entry.key === before.key
          );
          if (!source)
            throw new SourceRequestError('来源已变化，请刷新后重试', 409);
          const version = source.version + 1;
          const newerDiagnostic =
            sameEndpoint(source.api, before.api) &&
            (source.diagnostic?.checkedAt ?? 0) >
              (before.diagnostic?.checkedAt ?? 0)
              ? source.diagnostic
              : before.diagnostic;
          catalog.sources[catalog.sources.indexOf(source)] = {
            ...clone(before),
            version,
            updatedAt: now,
            state:
              source.state === 'archived' && before.state === 'active'
                ? 'paused'
                : before.state,
            diagnostic: newerDiagnostic
              ? { ...newerDiagnostic, version }
              : undefined,
          };
        }
        target.undoneAt = now;
        operation.summary = '操作已撤销';
        break;
      }
      case 'candidate': {
        const selected = ids(command.ids);
        if (!['ignore', 'restore'].includes(command.decision as string))
          throw new SourceRequestError('无效的候选操作');
        for (const id of selected) {
          const candidate = catalog.candidates.find((entry) => entry.id === id);
          if (!candidate || candidate.state === 'connected') continue;
          candidate.state =
            command.decision === 'ignore'
              ? 'ignored'
              : !candidate.protocol
              ? 'unsupported'
              : candidate.diagnostic?.status === 'passed' &&
                candidate.diagnostic.expiresAt > now
              ? 'ready'
              : 'pending';
          candidate.updatedAt = now;
        }
        operation.summary =
          command.decision === 'ignore'
            ? '候选已忽略，可在筛选中恢复'
            : '候选已恢复';
        break;
      }
      case 'channel': {
        if (!command.channel || typeof command.channel !== 'object')
          throw new SourceRequestError('订阅参数不完整');
        const data = command.channel as Record<string, unknown>;
        const name = string(data.name, '订阅名称', 100);
        const url = validatePublicUrl(
          string(data.url, '订阅地址', 4096)
        ).toString();
        if (
          typeof data.enabled !== 'boolean' ||
          typeof data.autoApprove !== 'boolean'
        )
          throw new SourceRequestError('订阅设置格式错误');
        const found = data.id
          ? catalog.channels.find((entry) => entry.id === data.id)
          : undefined;
        if (data.id && !found)
          throw new SourceRequestError('订阅已不存在，请刷新', 409);
        if (
          catalog.channels.some(
            (entry) => entry.id !== found?.id && entry.url === url
          )
        )
          throw new SourceRequestError('此订阅地址已添加', 409);
        if (found)
          Object.assign(found, {
            name,
            url,
            enabled: data.enabled,
            autoApprove: data.autoApprove,
            updatedAt: now,
            version: found.version + 1,
          });
        else {
          if (catalog.channels.length >= 20)
            throw new SourceRequestError('最多添加 20 个订阅');
          catalog.channels.push({
            id: randomUUID(),
            name,
            url,
            enabled: data.enabled,
            autoApprove: data.autoApprove,
            createdAt: now,
            updatedAt: now,
            version: 1,
          });
        }
        operation.summary = '订阅设置已保存';
        break;
      }
      case 'removeChannel': {
        const id = string(command.id, '订阅编号');
        catalog.channels = catalog.channels.filter((entry) => entry.id !== id);
        operation.summary = '订阅已移除，已接入来源保留';
        break;
      }
      case 'settings': {
        if (!command.settings || typeof command.settings !== 'object')
          throw new SourceRequestError('设置格式错误');
        const settings = command.settings as Record<string, unknown>;
        for (const key of ['automaticDiscovery', 'automaticChecks'] as const) {
          if (settings[key] !== undefined) {
            if (typeof settings[key] !== 'boolean')
              throw new SourceRequestError('设置格式错误');
            catalog.settings[key] = settings[key] as boolean;
          }
        }
        for (const key of ['dailyCandidateLimit', 'dailyCheckLimit'] as const) {
          if (settings[key] !== undefined) {
            if (
              !Number.isInteger(settings[key]) ||
              Number(settings[key]) < 1 ||
              Number(settings[key]) > (key === 'dailyCheckLimit' ? 300 : 100)
            )
              throw new SourceRequestError(
                '每日检查上限为 1–300，候选上限为 1–100'
              );
            catalog.settings[key] = Number(settings[key]);
          }
        }
        operation.summary = '发现与检查设置已保存';
        break;
      }
      default:
        throw new SourceRequestError('不支持此管理操作');
    }
    if (operation.undoable)
      operation.afterVersions = Object.fromEntries(
        operation.affectedKeys.map((key) => [
          key,
          catalog.sources.find((entry) => entry.key === key)?.version ?? 0,
        ])
      );
    recordOperation(catalog, operation);
  }, options);
}

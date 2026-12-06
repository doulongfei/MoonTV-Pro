'use client';

import { useEffect, useRef, useState } from 'react';

import { analyzeImportedSourceCompatibility } from '@/lib/sources/capability';
import type {
  ImportPlan,
  ManagedSource,
  SourceCandidate,
  SourceCommand,
  SourceManagerResponse,
  SourceState,
} from '@/lib/sources/types';
import type { SourceActionResponse } from '@/hooks/useSourceManager';

import { sourceFormatLabel, sourceSearchLabel } from './presentation';
import { diagnosticText, SourceDiagnosticDetails } from './SourceDiagnostic';
import {
  buttonClass,
  checkedTime,
  controlClass,
  primaryClass,
  SourceNotice,
  SourcePanel,
} from './SourcePanel';

interface EditDraft {
  name: string;
  api: string;
  detail: string;
  base: ManagedSource;
  revision: number;
  sameDirectory: boolean;
}
const createDraft = (source: ManagedSource, revision: number): EditDraft => ({
  name: source.name,
  api: source.api,
  detail: source.detail ?? '',
  base: source,
  revision,
  sameDirectory: false,
});

export const sourceStateLabel: Record<SourceState, string> = {
  active: '允许推荐',
  paused: '暂停推荐',
  archived: '已归档',
};

export function SourceDetailsPanel({
  open,
  sourceKey,
  data,
  busy,
  onClose,
  run,
  onState,
  onPlan,
  onFindReplacement,
  proposed,
  operationError,
}: {
  open: boolean;
  sourceKey: string | null;
  data: SourceManagerResponse | null;
  busy: boolean;
  onClose: () => void;
  run: (command: SourceCommand) => Promise<SourceActionResponse>;
  onState: (keys: string[], state: SourceState) => void;
  onPlan: (plan: ImportPlan) => void;
  onFindReplacement: (source: ManagedSource) => void;
  proposed?: SourceCandidate | null;
  operationError?: string | null;
}) {
  const source = data?.catalog.sources.find((item) => item.key === sourceKey);
  const [drafts, setDrafts] = useState<Record<string, EditDraft>>({});
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    setEditing(false);
    setError(null);
    setMessage(null);
  }, [sourceKey]);
  if (!source || !data) return null;
  const capability = analyzeImportedSourceCompatibility(
    source.api,
    source.importMetadata
  );
  const needsReplacement =
    capability.kind === 'tvbox-spider' || capability.kind === 'script';
  const draft = drafts[source.key];
  const dirty = Boolean(
    draft &&
      (draft.name !== draft.base.name ||
        draft.api !== draft.base.api ||
        draft.detail !== (draft.base.detail ?? ''))
  );
  const changedAddress = Boolean(
    draft &&
      (draft.api.trim() !== draft.base.api ||
        draft.detail.trim() !== (draft.base.detail ?? ''))
  );
  const conflict = Boolean(draft && draft.revision !== data.catalog.revision);
  const needsCheck = Boolean(
    source.requiresCheck &&
      diagnosticText(source.diagnostic, source.version) !== '接口检查通过'
  );
  const updateDraft = (change: Partial<EditDraft>) =>
    setDrafts((previous) => ({
      ...previous,
      [source.key]: {
        ...(previous[source.key] ?? createDraft(source, data.catalog.revision)),
        ...change,
      },
    }));
  const startEdit = () => {
    if (!dirty)
      setDrafts((previous) => ({
        ...previous,
        [source.key]: createDraft(source, data.catalog.revision),
      }));
    setEditing(true);
    setError(null);
    setMessage(null);
  };
  const save = async () => {
    if (!draft || !dirty || (changedAddress && !draft.sameDirectory)) return;
    setError(null);
    try {
      const result = await run({
        action: 'edit',
        key: source.key,
        name: draft.name.trim(),
        api: draft.api.trim(),
        detail: draft.detail.trim() || undefined,
        expectedRevision: draft.revision,
        ...(changedAddress ? { state: 'paused' } : {}),
      });
      if (!mounted.current) return;
      const saved = result.catalog.sources.find(
        (item) => item.key === source.key
      );
      if (saved)
        setDrafts((previous) => ({
          ...previous,
          [source.key]: createDraft(saved, result.catalog.revision),
        }));
      setEditing(false);
      setMessage(
        changedAddress
          ? saved?.state === 'archived'
            ? '地址已替换，仍保持归档。恢复后请检查新接口，再明确恢复推荐。'
            : '地址已替换，当前暂停推荐。请检查新接口后再明确恢复推荐。'
          : '来源配置已保存。'
      );
    } catch (cause) {
      if (mounted.current)
        setError(
          cause instanceof Error ? cause.message : '保存失败，草稿已保留。'
        );
    }
  };
  const saveCandidate = async (asUpdate: boolean) => {
    if (!draft) return;
    setError(null);
    try {
      const result = await run({
        action: 'preview',
        format: asUpdate ? 'text' : 'single',
        input: asUpdate
          ? JSON.stringify([
              {
                key: source.key,
                name: draft.name,
                api: draft.api,
                detail: draft.detail || undefined,
              },
            ])
          : draft.api,
        name: draft.name,
      });
      if (mounted.current && result.plan) onPlan(result.plan);
    } catch (cause) {
      if (mounted.current)
        setError(
          cause instanceof Error ? cause.message : '候选保存失败，草稿已保留。'
        );
    }
  };
  const copyAddress = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard');
      await navigator.clipboard.writeText(source.api);
      if (mounted.current) setMessage('接口地址已复制。');
    } catch {
      if (mounted.current)
        setMessage('无法自动复制，可展开“接口配置”选择地址复制。');
    }
  };

  return (
    <SourcePanel
      open={open}
      onClose={onClose}
      title={editing ? `编辑 ${source.name}` : source.name}
      description={
        editing
          ? '关闭后保留草稿。新地址保存前，已接入的配置继续有效。'
          : '分别查看管理状态、接口检查与播放证据。'
      }
      footer={
        editing ? (
          <>
            <button
              type='submit'
              form='source-edit-form'
              className={primaryClass}
              disabled={
                busy ||
                !dirty ||
                conflict ||
                (changedAddress && !draft?.sameDirectory)
              }
            >
              {busy
                ? '正在保存…'
                : changedAddress
                ? '替换地址并暂停推荐'
                : '保存修改'}
            </button>
            <button
              type='button'
              className={buttonClass}
              onClick={() => setEditing(false)}
            >
              返回详情，保留草稿
            </button>
          </>
        ) : (
          <>
            <button
              type='button'
              className={primaryClass}
              disabled={
                busy || source.state === 'archived' || !capability.supported
              }
              onClick={() =>
                void run({ action: 'check', keys: [source.key] }).catch(
                  () => undefined
                )
              }
            >
              检查接口
            </button>
            <button
              type='button'
              disabled={busy}
              className={buttonClass}
              onClick={startEdit}
            >
              {dirty
                ? '继续编辑草稿'
                : capability.kind === 'missing-address'
                ? '补充接口地址'
                : '编辑来源'}
            </button>
          </>
        )
      }
    >
      {error && <SourceNotice error>{error}</SourceNotice>}
      {operationError && operationError !== error && (
        <SourceNotice error>{operationError}</SourceNotice>
      )}
      {message && <SourceNotice>{message}</SourceNotice>}
      {editing && draft ? (
        <form
          id='source-edit-form'
          className='space-y-5'
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label className='block text-sm font-medium'>
            显示名称
            <input
              disabled={busy}
              required
              maxLength={100}
              className={`${controlClass} mt-2 w-full`}
              value={draft.name}
              onChange={(event) => updateDraft({ name: event.target.value })}
            />
          </label>
          <label className='block text-sm font-medium'>
            {capability.supported
              ? '接口地址'
              : `${capability.endpointLabel}（修改为兼容接口地址）`}
            <input
              disabled={busy}
              required
              type='url'
              maxLength={4096}
              className={`${controlClass} mt-2 w-full`}
              value={draft.api}
              onChange={(event) =>
                updateDraft({ api: event.target.value, sameDirectory: false })
              }
            />
          </label>
          <label className='block text-sm font-medium'>
            详情地址（可选）
            <input
              disabled={busy}
              type='url'
              maxLength={4096}
              className={`${controlClass} mt-2 w-full`}
              value={draft.detail}
              onChange={(event) =>
                updateDraft({
                  detail: event.target.value,
                  sameDirectory: false,
                })
              }
            />
          </label>
          {changedAddress && (
            <div className='space-y-3 rounded-lg bg-amber-50 p-4 text-sm leading-6 text-amber-900 dark:bg-amber-950/40 dark:text-amber-100'>
              <p>
                替换后先暂停推荐，并重新检查新地址。保留原来的影片链接与观看记录，要求新地址属于同一目录。
              </p>
              <label className='flex items-start gap-2'>
                <input
                  type='checkbox'
                  disabled={busy}
                  checked={draft.sameDirectory}
                  onChange={(event) =>
                    updateDraft({ sameDirectory: event.target.checked })
                  }
                  className='mt-1 h-5 w-5 accent-green-600'
                />
                我已确认是同一提供方，使用相同的影片编号。
              </label>
              <div className='flex flex-wrap gap-2'>
                <button
                  type='button'
                  disabled={busy}
                  className={buttonClass}
                  onClick={() => void saveCandidate(true)}
                >
                  保存为待处理变更
                </button>
                <button
                  type='button'
                  disabled={busy}
                  className={buttonClass}
                  onClick={() => void saveCandidate(false)}
                >
                  作为新来源预览
                </button>
              </div>
            </div>
          )}
          {conflict && (
            <SourceNotice>
              <p>配置已更新，你的修改已保留。请比较当前保存的值后继续。</p>
              <dl className='my-3 space-y-2 break-all'>
                <div>
                  <dt className='font-medium'>当前名称</dt>
                  <dd>{source.name}</dd>
                </div>
                <div>
                  <dt className='font-medium'>当前接口</dt>
                  <dd>{source.api}</dd>
                </div>
                <div>
                  <dt className='font-medium'>当前详情地址</dt>
                  <dd>{source.detail || '未设置'}</dd>
                </div>
                <div>
                  <dt className='font-medium'>当前状态</dt>
                  <dd>{sourceStateLabel[source.state]}</dd>
                </div>
              </dl>
              <button
                type='button'
                disabled={busy}
                className={`${buttonClass} border border-gray-300 dark:border-gray-600`}
                onClick={() =>
                  updateDraft({ revision: data.catalog.revision, base: source })
                }
              >
                保留草稿，按最新配置继续
              </button>
            </SourceNotice>
          )}
          <button
            type='button'
            disabled={busy}
            className={buttonClass}
            onClick={() => {
              setDrafts((previous) => ({
                ...previous,
                [source.key]: createDraft(source, data.catalog.revision),
              }));
              setEditing(false);
              setError(null);
            }}
          >
            放弃本项草稿
          </button>
        </form>
      ) : (
        <>
          {dirty && (
            <SourceNotice>
              此来源有未保存的编辑草稿。
              <button type='button' className={buttonClass} onClick={startEdit}>
                继续编辑
              </button>
            </SourceNotice>
          )}
          {proposed && (
            <section
              className='space-y-3 rounded-lg bg-amber-50 p-4 text-sm dark:bg-amber-950/40'
              aria-label='比较来源变更'
            >
              <h3 className='font-semibold'>待处理变更</h3>
              <dl className='space-y-2 break-all'>
                <div>
                  <dt className='font-medium'>当前名称与接口</dt>
                  <dd>
                    {source.name}
                    <br />
                    {source.api}
                  </dd>
                </div>
                <div>
                  <dt className='font-medium'>发现的名称与接口</dt>
                  <dd>
                    {proposed.name}
                    <br />
                    {proposed.api}
                  </dd>
                </div>
              </dl>
              <p>采用变更后仍需核对目录身份；替换地址会先暂停推荐。</p>
              <button
                type='button'
                className={buttonClass}
                disabled={busy}
                onClick={() => {
                  setDrafts((previous) => ({
                    ...previous,
                    [source.key]: {
                      ...createDraft(source, data.catalog.revision),
                      name: proposed.name,
                      api: proposed.api,
                      detail: proposed.detail ?? '',
                    },
                  }));
                  setEditing(true);
                }}
              >
                将此变更填入编辑草稿
              </button>
            </section>
          )}
          <section className='space-y-2'>
            <h3 className='font-semibold'>
              管理设置：{sourceStateLabel[source.state]}
            </h3>
            <p className='font-medium'>搜索状态：{sourceSearchLabel(source)}</p>
            <p className='text-sm leading-6 text-gray-600 dark:text-gray-400'>
              {!capability.supported
                ? '暂不参与搜索。原有管理状态保留，可修改地址、暂停推荐或归档。'
                : source.state === 'active'
                ? '参与新搜索与选源。'
                : source.state === 'paused'
                ? '暂停参与新搜索与自动选源，已打开的影片可继续尝试播放与切集。'
                : '已归档，保留观看记录。恢复后先暂停推荐，再由你决定是否恢复推荐。'}
            </p>
            {source.state === 'paused' && needsCheck && (
              <SourceNotice>
                此来源已替换地址，请先检查新接口。通过后可恢复推荐。
              </SourceNotice>
            )}
            <div className='flex flex-wrap gap-2'>
              {source.state === 'archived' ? (
                <button
                  type='button'
                  className={buttonClass}
                  disabled={busy}
                  onClick={() => onState([source.key], 'paused')}
                >
                  恢复归档
                </button>
              ) : (
                <>
                  <button
                    type='button'
                    className={buttonClass}
                    disabled={busy || (source.state === 'paused' && needsCheck)}
                    onClick={() =>
                      onState(
                        [source.key],
                        source.state === 'active' ? 'paused' : 'active'
                      )
                    }
                  >
                    {source.state === 'active' ? '暂停推荐' : '恢复推荐'}
                  </button>
                  <button
                    type='button'
                    className={buttonClass}
                    disabled={busy}
                    onClick={() => onState([source.key], 'archived')}
                  >
                    归档来源
                  </button>
                </>
              )}
            </div>
          </section>
          {!capability.supported ? (
            <section className='space-y-2 rounded-lg bg-amber-50 p-4 text-sm dark:bg-amber-950/40'>
              <h3 className='font-semibold text-amber-800 dark:text-amber-300'>
                {capability.title}
              </h3>
              <p className='break-words text-gray-700 dark:text-gray-300'>
                {capability.description}
              </p>
              <p className='text-gray-600 dark:text-gray-400'>
                {capability.nextStep} 接口检查已跳过，不消耗检查配额。
              </p>
              {needsReplacement && (
                <p className='text-gray-600 dark:text-gray-400'>
                  网站没有运行这个爬虫或脚本，这不代表它的上游网站已失效。替代接口应单独接入；只有确认同一目录和影片编号时才可原位修改。
                </p>
              )}
              <div className='flex flex-wrap gap-2'>
                <button
                  type='button'
                  className={buttonClass}
                  disabled={busy}
                  onClick={startEdit}
                >
                  {capability.kind === 'missing-address'
                    ? '填写接口地址'
                    : '修改接口地址'}
                </button>
                <button
                  type='button'
                  className={buttonClass}
                  disabled={busy}
                  onClick={() => onFindReplacement(source)}
                >
                  去发现查找替代
                </button>
              </div>
            </section>
          ) : (
            <SourceDiagnosticDetails
              key={`${source.key}-${source.version}`}
              name={source.name}
              diagnostic={source.diagnostic}
              version={source.version}
            />
          )}
          <details className='border-t border-gray-200 pt-3 text-sm dark:border-gray-700'>
            <summary className='cursor-pointer rounded py-2 font-medium focus-visible:ring-2 focus-visible:ring-green-500'>
              接口配置
            </summary>
            <dl className='space-y-3 py-3'>
              <div>
                <dt className='text-gray-500'>{capability.endpointLabel}</dt>
                <dd className='break-all'>{source.api || '尚未填写'}</dd>
              </div>
              {source.detail && (
                <div>
                  <dt className='text-gray-500'>详情地址</dt>
                  <dd className='break-all'>{source.detail}</dd>
                </div>
              )}
              <div>
                <dt className='text-gray-500'>格式识别</dt>
                <dd>{sourceFormatLabel(source)}</dd>
              </div>
              <div>
                <dt className='text-gray-500'>来源标识</dt>
                <dd className='break-all'>{source.key}</dd>
              </div>
            </dl>
            <button
              type='button'
              className={buttonClass}
              onClick={() => void copyAddress()}
            >
              复制接口地址
            </button>
          </details>
          <section className='space-y-2 border-t border-gray-200 pt-4 dark:border-gray-700'>
            <h3 className='font-semibold'>来源出处</h3>
            <ul className='space-y-2 text-sm'>
              {source.origins.map((origin, index) => (
                <li key={`${origin.kind}-${index}`}>
                  {origin.name} · {checkedTime(origin.seenAt)}
                  {origin.sourceName && origin.sourceName !== source.name && (
                    <p className='mt-1 break-words text-gray-600 dark:text-gray-400'>
                      订阅名称“{origin.sourceName}”，保留本地名称。
                    </p>
                  )}
                  {origin.missingSince !== undefined && (
                    <p className='mt-1 text-gray-600 dark:text-gray-400'>
                      上游目录已移除，本地来源保留。
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </section>
          <section className='space-y-2 border-t border-gray-200 pt-4 dark:border-gray-700'>
            <h3 className='font-semibold'>近期变更</h3>
            <ul className='space-y-2 text-sm'>
              {data.catalog.operations
                .filter((operation) =>
                  operation.affectedKeys.includes(source.key)
                )
                .slice()
                .sort((a, b) => b.at - a.at)
                .slice(0, 5)
                .map((operation) => (
                  <li key={operation.id}>
                    {operation.summary} · {checkedTime(operation.at)}
                  </li>
                ))}
            </ul>
          </section>
        </>
      )}
    </SourcePanel>
  );
}

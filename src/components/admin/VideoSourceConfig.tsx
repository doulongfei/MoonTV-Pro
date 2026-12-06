'use client';

import {
  ArrowDown,
  ArrowUp,
  GripVertical,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Settings,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  analyzeImportedSourceCompatibility,
  isSourceSearchable,
} from '@/lib/sources/capability';
import type {
  ImportPlan,
  ManagedSource,
  SourceCandidate,
  SourceCommand,
  SourceState,
} from '@/lib/sources/types';
import { useSourceManager } from '@/hooks/useSourceManager';

import { DiscoverySettingsPanel } from './sources/DiscoverySettingsPanel';
import {
  completeSourceOrder,
  moveSourceOrder,
  reconcileSourceOrder,
} from './sources/order';
import {
  SourceIssue,
  sourceIssue,
  sourceIssueLabels,
  sourceSearchLabel,
} from './sources/presentation';
import {
  SourceDetailsPanel,
  sourceStateLabel,
} from './sources/SourceDetailsPanel';
import { DiagnosticSummary } from './sources/SourceDiagnostic';
import { SourceInputPanel } from './sources/SourceInputPanel';
import {
  buttonClass,
  checkedTime,
  controlClass,
  primaryClass,
  sourceHost,
  SourceNotice,
  SourcePanel,
} from './sources/SourcePanel';
import { SourceTasks } from './sources/SourceTasks';

type View = 'connected' | 'discovery';
type Panel = 'input' | 'details' | 'settings' | 'confirm' | null;
type SourceFilter = 'compatible' | 'all' | 'attention' | 'paused' | 'archived';
type OrderDraft = { keys: string[]; revision: number };
type Confirmation = {
  keys: string[];
  state: SourceState;
  revision: number;
  returnTo: Panel;
  scopeLabel?: string;
};

const needsAttention = (source: ManagedSource) => sourceIssue(source) !== null;
function candidateRank(candidate: SourceCandidate): number {
  return candidate.state === 'ready'
    ? 0
    : candidate.existingKey ||
      candidate.state === 'failed' ||
      candidate.state === 'unsupported'
    ? 1
    : 2;
}

/** Kept compatible with the older embedded admin tab; this workbench owns its reads. */
export function VideoSourceConfig(
  legacyProps: { config?: unknown; refreshConfig?: unknown } = {}
) {
  void legacyProps;
  const manager = useSourceManager();
  const { data, access, execute } = manager;
  const catalog = data?.catalog;
  const [view, setView] = useState<View>('connected');
  const [panel, setPanel] = useState<Panel>(null);
  const [sourceKey, setSourceKey] = useState<string | null>(null);
  const [proposed, setProposed] = useState<SourceCandidate | null>(null);
  const [initialPlan, setInitialPlan] = useState<ImportPlan | null>(null);
  const [sourceSearch, setSourceSearch] = useState('');
  const [filter, setFilter] = useState<SourceFilter>('compatible');
  const [issueFilter, setIssueFilter] = useState<SourceIssue | 'all'>('all');
  const [displaySort, setDisplaySort] = useState<
    'priority' | 'attention' | 'name'
  >('priority');
  const [selected, setSelected] = useState<string[]>([]);
  const [localNotice, setLocalNotice] = useState<string | null>(null);
  const [orderDraft, setOrderDraft] = useState<OrderDraft | null>(null);
  const [reordering, setReordering] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [undoId, setUndoId] = useState<string | null>(null);
  const [undoArchive, setUndoArchive] = useState(false);
  const [candidateSearch, setCandidateSearch] = useState('');
  const [candidateFilter, setCandidateFilter] = useState<
    'pending' | 'ignored' | 'connected'
  >('pending');
  const [candidateOrder, setCandidateOrder] = useState<string[] | null>(null);
  const [candidateSelection, setCandidateSelection] = useState<string[]>([]);
  const [candidateLimit, setCandidateLimit] = useState(50);
  const [replacementFor, setReplacementFor] = useState<string | null>(null);
  const blocked = Boolean(
    manager.busy || manager.uncertain || access !== 'ready'
  );
  const availableKeys = useMemo(
    () =>
      catalog?.sources
        .filter((source) => source.state !== 'archived')
        .map((source) => source.key) ?? [],
    [catalog?.sources]
  );
  const checkableKeys = useMemo(
    () =>
      catalog?.sources
        .filter(
          (source) =>
            source.state !== 'archived' &&
            analyzeImportedSourceCompatibility(
              source.api,
              source.importMetadata
            ).supported
        )
        .map((source) => source.key) ?? [],
    [catalog?.sources]
  );
  const issueCounts = useMemo(() => {
    const counts: Record<SourceIssue, number> = {
      extension: 0,
      address: 0,
      network: 0,
      check: 0,
      unverified: 0,
    };
    catalog?.sources.forEach((source) => {
      const issue = sourceIssue(source);
      if (issue) counts[issue]++;
    });
    return counts;
  }, [catalog?.sources]);
  const attentionCount = Object.values(issueCounts).reduce(
    (sum, count) => sum + count,
    0
  );
  useEffect(() => {
    if (!replacementFor || view !== 'discovery') return;
    const frame = requestAnimationFrame(() =>
      document.getElementById('source-candidate-search')?.focus()
    );
    return () => cancelAnimationFrame(frame);
  }, [replacementFor, view]);

  useEffect(() => {
    setOrderDraft((previous) => {
      if (!previous) return previous;
      const keys = reconcileSourceOrder(previous.keys, availableKeys);
      return keys.join('\n') === previous.keys.join('\n')
        ? previous
        : { ...previous, keys };
    });
  }, [availableKeys]);
  useEffect(() => {
    if (catalog)
      setCandidateOrder(
        (previous) =>
          previous ??
          [...catalog.candidates]
            .sort(
              (a, b) =>
                candidateRank(a) - candidateRank(b) ||
                b.firstSeenAt - a.firstSeenAt
            )
            .map((candidate) => candidate.id)
      );
  }, [catalog]);

  const run = useCallback(
    async (command: SourceCommand) => {
      const revision = data?.catalog.revision;
      const response = await execute(command);
      setOrderDraft((previous) =>
        previous && previous.revision === revision
          ? { ...previous, revision: response.catalog.revision }
          : previous
      );
      if (response.operation?.undoable && !response.operation.undoneAt) {
        setUndoId(response.operation.id);
        setUndoArchive(
          command.action === 'state' && command.state === 'archived'
        );
      }
      if (command.action === 'undo' && undoArchive)
        setLocalNotice(
          '归档已撤销，来源已恢复到列表；原先允许推荐的来源先暂停推荐，可检查后再恢复。'
        );
      if (command.action === 'undo') setUndoId(null);
      return response;
    },
    [data?.catalog.revision, execute, undoArchive]
  );
  const perform = (command: SourceCommand) => {
    void run(command).catch(() => undefined);
  };
  const openSource = (key: string, candidateId?: string) => {
    setSourceKey(key);
    setProposed(
      candidateId
        ? catalog?.candidates.find(
            (candidate) => candidate.id === candidateId
          ) ?? null
        : null
    );
    setPanel('details');
  };
  const openPlan = (plan: ImportPlan) => {
    setInitialPlan(plan);
    setPanel('input');
  };
  const findReplacement = (source: ManagedSource) => {
    setPanel(null);
    changeView('discovery');
    setReplacementFor(source.name);
    setCandidateSearch(source.name);
    setCandidateFilter('pending');
    setCandidateOrder(
      (catalog?.candidates ?? []).map((candidate) => candidate.id)
    );
    setLocalNotice(
      '仅在现有候选与已设置渠道中查找替代接口。替代来源需单独预览接入，不会覆盖原来源标识与观看记录。'
    );
  };
  const previewCandidates = async (ids: string[]) => {
    try {
      const response = await run({
        action: 'preview',
        format: 'candidates',
        candidateIds: ids,
      });
      if (response.plan) openPlan(response.plan);
    } catch {
      /* The persistent operation notice explains the failure. */
    }
  };
  const requestState = (
    keys: string[],
    state: SourceState,
    scopeLabel?: string
  ) => {
    if (!catalog || !keys.length) return;
    const active = catalog.sources.filter(isSourceSearchable);
    const lastActive =
      state !== 'active' &&
      active.length > 0 &&
      active.every((source) => keys.includes(source.key));
    if (state === 'archived' || keys.length > 1 || lastActive) {
      setConfirmation({
        keys,
        state,
        revision: catalog.revision,
        returnTo: panel,
        scopeLabel,
      });
      setPanel('confirm');
    } else perform({ action: 'state', keys, state });
  };
  const applyConfirmedState = async () => {
    if (!confirmation) return;
    try {
      await run({
        action: 'state',
        keys: confirmation.keys,
        state: confirmation.state,
        expectedRevision: confirmation.revision,
      });
      setSelected([]);
      setPanel(confirmation.returnTo);
      setConfirmation(null);
    } catch {
      /* Keep the confirmation and current impact visible. */
    }
  };
  const changeScope = (nextSearch: string, nextFilter: SourceFilter) => {
    if (selected.length)
      setLocalNotice('已切换筛选范围，原来的批量选择已清除。');
    setSelected([]);
    setSourceSearch(nextSearch);
    setFilter(nextFilter);
    if (nextFilter !== 'attention') setIssueFilter('all');
  };
  const changeView = (next: View) => {
    setView(next);
    setSelected([]);
    setCandidateSelection([]);
  };
  const sources = useMemo(() => {
    if (!catalog) return [];
    const keyOrder = orderDraft?.keys ?? availableKeys;
    let values = [...catalog.sources];
    if (reordering)
      return keyOrder
        .map((key) => values.find((source) => source.key === key))
        .filter((source): source is NonNullable<typeof source> =>
          Boolean(source)
        );
    values = values.filter(
      (source) =>
        (filter === 'archived'
          ? source.state === 'archived'
          : source.state !== 'archived') &&
        (filter !== 'paused' || source.state === 'paused') &&
        (filter !== 'compatible' ||
          analyzeImportedSourceCompatibility(source.api, source.importMetadata)
            .supported) &&
        (filter !== 'attention' || needsAttention(source)) &&
        (filter !== 'attention' ||
          issueFilter === 'all' ||
          sourceIssue(source) === issueFilter) &&
        `${source.name} ${sourceHost(source.api)}`
          .toLowerCase()
          .includes(sourceSearch.toLowerCase())
    );
    if (displaySort === 'name')
      values.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    else if (displaySort === 'attention')
      values.sort(
        (a, b) => Number(needsAttention(b)) - Number(needsAttention(a))
      );
    else if (orderDraft && filter !== 'archived')
      values.sort((a, b) => keyOrder.indexOf(a.key) - keyOrder.indexOf(b.key));
    return values;
  }, [
    availableKeys,
    catalog,
    displaySort,
    filter,
    issueFilter,
    orderDraft,
    reordering,
    sourceSearch,
  ]);
  const visibleKeys = sources.map((source) => source.key);
  const unsupportedVisibleKeys = sources
    .filter(
      (source) =>
        !analyzeImportedSourceCompatibility(source.api, source.importMetadata)
          .supported
    )
    .map((source) => source.key);
  const safeSelection = selected.filter((key) => visibleKeys.includes(key));
  const checkableSelection = safeSelection.filter((key) =>
    checkableKeys.includes(key)
  );
  const allSelected =
    visibleKeys.length > 0 && safeSelection.length === visibleKeys.length;
  const candidates = useMemo(
    () =>
      (candidateOrder ?? [])
        .map((id) =>
          catalog?.candidates.find((candidate) => candidate.id === id)
        )
        .filter((candidate): candidate is SourceCandidate => Boolean(candidate))
        .filter(
          (candidate) =>
            (candidateFilter === 'ignored'
              ? candidate.state === 'ignored'
              : candidateFilter === 'connected'
              ? candidate.state === 'connected'
              : candidate.state !== 'ignored' &&
                candidate.state !== 'connected') &&
            `${candidate.name} ${sourceHost(candidate.api)}`
              .toLowerCase()
              .includes(candidateSearch.toLowerCase())
        ),
    [candidateFilter, candidateOrder, candidateSearch, catalog?.candidates]
  );
  const newCandidates =
    catalog?.candidates.filter(
      (candidate) => !candidateOrder?.includes(candidate.id)
    ).length ?? 0;
  const shownCandidates = candidates.slice(0, candidateLimit);
  const validCandidateSelection = candidateSelection.filter((id) =>
    shownCandidates.some(
      (candidate) =>
        candidate.id === id &&
        candidate.state !== 'ignored' &&
        candidate.state !== 'connected'
    )
  );
  const orderConflict = Boolean(
    orderDraft && catalog && orderDraft.revision !== catalog.revision
  );
  const latestUndo = catalog?.operations.find(
    (operation) =>
      operation.id === undoId && operation.undoable && !operation.undoneAt
  );
  const move = (key: string, direction: -1 | 1) =>
    setOrderDraft((previous) =>
      previous
        ? { ...previous, keys: moveSourceOrder(previous.keys, key, direction) }
        : previous
    );
  const drop = (from: string, to: string) =>
    setOrderDraft((previous) => {
      if (!previous || !previous.keys.includes(from) || from === to)
        return previous;
      const keys = previous.keys.filter((key) => key !== from);
      const target = keys.indexOf(to);
      if (target < 0) return previous;
      keys.splice(target, 0, from);
      return { ...previous, keys };
    });

  return (
    <section
      aria-label='视频源管理工作台'
      className='space-y-5 text-gray-900 dark:text-gray-100'
    >
      {access !== 'ready' ? (
        <div className='space-y-4 py-8'>
          {access === 'loading' ? (
            <p role='status'>正在载入视频源…</p>
          ) : (
            <>
              <SourceNotice error>
                {access === 'forbidden'
                  ? '此页面仅供管理员使用。'
                  : access === 'unauthorized'
                  ? '登录状态已失效，请重新登录。当前页面的草稿会保留。'
                  : '暂时无法载入视频源配置。'}
              </SourceNotice>
              <div className='flex flex-wrap gap-2'>
                {access === 'unauthorized' && (
                  <a
                    href='/login?redirect=%2Fadmin%2Fsources'
                    target='_blank'
                    rel='noopener noreferrer'
                    className={primaryClass}
                  >
                    重新登录（新窗口）
                  </a>
                )}
                <button
                  type='button'
                  className={
                    access === 'forbidden' ? buttonClass : primaryClass
                  }
                  onClick={() => void manager.refresh()}
                >
                  {access === 'unauthorized' ? '登录后重新载入' : '重试载入'}
                </button>
                <a href='/' className={buttonClass}>
                  返回首页
                </a>
              </div>
            </>
          )}
        </div>
      ) : (
        <>
          <div className='flex flex-wrap items-center justify-between gap-3 border-b border-gray-200 pb-3 dark:border-gray-700'>
            <div
              role='tablist'
              aria-label='视频源视图'
              className='flex gap-2'
              onKeyDown={(event) => {
                if (
                  !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(
                    event.key
                  )
                )
                  return;
                event.preventDefault();
                const next: View =
                  event.key === 'Home'
                    ? 'connected'
                    : event.key === 'End'
                    ? 'discovery'
                    : view === 'connected'
                    ? 'discovery'
                    : 'connected';
                changeView(next);
                document.getElementById(`source-tab-${next}`)?.focus();
              }}
            >
              {(['connected', 'discovery'] as const).map((value) => (
                <button
                  key={value}
                  type='button'
                  role='tab'
                  id={`source-tab-${value}`}
                  aria-controls={`source-view-${value}`}
                  aria-selected={view === value}
                  tabIndex={view === value ? 0 : -1}
                  className={`${buttonClass} ${
                    view === value
                      ? 'bg-green-50 text-green-800 dark:bg-green-950/40 dark:text-green-300'
                      : ''
                  }`}
                  onClick={() => changeView(value)}
                >
                  {value === 'connected' ? '已接入' : '发现'}
                </button>
              ))}
            </div>
            <div className='flex flex-wrap items-center gap-2'>
              {view === 'connected' ? (
                <button
                  type='button'
                  className={primaryClass}
                  disabled={blocked}
                  onClick={() => setPanel('input')}
                >
                  <Plus size={18} aria-hidden='true' />
                  添加来源
                </button>
              ) : (
                <button
                  type='button'
                  className={primaryClass}
                  disabled={blocked}
                  onClick={() =>
                    catalog?.channels.some((channel) => channel.enabled)
                      ? perform({ action: 'discover' })
                      : setPanel('settings')
                  }
                >
                  <RefreshCw size={16} aria-hidden='true' />
                  {catalog?.channels.some((channel) => channel.enabled)
                    ? '检查更新'
                    : '设置发现渠道'}
                </button>
              )}
              <button
                type='button'
                className={buttonClass}
                onClick={() => setPanel('settings')}
              >
                <Settings size={17} aria-hidden='true' />
                发现设置
              </button>
            </div>
          </div>
          {manager.error && (
            <SourceNotice error>
              {manager.error}
              {data && ' 当前仍显示上次成功载入的数据。'}
              <button
                type='button'
                className={buttonClass}
                onClick={() => void manager.refresh()}
              >
                重试刷新
              </button>
            </SourceNotice>
          )}
          {manager.uncertain && (
            <SourceNotice>
              {manager.uncertain.message}
              <div className='mt-2 flex flex-wrap gap-2'>
                <button
                  type='button'
                  className={buttonClass}
                  disabled={Boolean(manager.busy)}
                  onClick={() =>
                    void manager.confirmPending().then((response) => {
                      if (response?.plan) openPlan(response.plan);
                    })
                  }
                >
                  再次核对结果
                </button>
                <button
                  type='button'
                  className={buttonClass}
                  disabled={Boolean(manager.busy)}
                  onClick={() =>
                    void manager
                      .retryPending()
                      .then((response) => {
                        if (response?.plan) openPlan(response.plan);
                      })
                      .catch(() => undefined)
                  }
                >
                  安全重试这次操作
                </button>
              </div>
            </SourceNotice>
          )}
          {manager.notice && !manager.uncertain && (
            <SourceNotice>{manager.notice}</SourceNotice>
          )}
          {latestUndo && (
            <SourceNotice>
              {latestUndo.summary}
              {undoArchive && (
                <p>可撤销归档。恢复后先暂停推荐，原观看记录保留。</p>
              )}
              <button
                type='button'
                className={buttonClass}
                disabled={blocked}
                onClick={() =>
                  perform({ action: 'undo', targetOperationId: latestUndo.id })
                }
              >
                撤销这次修改
              </button>
            </SourceNotice>
          )}
          {localNotice && (
            <SourceNotice>
              {localNotice}
              <button
                type='button'
                className={buttonClass}
                onClick={() => setLocalNotice(null)}
              >
                知道了
              </button>
            </SourceNotice>
          )}
          {catalog && (
            <SourceTasks
              jobs={catalog.jobs}
              busy={blocked}
              onCommand={(jobId, command) =>
                perform({ action: 'job', jobId, command })
              }
            />
          )}
          {orderDraft && view === 'discovery' && (
            <SourceNotice>
              有未保存的搜索优先顺序。
              <button
                type='button'
                className={buttonClass}
                onClick={() => {
                  setView('connected');
                  setReordering(true);
                }}
              >
                继续调整
              </button>
            </SourceNotice>
          )}
          {view === 'connected' ? (
            <div
              role='tabpanel'
              id='source-view-connected'
              aria-labelledby='source-tab-connected'
              className='space-y-4'
            >
              {!reordering && (
                <>
                  <div
                    className='flex flex-wrap gap-2'
                    aria-label='来源处理范围'
                  >
                    <button
                      type='button'
                      className={`${buttonClass} ${
                        filter === 'compatible'
                          ? 'bg-green-50 text-green-800 dark:bg-green-950/40 dark:text-green-300'
                          : ''
                      }`}
                      aria-pressed={filter === 'compatible'}
                      onClick={() => changeScope('', 'compatible')}
                    >
                      可检查接口（{checkableKeys.length}）
                    </button>
                    <button
                      type='button'
                      className={`${buttonClass} ${
                        filter === 'attention'
                          ? 'bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200'
                          : ''
                      }`}
                      aria-pressed={filter === 'attention'}
                      onClick={() => {
                        changeScope('', 'attention');
                        setIssueFilter('all');
                      }}
                    >
                      待处理（{attentionCount}）
                    </button>
                  </div>
                  <p className='text-sm leading-6 text-gray-600 dark:text-gray-400'>
                    这里只按地址格式判断是否可检查，不保证搜索成功或视频可播放。管理设置与实际参与搜索分别显示。
                  </p>
                  {attentionCount > 0 && (
                    <div
                      className='flex flex-wrap items-center gap-2 text-sm'
                      aria-label='待处理原因'
                    >
                      {(Object.keys(sourceIssueLabels) as SourceIssue[])
                        .filter((issue) => issueCounts[issue] > 0)
                        .map((issue) => (
                          <button
                            type='button'
                            key={issue}
                            className={buttonClass}
                            aria-pressed={
                              filter === 'attention' && issueFilter === issue
                            }
                            onClick={() => {
                              changeScope('', 'attention');
                              setIssueFilter(issue);
                            }}
                          >
                            {sourceIssueLabels[issue]}（{issueCounts[issue]}）
                          </button>
                        ))}
                    </div>
                  )}
                </>
              )}
              <div className='flex flex-wrap items-end gap-3'>
                <label className='min-w-[12rem] flex-1 text-sm'>
                  搜索来源
                  <input
                    type='search'
                    value={sourceSearch}
                    disabled={reordering}
                    className={`${controlClass} mt-1 w-full`}
                    placeholder='名称或域名'
                    onChange={(event) =>
                      changeScope(event.target.value, filter)
                    }
                  />
                </label>
                <label className='text-sm'>
                  状态
                  <select
                    className={`${controlClass} ml-2`}
                    value={filter}
                    disabled={reordering}
                    onChange={(event) =>
                      changeScope(
                        sourceSearch,
                        event.target.value as SourceFilter
                      )
                    }
                  >
                    <option value='compatible'>可检查接口</option>
                    <option value='all'>全部未归档</option>
                    <option value='attention'>待处理</option>
                    <option value='paused'>暂停推荐</option>
                    <option value='archived'>已归档</option>
                  </select>
                </label>
                {filter === 'attention' && (
                  <label className='text-sm'>
                    待处理原因
                    <select
                      className={`${controlClass} ml-2`}
                      value={issueFilter}
                      disabled={reordering}
                      onChange={(event) => {
                        if (selected.length)
                          setLocalNotice(
                            '已切换待处理范围，原来的批量选择已清除。'
                          );
                        setSelected([]);
                        setIssueFilter(
                          event.target.value as SourceIssue | 'all'
                        );
                      }}
                    >
                      <option value='all'>全部原因</option>
                      {(Object.keys(sourceIssueLabels) as SourceIssue[]).map(
                        (issue) => (
                          <option key={issue} value={issue}>
                            {sourceIssueLabels[issue]}（{issueCounts[issue]}）
                          </option>
                        )
                      )}
                    </select>
                  </label>
                )}
                <label className='text-sm'>
                  列表显示
                  <select
                    value={displaySort}
                    disabled={reordering}
                    className={`${controlClass} ml-2`}
                    onChange={(event) =>
                      setDisplaySort(event.target.value as typeof displaySort)
                    }
                  >
                    <option value='priority'>管理顺序</option>
                    <option value='attention'>异常优先</option>
                    <option value='name'>名称</option>
                  </select>
                </label>
                <details className='relative'>
                  <summary
                    className={`${buttonClass} cursor-pointer list-none`}
                  >
                    <MoreHorizontal size={18} aria-hidden='true' />
                    更多操作
                  </summary>
                  <div className='absolute right-0 z-10 mt-1 min-w-[13rem] rounded-lg border border-gray-200 bg-white p-2 shadow-lg dark:border-gray-700 dark:bg-gray-900'>
                    <button
                      type='button'
                      className={`${buttonClass} w-full justify-start`}
                      onClick={() => {
                        setOrderDraft(
                          (previous) =>
                            previous ?? {
                              keys: availableKeys,
                              revision: catalog?.revision ?? 0,
                            }
                        );
                        setReordering(true);
                        setSelected([]);
                      }}
                    >
                      调整搜索优先级
                    </button>
                    <button
                      type='button'
                      className={`${buttonClass} w-full justify-start`}
                      disabled={blocked || !checkableKeys.length}
                      onClick={() =>
                        perform({ action: 'check', keys: checkableKeys })
                      }
                    >
                      检查全部兼容来源
                    </button>
                    <button
                      type='button'
                      className={`${buttonClass} w-full justify-start`}
                      onClick={() => {
                        setReordering(false);
                        changeScope('', 'archived');
                      }}
                    >
                      查看归档
                    </button>
                    <button
                      type='button'
                      className={`${buttonClass} w-full justify-start`}
                      onClick={() => void manager.refresh()}
                    >
                      刷新列表
                    </button>
                  </div>
                </details>
              </div>
              {reordering && (
                <SourceNotice>
                  正在调整全部 {sources.length}{' '}
                  个未归档来源的搜索优先级。可拖动，或使用每行的上移、下移按钮。只有保存后才会生效。
                </SourceNotice>
              )}
              {!reordering && filter === 'attention' && sources.length > 0 && (
                <SourceNotice>
                  当前待处理范围：
                  {issueFilter === 'all'
                    ? '全部原因'
                    : sourceIssueLabels[issueFilter]}
                  ，共 {sources.length} 项
                  {sourceSearch.trim()
                    ? `，名称或域名包含“${sourceSearch.trim()}”`
                    : ''}
                  。归档是可撤销的管理操作，不表示来源永久失效。
                  {unsupportedVisibleKeys.length > 0 && (
                    <button
                      type='button'
                      className={buttonClass}
                      disabled={blocked}
                      onClick={() =>
                        requestState(
                          unsupportedVisibleKeys,
                          'archived',
                          `当前待处理范围：${
                            issueFilter === 'all'
                              ? '全部原因'
                              : sourceIssueLabels[issueFilter]
                          }${
                            sourceSearch.trim()
                              ? `；名称或域名包含“${sourceSearch.trim()}”`
                              : ''
                          }；仅归档格式不支持的来源`
                        )
                      }
                    >
                      归档此范围内不支持的来源（{unsupportedVisibleKeys.length}
                      ）…
                    </button>
                  )}
                </SourceNotice>
              )}
              {!reordering && sources.length > 0 && (
                <div className='flex flex-wrap items-center gap-2 text-sm'>
                  <label className='flex min-h-[44px] items-center gap-2'>
                    <input
                      type='checkbox'
                      className='h-4 w-4 accent-green-600'
                      checked={allSelected}
                      disabled={blocked}
                      onChange={(event) =>
                        setSelected(event.target.checked ? visibleKeys : [])
                      }
                    />
                    全选当前列表（{sources.length} 项）
                  </label>
                  {safeSelection.length > 0 && (
                    <>
                      <span>已选 {safeSelection.length} 项</span>
                      {filter === 'archived' ? (
                        <button
                          type='button'
                          disabled={blocked}
                          className={buttonClass}
                          onClick={() => requestState(safeSelection, 'paused')}
                        >
                          恢复归档
                        </button>
                      ) : (
                        <>
                          <button
                            type='button'
                            disabled={blocked || !checkableSelection.length}
                            className={buttonClass}
                            onClick={() =>
                              perform({
                                action: 'check',
                                keys: checkableSelection,
                              })
                            }
                          >
                            {checkableSelection.length === safeSelection.length
                              ? '检查所选'
                              : `检查所选兼容来源（${checkableSelection.length} 项）`}
                          </button>
                          <button
                            type='button'
                            disabled={blocked}
                            className={buttonClass}
                            onClick={() =>
                              requestState(safeSelection, 'paused')
                            }
                          >
                            暂停推荐
                          </button>
                          <button
                            type='button'
                            disabled={blocked}
                            className={buttonClass}
                            onClick={() =>
                              requestState(safeSelection, 'active')
                            }
                          >
                            恢复推荐
                          </button>
                          <button
                            type='button'
                            disabled={blocked}
                            className={buttonClass}
                            onClick={() =>
                              requestState(safeSelection, 'archived')
                            }
                          >
                            归档
                          </button>
                        </>
                      )}
                      <button
                        type='button'
                        className={buttonClass}
                        onClick={() => setSelected([])}
                      >
                        清除选择
                      </button>
                    </>
                  )}
                </div>
              )}
              {!sources.length ? (
                <div className='space-y-3 py-10 text-center text-sm text-gray-500 dark:text-gray-400'>
                  <p>
                    {!catalog?.sources.length
                      ? '还没有接入视频源。'
                      : filter === 'compatible' && !checkableKeys.length
                      ? '暂时没有格式可检查的接口。可添加接口，或到待处理列表补充地址与查找替代。'
                      : '没有符合当前条件的来源。'}
                  </p>
                  {catalog?.sources.length ? (
                    <button
                      type='button'
                      className={buttonClass}
                      onClick={() => changeScope('', 'all')}
                    >
                      清除筛选
                    </button>
                  ) : (
                    <p>使用“添加来源”检查接口并接入。</p>
                  )}
                </div>
              ) : (
                <table className='block w-full text-left text-sm lg:table'>
                  <thead className='hidden border-b border-gray-200 text-xs text-gray-500 dark:border-gray-700 lg:table-header-group'>
                    <tr>
                      <th className='px-2 py-3'>来源</th>
                      <th className='px-2 py-3'>搜索状态 / 管理设置</th>
                      <th className='px-2 py-3'>接口检查 / 播放证据</th>
                      <th className='px-2 py-3'>操作</th>
                    </tr>
                  </thead>
                  <tbody className='block lg:table-row-group'>
                    {sources.map((source, index) => {
                      const capability = analyzeImportedSourceCompatibility(
                        source.api,
                        source.importMetadata
                      );
                      return (
                        <tr
                          key={source.key}
                          className='grid grid-cols-1 gap-2 border-b border-gray-200 py-4 dark:border-gray-700 lg:table-row'
                          onDragOver={(event) => {
                            if (reordering) event.preventDefault();
                          }}
                          onDrop={(event) => {
                            if (reordering) {
                              event.preventDefault();
                              drop(
                                event.dataTransfer.getData('text/source-key'),
                                source.key
                              );
                            }
                          }}
                        >
                          <td className='block px-2 lg:table-cell lg:py-4'>
                            <div className='flex items-center gap-3'>
                              {reordering ? (
                                <span
                                  draggable
                                  onDragStart={(event) => {
                                    event.dataTransfer.setData(
                                      'text/source-key',
                                      source.key
                                    );
                                    event.dataTransfer.effectAllowed = 'move';
                                  }}
                                  aria-hidden='true'
                                  className='cursor-grab p-2'
                                >
                                  <GripVertical size={18} />
                                </span>
                              ) : (
                                <input
                                  type='checkbox'
                                  checked={safeSelection.includes(source.key)}
                                  disabled={blocked}
                                  onChange={(event) =>
                                    setSelected((previous) =>
                                      event.target.checked
                                        ? [...previous, source.key]
                                        : previous.filter(
                                            (key) => key !== source.key
                                          )
                                    )
                                  }
                                  aria-label={`选择来源${source.name}`}
                                  className='h-4 w-4 accent-green-600'
                                />
                              )}
                              <div className='min-w-0'>
                                <button
                                  type='button'
                                  className='min-h-[44px] break-words text-left font-medium text-gray-900 underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-green-500 dark:text-gray-100'
                                  onClick={() => openSource(source.key)}
                                >
                                  {source.name}
                                </button>
                                <p className='break-all text-xs text-gray-500 dark:text-gray-400'>
                                  {capability.supported
                                    ? sourceHost(source.api)
                                    : capability.endpointLabel}
                                </p>
                              </div>
                            </div>
                          </td>
                          <td className='block px-2 lg:table-cell lg:py-4'>
                            <span className='mr-2 text-gray-500 lg:hidden'>
                              搜索状态
                            </span>
                            <span>{sourceSearchLabel(source)}</span>
                            <p className='mt-1 text-xs text-gray-500 dark:text-gray-400'>
                              管理设置：{sourceStateLabel[source.state]}
                            </p>
                          </td>
                          <td className='block px-2 lg:table-cell lg:py-4'>
                            {!capability.supported ? (
                              <div className='space-y-1 text-sm'>
                                <p className='font-medium text-amber-800 dark:text-amber-300'>
                                  {capability.title}
                                </p>
                                <p className='text-gray-600 dark:text-gray-400'>
                                  {capability.nextStep}
                                </p>
                                <p className='break-words text-xs text-gray-500 dark:text-gray-400'>
                                  {capability.description}
                                </p>
                              </div>
                            ) : sourceIssue(source) === 'network' ? (
                              <div className='space-y-1 text-sm text-amber-800 dark:text-amber-300'>
                                <p>连接待确认</p>
                                <p className='text-xs text-gray-500 dark:text-gray-400'>
                                  地址格式受支持，本次连接未确认；可重新检查，不会自动停用。
                                </p>
                              </div>
                            ) : (
                              <DiagnosticSummary
                                diagnostic={source.diagnostic}
                                version={source.version}
                              />
                            )}
                            <p className='mt-1 text-xs text-gray-500 dark:text-gray-400'>
                              播放未验证
                            </p>
                          </td>
                          <td className='block px-2 lg:table-cell lg:py-4'>
                            <div className='flex flex-wrap items-center gap-1'>
                              {reordering && (
                                <>
                                  <button
                                    type='button'
                                    className={buttonClass}
                                    disabled={index === 0 || blocked}
                                    aria-label={`上移${source.name}`}
                                    onClick={() => move(source.key, -1)}
                                  >
                                    <ArrowUp size={17} aria-hidden='true' />
                                  </button>
                                  <button
                                    type='button'
                                    className={buttonClass}
                                    disabled={
                                      index === sources.length - 1 || blocked
                                    }
                                    aria-label={`下移${source.name}`}
                                    onClick={() => move(source.key, 1)}
                                  >
                                    <ArrowDown size={17} aria-hidden='true' />
                                  </button>
                                </>
                              )}
                              {source.state !== 'archived' && (
                                <button
                                  type='button'
                                  className={buttonClass}
                                  disabled={blocked || !capability.supported}
                                  aria-label={`检查${source.name}接口`}
                                  title={
                                    !capability.supported
                                      ? capability.nextStep
                                      : undefined
                                  }
                                  onClick={() =>
                                    perform({
                                      action: 'check',
                                      keys: [source.key],
                                    })
                                  }
                                >
                                  检查
                                </button>
                              )}
                              <button
                                type='button'
                                className={buttonClass}
                                aria-label={`查看${source.name}详情与更多操作`}
                                onClick={() => openSource(source.key)}
                              >
                                详情与更多
                              </button>
                              {source.state === 'archived' && (
                                <button
                                  type='button'
                                  disabled={blocked}
                                  className={buttonClass}
                                  onClick={() =>
                                    requestState([source.key], 'paused')
                                  }
                                >
                                  恢复归档
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
              {orderDraft && reordering && (
                <div className='sticky bottom-0 space-y-2 border-t border-gray-200 bg-white py-3 dark:border-gray-700 dark:bg-gray-900'>
                  {orderConflict && (
                    <SourceNotice>
                      配置已被更新，你的排序草稿仍保留。当前保存顺序：
                      {catalog?.sources
                        .filter((source) => source.state !== 'archived')
                        .map((source) => source.name)
                        .join('、')}
                      。
                      <button
                        type='button'
                        className={buttonClass}
                        onClick={() =>
                          setOrderDraft({
                            ...orderDraft,
                            revision: catalog?.revision ?? orderDraft.revision,
                          })
                        }
                      >
                        已核对，保留草稿继续
                      </button>
                    </SourceNotice>
                  )}
                  <div className='flex flex-wrap items-center gap-2'>
                    <span className='mr-2 text-sm'>顺序尚未保存</span>
                    <button
                      type='button'
                      className={primaryClass}
                      disabled={blocked || orderConflict}
                      onClick={() =>
                        void run({
                          action: 'reorder',
                          keys: completeSourceOrder(
                            orderDraft.keys,
                            catalog?.sources ?? []
                          ),
                          expectedRevision: orderDraft.revision,
                        })
                          .then(() => {
                            setOrderDraft(null);
                            setReordering(false);
                          })
                          .catch(() => undefined)
                      }
                    >
                      保存顺序
                    </button>
                    <button
                      type='button'
                      className={buttonClass}
                      disabled={Boolean(manager.busy)}
                      onClick={() => {
                        setOrderDraft(null);
                        setReordering(false);
                      }}
                    >
                      放弃更改
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div
              role='tabpanel'
              id='source-view-discovery'
              aria-labelledby='source-tab-discovery'
              className='space-y-4'
            >
              <p className='text-sm leading-6 text-gray-600 dark:text-gray-400'>
                来自已设置的公开渠道。候选接入前不会参与观众搜索；接口检查通过后，播放仍需在影片页验证。
              </p>
              {replacementFor && (
                <SourceNotice>
                  正在为“{replacementFor}
                  ”查找替代接口。这里只查现有候选；有需要可检查已设置渠道的更新。新的目录请作为新来源接入，原来源标识与观看记录保留。
                  <button
                    type='button'
                    className={buttonClass}
                    onClick={() => {
                      setCandidateSearch('');
                      setCandidateSelection([]);
                    }}
                  >
                    查看全部候选
                  </button>
                  <button
                    type='button'
                    className={buttonClass}
                    onClick={() => setReplacementFor(null)}
                  >
                    结束替代查找
                  </button>
                </SourceNotice>
              )}
              <div className='flex flex-wrap items-end gap-3'>
                <label className='min-w-[12rem] flex-1 text-sm'>
                  搜索候选
                  <input
                    id='source-candidate-search'
                    type='search'
                    placeholder='名称或域名'
                    className={`${controlClass} mt-1 w-full`}
                    value={candidateSearch}
                    onChange={(event) => {
                      setCandidateSearch(event.target.value);
                      setCandidateSelection([]);
                    }}
                  />
                </label>
                <label className='text-sm'>
                  候选范围
                  <select
                    className={`${controlClass} ml-2`}
                    value={candidateFilter}
                    onChange={(event) => {
                      setCandidateFilter(
                        event.target.value as typeof candidateFilter
                      );
                      setCandidateSelection([]);
                    }}
                  >
                    <option value='pending'>待接入与待处理变更</option>
                    <option value='ignored'>已忽略</option>
                    <option value='connected'>已接入 / 重复</option>
                  </select>
                </label>
              </div>
              {newCandidates > 0 && (
                <SourceNotice>
                  发现 {newCandidates} 项新候选。
                  <button
                    type='button'
                    className={buttonClass}
                    onClick={() =>
                      setCandidateOrder(
                        [...(catalog?.candidates ?? [])]
                          .sort(
                            (a, b) =>
                              candidateRank(a) - candidateRank(b) ||
                              b.firstSeenAt - a.firstSeenAt
                          )
                          .map((candidate) => candidate.id)
                      )
                    }
                  >
                    查看更新
                  </button>
                </SourceNotice>
              )}
              {validCandidateSelection.length > 0 && (
                <div className='flex flex-wrap items-center gap-2 text-sm'>
                  <span>已选 {validCandidateSelection.length} 项</span>
                  <button
                    type='button'
                    className={buttonClass}
                    disabled={blocked}
                    onClick={() =>
                      perform({
                        action: 'check',
                        candidateIds: validCandidateSelection,
                      })
                    }
                  >
                    检查所选
                  </button>
                  <button
                    type='button'
                    className={buttonClass}
                    disabled={blocked}
                    onClick={() =>
                      void previewCandidates(validCandidateSelection)
                    }
                  >
                    预览接入所选
                  </button>
                  <button
                    type='button'
                    className={buttonClass}
                    disabled={blocked}
                    onClick={() =>
                      perform({
                        action: 'candidate',
                        ids: validCandidateSelection,
                        decision: 'ignore',
                      })
                    }
                  >
                    忽略所选
                  </button>
                </div>
              )}
              {!candidates.length ? (
                <div className='space-y-2 py-8 text-center text-sm text-gray-600 dark:text-gray-400'>
                  <p>
                    {candidateSearch
                      ? '没有符合当前条件的候选。'
                      : candidateFilter === 'ignored'
                      ? '没有已忽略的候选。'
                      : candidateFilter === 'connected'
                      ? '没有已接入的候选记录。'
                      : '本轮没有待接入的新来源。'}
                  </p>
                  {!catalog?.channels.length && (
                    <p>设置公开订阅或目录后，系统会检查新来源。</p>
                  )}
                  {candidateSearch && (
                    <button
                      type='button'
                      className={buttonClass}
                      onClick={() => setCandidateSearch('')}
                    >
                      清除搜索
                    </button>
                  )}
                </div>
              ) : (
                <ul className='divide-y divide-gray-200 dark:divide-gray-700'>
                  {shownCandidates.map((candidate) => (
                    <li key={candidate.id} className='flex gap-3 py-4'>
                      {candidate.state !== 'ignored' &&
                        candidate.state !== 'connected' && (
                          <input
                            type='checkbox'
                            className='mt-2 h-4 w-4 accent-green-600'
                            checked={validCandidateSelection.includes(
                              candidate.id
                            )}
                            disabled={blocked}
                            onChange={(event) =>
                              setCandidateSelection((previous) =>
                                event.target.checked
                                  ? [...previous, candidate.id]
                                  : previous.filter((id) => id !== candidate.id)
                              )
                            }
                            aria-label={`选择候选${candidate.name}`}
                          />
                        )}
                      <div className='min-w-0 flex-1 space-y-2'>
                        <div className='flex flex-wrap items-start justify-between gap-3'>
                          <div>
                            <h3 className='break-words font-medium'>
                              {candidate.name}
                            </h3>
                            <p className='break-all text-xs text-gray-500'>
                              {sourceHost(candidate.api)} ·{' '}
                              {candidate.existingKey
                                ? '与已接入来源有关'
                                : '新候选'}
                            </p>
                          </div>
                          <DiagnosticSummary
                            diagnostic={candidate.diagnostic}
                            version={candidate.version}
                          />
                        </div>
                        <p className='text-xs text-gray-500 dark:text-gray-400'>
                          {candidate.origins
                            .map((origin) => origin.name)
                            .join('、') || '手动输入'}{' '}
                          · {checkedTime(candidate.firstSeenAt)}
                        </p>
                        {candidate.origins.map((origin, index) =>
                          (origin.sourceName &&
                            origin.sourceName !== candidate.name) ||
                          origin.missingSince !== undefined ? (
                            <div
                              key={`${origin.kind}-${index}`}
                              className='space-y-1 text-xs text-gray-600 dark:text-gray-400'
                            >
                              {origin.sourceName &&
                                origin.sourceName !== candidate.name && (
                                  <p className='break-words'>
                                    {origin.name}：订阅名称“{origin.sourceName}
                                    ”，保留当前候选名称。
                                  </p>
                                )}
                              {origin.missingSince !== undefined && (
                                <p>
                                  {origin.name}：上游目录已移除，候选记录保留。
                                </p>
                              )}
                            </div>
                          ) : null
                        )}
                        {candidate.message && (
                          <p className='text-sm text-gray-600 dark:text-gray-400'>
                            {candidate.message}
                          </p>
                        )}
                        {candidate.state === 'unsupported' && (
                          <p className='text-sm'>
                            暂不支持这种接口格式，可保留候选供后续处理。
                          </p>
                        )}
                        <div className='flex flex-wrap gap-2'>
                          {candidate.state === 'ignored' ? (
                            <button
                              type='button'
                              className={buttonClass}
                              disabled={blocked}
                              onClick={() =>
                                perform({
                                  action: 'candidate',
                                  ids: [candidate.id],
                                  decision: 'restore',
                                })
                              }
                            >
                              恢复处理
                            </button>
                          ) : candidate.state === 'connected' ? (
                            candidate.existingKey && (
                              <button
                                type='button'
                                className={buttonClass}
                                onClick={() =>
                                  openSource(candidate.existingKey as string)
                                }
                              >
                                查看现有来源
                              </button>
                            )
                          ) : (
                            <>
                              {candidate.existingKey ? (
                                <button
                                  type='button'
                                  className={buttonClass}
                                  onClick={() =>
                                    openSource(
                                      candidate.existingKey as string,
                                      candidate.id
                                    )
                                  }
                                >
                                  比较变更
                                </button>
                              ) : candidate.state === 'ready' ? (
                                <button
                                  type='button'
                                  className={buttonClass}
                                  disabled={blocked}
                                  onClick={() =>
                                    void previewCandidates([candidate.id])
                                  }
                                >
                                  查看并接入
                                </button>
                              ) : (
                                candidate.state !== 'unsupported' && (
                                  <button
                                    type='button'
                                    className={buttonClass}
                                    disabled={blocked}
                                    onClick={() =>
                                      perform({
                                        action: 'check',
                                        candidateIds: [candidate.id],
                                      })
                                    }
                                  >
                                    {candidate.diagnostic
                                      ? '重试接口检查'
                                      : '检查接口'}
                                  </button>
                                )
                              )}
                              <button
                                type='button'
                                className={buttonClass}
                                disabled={blocked}
                                onClick={() =>
                                  perform({
                                    action: 'candidate',
                                    ids: [candidate.id],
                                    decision: 'ignore',
                                  })
                                }
                              >
                                忽略
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {candidates.length > candidateLimit && (
                <button
                  type='button'
                  className={buttonClass}
                  onClick={() => setCandidateLimit((previous) => previous + 50)}
                >
                  显示更多候选（还有 {candidates.length - candidateLimit} 项）
                </button>
              )}
            </div>
          )}
        </>
      )}
      <SourceInputPanel
        open={panel === 'input' && access === 'ready'}
        onClose={() => setPanel(null)}
        data={data}
        busy={blocked}
        run={run}
        initialPlan={initialPlan}
        onOpenSource={openSource}
      />
      <SourceDetailsPanel
        open={panel === 'details' && access === 'ready'}
        sourceKey={sourceKey}
        data={data}
        busy={blocked}
        onClose={() => setPanel(null)}
        run={run}
        onState={requestState}
        onPlan={openPlan}
        onFindReplacement={findReplacement}
        proposed={proposed}
        operationError={manager.error}
      />
      <DiscoverySettingsPanel
        open={panel === 'settings' && access === 'ready'}
        onClose={() => setPanel(null)}
        data={data}
        busy={blocked}
        run={run}
      />
      <SourcePanel
        open={panel === 'confirm' && access === 'ready'}
        onClose={() => {
          setPanel(confirmation?.returnTo ?? null);
          setConfirmation(null);
        }}
        title={
          confirmation?.state === 'archived'
            ? '确认归档来源'
            : confirmation?.state === 'active'
            ? '确认恢复推荐'
            : '确认暂停推荐'
        }
        footer={
          <>
            <button
              type='button'
              className={primaryClass}
              disabled={
                blocked ||
                !confirmation ||
                confirmation.revision !== catalog?.revision
              }
              onClick={() => void applyConfirmedState()}
            >
              确认
              {confirmation?.state === 'archived'
                ? '归档'
                : confirmation?.state === 'active'
                ? '恢复推荐'
                : '暂停推荐'}{' '}
              {confirmation?.keys.length ?? 0} 项
            </button>
            <button
              type='button'
              className={buttonClass}
              disabled={Boolean(manager.busy)}
              onClick={() => {
                setPanel(confirmation?.returnTo ?? null);
                setConfirmation(null);
              }}
            >
              取消
            </button>
          </>
        }
      >
        {manager.error && <SourceNotice error>{manager.error}</SourceNotice>}
        {confirmation?.scopeLabel && (
          <SourceNotice>
            {confirmation.scopeLabel}，共 {confirmation.keys.length}{' '}
            项。请核对下面的具体来源。
          </SourceNotice>
        )}
        <p className='text-sm leading-6'>
          {confirmation?.state === 'archived'
            ? '归档会停止后续新搜索与详情读取，保留观看记录。已取得的媒体不会被主动中断；需要新地址时会提示换源。可撤销归档或从归档中恢复，恢复后先暂停推荐。'
            : confirmation?.state === 'active'
            ? '将允许这些来源参与推荐；只有受支持的接口才会参与新的搜索与选源。接口检查结果与实际播放情况分别记录。'
            : '暂停后不再参与新的搜索与自动选源。已打开的影片页面可继续尝试播放与切集。'}
        </p>
        {confirmation?.state === 'archived' && (
          <p className='text-sm leading-6 text-gray-600 dark:text-gray-400'>
            其中{' '}
            {catalog?.sources.filter(
              (source) =>
                confirmation.keys.includes(source.key) &&
                isSourceSearchable(source)
            ).length ?? 0}{' '}
            项目前参与搜索。未检查或一次连接异常不代表永久失效，请按需要归档。
          </p>
        )}
        {confirmation &&
          catalog &&
          confirmation.state !== 'active' &&
          catalog.sources.some(isSourceSearchable) &&
          catalog.sources
            .filter(isSourceSearchable)
            .every((source) => confirmation.keys.includes(source.key)) && (
            <SourceNotice>
              这是最后一批参与推荐的来源。操作后新搜索将没有可用来源，请确认这是你的决定。
            </SourceNotice>
          )}
        <ul className='space-y-1 text-sm'>
          {confirmation?.keys.map((key) => (
            <li key={key}>
              {catalog?.sources.find((source) => source.key === key)?.name ??
                '来源已更新'}
            </li>
          ))}
        </ul>
        {confirmation && confirmation.revision !== catalog?.revision && (
          <SourceNotice>
            配置已更新。请重新核对上面的来源范围与影响。
            <button
              type='button'
              className={buttonClass}
              onClick={() =>
                setConfirmation({
                  ...confirmation,
                  revision: catalog?.revision ?? confirmation.revision,
                })
              }
            >
              已核对，继续此操作
            </button>
          </SourceNotice>
        )}
      </SourcePanel>
    </section>
  );
}

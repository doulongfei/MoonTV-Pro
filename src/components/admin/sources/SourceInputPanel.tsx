'use client';

import { useEffect, useMemo, useRef, useState } from 'react';

import { analyzeImportedSourceCompatibility } from '@/lib/sources/capability';
import type {
  ImportPlan,
  SourceCommand,
  SourceManagerResponse,
} from '@/lib/sources/types';
import type { SourceActionResponse } from '@/hooks/useSourceManager';

import { DiagnosticSummary, diagnosticText } from './SourceDiagnostic';
import {
  buttonClass,
  controlClass,
  primaryClass,
  sourceHost,
  SourceNotice,
  SourcePanel,
} from './SourcePanel';

type InputMode = 'single' | 'text' | 'subscription';
const kindNames = {
  new: '新增候选',
  duplicate: '已接入',
  update: '待处理变更',
  unsupported: '暂不支持',
  invalid: '输入无效',
};

export function SourceInputPanel({
  open,
  onClose,
  data,
  busy,
  run,
  initialPlan,
  onOpenSource,
}: {
  open: boolean;
  onClose: () => void;
  data: SourceManagerResponse | null;
  busy: boolean;
  run: (command: SourceCommand) => Promise<SourceActionResponse>;
  initialPlan?: ImportPlan | null;
  onOpenSource: (key: string, candidateId?: string) => void;
}) {
  const [mode, setMode] = useState<InputMode>('single');
  const [drafts, setDrafts] = useState<Record<InputMode, string>>({
    single: '',
    text: '',
    subscription: '',
  });
  const [name, setName] = useState('');
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [state, setState] = useState<'active' | 'paused'>('active');
  const [saveChannel, setSaveChannel] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const seenEligible = useRef(new Set<string>());
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const acceptPlan = (next: ImportPlan) => {
    setPlan(next);
    seenEligible.current = new Set();
    setSelected([]);
    setError(null);
    setMessage('已识别的有效条目已保存为候选。接口检查通过后可接入。');
  };
  useEffect(() => {
    if (initialPlan) {
      setPlan(initialPlan);
      seenEligible.current = new Set();
      setSelected([]);
      setError(null);
      setMessage(null);
    }
  }, [initialPlan]);

  const entries = useMemo(
    () =>
      (plan?.entries ?? []).map((entry) => {
        const candidate = data?.catalog.candidates.find(
          (item) => item.id === entry.candidateId
        );
        const diagnostic = candidate?.diagnostic ?? entry.diagnostic;
        const capability = analyzeImportedSourceCompatibility(
          entry.api,
          candidate?.importMetadata ?? entry.importMetadata
        );
        const connected =
          candidate?.state === 'connected' || entry.kind === 'duplicate';
        const changed = Boolean(
          candidate &&
            entry.candidateVersion !== undefined &&
            candidate.version !== entry.candidateVersion
        );
        const eligible =
          entry.kind === 'new' &&
          capability.supported &&
          !connected &&
          !changed &&
          candidate?.state !== 'ignored' &&
          diagnosticText(diagnostic, candidate?.version) === '接口检查通过';
        return {
          ...entry,
          candidate,
          diagnostic,
          connected,
          eligible,
          changed,
          capability,
        };
      }),
    [data?.catalog.candidates, plan]
  );
  const eligibleKey = entries
    .filter((entry) => entry.eligible)
    .map((entry) => entry.entryId)
    .join('\n');
  useEffect(() => {
    const eligible = eligibleKey ? eligibleKey.split('\n') : [];
    setSelected((previous) => {
      const keep = previous.filter((id) => eligible.includes(id));
      eligible.forEach((id) => {
        if (!seenEligible.current.has(id)) keep.push(id);
      });
      return Array.from(new Set(keep));
    });
    eligible.forEach((id) => seenEligible.current.add(id));
  }, [eligibleKey]);

  const preview = async () => {
    setError(null);
    setMessage(null);
    try {
      const response = await run({
        action: 'preview',
        input: drafts[mode],
        format: mode,
        name: name.trim() || undefined,
      });
      if (!mounted.current) return;
      if (!response.plan)
        throw new Error('候选已保留，但预览尚未载入。请从“发现”视图继续处理。');
      acceptPlan(response.plan);
      const candidateIds = response.plan.entries
        .filter((entry) => entry.kind === 'new' || entry.kind === 'update')
        .map((entry) =>
          response.catalog.candidates.find(
            (candidate) => candidate.id === entry.candidateId
          )
        )
        .filter(
          (candidate) =>
            candidate &&
            analyzeImportedSourceCompatibility(
              candidate.api,
              candidate.importMetadata
            ).supported &&
            candidate.state !== 'ignored' &&
            candidate.state !== 'connected' &&
            diagnosticText(candidate.diagnostic, candidate.version) !==
              '接口检查通过'
        )
        .map((candidate) => candidate?.id as string);
      if (candidateIds.length) {
        await run({
          action: 'check',
          candidateIds: Array.from(new Set(candidateIds)),
        });
        if (mounted.current)
          setMessage(
            '候选已保存，接口检查已安排。检查通过后可接入，也可关闭面板稍后处理。'
          );
      } else if (!response.plan.entries.some((entry) => entry.candidateId)) {
        setMessage('输入已完成分类，请查看每一项的处理说明。');
      }
    } catch (cause) {
      if (mounted.current)
        setError(
          cause instanceof Error ? cause.message : '预览失败，输入已保留。'
        );
    }
  };

  const checkCandidates = async () => {
    const ids = entries
      .filter(
        (entry) =>
          entry.candidate &&
          entry.capability.supported &&
          !entry.connected &&
          entry.kind !== 'invalid' &&
          entry.kind !== 'unsupported' &&
          entry.candidate.state !== 'ignored' &&
          !entry.eligible
      )
      .map((entry) => entry.candidate?.id);
    if (!ids.length) return;
    setError(null);
    try {
      await run({ action: 'check', candidateIds: ids });
      if (mounted.current)
        setMessage('已安排接口检查。你可以关闭面板，稍后从“发现”继续接入。');
    } catch (cause) {
      if (mounted.current)
        setError(cause instanceof Error ? cause.message : '无法安排检查。');
    }
  };

  const commit = async () => {
    if (!plan || !selected.length) return;
    setError(null);
    try {
      const response = await run({
        action: 'commit',
        planId: plan.id,
        entryIds: selected,
        state,
        saveChannel,
        expectedRevision: plan.revision,
      });
      if (!mounted.current) return;
      setPlan((previous) =>
        previous
          ? { ...previous, revision: response.catalog.revision }
          : previous
      );
      setMessage(
        response.operation?.summary ??
          (state === 'active' ? '已接入并启用。' : '已接入，当前暂停推荐。')
      );
      setSelected([]);
    } catch (cause) {
      if (mounted.current)
        setError(
          cause instanceof Error ? cause.message : '保存失败，选择已保留。'
        );
    }
  };
  const refreshPlan = async () => {
    if (!plan) return;
    const ids = plan.entries
      .map((entry) => entry.candidateId)
      .filter((id): id is string => Boolean(id));
    setError(null);
    try {
      const response = await run({
        action: 'preview',
        format: 'candidates',
        candidateIds: ids,
      });
      if (mounted.current && response.plan) acceptPlan(response.plan);
    } catch (cause) {
      if (mounted.current)
        setError(cause instanceof Error ? cause.message : '无法更新预览。');
    }
  };

  const pendingCount = entries.filter(
    (entry) =>
      entry.candidate &&
      entry.capability.supported &&
      !entry.connected &&
      !entry.eligible &&
      entry.kind !== 'invalid' &&
      entry.kind !== 'unsupported' &&
      entry.candidate.state !== 'ignored'
  ).length;
  const expired = plan ? plan.expiresAt <= Date.now() : false;
  const conflict = Boolean(
    (plan && data && plan.revision !== data.catalog.revision) ||
      entries.some((entry) => entry.changed)
  );

  return (
    <SourcePanel
      open={open}
      onClose={onClose}
      title={plan ? '检查与接入预览' : '添加来源'}
      description='单个接口、批量内容和订阅链接采用相同的检查与去重规则。关闭面板会保留当前草稿。'
      footer={
        plan ? (
          <>
            <button
              type='button'
              className={primaryClass}
              disabled={busy || !selected.length || expired || conflict}
              onClick={() => void commit()}
            >
              {busy
                ? '正在处理…'
                : `${state === 'active' ? '接入并启用' : '接入但暂停推荐'} ${
                    selected.length
                  } 项`}
            </button>
            <button
              type='button'
              className={buttonClass}
              disabled={busy}
              onClick={() => {
                setPlan(null);
                setMessage(null);
                setError(null);
              }}
            >
              返回输入
            </button>
            <button type='button' className={buttonClass} onClick={onClose}>
              稍后处理
            </button>
          </>
        ) : (
          <>
            <button
              type='submit'
              form='source-input-form'
              className={primaryClass}
              disabled={busy || !drafts[mode].trim()}
            >
              {busy ? '正在预览…' : '检查并预览'}
            </button>
            <button type='button' className={buttonClass} onClick={onClose}>
              关闭并保留草稿
            </button>
          </>
        )
      }
    >
      {error && <SourceNotice error>{error}</SourceNotice>}
      {message && <SourceNotice>{message}</SourceNotice>}
      {!plan ? (
        <form
          id='source-input-form'
          className='space-y-5'
          onSubmit={(event) => {
            event.preventDefault();
            void preview();
          }}
        >
          <fieldset disabled={busy}>
            <legend className='mb-2 text-sm font-medium'>输入方式</legend>
            <div className='flex flex-wrap gap-2'>
              {(['single', 'text', 'subscription'] as const).map((value) => (
                <label
                  key={value}
                  className={`${buttonClass} cursor-pointer border ${
                    mode === value
                      ? 'border-green-600 bg-green-50 dark:bg-green-950/40'
                      : 'border-gray-300 dark:border-gray-600'
                  }`}
                >
                  <input
                    type='radio'
                    name='source-input-mode'
                    value={value}
                    checked={mode === value}
                    onChange={() => setMode(value)}
                    className='mr-1 accent-green-600'
                  />
                  {value === 'single'
                    ? '单个接口'
                    : value === 'text'
                    ? '批量内容'
                    : '订阅链接'}
                </label>
              ))}
            </div>
          </fieldset>
          {mode !== 'text' && (
            <label className='block text-sm font-medium'>
              {mode === 'subscription'
                ? '订阅名称（可选）'
                : '显示名称（可选）'}
              <input
                disabled={busy}
                className={`${controlClass} mt-2 w-full`}
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={100}
                autoComplete='off'
              />
            </label>
          )}
          <label className='block text-sm font-medium'>
            {mode === 'single'
              ? '接口地址'
              : mode === 'text'
              ? '批量内容'
              : '公开订阅地址'}
            {mode === 'text' ? (
              <textarea
                disabled={busy}
                required
                rows={9}
                maxLength={200000}
                className={`${controlClass} mt-2 w-full`}
                value={drafts[mode]}
                onChange={(event) =>
                  setDrafts((previous) => ({
                    ...previous,
                    [mode]: event.target.value,
                  }))
                }
                placeholder={
                  '每行：名称,接口地址\n示例来源,https://example.com/api.php/provide/vod'
                }
              />
            ) : (
              <input
                disabled={busy}
                required
                type='url'
                maxLength={4096}
                autoComplete='off'
                className={`${controlClass} mt-2 w-full`}
                value={drafts[mode]}
                onChange={(event) =>
                  setDrafts((previous) => ({
                    ...previous,
                    [mode]: event.target.value,
                  }))
                }
                placeholder='https://example.com/…'
              />
            )}
          </label>
          <p className='text-sm leading-6 text-gray-500 dark:text-gray-400'>
            当前支持标准 MacCMS JSON / XML 接口。TVBox 爬虫、JAR
            和脚本需要相应执行环境，不能当作普通接口接入。有效条目会先保存为候选；重复或无效条目会逐条说明。
            {mode === 'subscription' &&
              '订阅链接默认仅用于本次导入，接入时可另选加入自动发现。'}
          </p>
        </form>
      ) : (
        <>
          {(expired || conflict) && (
            <SourceNotice>
              {expired
                ? '预览已过期，输入与候选仍保留。请重新核对后接入。'
                : '正式配置已更新。请重新核对预览，确认重复项与接入范围。'}
              <button
                type='button'
                className={`${buttonClass} ml-2`}
                disabled={busy}
                onClick={() => void refreshPlan()}
              >
                重新核对预览
              </button>
            </SourceNotice>
          )}
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <p className='text-sm'>
              共 {entries.length} 项 · 可接入{' '}
              {entries.filter((entry) => entry.eligible).length} 项
            </p>
            {pendingCount > 0 && (
              <button
                type='button'
                className={`${buttonClass} border border-gray-300 dark:border-gray-600`}
                disabled={busy}
                onClick={() => void checkCandidates()}
              >
                检查 {pendingCount} 项候选
              </button>
            )}
          </div>
          <ul className='divide-y divide-gray-200 dark:divide-gray-700'>
            {entries.map((entry, index) => (
              <li key={entry.entryId} className='flex items-start gap-3 py-4'>
                <input
                  type='checkbox'
                  className='mt-1 h-5 w-5 accent-green-600'
                  aria-label={`选择${entry.name || `第 ${index + 1} 项`}`}
                  disabled={busy || !entry.eligible}
                  checked={selected.includes(entry.entryId)}
                  onChange={(event) =>
                    setSelected((previous) =>
                      event.target.checked
                        ? [...previous, entry.entryId]
                        : previous.filter((id) => id !== entry.entryId)
                    )
                  }
                />
                <div className='min-w-0 flex-1 space-y-1'>
                  <p className='break-words font-medium'>
                    {entry.name || `第 ${index + 1} 项`}
                  </p>
                  <p className='break-all text-xs text-gray-500'>
                    {entry.api
                      ? entry.capability.supported
                        ? sourceHost(entry.api)
                        : entry.capability.endpointLabel
                      : `第 ${index + 1} 项`}{' '}
                    · {entry.connected ? '已接入' : kindNames[entry.kind]}
                  </p>
                  {(entry.reason || entry.candidate?.message) && (
                    <p className='text-sm text-gray-600 dark:text-gray-400'>
                      {entry.candidate?.message ?? entry.reason}
                    </p>
                  )}
                  {entry.capability.supported ? (
                    <DiagnosticSummary
                      diagnostic={entry.diagnostic}
                      version={entry.candidate?.version}
                    />
                  ) : (
                    <p className='text-sm text-gray-600 dark:text-gray-400'>
                      {entry.capability.title}
                    </p>
                  )}
                  {entry.eligible && (
                    <p className='text-xs text-gray-500'>
                      接口检查通过，播放尚未验证。
                    </p>
                  )}
                  {entry.existingKey && (
                    <button
                      type='button'
                      className={buttonClass}
                      onClick={() =>
                        onOpenSource(
                          entry.existingKey as string,
                          entry.kind === 'update'
                            ? entry.candidateId
                            : undefined
                        )
                      }
                    >
                      {entry.kind === 'update'
                        ? '比较现有来源与变更'
                        : '查看现有来源'}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          <fieldset
            disabled={busy}
            className='space-y-2 border-t border-gray-200 pt-4 dark:border-gray-700'
          >
            <legend className='text-sm font-medium'>接入后的使用状态</legend>
            <label className='flex min-h-[44px] items-center gap-2 text-sm'>
              <input
                type='radio'
                name='source-import-state'
                checked={state === 'active'}
                onChange={() => setState('active')}
                className='accent-green-600'
              />
              接入并启用，参与搜索与选源
            </label>
            <label className='flex min-h-[44px] items-center gap-2 text-sm'>
              <input
                type='radio'
                name='source-import-state'
                checked={state === 'paused'}
                onChange={() => setState('paused')}
                className='accent-green-600'
              />
              接入但暂停推荐，稍后再启用
            </label>
          </fieldset>
          {plan.channel && (
            <label className='flex min-h-[44px] items-center gap-2 text-sm'>
              <input
                type='checkbox'
                disabled={busy}
                checked={saveChannel}
                onChange={(event) => setSaveChannel(event.target.checked)}
                className='h-4 w-4 accent-green-600'
              />
              接入时将此订阅加入自动发现（新来源仍需确认接入）
            </label>
          )}
        </>
      )}
    </SourcePanel>
  );
}

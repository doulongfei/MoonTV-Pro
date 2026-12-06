'use client';

import { useState } from 'react';

import type { SourceDiagnostic as Diagnostic } from '@/lib/sources/types';

import {
  buttonClass,
  checkedTime,
  controlClass,
  SourceNotice,
} from './SourcePanel';

export function diagnosticText(
  diagnostic?: Diagnostic,
  version?: number
): string {
  if (!diagnostic) return '未检查';
  if (version !== undefined && diagnostic.version !== version)
    return '新地址待检查';
  if (diagnostic.expiresAt <= Date.now()) return '待复查';
  if (diagnostic.status === 'passed') return '接口检查通过';
  if (diagnostic.status === 'failed') return '存在异常';
  return '本次未确认';
}

export function DiagnosticSummary({
  diagnostic,
  version,
}: {
  diagnostic?: Diagnostic;
  version?: number;
}) {
  const label = diagnosticText(diagnostic, version);
  return (
    <div className='text-sm'>
      <p
        className={
          label === '接口检查通过'
            ? 'text-green-700 dark:text-green-400'
            : 'text-gray-600 dark:text-gray-300'
        }
      >
        {label}
      </p>
      {diagnostic && (
        <p className='mt-1 text-xs text-gray-500 dark:text-gray-400'>
          {checkedTime(diagnostic.checkedAt)}
        </p>
      )}
    </div>
  );
}

const stageNames = {
  connection: '接口响应',
  protocol: '接口格式',
  search: '影片搜索',
  detail: '影片详情',
  media: '服务器媒体样本',
};

export function SourceDiagnosticDetails({
  name,
  diagnostic,
  version,
}: {
  name: string;
  diagnostic?: Diagnostic;
  version?: number;
}) {
  const [copyMessage, setCopyMessage] = useState<string | null>(null);
  const [showText, setShowText] = useState(false);
  const text = JSON.stringify(
    { source: name, diagnostic: diagnostic ?? null },
    null,
    2
  );
  const copy = async () => {
    try {
      if (!navigator.clipboard?.writeText)
        throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(text);
      setCopyMessage('诊断已复制。');
    } catch {
      setShowText(true);
      setCopyMessage('无法自动复制，请选择下方文本复制。');
    }
  };
  return (
    <section aria-label='来源诊断' className='space-y-3'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <h3 className='font-semibold'>接口检查与播放证据</h3>
        <button
          type='button'
          className={buttonClass}
          onClick={() => void copy()}
        >
          复制诊断
        </button>
      </div>
      <DiagnosticSummary diagnostic={diagnostic} version={version} />
      {diagnostic && (
        <>
          <p className='text-sm text-gray-600 dark:text-gray-400'>
            {diagnostic.message}
          </p>
          <dl className='divide-y divide-gray-200 text-sm dark:divide-gray-700'>
            {diagnostic.stages.map((stage) => (
              <div
                key={stage.stage}
                className='grid gap-1 py-2 sm:grid-cols-[9rem_1fr]'
              >
                <dt className='font-medium'>{stageNames[stage.stage]}</dt>
                <dd className='break-words text-gray-600 dark:text-gray-300'>
                  {stage.status === 'passed'
                    ? '通过'
                    : stage.status === 'failed'
                    ? '异常'
                    : '未确认'}
                  {' · '}
                  {stage.message}
                  {stage.durationMs !== undefined &&
                    `（本次接口耗时 ${stage.durationMs} ms）`}
                </dd>
              </div>
            ))}
          </dl>
        </>
      )}
      <p className='text-sm text-gray-600 dark:text-gray-400'>
        播放尚未验证。接口检查结果只代表服务器本次检查；实际出画面与播放情况需在影片页确认。
      </p>
      <a
        href={
          diagnostic?.sampleTitle
            ? `/search?q=${encodeURIComponent(diagnostic.sampleTitle)}`
            : '/search'
        }
        target='_blank'
        rel='noopener noreferrer'
        className={`${buttonClass} border border-gray-300 dark:border-gray-600`}
      >
        打开搜索并试播
      </a>
      {copyMessage && <SourceNotice>{copyMessage}</SourceNotice>}
      {showText && (
        <label className='block text-sm'>
          诊断文本
          <textarea
            readOnly
            value={text}
            rows={8}
            className={`${controlClass} mt-2 w-full font-mono text-xs`}
            onFocus={(event) => event.currentTarget.select()}
          />
        </label>
      )}
    </section>
  );
}

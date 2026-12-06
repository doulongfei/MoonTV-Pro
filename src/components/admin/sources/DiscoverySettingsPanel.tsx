'use client';

import { useEffect, useState } from 'react';

import type {
  DiscoveryChannel,
  SourceCommand,
  SourceManagerResponse,
  SourceSettings,
} from '@/lib/sources/types';
import type { SourceActionResponse } from '@/hooks/useSourceManager';

import {
  buttonClass,
  checkedTime,
  controlClass,
  primaryClass,
  sourceHost,
  SourceNotice,
  SourcePanel,
} from './SourcePanel';

interface ChannelDraft {
  id?: string;
  name: string;
  url: string;
  enabled: boolean;
  autoApprove: boolean;
  revision: number;
}
interface SettingsDraft {
  value: SourceSettings;
  revision: number;
}

export function DiscoverySettingsPanel({
  open,
  onClose,
  data,
  busy,
  run,
}: {
  open: boolean;
  onClose: () => void;
  data: SourceManagerResponse | null;
  busy: boolean;
  run: (command: SourceCommand) => Promise<SourceActionResponse>;
}) {
  const [section, setSection] = useState<'channels' | 'plan'>('channels');
  const [channelDraft, setChannelDraft] = useState<ChannelDraft | null>(null);
  const [settingsDraft, setSettingsDraft] = useState<SettingsDraft | null>(
    null
  );
  const [removeChannel, setRemoveChannel] = useState<DiscoveryChannel | null>(
    null
  );
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    if (open && data)
      setSettingsDraft(
        (previous) =>
          previous ?? {
            value: { ...data.catalog.settings },
            revision: data.catalog.revision,
          }
      );
  }, [data, open]);
  if (!data) return null;
  const { catalog, automation } = data;
  const saveChannel = async () => {
    if (!channelDraft) return;
    setError(null);
    try {
      const { revision, ...channel } = channelDraft;
      const response = await run({
        action: 'channel',
        channel,
        expectedRevision: revision,
      });
      setChannelDraft(null);
      setSettingsDraft((previous) =>
        previous?.revision === revision
          ? { ...previous, revision: response.catalog.revision }
          : previous
      );
      setMessage('发现渠道已保存。');
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : '保存失败，输入已保留。'
      );
    }
  };
  const saveSettings = async () => {
    if (!settingsDraft) return;
    setError(null);
    try {
      const response = await run({
        action: 'settings',
        settings: settingsDraft.value,
        expectedRevision: settingsDraft.revision,
      });
      setSettingsDraft({
        value: { ...response.catalog.settings },
        revision: response.catalog.revision,
      });
      setMessage('维护计划已保存。');
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : '计划保存失败，输入已保留。'
      );
    }
  };
  const remove = async () => {
    if (!removeChannel) return;
    setError(null);
    try {
      const response = await run({
        action: 'removeChannel',
        id: removeChannel.id,
      });
      setRemoveChannel(null);
      setSettingsDraft((previous) =>
        previous?.revision === catalog.revision
          ? { ...previous, revision: response.catalog.revision }
          : previous
      );
      setMessage('发现渠道已移除，已接入来源保留。');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '渠道移除失败。');
    }
  };
  const settingsConflict = Boolean(
    settingsDraft && settingsDraft.revision !== catalog.revision
  );
  const channelConflict = Boolean(
    channelDraft && channelDraft.revision !== catalog.revision
  );
  return (
    <SourcePanel
      open={open}
      onClose={onClose}
      title='发现设置'
      description='从你设置的公开渠道收集候选。自动检查与是否接入分别控制。'
      footer={
        section === 'channels' && channelDraft ? (
          <>
            <button
              type='submit'
              form='source-channel-form'
              disabled={busy || channelConflict}
              className={primaryClass}
            >
              {busy
                ? '正在保存…'
                : channelDraft.autoApprove
                ? '保存渠道并允许自动接入'
                : '保存发现渠道'}
            </button>
            <button
              type='button'
              disabled={busy}
              className={buttonClass}
              onClick={() => setChannelDraft(null)}
            >
              放弃本项草稿
            </button>
          </>
        ) : section === 'plan' && settingsDraft ? (
          <>
            <button
              type='submit'
              form='source-maintenance-form'
              disabled={busy || settingsConflict}
              className={primaryClass}
            >
              {busy ? '正在保存…' : '保存维护计划'}
            </button>
            <button type='button' className={buttonClass} onClick={onClose}>
              关闭并保留草稿
            </button>
          </>
        ) : (
          <button type='button' className={buttonClass} onClick={onClose}>
            关闭
          </button>
        )
      }
    >
      <nav
        aria-label='发现设置选项'
        className='flex gap-2 border-b border-gray-200 pb-2 dark:border-gray-700'
      >
        <button
          type='button'
          aria-pressed={section === 'channels'}
          className={`${buttonClass} ${
            section === 'channels'
              ? 'bg-green-50 text-green-800 dark:bg-green-950/40 dark:text-green-300'
              : ''
          }`}
          onClick={() => setSection('channels')}
        >
          发现渠道
        </button>
        <button
          type='button'
          aria-pressed={section === 'plan'}
          className={`${buttonClass} ${
            section === 'plan'
              ? 'bg-green-50 text-green-800 dark:bg-green-950/40 dark:text-green-300'
              : ''
          }`}
          onClick={() => setSection('plan')}
        >
          维护计划与用量
        </button>
      </nav>
      {error && <SourceNotice error>{error}</SourceNotice>}
      {message && <SourceNotice>{message}</SourceNotice>}
      {!automation.available && (
        <SourceNotice>
          自动维护未开启，可以先手动检查。维护计划会保留，执行能力可用后再启用。
        </SourceNotice>
      )}
      {section === 'channels' ? (
        <>
          {!channelDraft && (
            <button
              type='button'
              className={primaryClass}
              disabled={busy || Boolean(removeChannel)}
              onClick={() => {
                setChannelDraft({
                  name: '',
                  url: '',
                  enabled: true,
                  autoApprove: false,
                  revision: catalog.revision,
                });
                setError(null);
              }}
            >
              添加发现渠道
            </button>
          )}
          {channelDraft && (
            <form
              id='source-channel-form'
              onSubmit={(event) => {
                event.preventDefault();
                void saveChannel();
              }}
            >
              <fieldset disabled={busy} className='space-y-4'>
                <legend className='mb-3 font-semibold'>
                  {channelDraft.id ? '编辑渠道' : '添加公开订阅或目录'}
                </legend>
                <label className='block text-sm font-medium'>
                  渠道名称
                  <input
                    required
                    maxLength={100}
                    className={`${controlClass} mt-2 w-full`}
                    value={channelDraft.name}
                    onChange={(event) =>
                      setChannelDraft({
                        ...channelDraft,
                        name: event.target.value,
                      })
                    }
                  />
                </label>
                <label className='block text-sm font-medium'>
                  公开链接
                  <input
                    required
                    type='url'
                    maxLength={4096}
                    className={`${controlClass} mt-2 w-full`}
                    value={channelDraft.url}
                    onChange={(event) =>
                      setChannelDraft({
                        ...channelDraft,
                        url: event.target.value,
                      })
                    }
                    placeholder='https://example.com/sources.json'
                  />
                </label>
                <label className='flex min-h-[44px] items-center gap-2 text-sm'>
                  <input
                    type='checkbox'
                    className='h-4 w-4 accent-green-600'
                    checked={channelDraft.enabled}
                    onChange={(event) =>
                      setChannelDraft({
                        ...channelDraft,
                        enabled: event.target.checked,
                      })
                    }
                  />
                  检查更新时使用这个渠道
                </label>
                <label className='flex min-h-[44px] items-start gap-2 text-sm leading-6'>
                  <input
                    type='checkbox'
                    className='mt-1 h-4 w-4 accent-green-600'
                    checked={channelDraft.autoApprove}
                    onChange={(event) =>
                      setChannelDraft({
                        ...channelDraft,
                        autoApprove: event.target.checked,
                      })
                    }
                  />
                  允许这个渠道自动接入检查通过的新来源
                </label>
                <p className='text-sm leading-6 text-gray-600 dark:text-gray-400'>
                  自动接入只适用于没有重复或身份冲突的新来源。已有来源的人工暂停、归档与优先顺序会保留。
                </p>
              </fieldset>
              {channelConflict && (
                <SourceNotice>
                  配置已更新，渠道草稿已保留。请核对下方当前渠道列表后继续。
                  <button
                    type='button'
                    className={buttonClass}
                    onClick={() =>
                      setChannelDraft({
                        ...channelDraft,
                        revision: catalog.revision,
                      })
                    }
                  >
                    已核对，保留草稿继续
                  </button>
                </SourceNotice>
              )}
            </form>
          )}
          {removeChannel && (
            <div
              role='region'
              aria-label='确认移除发现渠道'
              className='space-y-3 rounded-lg bg-amber-50 p-4 text-sm dark:bg-amber-950/40'
            >
              <p>
                移除“{removeChannel.name}
                ”后将停止从这个渠道发现更新。已接入来源和观看记录保留。
              </p>
              <button
                type='button'
                disabled={busy}
                className={primaryClass}
                onClick={() => void remove()}
              >
                确认移除渠道
              </button>
              <button
                type='button'
                disabled={busy}
                className={buttonClass}
                onClick={() => setRemoveChannel(null)}
              >
                保留渠道
              </button>
            </div>
          )}
          {!catalog.channels.length && !channelDraft && (
            <p className='py-4 text-sm text-gray-600 dark:text-gray-400'>
              设置公开订阅或目录后，系统会检查新来源。
            </p>
          )}
          <ul className='divide-y divide-gray-200 dark:divide-gray-700'>
            {catalog.channels.map((channel) => (
              <li key={channel.id} className='space-y-2 py-4'>
                <div className='flex flex-wrap items-start justify-between gap-2'>
                  <div>
                    <p className='font-medium'>{channel.name}</p>
                    <p className='break-all text-xs text-gray-500'>
                      {sourceHost(channel.url)} ·{' '}
                      {channel.enabled ? '参与发现' : '已暂停发现'}
                    </p>
                  </div>
                  <button
                    type='button'
                    className={buttonClass}
                    disabled={
                      busy || Boolean(channelDraft) || Boolean(removeChannel)
                    }
                    onClick={() => {
                      setChannelDraft({
                        id: channel.id,
                        name: channel.name,
                        url: channel.url,
                        enabled: channel.enabled,
                        autoApprove: channel.autoApprove,
                        revision: catalog.revision,
                      });
                      setError(null);
                    }}
                  >
                    编辑<span className='sr-only'>{channel.name}</span>
                  </button>
                </div>
                <p className='text-sm text-gray-600 dark:text-gray-400'>
                  {channel.autoApprove
                    ? '已授权自动接入合格新来源'
                    : '新来源需确认接入'}{' '}
                  ·{' '}
                  {channel.lastCheckedAt
                    ? `上次检查 ${checkedTime(channel.lastCheckedAt)}`
                    : '尚未检查更新'}
                </p>
                {channel.lastError && (
                  <p
                    role='status'
                    className='text-sm text-amber-800 dark:text-amber-300'
                  >
                    上次更新未完成：{channel.lastError}
                  </p>
                )}
                {channel.nextCheckAt && automation.available && (
                  <p className='text-xs text-gray-500'>
                    计划复查：{checkedTime(channel.nextCheckAt)}
                  </p>
                )}
                <div className='flex flex-wrap gap-2'>
                  <button
                    type='button'
                    className={buttonClass}
                    disabled={busy || !channel.enabled}
                    onClick={() =>
                      void run({ action: 'discover', channelIds: [channel.id] })
                        .then(() => setMessage('已安排检查更新。'))
                        .catch((cause) =>
                          setError(
                            cause instanceof Error
                              ? cause.message
                              : '无法安排检查。'
                          )
                        )
                    }
                  >
                    检查更新<span className='sr-only'>{channel.name}</span>
                  </button>
                  <button
                    type='button'
                    className={buttonClass}
                    disabled={busy || Boolean(channelDraft)}
                    onClick={() => setRemoveChannel(channel)}
                  >
                    移除渠道<span className='sr-only'>{channel.name}</span>
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : (
        settingsDraft && (
          <form
            id='source-maintenance-form'
            className='space-y-5'
            onSubmit={(event) => {
              event.preventDefault();
              void saveSettings();
            }}
          >
            <fieldset disabled={busy} className='space-y-4'>
              <legend className='mb-3 font-semibold'>每日轻量维护</legend>
              <label className='flex min-h-[44px] items-center gap-2 text-sm'>
                <input
                  type='checkbox'
                  className='h-4 w-4 accent-green-600'
                  checked={settingsDraft.value.automaticDiscovery}
                  disabled={!automation.available}
                  onChange={(event) =>
                    setSettingsDraft({
                      ...settingsDraft,
                      value: {
                        ...settingsDraft.value,
                        automaticDiscovery: event.target.checked,
                      },
                    })
                  }
                />
                每天检查发现渠道的更新
              </label>
              <label className='flex min-h-[44px] items-center gap-2 text-sm'>
                <input
                  type='checkbox'
                  className='h-4 w-4 accent-green-600'
                  checked={settingsDraft.value.automaticChecks}
                  disabled={!automation.available}
                  onChange={(event) =>
                    setSettingsDraft({
                      ...settingsDraft,
                      value: {
                        ...settingsDraft.value,
                        automaticChecks: event.target.checked,
                      },
                    })
                  }
                />
                每天检查已接入来源的接口
              </label>
              <div className='grid gap-4 sm:grid-cols-2'>
                <label className='block text-sm'>
                  每日新增候选上限
                  <input
                    required
                    type='number'
                    min={1}
                    max={100}
                    step={1}
                    className={`${controlClass} mt-2 w-full`}
                    value={settingsDraft.value.dailyCandidateLimit}
                    onChange={(event) =>
                      setSettingsDraft({
                        ...settingsDraft,
                        value: {
                          ...settingsDraft.value,
                          dailyCandidateLimit: Number(event.target.value),
                        },
                      })
                    }
                  />
                </label>
                <label className='block text-sm'>
                  每日接口检查上限
                  <input
                    required
                    type='number'
                    min={1}
                    max={300}
                    step={1}
                    className={`${controlClass} mt-2 w-full`}
                    value={settingsDraft.value.dailyCheckLimit}
                    onChange={(event) =>
                      setSettingsDraft({
                        ...settingsDraft,
                        value: {
                          ...settingsDraft.value,
                          dailyCheckLimit: Number(event.target.value),
                        },
                      })
                    }
                  />
                </label>
              </div>
            </fieldset>
            <div className='space-y-2 rounded-lg bg-gray-100 p-4 text-sm dark:bg-gray-800'>
              <h3 className='font-semibold'>今日维护用量</h3>
              <p>
                新增候选：{catalog.usage.discovered} /{' '}
                {catalog.settings.dailyCandidateLimit}
              </p>
              <p>
                接口检查：{catalog.usage.checks} /{' '}
                {catalog.settings.dailyCheckLimit}
              </p>
              <p className='text-gray-600 dark:text-gray-400'>
                达到上限后停止启动相应的新任务，已有结果会保留。重试与取消前已执行的检查也计入用量。
              </p>
            </div>
            {automation.available && automation.nextRunAt && (
              <p className='text-sm text-gray-600 dark:text-gray-400'>
                下次计划维护：{checkedTime(automation.nextRunAt)}
              </p>
            )}
            {settingsConflict && (
              <SourceNotice>
                配置已更新，计划草稿已保留。当前每天最多新增{' '}
                {catalog.settings.dailyCandidateLimit} 个候选、检查{' '}
                {catalog.settings.dailyCheckLimit} 次。
                <button
                  type='button'
                  className={buttonClass}
                  onClick={() =>
                    setSettingsDraft({
                      ...settingsDraft,
                      revision: catalog.revision,
                    })
                  }
                >
                  已核对，保留草稿继续
                </button>
              </SourceNotice>
            )}
          </form>
        )
      )}
    </SourcePanel>
  );
}

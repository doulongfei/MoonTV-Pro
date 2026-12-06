'use client';

import {
  type PlaybackPreferences,
  PLAYBACK_RATES,
} from '@/lib/player/preferences';
import type { SkipPreferences } from '@/lib/player/skip-preferences';
import type { PlaybackLevel } from '@/lib/player/types';
import type { usePlaybackTracks } from '@/hooks/usePlaybackTracks';

type Props = {
  preferences: PlaybackPreferences;
  onPreferences: (update: Partial<PlaybackPreferences>) => void;
  onRate: (rate: number) => void;
  onVolume: (volume: number, muted: boolean) => void;
  onEpisodes: () => void;
  onSources: () => void;
  tracks: ReturnType<typeof usePlaybackTracks>;
  levels: PlaybackLevel[];
  quality: number;
  onQuality: (index: number) => void;
  onWebFullscreen: () => void;
  onPip?: () => void;
  skip: SkipPreferences;
  onSkip: (value: SkipPreferences) => void;
};
const inputClass =
  'rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus-visible:ring-2 focus-visible:ring-green-500 dark:border-gray-600 dark:bg-gray-800';

export default function PlaybackOptions(props: Props) {
  const { preferences, onPreferences, tracks, skip } = props;
  return (
    <div className='min-h-0 space-y-5 overflow-y-auto overscroll-contain pb-3 text-sm'>
      <div className='flex flex-wrap gap-3'>
        <button type='button' className={inputClass} onClick={props.onEpisodes}>
          选择集数
        </button>
        <button type='button' className={inputClass} onClick={props.onSources}>
          切换线路
        </button>
      </div>
      <label className='flex items-center justify-between gap-3'>
        常用倍速
        <select
          className={inputClass}
          aria-label='常用倍速'
          value={preferences.rate}
          onChange={(event) => props.onRate(Number(event.target.value))}
        >
          {PLAYBACK_RATES.map((rate) => (
            <option key={rate} value={rate}>
              {rate}×
            </option>
          ))}
        </select>
      </label>
      <div className='space-y-2'>
        <label htmlFor='viewing-volume'>
          音量 · {Math.round(preferences.volume * 100)}%
        </label>
        <input
          id='viewing-volume'
          type='range'
          min={0}
          max={1}
          step={0.05}
          value={preferences.volume}
          onChange={(event) =>
            props.onVolume(Number(event.target.value), preferences.muted)
          }
          className='h-8 w-full accent-green-600'
        />
        <label className='flex items-center gap-2'>
          <input
            type='checkbox'
            checked={preferences.muted}
            onChange={(event) =>
              props.onVolume(preferences.volume, event.target.checked)
            }
          />
          静音
        </label>
      </div>
      {props.levels.length > 1 && (
        <label className='flex items-center justify-between gap-3'>
          画质
          <select
            aria-label='全屏画质选择'
            className={inputClass}
            value={props.quality}
            onChange={(event) => props.onQuality(Number(event.target.value))}
          >
            <option value={-1}>自动</option>
            {props.levels.map((level) => (
              <option key={level.index} value={level.index}>
                {level.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {tracks.audio.length > 0 && (
        <label className='flex items-center justify-between gap-3'>
          音轨
          <select
            aria-label='音轨选择'
            className={inputClass}
            value={tracks.audioIndex}
            onChange={(event) => tracks.selectAudio(Number(event.target.value))}
          >
            {tracks.audioIndex < 0 && (
              <option value={-1} disabled>
                由播放器选择
              </option>
            )}
            {tracks.audio.map((track) => (
              <option key={track.index} value={track.index}>
                {track.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {tracks.subtitles.length > 0 && (
        <label className='flex items-center justify-between gap-3'>
          字幕
          <select
            aria-label='字幕选择'
            className={inputClass}
            value={tracks.subtitleIndex}
            onChange={(event) =>
              tracks.selectSubtitle(Number(event.target.value))
            }
          >
            <option value={-1}>关闭字幕</option>
            {tracks.subtitles.map((track) => (
              <option key={track.index} value={track.index}>
                {track.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className='space-y-3 border-t border-gray-200 pt-4 dark:border-gray-700'>
        <label className='flex items-center gap-2'>
          <input
            type='checkbox'
            checked={preferences.autoNext}
            onChange={(event) =>
              onPreferences({ autoNext: event.target.checked })
            }
          />
          连续播放下一集（结束前可取消）
        </label>
        <label className='flex items-center gap-2'>
          <input
            type='checkbox'
            checked={preferences.autoMini}
            onChange={(event) =>
              onPreferences({ autoMini: event.target.checked })
            }
          />
          滚出播放器时自动使用网页小窗
        </label>
      </div>
      <fieldset className='space-y-3 rounded-lg border border-gray-200 p-3 dark:border-gray-700'>
        <legend className='px-1'>当前线路的片头片尾</legend>
        <p className='text-gray-500 dark:text-gray-400'>
          填写时长后显示手动跳过按钮。仅用于当前线路版本，0 表示关闭。
        </p>
        <div className='flex flex-wrap gap-3'>
          <label>
            片头（秒）
            <input
              aria-label='片头时长'
              type='number'
              min={0}
              max={600}
              step={1}
              value={skip.intro}
              onChange={(event) =>
                props.onSkip({ ...skip, intro: Number(event.target.value) })
              }
              className={`${inputClass} ml-2 w-20`}
            />
          </label>
          <label>
            片尾（秒）
            <input
              aria-label='片尾时长'
              type='number'
              min={0}
              max={600}
              step={1}
              value={skip.outro}
              onChange={(event) =>
                props.onSkip({ ...skip, outro: Number(event.target.value) })
              }
              className={`${inputClass} ml-2 w-20`}
            />
          </label>
        </div>
      </fieldset>
      <div className='flex flex-wrap gap-3'>
        <button
          type='button'
          className={inputClass}
          onClick={props.onWebFullscreen}
        >
          切换网页全屏
        </button>
        {props.onPip && (
          <button type='button' className={inputClass} onClick={props.onPip}>
            切换画中画
          </button>
        )}
      </div>
      <p className='text-xs leading-relaxed text-gray-500 dark:text-gray-400'>
        播放器获得焦点后：空格播放／暂停，左右方向键前后 10
        秒，上下方向键调整音量，F 全屏，Esc 关闭弹窗或退出网页全屏。Tab
        可逐项操作控件。
      </p>
    </div>
  );
}

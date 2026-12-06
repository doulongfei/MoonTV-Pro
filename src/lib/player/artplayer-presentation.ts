import type Artplayer from 'artplayer';
import type { Setting, SettingOption } from 'artplayer/types/setting';

import { PLAYBACK_RATES } from './preferences';
import type { PlaybackStatus } from './types';

export function formatPlaybackTime(seconds: number) {
  const value = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const minutes = Math.floor(value / 60);
  return `${minutes}:${String(value % 60).padStart(2, '0')}`;
}

/** The built-in menu rounds fractional speeds and assumes every rate exists. */
export function playbackRateSetting(art: () => Artplayer | null): Setting {
  return {
    name: 'viewing-speed',
    html: '播放速度',
    tooltip: '1×',
    selector: PLAYBACK_RATES.map((rate) => ({
      name: `viewing-speed-${rate}`,
      value: rate,
      html: `${rate}×`,
      default: rate === 1,
    })),
    onSelect(item: SettingOption) {
      const player = art();
      if (player && typeof item.value === 'number')
        player.playbackRate = item.value;
      return item.html;
    },
  };
}

const controlNames: Record<string, string> = {
  playAndPause: '播放或暂停',
  volume: '静音或取消静音',
  setting: '播放器设置',
  pip: '画中画',
  fullscreen: '全屏',
  fullscreenWeb: '网页全屏',
  airplay: 'AirPlay',
  'next-episode': '播放下一集',
  'viewing-episodes': '选集',
  'viewing-sources': '切换线路',
  'viewing-options': '更多播放设置',
};

export function syncPlayerPresentation(art: Artplayer, status: PlaybackStatus) {
  art.loading.show = ['loading', 'buffering', 'seeking', 'recovering'].includes(
    status
  );
  if (status === 'failed') art.mask.show = false;
}

/** Adapts the actual dependency DOM and owns everything added outside its root. */
export function installPlayerPresentation(
  art: Artplayer,
  getStatus: () => PlaybackStatus,
  getAutoMini: () => boolean = () => false
) {
  const root = art.template.$player;
  const miniTemplate = art.template as typeof art.template & {
    $mini?: HTMLElement;
  };
  const enhance = () => {
    root
      .querySelectorAll<HTMLElement>('.art-controls .art-control')
      .forEach((element) => {
        const name = Object.keys(controlNames).find((key) =>
          element.classList.contains(`art-control-${key}`)
        );
        if (!name) return;
        // Volume's panel contains its own controls; focus its icon instead.
        const target =
          name === 'volume'
            ? element.querySelector<HTMLElement>('.art-volume') || element
            : element;
        target.tabIndex = 0;
        target.setAttribute('role', 'button');
        if (!target.getAttribute('aria-label'))
          target.setAttribute('aria-label', controlNames[name]);
      });
    root.querySelectorAll<HTMLElement>('.art-setting-item').forEach((item) => {
      item.tabIndex = item
        .closest('.art-setting-panel')
        ?.classList.contains('art-current')
        ? 0
        : -1;
      item.setAttribute('role', 'button');
      item.setAttribute(
        'aria-label',
        item.classList.contains('art-setting-item-back')
          ? '返回上一级播放设置'
          : item.textContent?.trim() || '播放器设置'
      );
    });
    const progress = root.querySelector<HTMLElement>('.art-control-progress');
    if (progress) {
      progress.tabIndex = 0;
      progress.setAttribute('role', 'slider');
      progress.setAttribute('aria-label', '播放进度');
      progress.setAttribute('aria-valuemin', '0');
    }
  };
  const updateProgress = () => {
    const progress = root.querySelector<HTMLElement>('.art-control-progress');
    if (!progress) return;
    const duration = Number.isFinite(art.duration) ? art.duration : 0;
    progress.setAttribute('aria-valuemax', String(Math.floor(duration)));
    progress.setAttribute(
      'aria-valuenow',
      String(Math.floor(art.currentTime || 0))
    );
    progress.setAttribute(
      'aria-valuetext',
      `${formatPlaybackTime(art.currentTime)} / ${formatPlaybackTime(duration)}`
    );
    progress.setAttribute('aria-disabled', String(duration <= 0));
  };
  const keydown = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      !root.contains(target)
    )
      return;
    if (target.matches('.art-control-progress')) {
      const duration = Number.isFinite(art.duration) ? art.duration : 0;
      if (duration <= 0) return;
      const deltas: Record<string, number> = {
        ArrowLeft: -5,
        ArrowDown: -5,
        ArrowRight: 5,
        ArrowUp: 5,
        PageDown: -30,
        PageUp: 30,
      };
      let time: number;
      if (event.key === 'Home') time = 0;
      else if (event.key === 'End') time = duration;
      else if (event.key in deltas) time = art.currentTime + deltas[event.key];
      else return;
      event.preventDefault();
      event.stopPropagation();
      art.seek = Math.max(0, Math.min(duration, time));
      updateProgress();
    } else if (
      target.matches('[role="button"]') &&
      (event.key === 'Enter' || event.key === ' ')
    ) {
      event.preventDefault();
      event.stopPropagation();
      if (target.classList.contains('art-control-volume'))
        art.muted = !art.muted;
      else if (target.classList.contains('art-control-playAndPause')) {
        if (art.video.paused) void art.play().catch(() => undefined);
        else art.pause();
      } else target.click();
      enhance();
      if (
        target.classList.contains('art-setting-item') &&
        !target.closest('.art-setting-panel')?.classList.contains('art-current')
      ) {
        root
          .querySelector<HTMLElement>(
            '.art-setting-panel.art-current [tabindex="0"]'
          )
          ?.focus();
      }
    }
  };
  const focus = () => {
    art.controls.show = true;
  };
  const enterPip = () => {
    art.option.autoMini = false;
    if (art.mini) art.mini = false;
  };
  const leavePip = () => {
    art.option.autoMini = getAutoMini();
  };
  const webkitModeChanged = () => {
    if (
      (art.video as HTMLVideoElement & { webkitPresentationMode?: string })
        .webkitPresentationMode === 'picture-in-picture'
    )
      enterPip();
    else leavePip();
  };
  const stopTerminalSpinner = () => {
    if (['failed', 'ended', 'paused'].includes(getStatus()))
      syncPlayerPresentation(art, getStatus());
  };
  const rateChanged = () => {
    const item = art.setting.find(`viewing-speed-${art.playbackRate}`);
    if (item)
      (
        art.setting as typeof art.setting & {
          check: (option: SettingOption) => void;
        }
      ).check(item);
    enhance();
  };
  const miniChanged = (active: boolean) => {
    const mini = miniTemplate.$mini;
    if (!active || !mini || mini.querySelector('.moontv-mini-return')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'moontv-mini-return';
    button.textContent = '返回播放器';
    button.setAttribute('aria-label', '返回播放器查看状态、选集或换源');
    button.addEventListener('pointerdown', (event) => event.stopPropagation());
    button.addEventListener('mousedown', (event) => event.stopPropagation());
    button.addEventListener('click', () => {
      art.mini = false;
      root.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
      root.focus();
    });
    mini.appendChild(button);
  };
  root.tabIndex = 0;
  root.setAttribute(
    'aria-label',
    '视频播放器，空格播放暂停，方向键调整进度或音量'
  );
  root.addEventListener('keydown', keydown);
  root.addEventListener('focusin', focus);
  const observer = new MutationObserver(enhance);
  observer.observe(root, { childList: true, subtree: true });
  art.on('video:timeupdate', updateProgress);
  art.on('video:durationchange', updateProgress);
  art.on('video:ratechange', rateChanged);
  art.on('video:waiting', stopTerminalSpinner);
  art.video.addEventListener('loadstart', stopTerminalSpinner);
  art.video.addEventListener('enterpictureinpicture', enterPip);
  art.video.addEventListener('leavepictureinpicture', leavePip);
  art.video.addEventListener(
    'webkitpresentationmodechanged',
    webkitModeChanged
  );
  art.on('mini', miniChanged);
  enhance();
  updateProgress();
  return () => {
    observer.disconnect();
    root.removeEventListener('keydown', keydown);
    root.removeEventListener('focusin', focus);
    art.off('video:timeupdate', updateProgress);
    art.off('video:durationchange', updateProgress);
    art.off('video:ratechange', rateChanged);
    art.off('video:waiting', stopTerminalSpinner);
    art.video.removeEventListener('loadstart', stopTerminalSpinner);
    art.video.removeEventListener('enterpictureinpicture', enterPip);
    art.video.removeEventListener('leavepictureinpicture', leavePip);
    art.video.removeEventListener(
      'webkitpresentationmodechanged',
      webkitModeChanged
    );
    art.off('mini', miniChanged);
    if (miniTemplate.$mini) {
      art.mini = false;
      miniTemplate.$mini.remove();
    }
  };
}

/* eslint-env jest */
import Artplayer from 'artplayer';

import {
  installPlayerPresentation,
  playbackRateSetting,
  syncPlayerPresentation,
} from '../artplayer-presentation';
import { PLAYBACK_RATES } from '../preferences';

let art: Artplayer;
let dispose: (() => void) | undefined;
let paused = true;
const pipState: { video: HTMLVideoElement | null } = { video: null };
let onEpisodes: jest.Mock;
let onSources: jest.Mock;
let onOptions: jest.Mock;
const restoredProperties: [object, string, PropertyDescriptor | undefined][] =
  [];

function platformProperty(
  target: object,
  name: string,
  descriptor: PropertyDescriptor
) {
  restoredProperties.push([
    target,
    name,
    Object.getOwnPropertyDescriptor(target, name),
  ]);
  Object.defineProperty(target, name, { configurable: true, ...descriptor });
}

const settleDom = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function control(name: string) {
  const element = art.template.$player.querySelector<HTMLElement>(
    `.art-control-${name}`
  );
  if (!element) throw new Error(`Expected real Artplayer control: ${name}`);
  return element;
}

function key(element: HTMLElement, value: string) {
  const event = new KeyboardEvent('keydown', {
    key: value,
    code: value === ' ' ? 'Space' : value,
    bubbles: true,
    cancelable: true,
  });
  element.dispatchEvent(event);
  return event;
}

beforeEach(async () => {
  paused = true;
  pipState.video = null;
  onEpisodes = jest.fn();
  onSources = jest.fn();
  onOptions = jest.fn();
  jest
    .spyOn(HTMLMediaElement.prototype, 'load')
    .mockImplementation(() => undefined);
  jest
    .spyOn(HTMLMediaElement.prototype, 'paused', 'get')
    .mockImplementation(() => paused);
  jest
    .spyOn(HTMLMediaElement.prototype, 'readyState', 'get')
    .mockReturnValue(4);
  jest
    .spyOn(HTMLMediaElement.prototype, 'pause')
    .mockImplementation(function (this: HTMLMediaElement) {
      paused = true;
      this.dispatchEvent(new Event('pause'));
    });
  jest
    .spyOn(HTMLMediaElement.prototype, 'play')
    .mockImplementation(async function (this: HTMLMediaElement) {
      paused = false;
      this.dispatchEvent(new Event('play'));
      this.dispatchEvent(new Event('playing'));
    });
  // Stub browser-only media capabilities, retaining Artplayer's actual controls,
  // DOM, settings renderer, event bridge and mode setters.
  platformProperty(document, 'pictureInPictureEnabled', { value: true });
  platformProperty(document, 'pictureInPictureElement', {
    get: () => pipState.video,
  });
  platformProperty(HTMLVideoElement.prototype, 'requestPictureInPicture', {
    value: jest.fn(async function (this: HTMLVideoElement) {
      pipState.video = this;
      this.dispatchEvent(new Event('enterpictureinpicture'));
      return { width: 320, height: 180 } as PictureInPictureWindow;
    }),
  });
  platformProperty(document, 'exitPictureInPicture', {
    value: jest.fn(async () => {
      const previous = pipState.video;
      pipState.video = null;
      previous?.dispatchEvent(new Event('leavepictureinpicture'));
    }),
  });
  platformProperty(window, 'WebKitPlaybackTargetAvailabilityEvent', {
    value: Event,
  });
  platformProperty(
    HTMLVideoElement.prototype,
    'webkitShowPlaybackTargetPicker',
    { value: jest.fn() }
  );
  const container = document.createElement('div');
  document.body.appendChild(container);
  Artplayer.USE_RAF = false;
  Artplayer.RECONNECT_TIME_MAX = 0;
  art = new Artplayer({
    container,
    url: 'https://example.invalid/test.m3u8',
    type: 'm3u8',
    customType: { m3u8: () => undefined },
    setting: true,
    hotkey: false,
    pip: true,
    airplay: true,
    fullscreen: true,
    fullscreenWeb: true,
    playbackRate: false,
    settings: [playbackRateSetting(() => art)],
    controls: [
      {
        name: 'next-episode',
        position: 'left',
        html: '下一集',
        click: jest.fn(),
      },
      {
        name: 'viewing-episodes',
        position: 'right',
        html: '选集',
        click: () => onEpisodes(),
      },
      {
        name: 'viewing-sources',
        position: 'right',
        html: '线路',
        click: () => onSources(),
      },
      {
        name: 'viewing-options',
        position: 'right',
        html: '更多',
        click: () => onOptions(),
      },
    ],
  });
  dispose = installPlayerPresentation(art, () => 'failed');
  await settleDom();
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  art?.destroy();
  document.body.innerHTML = '';
  while (restoredProperties.length) {
    const property = restoredProperties.pop();
    if (!property) break;
    const [target, name, descriptor] = property;
    if (descriptor) Object.defineProperty(target, name, descriptor);
    else Reflect.deleteProperty(target, name);
  }
  jest.restoreAllMocks();
});

it('supports every allowed speed with exact labels using the real dependency', () => {
  for (const rate of PLAYBACK_RATES) {
    art.playbackRate = rate;
    art.video.dispatchEvent(new Event('ratechange'));
    const item = art.setting.find(`viewing-speed-${rate}`);
    expect(art.video.playbackRate).toBe(rate);
    expect(item.html).toBe(`${rate}×`);
    expect(item.default).toBe(true);
  }
});

it('restores the video and removes only its own mini window before destroy', () => {
  art.mini = true;
  const mini = document.querySelector('.art-mini-popup');
  expect(mini?.contains(art.video)).toBe(true);
  expect(mini?.querySelector('button')?.textContent).toBe('返回播放器');
  dispose?.();
  dispose = undefined;
  expect(document.querySelector('.art-mini-popup')).toBeNull();
  expect(art.template.$player.contains(art.video)).toBe(true);
});

it('keeps terminal failures out of the dependency loading state', () => {
  art.loading.show = true;
  syncPlayerPresentation(art, 'failed');
  expect(art.loading.show).toBe(false);
  art.video.dispatchEvent(new Event('waiting'));
  expect(art.loading.show).toBe(false);
});

it('offers a keyboard slider for the actual progress element', () => {
  Object.defineProperty(art.video, 'duration', {
    configurable: true,
    value: 120,
  });
  art.video.currentTime = 20;
  art.video.dispatchEvent(new Event('timeupdate'));
  const slider = art.template.$player.querySelector<HTMLElement>(
    '[role="slider"][aria-label="播放进度"]'
  );
  if (!slider) throw new Error('Progress slider must exist');
  expect(slider.tabIndex).toBe(0);
  slider.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    })
  );
  expect(art.video.currentTime).toBe(25);
  expect(slider.getAttribute('aria-valuemax')).toBe('120');
});

it('makes every app-enabled control reachable and activates custom controls once from the keyboard', () => {
  const controls = [
    'playAndPause',
    'volume',
    'setting',
    'pip',
    'airplay',
    'fullscreen',
    'fullscreenWeb',
    'next-episode',
    'viewing-episodes',
    'viewing-sources',
    'viewing-options',
  ];
  for (const name of controls) {
    const element = control(name);
    const target =
      element.getAttribute('role') === 'button'
        ? element
        : element.querySelector<HTMLElement>('[role="button"]');
    if (!target) throw new Error(`Missing accessible target for ${name}`);
    expect(target.tabIndex).toBe(0);
    expect(target.getAttribute('aria-label')).toBeTruthy();
    art.controls.show = false;
    target.focus();
    expect(document.activeElement).toBe(target);
    expect(art.controls.show).toBe(true);
  }
  for (const [name, callback] of [
    ['viewing-episodes', onEpisodes],
    ['viewing-sources', onSources],
    ['viewing-options', onOptions],
  ] as const) {
    expect(key(control(name), 'Enter').defaultPrevented).toBe(true);
    expect(callback).toHaveBeenCalledTimes(1);
  }
});

it('plays and pauses through the real wrapper control rather than clicking a non-listening parent', async () => {
  art.video.currentTime = 20;
  const play = jest.mocked(HTMLMediaElement.prototype.play);
  const pause = jest.mocked(HTMLMediaElement.prototype.pause);
  play.mockClear();
  pause.mockClear();
  const button = control('playAndPause');
  button.focus();
  key(button, 'Enter');
  await Promise.resolve();
  expect(play).toHaveBeenCalledTimes(1);
  expect(art.video.paused).toBe(false);
  key(button, ' ');
  expect(pause).toHaveBeenCalledTimes(1);
  expect(art.video.paused).toBe(true);
});

it('toggles mute while paused without starting media or requiring a visible mouse-only volume icon', () => {
  art.volume = 0.6;
  art.muted = false;
  const play = jest.mocked(HTMLMediaElement.prototype.play);
  play.mockClear();
  const volume = control('volume');
  const target =
    volume.getAttribute('role') === 'button'
      ? volume
      : volume.querySelector<HTMLElement>('[role="button"]');
  if (!target) throw new Error('Volume requires an accessible mute control');
  target.focus();
  key(target, ' ');
  expect(art.muted).toBe(true);
  key(target, 'Enter');
  expect(art.muted).toBe(false);
  expect(art.volume).toBe(0.6);
  expect(art.video.paused).toBe(true);
  expect(play).not.toHaveBeenCalled();
});

it('can return from an actual settings submenu with a meaningful label and visible keyboard focus', async () => {
  key(control('setting'), 'Enter');
  expect(art.setting.show).toBe(true);
  const speed = art.template.$setting.querySelector<HTMLElement>(
    '.art-setting-panel.art-current [data-name="viewing-speed"]'
  );
  if (!speed) throw new Error('Speed menu must exist');
  speed.focus();
  key(speed, 'Enter');
  await settleDom();
  const back = art.template.$setting.querySelector<HTMLElement>(
    '.art-setting-panel.art-current .art-setting-item-back'
  );
  if (!back) throw new Error('Real settings back control must exist');
  expect(back.tabIndex).toBe(0);
  expect(back.getAttribute('aria-label')).toMatch(/返回/);
  back.focus();
  key(back, 'Enter');
  await settleDom();
  expect(
    art.template.$setting.querySelector(
      '.art-setting-panel.art-current [data-name="viewing-speed"]'
    )
  ).toBe(speed);
  expect(document.activeElement).toBe(speed);
});

it('does not leave keyboard focus in the hidden settings panel after returning', async () => {
  key(control('setting'), 'Enter');
  const speed = art.template.$setting.querySelector<HTMLElement>(
    '.art-setting-panel.art-current [data-name="viewing-speed"]'
  );
  if (!speed) throw new Error('Speed menu must exist');
  speed.focus();
  key(speed, 'Enter');
  await settleDom();
  const back = art.template.$setting.querySelector<HTMLElement>(
    '.art-setting-panel.art-current .art-setting-item-back'
  );
  if (!back) throw new Error('Real settings back control must exist');
  back.focus();
  key(back, ' ');
  await settleDom();
  const visiblePanel = art.template.$setting.querySelector(
    '.art-setting-panel.art-current'
  );
  expect(visiblePanel?.contains(document.activeElement)).toBe(true);
  expect(document.activeElement).toBe(speed);
});

it('selects a fractional rate from the real keyboard-operated settings menu', async () => {
  key(control('setting'), 'Enter');
  const speed = art.template.$setting.querySelector<HTMLElement>(
    '[data-name="viewing-speed"]'
  );
  if (!speed) throw new Error('Speed menu must exist');
  key(speed, 'Enter');
  await settleDom();
  const rate = art.template.$setting.querySelector<HTMLElement>(
    '.art-setting-panel.art-current [data-name="viewing-speed-1.25"]'
  );
  if (!rate) throw new Error('Actual 1.25× setting must exist');
  rate.focus();
  key(rate, ' ');
  await settleDom();
  expect(art.video.playbackRate).toBe(1.25);
  expect(art.setting.find('viewing-speed-1.25').default).toBe(true);
  expect(art.setting.find('viewing-speed').tooltip).toBe('1.25×');
});

it('returns from the actual mini window to a focused player without duplicating the return action', () => {
  art.mini = true;
  const mini = art.video.closest<HTMLElement>('.art-mini-popup');
  const button = mini?.querySelector<HTMLButtonElement>('.moontv-mini-return');
  if (!mini || !button) throw new Error('Mini return button must exist');
  expect(button.tagName).toBe('BUTTON');
  expect(button.type).toBe('button');
  expect(button.tabIndex).toBe(0);
  button.focus();
  button.click();
  expect(art.mini).toBe(false);
  expect(art.template.$player.contains(art.video)).toBe(true);
  expect(document.activeElement).toBe(art.template.$player);
  art.mini = true;
  expect(mini.querySelectorAll('.moontv-mini-return')).toHaveLength(1);
});

it('cleans up only its own mini DOM and removes keyboard and mutation listeners', async () => {
  const unrelated = document.createElement('div');
  unrelated.className = 'art-mini-popup';
  document.body.appendChild(unrelated);
  art.mini = true;
  const ownedMini = art.video.closest('.art-mini-popup');
  dispose?.();
  dispose = undefined;
  expect(ownedMini?.isConnected).toBe(false);
  expect(unrelated.isConnected).toBe(true);
  art.muted = false;
  key(control('volume'), 'Enter');
  expect(art.muted).toBe(false);
  art.controls.remove('viewing-options');
  art.controls.add({
    name: 'viewing-options',
    position: 'right',
    html: '新菜单',
  });
  await settleDom();
  const options = control('viewing-options');
  expect(options.hasAttribute('tabindex')).toBe(false);
});

it('leaves web fullscreen before opening PiP through the actual keyboard control and returns cleanly', async () => {
  key(control('fullscreenWeb'), 'Enter');
  expect(art.fullscreenWeb).toBe(true);
  key(control('pip'), ' ');
  await Promise.resolve();
  expect(art.video.requestPictureInPicture).toHaveBeenCalledTimes(1);
  expect(art.fullscreenWeb).toBe(false);
  expect(document.pictureInPictureElement).toBe(art.video);
  key(control('pip'), 'Enter');
  await Promise.resolve();
  expect(document.exitPictureInPicture).toHaveBeenCalledTimes(1);
  expect(document.pictureInPictureElement).toBeNull();
});

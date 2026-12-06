/* eslint-env jest */
import { act, renderHook } from '@testing-library/react';
import Hls from 'hls.js';

import type { PlaybackPreferences } from '@/lib/player/preferences';
import { usePlaybackTracks } from '@/hooks/usePlaybackTracks';

type LanguagePreferences = Pick<
  PlaybackPreferences,
  'audioLanguage' | 'subtitleLanguage'
>;
type TrackHandler = () => void;
type HlsTrack = { name: string; lang: string };
type NativeAudio = { label: string; language: string; enabled: boolean };
type Binding = {
  generation: number;
  engine: 'hls.js' | 'native';
  preferences: LanguagePreferences;
};

class TrackList<T> extends EventTarget implements ArrayLike<T> {
  [index: number]: T;
  length = 0;

  constructor(items: T[] = []) {
    super();
    items.forEach((item) => {
      this[this.length++] = item;
    });
  }

  add(item: T) {
    this[this.length++] = item;
    this.dispatchEvent(new Event('addtrack'));
  }
}

class TrackHls {
  handlers = new Map<string, Set<TrackHandler>>();
  audioTrack = 0;
  subtitleTrack = 0;
  subtitleDisplay = true;

  constructor(
    public audioTracks: HlsTrack[],
    public subtitleTracks: HlsTrack[]
  ) {}

  on(event: string, handler: TrackHandler) {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    this.handlers.get(event)?.add(handler);
  }

  off(event: string, handler: TrackHandler) {
    this.handlers.get(event)?.delete(handler);
  }

  emit(event: string) {
    Array.from(this.handlers.get(event) || []).forEach((handler) => handler());
  }
}

function textTrack(
  label: string,
  language: string,
  kind: TextTrackKind = 'subtitles'
): TextTrack {
  return { label, language, kind, mode: 'disabled' } as TextTrack;
}

function media(texts: TextTrack[] = [], audio: NativeAudio[] = []) {
  const video = document.createElement('video') as HTMLVideoElement & {
    hls?: Hls;
  };
  const textTracks = new TrackList(texts);
  const audioTracks = new TrackList(audio);
  Object.defineProperties(video, {
    textTracks: { configurable: true, value: textTracks },
    audioTracks: { configurable: true, value: audioTracks },
  });
  return { video, textTracks, audioTracks };
}

const noPreference: LanguagePreferences = {
  audioLanguage: '',
  subtitleLanguage: '',
};
function attach(video: HTMLVideoElement & { hls?: Hls }, hls: TrackHls) {
  video.hls = hls as unknown as Hls;
}

it('binds HLS B on the same video and rejects A events and retained selector callbacks after replacement', () => {
  const { video } = media();
  const first = new TrackHls(
    [
      { name: 'A English', lang: 'en' },
      { name: 'A French', lang: 'fr' },
    ],
    [
      { name: 'A English subtitles', lang: 'en' },
      { name: 'A French subtitles', lang: 'fr' },
    ]
  );
  attach(video, first);
  const save = jest.fn();
  const hook = renderHook(
    ({ generation, engine, preferences }: Binding) =>
      usePlaybackTracks(video, generation, engine, preferences, save),
    {
      initialProps: {
        generation: 1,
        engine: 'hls.js',
        preferences: noPreference,
      } as Binding,
    }
  );
  const staleAudio = hook.result.current.selectAudio;
  const staleSubtitle = hook.result.current.selectSubtitle;
  const queuedManifest = Array.from(
    first.handlers.get(Hls.Events.MANIFEST_PARSED) || []
  )[0];

  const second = new TrackHls(
    [
      { name: 'B Chinese', lang: 'zh' },
      { name: 'B Japanese', lang: 'ja' },
    ],
    [
      { name: 'B Chinese subtitles', lang: 'zh' },
      { name: 'B Japanese subtitles', lang: 'ja' },
    ]
  );
  attach(video, second);
  act(() => {
    staleAudio(1);
    staleSubtitle(1);
  });
  expect(second.audioTrack).toBe(0);
  expect(second.subtitleTrack).toBe(0);
  hook.rerender({ generation: 2, engine: 'hls.js', preferences: noPreference });
  expect(hook.result.current.audio.map((track) => track.label)).toEqual([
    'B Chinese',
    'B Japanese',
  ]);
  act(() => {
    first.audioTracks = [{ name: 'Late A', lang: 'de' }];
    first.emit(Hls.Events.AUDIO_TRACKS_UPDATED);
    queuedManifest();
    staleAudio(1);
    staleSubtitle(1);
  });
  expect(hook.result.current.audio.map((track) => track.label)).toEqual([
    'B Chinese',
    'B Japanese',
  ]);
  expect(second.audioTrack).toBe(0);
  expect(second.subtitleTrack).toBe(0);
  expect(save).not.toHaveBeenCalled();

  act(() => {
    hook.result.current.selectAudio(1);
    hook.result.current.selectSubtitle(1);
  });
  expect(second.audioTrack).toBe(1);
  expect(second.subtitleTrack).toBe(1);
  expect(save).toHaveBeenCalledWith({ audioLanguage: 'ja' });
  expect(save).toHaveBeenCalledWith({ subtitleLanguage: 'ja' });
  expect(first.audioTrack).toBe(0);
  expect(first.subtitleTrack).toBe(0);
});

it('excludes leftover HLS subtitles in native playback and accepts newly advertised native captions at their real index', () => {
  const leftover = textTrack('Old HLS English', 'en');
  const metadata = textTrack('Timed metadata', '', 'metadata');
  const { video, textTracks } = media([leftover, metadata]);
  attach(video, new TrackHls([], [{ name: leftover.label, lang: 'en' }]));
  const save = jest.fn();
  const hook = renderHook(
    ({ generation, engine, preferences }: Binding) =>
      usePlaybackTracks(video, generation, engine, preferences, save),
    {
      initialProps: {
        generation: 1,
        engine: 'hls.js',
        preferences: noPreference,
      } as Binding,
    }
  );
  delete video.hls;
  leftover.mode = 'showing';
  hook.rerender({
    generation: 2,
    engine: 'native',
    preferences: { ...noPreference, subtitleLanguage: 'en' },
  });
  expect(leftover.mode).toBe('disabled');
  expect(hook.result.current.subtitles).toEqual([]);
  const native = textTrack('Native French', 'fr', 'captions');
  act(() => textTracks.add(native));
  expect(hook.result.current.subtitles).toEqual([
    { index: 2, label: 'Native French', language: 'fr' },
  ]);
  act(() => hook.result.current.selectSubtitle(2));
  expect(native.mode).toBe('showing');
  expect(leftover.mode).toBe('disabled');
  expect(hook.result.current.subtitleIndex).toBe(2);
  expect(save).toHaveBeenCalledWith({ subtitleLanguage: 'fr' });
});

it('does not classify a new native track as an old HLS track when it appears before the previous effect cleanup', () => {
  const leftover = textTrack('Old HLS English', 'en');
  const { video, textTracks } = media([leftover]);
  attach(video, new TrackHls([], [{ name: leftover.label, lang: 'en' }]));
  const hook = renderHook(
    ({ generation, engine, preferences }: Binding) =>
      usePlaybackTracks(video, generation, engine, preferences, jest.fn()),
    {
      initialProps: {
        generation: 1,
        engine: 'hls.js',
        preferences: noPreference,
      } as Binding,
    }
  );
  delete video.hls;
  const native = textTrack('New native French', 'fr');
  act(() => textTracks.add(native));
  hook.rerender({
    generation: 2,
    engine: 'native',
    preferences: { ...noPreference, subtitleLanguage: 'fr' },
  });
  expect(hook.result.current.subtitles).toEqual([
    { index: 1, label: 'New native French', language: 'fr' },
  ]);
  expect(native.mode).toBe('showing');
  expect(leftover.mode).toBe('disabled');
});

it.each(['hls.js', 'native'] as const)(
  'applies in-place language/off preferences without a new manifest or binding (%s)',
  (engine) => {
    const english = textTrack('English subtitles', 'en');
    const french = textTrack('French subtitles', 'fr');
    const { video, audioTracks } = media(
      [english, french],
      [
        { label: 'English', language: 'en', enabled: true },
        { label: 'French', language: 'fr', enabled: false },
      ]
    );
    const hls = new TrackHls(
      [
        { name: 'English', lang: 'en' },
        { name: 'French', lang: 'fr' },
      ],
      [
        { name: english.label, lang: 'en' },
        { name: french.label, lang: 'fr' },
      ]
    );
    if (engine === 'hls.js') attach(video, hls);
    const save = jest.fn();
    const hook = renderHook(
      ({ preferences }: { preferences: LanguagePreferences }) =>
        usePlaybackTracks(video, 1, engine, preferences, save),
      {
        initialProps: {
          preferences: { audioLanguage: 'en', subtitleLanguage: 'en' },
        },
      }
    );
    expect(hook.result.current.subtitleIndex).toBe(0);
    hook.rerender({
      preferences: { audioLanguage: 'fr', subtitleLanguage: 'off' },
    });
    expect(hook.result.current.audioIndex).toBe(1);
    expect(hook.result.current.subtitleIndex).toBe(-1);
    if (engine === 'hls.js') expect(hls.subtitleDisplay).toBe(false);
    else {
      expect(english.mode).toBe('disabled');
      expect(french.mode).toBe('disabled');
      expect(audioTracks[1].enabled).toBe(true);
      expect(audioTracks[0].enabled).toBe(false);
    }
    hook.rerender({
      preferences: { audioLanguage: 'en', subtitleLanguage: 'fr-CA' },
    });
    expect(hook.result.current.audioIndex).toBe(0);
    expect(hook.result.current.subtitleIndex).toBe(1);
    if (engine === 'hls.js') expect(hls.subtitleDisplay).toBe(true);
    else expect(french.mode).toBe('showing');
    expect(save).not.toHaveBeenCalled();
  }
);

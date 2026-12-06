'use client';

import Hls from 'hls.js';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { PlaybackPreferences } from '@/lib/player/preferences';

export interface ViewingTrack {
  index: number;
  label: string;
  language: string;
}

interface NativeAudioTrack {
  label: string;
  language: string;
  enabled: boolean;
}
type TrackVideo = HTMLVideoElement & {
  hls?: Hls;
  audioTracks?: ArrayLike<NativeAudioTrack> & EventTarget;
};
const empty = {
  audio: [] as ViewingTrack[],
  subtitles: [] as ViewingTrack[],
  audioIndex: -1,
  subtitleIndex: -1,
  token: null as object | null,
};

function preferredTrack(tracks: ViewingTrack[], preference: string) {
  if (!preference || preference === 'off') return undefined;
  const normalized = preference.toLowerCase();
  return (
    tracks.find(
      (track) => (track.language || track.label).toLowerCase() === normalized
    ) ||
    tracks.find(
      (track) =>
        track.language &&
        track.language.toLowerCase().split('-')[0] === normalized.split('-')[0]
    )
  );
}

/** Only expose tracks actually advertised by this active manifest/video. */
export function usePlaybackTracks(
  video: HTMLVideoElement | null,
  sessionKey: number,
  engine: string | null,
  preferences: Pick<PlaybackPreferences, 'audioLanguage' | 'subtitleLanguage'>,
  savePreferences: (update: Partial<PlaybackPreferences>) => void
) {
  const [tracks, setTracks] = useState(empty);
  const activeRef = useRef<TrackVideo | null>(null);
  const boundHlsRef = useRef<Hls | undefined>();
  const previousHlsTracks = useRef(new WeakSet<TextTrack>());
  const bindingTokenRef = useRef<object | null>(null);
  const refreshRef = useRef<() => void>(() => undefined);
  const applyRef = useRef<() => void>(() => undefined);
  const preferenceRef = useRef(preferences);
  preferenceRef.current = preferences;

  useEffect(() => {
    setTracks(empty);
    if (!video) return;
    let active = true;
    const current = video as TrackVideo;
    const hls = current.hls;
    const token = {};
    bindingTokenRef.current = token;
    activeRef.current = current;
    boundHlsRef.current = hls;
    const rememberHlsTracks = () => {
      if (hls && current.hls === hls)
        Array.from(current.textTracks || []).forEach((track) =>
          previousHlsTracks.current.add(track)
        );
    };
    if (!hls)
      Array.from(current.textTracks || []).forEach((track) => {
        if (previousHlsTracks.current.has(track)) track.mode = 'disabled';
      });
    const read = () => {
      if (!active || (hls && current.hls !== hls)) return;
      rememberHlsTracks();
      const audio: ViewingTrack[] = hls
        ? hls.audioTracks.map((track, index) => ({
            index,
            label: track.name || track.lang || `音轨 ${index + 1}`,
            language: track.lang || '',
          }))
        : Array.from(current.audioTracks || []).map((track, index) => ({
            index,
            label: track.label || track.language || `音轨 ${index + 1}`,
            language: track.language || '',
          }));
      const subtitles: ViewingTrack[] = hls
        ? hls.subtitleTracks.map((track, index) => ({
            index,
            label: track.name || track.lang || `字幕 ${index + 1}`,
            language: track.lang || '',
          }))
        : Array.from(current.textTracks || [])
            .map((track, index) => ({ track, index }))
            .filter(
              ({ track }) =>
                ['subtitles', 'captions'].includes(track.kind) &&
                !previousHlsTracks.current.has(track)
            )
            .map(({ track, index }) => ({
              index,
              label: track.label || track.language || `字幕 ${index + 1}`,
              language: track.language || '',
            }));
      setTracks({
        audio,
        subtitles,
        token,
        audioIndex: hls
          ? hls.audioTrack
          : Array.from(current.audioTracks || []).findIndex(
              (track) => track.enabled
            ),
        subtitleIndex: hls
          ? hls.subtitleDisplay
            ? hls.subtitleTrack
            : -1
          : Array.from(current.textTracks || []).findIndex(
              (track) =>
                ['subtitles', 'captions'].includes(track.kind) &&
                !previousHlsTracks.current.has(track) &&
                track.mode === 'showing'
            ),
      });
      return { audio, subtitles };
    };
    const applyPreferences = () => {
      const available = read();
      if (!available) return;
      const audio = preferredTrack(
        available.audio,
        preferenceRef.current.audioLanguage
      );
      const subtitle = preferredTrack(
        available.subtitles,
        preferenceRef.current.subtitleLanguage
      );
      if (audio) {
        if (hls && hls.audioTrack !== audio.index) hls.audioTrack = audio.index;
        else if (!hls)
          Array.from(current.audioTracks || []).forEach((track, index) => {
            track.enabled = index === audio.index;
          });
      }
      if (preferenceRef.current.subtitleLanguage === 'off' || subtitle) {
        const index = subtitle?.index ?? -1;
        if (hls) {
          hls.subtitleDisplay = index >= 0;
          if (hls.subtitleTrack !== index) hls.subtitleTrack = index;
        } else
          available.subtitles.forEach((track) => {
            current.textTracks[track.index].mode =
              track.index === index ? 'showing' : 'disabled';
          });
      }
      read();
    };
    refreshRef.current = () => {
      read();
    };
    applyRef.current = applyPreferences;
    const listEvents = [
      Hls.Events.MANIFEST_PARSED,
      Hls.Events.AUDIO_TRACKS_UPDATED,
      Hls.Events.SUBTITLE_TRACKS_UPDATED,
    ];
    const changeEvents = [
      Hls.Events.AUDIO_TRACK_SWITCHED,
      Hls.Events.SUBTITLE_TRACK_SWITCH,
    ];
    listEvents.forEach((event) => hls?.on(event, applyPreferences));
    changeEvents.forEach((event) => hls?.on(event, read));
    const lists = [current.textTracks, current.audioTracks].filter(
      (list) => list && typeof list.addEventListener === 'function'
    ) as EventTarget[];
    lists.forEach((list) => {
      list.addEventListener('addtrack', applyPreferences);
      list.addEventListener('removetrack', read);
      list.addEventListener('change', read);
    });
    current.addEventListener('loadedmetadata', applyPreferences);
    applyPreferences();
    return () => {
      active = false;
      rememberHlsTracks();
      if (bindingTokenRef.current === token) {
        activeRef.current = null;
        boundHlsRef.current = undefined;
        bindingTokenRef.current = null;
      }
      refreshRef.current = () => undefined;
      applyRef.current = () => undefined;
      listEvents.forEach((event) => hls?.off(event, applyPreferences));
      changeEvents.forEach((event) => hls?.off(event, read));
      lists.forEach((list) => {
        list.removeEventListener('addtrack', applyPreferences);
        list.removeEventListener('removetrack', read);
        list.removeEventListener('change', read);
      });
      current.removeEventListener('loadedmetadata', applyPreferences);
    };
  }, [video, sessionKey, engine]);

  useEffect(() => {
    applyRef.current();
  }, [preferences.audioLanguage, preferences.subtitleLanguage]);

  const selectAudio = useCallback(
    (index: number) => {
      const current = activeRef.current;
      const track = tracks.audio.find((item) => item.index === index);
      if (
        !current ||
        bindingTokenRef.current !== tracks.token ||
        current.hls !== boundHlsRef.current ||
        !track
      )
        return;
      if (current.hls) current.hls.audioTrack = index;
      else
        Array.from(current.audioTracks || []).forEach((item, i) => {
          item.enabled = i === index;
        });
      savePreferences({ audioLanguage: track.language || track.label });
      refreshRef.current();
    },
    [tracks.audio, tracks.token, savePreferences]
  );
  const selectSubtitle = useCallback(
    (index: number) => {
      const current = activeRef.current;
      const track = tracks.subtitles.find((item) => item.index === index);
      if (
        !current ||
        bindingTokenRef.current !== tracks.token ||
        current.hls !== boundHlsRef.current ||
        (index !== -1 && !track)
      )
        return;
      if (current.hls) {
        current.hls.subtitleDisplay = index !== -1;
        current.hls.subtitleTrack = index;
      } else
        tracks.subtitles.forEach((item) => {
          current.textTracks[item.index].mode =
            item.index === index ? 'showing' : 'disabled';
        });
      savePreferences({
        subtitleLanguage: track ? track.language || track.label : 'off',
      });
      refreshRef.current();
    },
    [tracks.subtitles, tracks.token, savePreferences]
  );
  return { ...tracks, selectAudio, selectSubtitle };
}

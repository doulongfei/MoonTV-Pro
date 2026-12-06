'use client';

import { useCallback, useEffect, useState } from 'react';

export interface PlaybackPreferences {
  mode: 'smooth' | 'quality';
  diagnostics: boolean;
}

export const DEFAULT_PLAYBACK_PREFERENCES: PlaybackPreferences = {
  mode: 'smooth',
  diagnostics: false,
};

export const PLAYBACK_PREFERENCES_KEY = 'moontv:playback-preferences:v1';
const PREFERENCES_EVENT = 'moontv:playback-preferences-changed';
let fallbackPreferences = { ...DEFAULT_PLAYBACK_PREFERENCES };
let hasUnpersistedPreferences = false;

type PreferencesUpdate =
  | Partial<PlaybackPreferences>
  | ((previous: PlaybackPreferences) => Partial<PlaybackPreferences>);

function normalizePreferences(value: unknown): PlaybackPreferences {
  const saved = value as Partial<PlaybackPreferences> | null;
  return {
    mode: saved?.mode === 'quality' ? 'quality' : 'smooth',
    diagnostics: saved?.diagnostics === true,
  };
}

export function getPlaybackPreferences(): PlaybackPreferences {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_PLAYBACK_PREFERENCES };
  }
  // A readable but full/readonly store still contains the older value. Keep
  // subsequent page-local updates based on the user's latest in-memory choice.
  if (hasUnpersistedPreferences) return { ...fallbackPreferences };

  try {
    // 旧开关的含义与播放偏好不同，不能迁移成画质偏好或继续改写播放清单。
    window.localStorage.removeItem('enableOptimization');
    window.localStorage.removeItem('enable_blockad');
    const saved = window.localStorage.getItem(PLAYBACK_PREFERENCES_KEY);
    try {
      fallbackPreferences = saved
        ? normalizePreferences(JSON.parse(saved))
        : { ...DEFAULT_PLAYBACK_PREFERENCES };
    } catch {
      fallbackPreferences = { ...DEFAULT_PLAYBACK_PREFERENCES };
    }
  } catch {
    // 禁用存储或隐私模式下，当前页面的设置仍然可用。
  }

  return { ...fallbackPreferences };
}

export function savePlaybackPreferences(update: PreferencesUpdate) {
  const previous = getPlaybackPreferences();
  const changes = typeof update === 'function' ? update(previous) : update;
  const next = normalizePreferences({ ...previous, ...changes });
  fallbackPreferences = next;

  if (typeof window !== 'undefined') {
    hasUnpersistedPreferences = true;
    try {
      window.localStorage.setItem(
        PLAYBACK_PREFERENCES_KEY,
        JSON.stringify(next)
      );
      hasUnpersistedPreferences = false;
    } catch {
      // 设置保留在当前页面，不阻断播放。
    }
    window.dispatchEvent(
      new CustomEvent<PlaybackPreferences>(PREFERENCES_EVENT, { detail: next })
    );
  }

  return next;
}

/** 同页设置立即通知播放器，其他标签页通过 storage 事件同步。 */
export function usePlaybackPreferences() {
  const [preferences, setPreferenceState] = useState<PlaybackPreferences>(
    DEFAULT_PLAYBACK_PREFERENCES
  );

  useEffect(() => {
    setPreferenceState(getPlaybackPreferences());

    const handleChange = (event: Event) => {
      setPreferenceState(
        normalizePreferences((event as CustomEvent<PlaybackPreferences>).detail)
      );
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key === PLAYBACK_PREFERENCES_KEY || event.key === null) {
        // An explicit update/reset in another tab becomes the new source of truth.
        hasUnpersistedPreferences = false;
        setPreferenceState(getPlaybackPreferences());
      }
    };

    window.addEventListener(PREFERENCES_EVENT, handleChange);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(PREFERENCES_EVENT, handleChange);
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  const setPreferences = useCallback((update: PreferencesUpdate) => {
    setPreferenceState(savePlaybackPreferences(update));
  }, []);

  return { preferences, setPreferences };
}

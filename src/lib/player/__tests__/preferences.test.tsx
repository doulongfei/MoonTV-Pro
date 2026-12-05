import { beforeEach, describe, expect, it } from '@jest/globals';
import { act, renderHook } from '@testing-library/react';

import {
  getPlaybackPreferences,
  PLAYBACK_PREFERENCES_KEY,
  usePlaybackPreferences,
} from '../preferences';

describe('playback preferences', () => {
  beforeEach(() => window.localStorage.clear());

  it('starts in smooth mode with diagnostics collapsed and removes obsolete flags', () => {
    window.localStorage.setItem('enableOptimization', 'false');
    window.localStorage.setItem('enable_blockad', 'true');
    expect(getPlaybackPreferences()).toEqual({
      mode: 'smooth',
      diagnostics: false,
    });
    expect(window.localStorage.getItem('enableOptimization')).toBeNull();
    expect(window.localStorage.getItem('enable_blockad')).toBeNull();
  });

  it('notifies other hook instances in the same page immediately', () => {
    const first = renderHook(() => usePlaybackPreferences());
    const second = renderHook(() => usePlaybackPreferences());
    act(() => first.result.current.setPreferences({ mode: 'quality' }));
    expect(second.result.current.preferences).toEqual({
      mode: 'quality',
      diagnostics: false,
    });
    act(() =>
      second.result.current.setPreferences((previous) => ({
        diagnostics: !previous.diagnostics,
      }))
    );
    expect(first.result.current.preferences).toEqual({
      mode: 'quality',
      diagnostics: true,
    });
  });

  it('validates stored values and follows a cross-tab reset', () => {
    window.localStorage.setItem(
      PLAYBACK_PREFERENCES_KEY,
      JSON.stringify({ mode: 'fastest', diagnostics: 'true' })
    );
    const hook = renderHook(() => usePlaybackPreferences());
    expect(hook.result.current.preferences).toEqual({
      mode: 'smooth',
      diagnostics: false,
    });
    act(() => hook.result.current.setPreferences({ mode: 'quality' }));
    act(() => {
      window.localStorage.removeItem(PLAYBACK_PREFERENCES_KEY);
      window.dispatchEvent(
        new StorageEvent('storage', { key: PLAYBACK_PREFERENCES_KEY })
      );
    });
    expect(hook.result.current.preferences).toEqual({
      mode: 'smooth',
      diagnostics: false,
    });
  });

  it('recovers from malformed JSON without retaining a previous user preference', () => {
    window.localStorage.setItem(
      PLAYBACK_PREFERENCES_KEY,
      JSON.stringify({ mode: 'quality', diagnostics: true })
    );
    expect(getPlaybackPreferences().mode).toBe('quality');
    window.localStorage.setItem(PLAYBACK_PREFERENCES_KEY, '{broken');
    expect(getPlaybackPreferences()).toEqual({
      mode: 'smooth',
      diagnostics: false,
    });
  });
});

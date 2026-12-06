import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import { act, renderHook } from '@testing-library/react';

import {
  DEFAULT_PLAYBACK_PREFERENCES,
  getPlaybackPreferences,
  PLAYBACK_PREFERENCES_KEY,
  savePlaybackPreferences,
  usePlaybackPreferences,
} from '../preferences';

describe('playback preferences', () => {
  it('persists viewing controls without accepting invalid speed or volume values', () => {
    savePlaybackPreferences({
      volume: 0.2,
      muted: true,
      rate: 1.25,
      autoNext: false,
      autoMini: true,
      subtitleLanguage: 'off',
    });
    expect(getPlaybackPreferences()).toMatchObject({
      volume: 0.2,
      muted: true,
      rate: 1.25,
      autoNext: false,
      autoMini: true,
      subtitleLanguage: 'off',
    });
    savePlaybackPreferences({ volume: 99, rate: 1.234 });
    expect(getPlaybackPreferences()).toMatchObject({ volume: 1, rate: 1 });
  });
  beforeEach(() => window.localStorage.clear());
  afterEach(() => {
    jest.restoreAllMocks();
    act(() => savePlaybackPreferences(DEFAULT_PLAYBACK_PREFERENCES));
  });

  it('starts in smooth mode with diagnostics collapsed and removes obsolete flags', () => {
    window.localStorage.setItem('enableOptimization', 'false');
    window.localStorage.setItem('enable_blockad', 'true');
    expect(getPlaybackPreferences()).toMatchObject({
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
    expect(second.result.current.preferences).toMatchObject({
      mode: 'quality',
      diagnostics: false,
    });
    act(() =>
      second.result.current.setPreferences((previous) => ({
        diagnostics: !previous.diagnostics,
      }))
    );
    expect(first.result.current.preferences).toMatchObject({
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
    expect(hook.result.current.preferences).toMatchObject({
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
    expect(hook.result.current.preferences).toMatchObject({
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
    expect(getPlaybackPreferences()).toMatchObject({
      mode: 'smooth',
      diagnostics: false,
    });
  });

  it('keeps failed writes in memory across reads and subsequent partial updates', () => {
    const first = renderHook(() => usePlaybackPreferences());
    const second = renderHook(() => usePlaybackPreferences());
    const write = jest
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new DOMException('storage is full', 'QuotaExceededError');
      });
    act(() => first.result.current.setPreferences({ mode: 'quality' }));
    expect(getPlaybackPreferences().mode).toBe('quality');
    act(() => second.result.current.setPreferences({ diagnostics: true }));
    expect(first.result.current.preferences).toMatchObject({
      mode: 'quality',
      diagnostics: true,
    });
    write.mockRestore();
    act(() => first.result.current.setPreferences({ diagnostics: false }));
    expect(
      JSON.parse(
        window.localStorage.getItem(PLAYBACK_PREFERENCES_KEY) ?? 'null'
      )
    ).toMatchObject({ mode: 'quality', diagnostics: false });
  });
});

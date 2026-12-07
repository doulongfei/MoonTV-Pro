/* eslint-env jest */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import type { ComponentProps } from 'react';

import { emptyPlaybackMetrics } from '@/lib/player/metrics';

import PlaybackStatus from '../PlaybackStatus';

type Props = ComponentProps<typeof PlaybackStatus>;

function session(
  status: Props['playback']['status'] = 'loading',
  ready = false
): Props['playback'] {
  return {
    attach: jest.fn(() => () => undefined),
    destroy: jest.fn(),
    retry: jest.fn(),
    setQuality: jest.fn(),
    setPaused: jest.fn(),
    getPlaybackIntent: jest.fn(() => ({
      paused: status === 'paused',
      playbackRate: 1,
    })),
    status,
    state: { status, ready, error: null, engine: 'hls.js' },
    metrics: Object.freeze(emptyPlaybackMetrics()),
    levels: [],
    selectedQuality: -1,
    copyDiagnostics: jest.fn(async () => true),
    exportDiagnostics: jest.fn(() => '{}'),
  };
}

function props(playback = session()): Props {
  return {
    playback,
    resolving: false,
    initialError: null,
    retry: jest.fn(),
    onAutoQuality: jest.fn(),
    onSources: jest.fn(),
    onPlay: jest.fn(),
    diagnostics: false,
    playbackRate: 1,
    onDiagnosticsChange: jest.fn(),
    notice: '',
    onDismissNotice: jest.fn(),
    onRestart: jest.fn(),
  };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

describe('playback status controls', () => {
  it('does not attach a restart action to a favorite error', () => {
    const retry = jest.fn();
    render(
      <PlaybackStatus
        {...props(session('playing', true))}
        notice={{
          kind: 'error',
          message: '收藏保存失败',
          action: { label: '重试收藏', run: retry },
        }}
      />
    );
    expect(
      screen.queryByRole('button', { name: /开头播放/ })
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试收藏' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('dismisses success once even while playback metrics rerender', () => {
    const input = props(session('playing', true));
    const notice = { kind: 'success' as const, message: '已切换线路' };
    const view = render(<PlaybackStatus {...input} notice={notice} />);
    act(() => jest.advanceTimersByTime(3000));
    const currentDismiss = jest.fn();
    view.rerender(
      <PlaybackStatus
        {...input}
        notice={notice}
        onDismissNotice={currentDismiss}
      />
    );
    act(() => jest.advanceTimersByTime(1500));
    expect(currentDismiss).toHaveBeenCalledTimes(1);
  });
  it.each([false, true])(
    'does not render a second centered play button while paused (ready=%s)',
    (ready) => {
      const input = props(session('paused', ready));
      render(<PlaybackStatus {...input} />);

      // ArtPlayer owns the native centered play control. PlaybackStatus must
      // not render a duplicate overlay button on top of it.
      expect(
        screen.queryByRole('button', { name: /继续播放|点击播放/ })
      ).not.toBeInTheDocument();
      expect(input.onPlay).not.toHaveBeenCalled();
      expect(input.playback.attach).not.toHaveBeenCalled();
      expect(input.playback.destroy).not.toHaveBeenCalled();
      expect(input.playback.retry).not.toHaveBeenCalled();
    }
  );

  it('offers source and diagnostic controls after three seconds of healthy loading without recovery', () => {
    const input = props();
    render(<PlaybackStatus {...input} />);

    act(() => jest.advanceTimersByTime(2999));
    expect(
      screen.queryByRole('button', { name: '选择其他线路' })
    ).not.toBeInTheDocument();
    act(() => jest.advanceTimersByTime(1));

    fireEvent.click(screen.getByRole('button', { name: '选择其他线路' }));
    fireEvent.click(screen.getByRole('button', { name: '查看诊断' }));
    expect(input.onSources).toHaveBeenCalledTimes(1);
    expect(input.onDiagnosticsChange).toHaveBeenCalledWith(true);
    expect(
      screen.getByText('正在加载视频，可继续等待或选择其他线路…')
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '重试当前线路' })
    ).not.toBeInTheDocument();
    expect(input.playback.metrics.faultElapsedMs).toBe(0);
    expect(input.playback.metrics.recoveryAttempts).toBe(0);
    expect(input.playback.status).toBe('loading');
    expect(input.retry).not.toHaveBeenCalled();
    expect(input.playback.retry).not.toHaveBeenCalled();
    expect(input.playback.attach).not.toHaveBeenCalled();
    expect(input.playback.destroy).not.toHaveBeenCalled();
  });

  it('starts a fresh waiting interval after playback resumes instead of keeping a stale timer', () => {
    const input = props();
    const view = render(<PlaybackStatus {...input} />);
    act(() => jest.advanceTimersByTime(2000));

    view.rerender(
      <PlaybackStatus {...input} playback={session('playing', true)} />
    );
    act(() => jest.advanceTimersByTime(5000));
    expect(
      screen.queryByRole('button', { name: '选择其他线路' })
    ).not.toBeInTheDocument();

    view.rerender(<PlaybackStatus {...input} playback={session('loading')} />);
    act(() => jest.advanceTimersByTime(2999));
    expect(
      screen.queryByRole('button', { name: '选择其他线路' })
    ).not.toBeInTheDocument();
    act(() => jest.advanceTimersByTime(1));
    expect(
      screen.getByRole('button', { name: '选择其他线路' })
    ).toBeInTheDocument();
  });

  it('keeps metadata cancellation and does not expose an old paused session while resolving', () => {
    const input = props(session('paused', true));
    const onCancelPreparation = jest.fn();
    const view = render(
      <PlaybackStatus
        {...input}
        resolving
        onCancelPreparation={onCancelPreparation}
      />
    );

    act(() => jest.advanceTimersByTime(10000));
    expect(screen.getByText('正在获取播放地址…')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '继续播放' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '选择其他线路' })
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '取消切换' }));
    expect(onCancelPreparation).toHaveBeenCalledTimes(1);

    view.rerender(<PlaybackStatus {...input} playback={session()} />);
    expect(
      screen.queryByRole('button', { name: '选择其他线路' })
    ).not.toBeInTheDocument();
    act(() => jest.advanceTimersByTime(3000));
    expect(
      screen.getByRole('button', { name: '选择其他线路' })
    ).toBeInTheDocument();
  });

  it('preserves immediate fault actions before the healthy-loading delay', () => {
    const input = props(session('failed'));
    const view = render(<PlaybackStatus {...input} />);
    fireEvent.click(screen.getByRole('button', { name: '重试当前线路' }));
    expect(input.retry).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole('button', { name: '选择其他线路' })
    ).toBeInTheDocument();

    view.rerender(
      <PlaybackStatus {...input} playback={session('recovering')} />
    );
    expect(
      screen.getByRole('button', { name: '选择其他线路' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '查看诊断' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '重试当前线路' })
    ).not.toBeInTheDocument();
  });

  it('clears the loading timer when the status overlay unmounts', () => {
    const view = render(<PlaybackStatus {...props()} />);
    expect(jest.getTimerCount()).toBe(1);
    view.unmount();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('keeps pending history distinct from an empty record and requires an explicit start action', () => {
    const input = props();
    const onStartWithoutHistory = jest.fn();
    const onRetryHistory = jest.fn();
    const view = render(
      <PlaybackStatus
        {...input}
        history={{ status: 'pending' }}
        onStartWithoutHistory={onStartWithoutHistory}
        onRetryHistory={onRetryHistory}
      />
    );
    expect(
      screen.getByText('正在读取观看记录，确认续播位置…')
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '从本集开头播放' })
    ).not.toBeInTheDocument();
    view.rerender(
      <PlaybackStatus
        {...input}
        history={{ status: 'pending', delayed: true }}
        onStartWithoutHistory={onStartWithoutHistory}
        onRetryHistory={onRetryHistory}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '从本集开头播放' }));
    expect(onStartWithoutHistory).toHaveBeenCalledTimes(1);
    expect(input.playback.attach).not.toHaveBeenCalled();
    view.rerender(
      <PlaybackStatus
        {...input}
        history={{ status: 'error', message: '记录服务暂时不可用' }}
        onStartWithoutHistory={onStartWithoutHistory}
        onRetryHistory={onRetryHistory}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '重新读取观看记录' }));
    expect(onRetryHistory).toHaveBeenCalledTimes(1);
  });

  it('exports page timings and build identity, then clears copied fallback text when the session changes', async () => {
    const input = props();
    const clipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: undefined,
    });
    try {
      const view = render(
        <PlaybackStatus
          {...input}
          diagnostics
          sessionKey='a:1'
          buildVersion='review-build'
          timings={{
            historyMs: 100,
            detailMs: 200,
            playerModuleMs: 30,
            operationToReadyMs: 1400,
            entryToReadyMs: 1500,
          }}
        />
      );
      await act(async () =>
        fireEvent.click(screen.getByRole('button', { name: '复制诊断信息' }))
      );
      const exported = JSON.parse(
        (
          screen.getByRole('textbox', {
            name: '诊断信息',
          }) as HTMLTextAreaElement
        ).value
      );
      expect(exported.buildVersion).toBe('review-build');
      expect(exported.pageTimings.entryToReadyMs).toBe(1500);
      view.rerender(
        <PlaybackStatus
          {...input}
          diagnostics
          sessionKey='b:2'
          buildVersion='review-build'
        />
      );
      expect(
        screen.queryByRole('textbox', { name: '诊断信息' })
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText('无法自动复制，请选择下方文本复制')
      ).not.toBeInTheDocument();
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: clipboard,
      });
    }
  });
});

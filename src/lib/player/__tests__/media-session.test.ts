/* eslint-env jest */
import { connectMediaSession } from '../media-session';

it('publishes bounded seek actions and removes system handlers on teardown', () => {
  const handlers = new Map<string, MediaSessionActionHandler | null>();
  const media = {
    setActionHandler: jest.fn(
      (action: string, handler: MediaSessionActionHandler | null) =>
        handlers.set(action, handler)
    ),
    setPositionState: jest.fn(),
    metadata: null,
    playbackState: 'none',
  };
  Object.defineProperty(navigator, 'mediaSession', {
    configurable: true,
    value: media,
  });
  const video = document.createElement('video');
  Object.defineProperty(video, 'duration', { value: 90 });
  video.currentTime = 80;
  const next = jest.fn();
  const cleanup = connectMediaSession(video, {
    title: '测试影片',
    episode: '第3集',
    next,
  });
  handlers.get('seekforward')?.({ action: 'seekforward', seekOffset: 30 });
  expect(video.currentTime).toBe(90);
  handlers.get('nexttrack')?.({ action: 'nexttrack' });
  expect(next).toHaveBeenCalledTimes(1);
  expect(handlers.get('previoustrack')).toBeNull();
  cleanup();
  expect(Array.from(handlers.values()).every((value) => value === null)).toBe(
    true
  );
  Reflect.deleteProperty(navigator, 'mediaSession');
});

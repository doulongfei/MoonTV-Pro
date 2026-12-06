export interface MediaSessionDetails {
  title: string;
  episode: string;
  artwork?: string;
  previous?: () => void;
  next?: () => void;
  play?: () => void;
  pause?: () => void;
}

/** Unsupported actions are optional, and handlers never outlive this video. */
export function connectMediaSession(
  video: HTMLVideoElement,
  details: MediaSessionDetails
) {
  if (!('mediaSession' in navigator)) return () => undefined;
  const media = navigator.mediaSession;
  if (typeof MediaMetadata !== 'undefined') {
    try {
      media.metadata = new MediaMetadata({
        title: details.title,
        artist: details.episode,
        album: 'MoonTV-Pro',
        artwork: details.artwork ? [{ src: details.artwork }] : [],
      });
    } catch {
      /* A malformed upstream poster must not interrupt playback. */
    }
  }
  const seek = (time: number) => {
    if (Number.isFinite(video.duration) && video.duration > 0)
      video.currentTime = Math.max(0, Math.min(video.duration, time));
  };
  const actions: Array<[MediaSessionAction, MediaSessionActionHandler | null]> =
    [
      [
        'play',
        () => {
          if (details.play) details.play();
          else void video.play().catch(() => undefined);
          update();
        },
      ],
      [
        'pause',
        () => {
          if (details.pause) details.pause();
          else video.pause();
          update();
        },
      ],
      [
        'seekbackward',
        (event) => seek(video.currentTime - (event.seekOffset || 10)),
      ],
      [
        'seekforward',
        (event) => seek(video.currentTime + (event.seekOffset || 10)),
      ],
      [
        'seekto',
        (event) => {
          if (event.seekTime !== undefined) seek(event.seekTime);
        },
      ],
      ['previoustrack', details.previous || null],
      ['nexttrack', details.next || null],
    ];
  actions.forEach(([action, handler]) => {
    try {
      media.setActionHandler(action, handler);
    } catch {
      /* Optional browser action. */
    }
  });
  const update = () => {
    media.playbackState = video.paused || video.ended ? 'paused' : 'playing';
    if (!media.setPositionState) return;
    try {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        media.setPositionState({
          duration: video.duration,
          playbackRate: video.playbackRate > 0 ? video.playbackRate : 1,
          position: Math.max(
            0,
            Math.min(video.duration, video.currentTime || 0)
          ),
        });
      } else media.setPositionState();
    } catch {
      /* Some browsers reject position state until metadata is ready. */
    }
  };
  const events = [
    'play',
    'pause',
    'ended',
    'timeupdate',
    'durationchange',
    'ratechange',
  ];
  events.forEach((event) => video.addEventListener(event, update));
  update();
  return () => {
    events.forEach((event) => video.removeEventListener(event, update));
    actions.forEach(([action]) => {
      try {
        media.setActionHandler(action, null);
      } catch {
        /* Optional browser action. */
      }
    });
    media.metadata = null;
    media.playbackState = 'none';
    try {
      media.setPositionState?.();
    } catch {
      /* Optional browser state. */
    }
  };
}

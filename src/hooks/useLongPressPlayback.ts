'use client';

import type Artplayer from 'artplayer';
import {
  type MouseEvent,
  type MutableRefObject,
  type PointerEvent,
  type TouchEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

type Gesture = {
  video: HTMLVideoElement;
  generation: number;
  x: number;
  y: number;
  timer?: ReturnType<typeof setTimeout>;
  originalRate?: number;
};

const INTERACTIVE_TARGETS =
  'button,input,select,a,[role="button"],[role="slider"],.art-bottom,.art-setting,.art-layer';

/** Temporary acceleration owns its gesture, never the saved viewing speed. */
export function useLongPressPlayback(
  playerRef: MutableRefObject<Artplayer | null>,
  generationRef: MutableRefObject<number>,
  speedRef: MutableRefObject<number>
) {
  const gestureRef = useRef<Gesture | null>(null);
  const suppressClickUntilRef = useRef(0);
  const [activeRate, setActiveRate] = useState<number | null>(null);

  const isCurrent = useCallback(
    (gesture: Gesture) =>
      generationRef.current === gesture.generation &&
      playerRef.current?.video === gesture.video,
    [generationRef, playerRef]
  );

  const stop = useCallback(() => {
    const gesture = gestureRef.current;
    if (!gesture) return;
    clearTimeout(gesture.timer);
    if (gesture.originalRate !== undefined) {
      // Consume only the compatibility click from this completed long press.
      suppressClickUntilRef.current = Date.now() + 800;
      if (isCurrent(gesture)) {
        // Artplayer's public setter emits a second rate notice. Native media
        // ratechange still updates its settings and the playback session.
        try {
          gesture.video.playbackRate = gesture.originalRate;
        } catch {
          // A detached or unsupported media element must not retain the UI.
        }
      }
    }
    gestureRef.current = null;
    setActiveRate(null);
  }, [isCurrent]);

  const isActive = useCallback(() => {
    const gesture = gestureRef.current;
    return Boolean(
      gesture && gesture.originalRate !== undefined && isCurrent(gesture)
    );
  }, [isCurrent]);

  const getBaseRate = useCallback(
    (fallback: number) => {
      const gesture = gestureRef.current;
      return gesture && isCurrent(gesture)
        ? gesture.originalRate ?? fallback
        : fallback;
    },
    [isCurrent]
  );

  const onTouchStart = useCallback(
    (event: TouchEvent<HTMLDivElement>) => {
      stop();
      suppressClickUntilRef.current = 0;
      const player = playerRef.current;
      if (
        event.touches.length !== 1 ||
        document.hidden ||
        !player ||
        player.isLock ||
        !player.playing ||
        (event.target as HTMLElement).closest(INTERACTIVE_TARGETS)
      )
        return;
      const point = event.touches[0];
      const gesture: Gesture = {
        video: player.video,
        generation: generationRef.current,
        x: point.clientX,
        y: point.clientY,
      };
      gestureRef.current = gesture;
      gesture.timer = setTimeout(() => {
        if (
          gestureRef.current !== gesture ||
          !isCurrent(gesture) ||
          document.hidden ||
          player.isLock ||
          !player.playing
        )
          return;
        gesture.originalRate = player.video.playbackRate;
        try {
          player.video.playbackRate = Math.max(
            gesture.originalRate,
            speedRef.current
          );
        } catch {
          stop();
          return;
        }
        player.controls.show = false;
        setActiveRate(player.video.playbackRate);
      }, 500);
    },
    [generationRef, isCurrent, playerRef, speedRef, stop]
  );

  const onTouchMove = useCallback(
    (event: TouchEvent<HTMLDivElement>) => {
      const gesture = gestureRef.current;
      const point = event.touches[0];
      if (
        event.touches.length !== 1 ||
        (gesture &&
          point &&
          (Math.abs(point.clientX - gesture.x) > 10 ||
            Math.abs(point.clientY - gesture.y) > 10))
      )
        stop();
    },
    [stop]
  );

  const onClickCapture = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (
        event.detail === 0 ||
        (event.target as HTMLElement).closest(INTERACTIVE_TARGETS) ||
        (!isActive() && Date.now() > suppressClickUntilRef.current)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      suppressClickUntilRef.current = 0;
    },
    [isActive]
  );

  const onPointerDownCapture = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (event.pointerType === 'touch') return;
      stop();
      suppressClickUntilRef.current = 0;
    },
    [stop]
  );

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) stop();
    };
    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('touchend', stop);
    document.addEventListener('touchcancel', stop);
    window.addEventListener('pagehide', stop);
    window.addEventListener('blur', stop);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('touchend', stop);
      document.removeEventListener('touchcancel', stop);
      window.removeEventListener('pagehide', stop);
      window.removeEventListener('blur', stop);
    };
  }, [stop]);

  return {
    activeRate,
    stop,
    isActive,
    getBaseRate,
    bindings: {
      onTouchStart,
      onTouchMove,
      onTouchEnd: stop,
      onTouchCancel: stop,
      onClickCapture,
      onPointerDownCapture,
      onPointerCancel: stop,
    },
  };
}

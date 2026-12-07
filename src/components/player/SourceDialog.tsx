'use client';

import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';

export default function SourceDialog({
  children,
  onClose,
  title = '选择其他线路',
  dismissible = true,
}: {
  children: React.ReactNode;
  onClose: () => void;
  title?: string;
  dismissible?: boolean;
}) {
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (dismissible) closeRef.current();
      }
      if (event.key !== 'Tab') return;
      const elements = Array.from(
        ref.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]),a[href],input,select,[tabindex="0"]'
        ) || []
      ).filter((element) => element.getClientRects().length > 0);
      const first = elements[0];
      const last = elements[elements.length - 1];
      if (!first) {
        event.preventDefault();
        return;
      }
      if (
        event.shiftKey &&
        (document.activeElement === first ||
          !ref.current?.contains(document.activeElement))
      ) {
        event.preventDefault();
        last.focus();
      } else if (
        !event.shiftKey &&
        (document.activeElement === last ||
          !ref.current?.contains(document.activeElement))
      ) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', handleKey, true);
    return () => {
      document.removeEventListener('keydown', handleKey, true);
      previous?.focus();
    };
  }, [dismissible]);
  return createPortal(
    <div
      className='fixed inset-0 z-[10000] flex items-end justify-center bg-black/70 p-0 backdrop-blur-[2px] sm:items-center sm:p-4'
      onClick={(event) => {
        if (dismissible && event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        role='dialog'
        aria-modal='true'
        aria-labelledby={titleId}
        className='flex h-[min(94dvh,900px)] min-h-0 w-full max-w-xl flex-col rounded-t-3xl bg-white px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 text-gray-900 shadow-2xl dark:bg-gray-900 dark:text-gray-100 sm:h-[min(680px,90vh)] sm:rounded-2xl sm:p-5'
      >
        <div className='mb-3 flex shrink-0 items-center justify-between'>
          <h2 id={titleId} className='text-lg font-semibold'>
            {title}
          </h2>
          {dismissible && (
            <button
              type='button'
              onClick={onClose}
              className='min-h-10 rounded-lg px-3 py-2 focus-visible:ring-2 focus-visible:ring-green-500'
            >
              关闭
            </button>
          )}
        </div>
        {children}
      </div>
    </div>,
    document.fullscreenElement || document.body
  );
}

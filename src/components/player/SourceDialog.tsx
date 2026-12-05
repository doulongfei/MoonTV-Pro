'use client';

import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

export default function SourceDialog({
  children,
  onClose,
}: {
  children: React.ReactNode;
  onClose: () => void;
}) {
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
        closeRef.current();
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
  }, []);
  return createPortal(
    <div
      className='fixed inset-0 z-[10000] flex items-center justify-center bg-black/70 p-4'
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        role='dialog'
        aria-modal='true'
        aria-labelledby='source-dialog-title'
        className='flex h-[min(680px,90vh)] w-full max-w-xl flex-col rounded-2xl bg-white p-5 text-gray-900 shadow-xl dark:bg-gray-900 dark:text-gray-100'
      >
        <div className='mb-3 flex items-center justify-between'>
          <h2 id='source-dialog-title' className='text-lg font-semibold'>
            选择其他线路
          </h2>
          <button
            type='button'
            onClick={onClose}
            className='rounded-lg px-3 py-2 focus-visible:ring-2 focus-visible:ring-green-500'
          >
            关闭
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.fullscreenElement || document.body
  );
}

'use client';

import {
  Description,
  Dialog,
  DialogPanel,
  DialogTitle,
} from '@headlessui/react';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';

export const controlClass =
  'min-h-[44px] rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100';
export const buttonClass =
  'inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 disabled:cursor-not-allowed disabled:opacity-50 dark:text-gray-200 dark:hover:bg-gray-800';
export const primaryClass =
  'inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 dark:focus-visible:ring-offset-gray-900';

export function SourcePanel({
  open,
  title,
  description,
  onClose,
  children,
  footer,
}: {
  open: boolean;
  title: string;
  description?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <Dialog open={open} onClose={onClose} className='relative z-[100]'>
      <div className='fixed inset-0 bg-black/50' aria-hidden='true' />
      <div className='fixed inset-0 flex justify-end overflow-y-auto'>
        <DialogPanel className='flex min-h-full w-full max-w-3xl flex-col bg-white shadow-xl dark:bg-gray-900'>
          <header className='flex items-start justify-between gap-4 border-b border-gray-200 px-4 py-4 dark:border-gray-700 sm:px-6'>
            <div>
              <DialogTitle className='text-xl font-semibold text-gray-900 dark:text-gray-100'>
                {title}
              </DialogTitle>
              {description && (
                <Description className='mt-2 text-sm leading-6 text-gray-600 dark:text-gray-400'>
                  {description}
                </Description>
              )}
            </div>
            <button
              type='button'
              onClick={onClose}
              className={buttonClass}
              aria-label={`关闭${title}`}
            >
              <X size={20} aria-hidden='true' />
            </button>
          </header>
          <div className='flex-1 space-y-5 px-4 py-5 sm:px-6'>{children}</div>
          {footer && (
            <footer className='sticky bottom-0 flex flex-wrap items-center gap-2 border-t border-gray-200 bg-white px-4 py-4 dark:border-gray-700 dark:bg-gray-900 sm:px-6'>
              {footer}
            </footer>
          )}
        </DialogPanel>
      </div>
    </Dialog>
  );
}

export function SourceNotice({
  children,
  error = false,
}: {
  children: ReactNode;
  error?: boolean;
}) {
  return (
    <div
      role={error ? 'alert' : 'status'}
      className={`rounded-lg px-4 py-3 text-sm leading-6 ${
        error
          ? 'bg-red-50 text-red-800 dark:bg-red-950/40 dark:text-red-200'
          : 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-200'
      }`}
    >
      {children}
    </div>
  );
}

export function sourceHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '地址待确认';
  }
}

export function checkedTime(timestamp?: number): string {
  if (!timestamp) return '尚未检查';
  return new Date(timestamp).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

'use client';

import { Suspense } from 'react';

import { VideoSourceConfig } from '@/components/admin/VideoSourceConfig';
import PageLayout from '@/components/PageLayout';

export default function SourcesPage() {
  return (
    <Suspense
      fallback={
        <p role='status' className='p-6'>
          正在载入视频源管理…
        </p>
      }
    >
      <PageLayout activePath='/admin/sources'>
        <div className='mx-auto max-w-7xl px-4 py-6 sm:px-8 sm:py-8'>
          <header className='mb-6'>
            <h1 className='text-2xl font-bold text-gray-900 dark:text-gray-100'>
              视频源管理
            </h1>
            <p className='mt-2 text-sm text-gray-600 dark:text-gray-400'>
              维护正在使用的来源，发现可接入的新来源。
            </p>
          </header>
          <VideoSourceConfig />
        </div>
      </PageLayout>
    </Suspense>
  );
}

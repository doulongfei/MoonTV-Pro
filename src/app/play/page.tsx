'use client';

import dynamic from 'next/dynamic';
import { Suspense } from 'react';

const PlaybackPageClient = dynamic(
  () => import('@/app/play/PlaybackPageClient'),
  {
    ssr: false,
    loading: () => (
      <div
        role='status'
        className='flex min-h-[50vh] items-center justify-center'
      >
        正在准备播放器…
      </div>
    ),
  }
);

export default function PlayPage() {
  return (
    <Suspense>
      <PlaybackPageClient />
    </Suspense>
  );
}

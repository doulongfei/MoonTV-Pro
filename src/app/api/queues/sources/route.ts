import { handleCallback } from '@vercel/queue';

import { processSourceJob } from '@/lib/sources/jobs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Registered as a private Vercel queue consumer in vercel.json. */
const callback = handleCallback<{ jobId: string }>(
  async (message) => {
    if (
      !message ||
      typeof message.jobId !== 'string' ||
      message.jobId.length > 100
    )
      throw new Error('Invalid source job');
    await processSourceJob(message.jobId);
  },
  {
    visibilityTimeoutSeconds: 120,
    retry: (_error, metadata) => ({
      afterSeconds: Math.min(300, 15 * metadata.deliveryCount),
    }),
  }
);

export async function POST(request: Request): Promise<Response> {
  return callback(request);
}

import { getRun } from 'workflow/api';
import { createLocalPreviewStreamResponse, isLocalPreview } from '@/lib/local-preview';

export const dynamic = 'force-dynamic';

/**
 * Streams real-time stage events emitted by workflow steps (`getWritable()`)
 * straight from Vercel Workflow's durable Redis-backed stream storage.
 *
 * Configured with `supportsCancellation: true` in vercel.json so disconnecting
 * browsers terminate the function cleanly without timing out while the workflow
 * run and its durable stream continue independently.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ runId: string }> }
) {
  const { runId } = await params;

  if (isLocalPreview()) {
    return createLocalPreviewStreamResponse(runId);
  }
  const { searchParams } = new URL(request.url);
  const startIndexParam = searchParams.get('startIndex');
  const startIndex =
    startIndexParam !== null && !Number.isNaN(Number(startIndexParam))
      ? parseInt(startIndexParam, 10)
      : undefined;

  try {
    const run = getRun(runId);
    if (!(await run.exists)) {
      return Response.json({ error: 'Workflow run not found' }, { status: 404 });
    }

    const workflowStream = run.getReadable<string | Uint8Array>({ startIndex });
    const encoder = new TextEncoder();

    const byteStream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const reader = workflowStream.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (typeof value === 'string') {
              controller.enqueue(encoder.encode(value));
            } else if (value instanceof Uint8Array) {
              controller.enqueue(value);
            } else if (value !== undefined && value !== null) {
              controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`));
            }
          }
          controller.close();
        } catch (err) {
          controller.error(err);
        } finally {
          reader.releaseLock();
        }
      },
      cancel() {
        return workflowStream.cancel().catch(() => undefined);
      },
    });

    return new Response(byteStream, {
      headers: {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
}

import { getHookByToken } from 'workflow/api';
import { isLocalPreview, resolveLocalPreviewRunId } from '@/lib/local-preview';

/**
 * Resolves a freshly uploaded GCS objectName -> Vercel Workflow runId using the
 * deterministic start hook token (`gcs:<objectName>`) registered in POST /api/intake.
 * Lets the UI attach immediately to the durable Workflow stream once Eventarc fires.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const objectName = searchParams.get('objectName')?.trim();

  if (!objectName) {
    return Response.json({ error: 'objectName is required' }, { status: 400 });
  }

  if (isLocalPreview()) {
    const runId = resolveLocalPreviewRunId(objectName);
    return Response.json({ found: Boolean(runId), runId });
  }

  try {
    const hook = await getHookByToken(`gcs:${objectName}`);
    return Response.json({ found: true, runId: hook.runId });
  } catch {
    return Response.json({ found: false, runId: null });
  }
}

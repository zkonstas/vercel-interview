import { start } from 'workflow/api';
import { HookConflictError } from 'workflow/errors';
import {
  invoiceReconciliationWorkflow,
  type InvoiceWorkflowInput,
} from '@/workflows/invoice-reconciliation';

/**
 * Receives GCS OBJECT_FINALIZE forwards from Cloud Run (POST /intake-vercel).
 * Verifies the shared bridge token (demo) and starts a durable Vercel Workflow run.
 *
 * Uses an atomic idempotency start hook (`gcs:<objectName>`) for two production benefits:
 * 1) Duplicate Eventarc deliveries for the same GCS object never start duplicate runs.
 * 2) The UI can resolve objectName -> runId via getHookByToken() and attach immediately
 *    to the Workflow's durable stream (`getRun(runId).getReadable()`).
 */
export async function POST(request: Request) {
  const expected = process.env.GCP_BRIDGE_TOKEN;
  const auth = request.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';

  if (!expected || !token || token !== expected) {
    console.warn('[api/intake] Unauthorized request rejected');
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = (await request.json()) as {
      bucket?: string;
      objectName?: string;
      gcsUri?: string;
      signedUrl?: string;
    };

    if (!body.bucket || !body.objectName || !body.gcsUri || !body.signedUrl) {
      return Response.json(
        { error: 'bucket, objectName, gcsUri, and signedUrl are required' },
        { status: 400 }
      );
    }

    const simulatePrimaryFailure = body.objectName.toLowerCase().includes('failover-');

    const input: InvoiceWorkflowInput = {
      bucket: body.bucket,
      objectName: body.objectName,
      gcsUri: body.gcsUri,
      signedUrl: body.signedUrl,
      simulatePrimaryFailure,
    };

    try {
      const run = await start(invoiceReconciliationWorkflow, [input], {
        hook: {
          token: `gcs:${body.objectName}`,
          minRetention: '1h',
        },
      });
      console.log(
        `[api/intake] Started workflow runId=${run.runId} for ${body.gcsUri} (failover=${simulatePrimaryFailure})`
      );
      return Response.json({ ok: true, runId: run.runId, duplicate: false, simulatePrimaryFailure });
    } catch (err) {
      if (HookConflictError.is(err)) {
        console.log(
          `[api/intake] Idempotent duplicate Eventarc delivery for ${body.objectName} -> existing runId=${err.conflictingRunId}`
        );
        return Response.json({
          ok: true,
          runId: err.conflictingRunId,
          duplicate: true,
          simulatePrimaryFailure,
        });
      }
      throw err;
    }
  } catch (err) {
    console.error('[api/intake] Failed to start workflow:', err);
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
}

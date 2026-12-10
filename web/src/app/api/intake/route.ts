import { start } from 'workflow/api';
import {
  invoiceReconciliationWorkflow,
  type InvoiceWorkflowInput,
} from '@/workflows/invoice-reconciliation';

/**
 * Receives GCS OBJECT_FINALIZE forwards from Cloud Run (POST /intake-vercel).
 * Verifies the shared bridge token (demo) and starts a durable Vercel Workflow run.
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

    const run = await start(invoiceReconciliationWorkflow, [input]);
    console.log(
      `[api/intake] Started workflow runId=${run.runId} for ${body.gcsUri} (failover=${simulatePrimaryFailure})`
    );

    return Response.json({ ok: true, runId: run.runId, simulatePrimaryFailure });
  } catch (err) {
    console.error('[api/intake] Failed to start workflow:', err);
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
}

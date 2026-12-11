import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import {
  getRecentDashboardData,
  insertApprovalEventRow,
  insertExceptionRow,
  insertLedgerRow,
  insertRunRow,
  lookupPurchaseOrder,
  resetDemoTables,
  type ApprovalEventRow,
  type LedgerRow,
  type RunTelemetryRow,
} from './bigquery.js';
import {
  downloadPdfFromSignedUrl,
  getBucketName,
  getSignedReadUrl,
  uploadInvoicePdf,
} from './gcs.js';
import { extractInvoiceWithGemini } from './gemini.js';
import { reconcileInvoice } from './reconcile.js';
import { renderHomePage } from './ui.js';

const app = express();
app.use(express.json({ type: ['application/json', 'application/cloudevents+json'] }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

/**
 * Shared bearer-token guard for Part 2 Vercel <-> GCP boundary APIs.
 * Demo: shared secret in GCP_BRIDGE_TOKEN.
 * Production: replace with Google Cloud IAM + Vercel OIDC Workload Identity Federation.
 */
function requireBridgeAuth(req: Request, res: Response, next: NextFunction): void {
  const expected = process.env.GCP_BRIDGE_TOKEN;
  if (!expected) {
    res.status(503).json({ error: 'GCP_BRIDGE_TOKEN is not configured on Cloud Run' });
    return;
  }

  const header = req.header('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token || token !== expected) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  next();
}

app.get('/healthz', (_req, res) => {
  res.status(200).json({ ok: true });
});

/**
 * Part 1 Current-State Dashboard (100% GCP):
 * Kept live at GET / so teams can compare the original
 * Cloud Run + Vertex AI pipeline side-by-side against the Vercel Ops Triage UI.
 */
app.get('/', async (req, res) => {
  const message = typeof req.query.msg === 'string' ? req.query.msg : undefined;
  const error = typeof req.query.err === 'string' ? req.query.err : undefined;

  try {
    const data = await getRecentDashboardData();
    const gcpRuns = data.runs.filter((r) => r.pipeline_source === 'gcp_direct');
    const html = renderHomePage({
      bucket: process.env.GCS_BUCKET || 'unset',
      model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
      message,
      error,
      purchaseOrders: data.purchaseOrders,
      ledger: data.ledger,
      exceptions: data.exceptions,
      runs: gcpRuns,
    });
    res.status(200).type('html').send(html);
  } catch (err) {
    const html = renderHomePage({
      bucket: process.env.GCS_BUCKET || 'unset',
      model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
      error: `Failed to query BigQuery: ${(err as Error).message}`,
      purchaseOrders: [],
      ledger: [],
      exceptions: [],
      runs: [],
    });
    res.status(200).type('html').send(html);
  }
});

/**
 * JSON service metadata endpoint
 */
app.get('/status', (_req, res) => {
  res.status(200).json({
    service: 'gcp-invoice-service',
    role: 'Part 1 GCP baseline dashboard + Part 2 GCS Signed URL forwarder & BigQuery API',
    project: process.env.GCP_PROJECT_ID || 'northstar-invoice-demo-2026',
    bucket: process.env.GCS_BUCKET || 'unset',
    uiUrl: process.env.VERCEL_APP_URL || null,
  });
});

/**
 * Shared Upload Route: Writes uploaded PDF into GCS.
 * - Uploads from the Part 1 Cloud Run UI (`?pipeline=gcp`) tag the filename with `gcp-`
 *   and redirect back to `/` so Eventarc routes them through the Part 1 direct Vertex AI path.
 * - API uploads from Vercel (`Accept: application/json`) keep the original filename so
 *   Eventarc routes them through the Part 2 Vercel Workflow path.
 */
app.post('/upload', upload.single('invoice'), async (req, res) => {
  const isPart1Ui = req.query.pipeline === 'gcp';
  const wantsJson = (req.header('accept') || '').includes('application/json') && !isPart1Ui;

  try {
    if (!req.file) {
      if (wantsJson) {
        res.status(400).json({ error: 'Please select a PDF file to upload.' });
      } else {
        res.redirect('/?err=' + encodeURIComponent('Please select a PDF file to upload.'));
      }
      return;
    }

    const uploadName = isPart1Ui ? `gcp-${req.file.originalname}` : req.file.originalname;
    const uploaded = await uploadInvoicePdf(req.file.buffer, uploadName);

    if (wantsJson) {
      res.status(200).json({ ok: true, ...uploaded });
    } else {
      res.redirect(
        '/?msg=' +
          encodeURIComponent(
            `Uploaded ${req.file.originalname} to ${uploaded.gcsUri}. Eventarc triggered direct GCP reconciliation — refresh in ~5 seconds.`
          )
      );
    }
  } catch (err) {
    if (wantsJson) {
      res.status(500).json({ error: (err as Error).message });
    } else {
      res.redirect('/?err=' + encodeURIComponent((err as Error).message));
    }
  }
});

/**
 * Part 2 Route (Eventarc GCS OBJECT_FINALIZE target):
 * - Objects uploaded from the Part 1 Cloud Run UI (`-gcp-` in objectName) execute the
 *   Part 1 direct Vertex AI path so both architectures stay live and testable side-by-side.
 * - All other objects generate a 15-min read-only GCS Signed URL and forward to Vercel Workflows.
 */
app.post('/intake-vercel', async (req, res) => {
  const payload = (req.body?.data ?? req.body ?? {}) as {
    bucket?: string;
    name?: string;
  };
  const bucket = payload.bucket;
  const objectName = payload.name;

  if (!bucket || !objectName) {
    console.warn('[intake-vercel] Missing bucket or object name:', JSON.stringify(req.body));
    res.status(200).json({ ignored: true, reason: 'missing_bucket_or_name' });
    return;
  }

  if (!objectName.toLowerCase().endsWith('.pdf')) {
    console.log(`[intake-vercel] Ignoring non-PDF object: gs://${bucket}/${objectName}`);
    res.status(200).json({ ignored: true, reason: 'not_a_pdf' });
    return;
  }

  if (objectName.toLowerCase().includes('-gcp-')) {
    console.log(`[intake-vercel] Routing Part 1 Cloud Run UI upload to direct GCP path: ${objectName}`);
    const result = await processDirectGcpInvoice(bucket, objectName);
    res.status(200).json(result);
    return;
  }

  const vercelAppUrl = (process.env.VERCEL_APP_URL || '').replace(/\/+$/, '');
  const bridgeToken = process.env.GCP_BRIDGE_TOKEN || '';

  if (!vercelAppUrl || !bridgeToken) {
    console.error('[intake-vercel] VERCEL_APP_URL or GCP_BRIDGE_TOKEN not configured');
    res.status(200).json({ error: 'vercel_bridge_not_configured' });
    return;
  }

  const gcsUri = `gs://${bucket}/${objectName}`;

  try {
    const signedUrl = await getSignedReadUrl(bucket, objectName);
    const forwardRes = await fetch(`${vercelAppUrl}/api/intake`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${bridgeToken}`,
      },
      body: JSON.stringify({
        bucket,
        objectName,
        gcsUri,
        signedUrl,
      }),
    });

    const text = await forwardRes.text();
    console.log(
      `[intake-vercel] Forwarded ${gcsUri} -> ${vercelAppUrl}/api/intake (HTTP ${forwardRes.status}): ${text.slice(0, 200)}`
    );

    res.status(200).json({
      forwarded: forwardRes.ok,
      status: forwardRes.status,
      gcsUri,
    });
  } catch (err) {
    console.error(`[intake-vercel] Failed to forward ${gcsUri}:`, err);
    res.status(200).json({ forwarded: false, error: (err as Error).message });
  }
});

/**
 * Part 2 NEW Boundary API: Lookup Purchase Order in BigQuery (called by Vercel AI SDK tool)
 */
app.get('/pos/:poNumber', requireBridgeAuth, async (req, res) => {
  try {
    const poNumber = String(req.params.poNumber || '').trim();
    if (!poNumber) {
      res.status(400).json({ error: 'poNumber is required' });
      return;
    }

    const po = await lookupPurchaseOrder(poNumber);
    if (!po) {
      res.status(404).json({ found: false, poNumber });
      return;
    }
    res.status(200).json({ found: true, po });
  } catch (err) {
    console.error('[GET /pos] Error:', err);
    res.status(500).json({ error: (err as Error).message });
  }
});

/**
 * Part 2 NEW Boundary API: Append reconciliation result + run telemetry to BigQuery
 */
app.post('/ledger', requireBridgeAuth, async (req, res) => {
  try {
    const body = req.body as {
      ledger?: LedgerRow;
      run?: RunTelemetryRow;
    };

    const tasks: Array<Promise<void>> = [];
    if (body.ledger) {
      tasks.push(insertLedgerRow(body.ledger));
    }
    if (body.run) {
      tasks.push(insertRunRow(body.run));
    }

    if (tasks.length === 0) {
      res.status(400).json({ error: 'Provide ledger and/or run payload' });
      return;
    }

    await Promise.all(tasks);
    res.status(200).json({ ok: true });
  } catch (err) {
    console.error('[POST /ledger] Error:', err);
    res.status(500).json({ error: (err as Error).message });
  }
});

/**
 * Part 2 NEW Boundary API: Append durable pause/approve/reject event to BigQuery approval_events
 */
app.post('/approvals', requireBridgeAuth, async (req, res) => {
  try {
    const event = req.body as ApprovalEventRow;
    if (!event?.run_id || !event?.hook_token || !event?.event_type || !event?.invoice_id) {
      res.status(400).json({ error: 'Missing required approval event fields' });
      return;
    }

    await insertApprovalEventRow({
      ...event,
      created_at: event.created_at || new Date().toISOString(),
    });
    res.status(200).json({ ok: true });
  } catch (err) {
    console.error('[POST /approvals] Error:', err);
    res.status(500).json({ error: (err as Error).message });
  }
});

/**
 * Part 2 NEW Boundary API: Consolidated BigQuery snapshot for Vercel Ops Triage UI
 */
app.get('/dashboard', requireBridgeAuth, async (_req, res) => {
  try {
    const data = await getRecentDashboardData();
    res.status(200).json(data);
  } catch (err) {
    console.error('[GET /dashboard] Error:', err);
    res.status(500).json({ error: (err as Error).message });
  }
});

/**
 * Demo helper: resets BigQuery back to the clean Part 1 baseline (INV-101, INV-102, INV-103)
 * and returns the refreshed dashboard snapshot in a single round-trip.
 */
app.post('/reset', requireBridgeAuth, async (_req, res) => {
  try {
    await resetDemoTables();
    const data = await getRecentDashboardData();
    res.status(200).json({ ok: true, data });
  } catch (err) {
    console.error('[POST /reset] Error:', err);
    res.status(500).json({ error: (err as Error).message });
  }
});

/**
 * Part 1 Direct Vertex AI Gemini processing on Cloud Run (reusable helper for
 * both POST /intake and Part 1 UI uploads routed via Eventarc).
 */
async function processDirectGcpInvoice(
  bucket: string,
  objectName: string
): Promise<Record<string, unknown>> {
  const runStart = Date.now();
  const createdAt = new Date(runStart).toISOString();
  const runId = crypto.randomUUID();

  const gcsUri = `gs://${bucket}/${objectName}`;
  console.log(`[intake] run=${runId} starting for ${gcsUri}`);

  try {
    const signedUrl = await getSignedReadUrl(bucket, objectName);
    const pdfBuffer = await downloadPdfFromSignedUrl(signedUrl);
    const extraction = await extractInvoiceWithGemini(pdfBuffer);

    if (!extraction.success || !extraction.data) {
      const completedAt = new Date().toISOString();
      const totalDurationMs = Date.now() - runStart;
      const fallbackInvoiceId = objectName.split('/').pop() || runId;

      await Promise.all([
        insertExceptionRow({
          run_id: runId,
          invoice_id: fallbackInvoiceId,
          po_number: null,
          vendor_name: null,
          invoice_amount: null,
          po_amount: null,
          exception_reason: extraction.errorType || 'model_error',
          raw_error: extraction.rawError || 'Extraction failed after retries',
          gcs_uri: gcsUri,
          created_at: completedAt,
        }),
        insertRunRow({
          run_id: runId,
          invoice_id: fallbackInvoiceId,
          po_number: null,
          gcs_uri: gcsUri,
          pipeline_source: 'gcp_direct',
          status: 'failed',
          total_duration_ms: totalDurationMs,
          model_latency_ms: extraction.modelLatencyMs,
          human_wait_ms: null,
          model_provider: extraction.modelProvider,
          model_version: extraction.modelVersion,
          fallback_used: false,
          input_tokens: extraction.inputTokens,
          output_tokens: extraction.outputTokens,
          estimated_cost_usd: extraction.estimatedCostUsd,
          retry_count: extraction.retryCount,
          error_type: extraction.errorType || 'model_error',
          created_at: createdAt,
          completed_at: completedAt,
        }),
      ]);

      console.error(`[intake] run=${runId} extraction failed: ${extraction.rawError}`);
      return { runId, status: 'failed', errorType: extraction.errorType };
    }

    const invoice = extraction.data;
    const po = await lookupPurchaseOrder(invoice.poNumber);
    const decision = reconcileInvoice(invoice, po);
    const completedAt = new Date().toISOString();
    const totalDurationMs = Date.now() - runStart;

    if (decision.approved && po) {
      await Promise.all([
        insertLedgerRow({
          run_id: runId,
          invoice_id: invoice.invoiceNumber,
          po_number: invoice.poNumber,
          vendor_name: invoice.vendorName,
          invoice_amount: invoice.totalAmount,
          po_amount: po.expected_amount,
          status: 'auto_approved',
          gcs_uri: gcsUri,
          approved_by: 'system_auto',
          processed_at: completedAt,
        }),
        insertRunRow({
          run_id: runId,
          invoice_id: invoice.invoiceNumber,
          po_number: invoice.poNumber,
          gcs_uri: gcsUri,
          pipeline_source: 'gcp_direct',
          status: 'auto_approved',
          total_duration_ms: totalDurationMs,
          model_latency_ms: extraction.modelLatencyMs,
          human_wait_ms: null,
          model_provider: extraction.modelProvider,
          model_version: extraction.modelVersion,
          fallback_used: false,
          input_tokens: extraction.inputTokens,
          output_tokens: extraction.outputTokens,
          estimated_cost_usd: extraction.estimatedCostUsd,
          retry_count: extraction.retryCount,
          error_type: null,
          created_at: createdAt,
          completed_at: completedAt,
        }),
      ]);
      console.log(`[intake] run=${runId} auto-approved ${invoice.invoiceNumber} ($${invoice.totalAmount})`);
      return { runId, status: 'auto_approved', invoice };
    }

    await Promise.all([
      insertExceptionRow({
        run_id: runId,
        invoice_id: invoice.invoiceNumber,
        po_number: invoice.poNumber,
        vendor_name: invoice.vendorName,
        invoice_amount: invoice.totalAmount,
        po_amount: po ? po.expected_amount : null,
        exception_reason: decision.reason,
        raw_error: decision.details,
        gcs_uri: gcsUri,
        created_at: completedAt,
      }),
      insertRunRow({
        run_id: runId,
        invoice_id: invoice.invoiceNumber,
        po_number: invoice.poNumber,
        gcs_uri: gcsUri,
        pipeline_source: 'gcp_direct',
        status: 'exception_manual',
        total_duration_ms: totalDurationMs,
        model_latency_ms: extraction.modelLatencyMs,
        human_wait_ms: null,
        model_provider: extraction.modelProvider,
        model_version: extraction.modelVersion,
        fallback_used: false,
        input_tokens: extraction.inputTokens,
        output_tokens: extraction.outputTokens,
        estimated_cost_usd: extraction.estimatedCostUsd,
        retry_count: extraction.retryCount,
        error_type: decision.reason,
        created_at: createdAt,
        completed_at: completedAt,
      }),
    ]);

    console.log(`[intake] run=${runId} routed ${invoice.invoiceNumber} to exceptions (${decision.reason})`);
    return { runId, status: 'exception_manual', reason: decision.reason };
  } catch (err) {
    console.error(`[intake] run=${runId} unexpected error:`, err);
    return { runId, status: 'error', message: (err as Error).message };
  }
}

/**
 * Part 1 Direct Route: Direct Vertex AI Gemini processing on Cloud Run
 */
app.post('/intake', async (req, res) => {
  const payload = (req.body?.data ?? req.body ?? {}) as {
    bucket?: string;
    name?: string;
  };
  const bucket = payload.bucket;
  const objectName = payload.name;

  if (!bucket || !objectName) {
    console.warn('[intake] Missing bucket or object name in event:', JSON.stringify(req.body));
    res.status(200).json({ ignored: true, reason: 'missing_bucket_or_name' });
    return;
  }

  if (!objectName.toLowerCase().endsWith('.pdf')) {
    console.log(`[intake] Ignoring non-PDF object: gs://${bucket}/${objectName}`);
    res.status(200).json({ ignored: true, reason: 'not_a_pdf' });
    return;
  }

  const result = await processDirectGcpInvoice(bucket, objectName);
  res.status(200).json(result);
});

const port = Number(process.env.PORT || 8080);
app.listen(port, () => {
  console.log(`gcp-invoice-service listening on port ${port}`);
});

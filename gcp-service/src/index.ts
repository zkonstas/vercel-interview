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
 * Headless GCP Backend API root status (Part 2 Target State).
 * The Ops Triage UI now runs on Vercel; Cloud Run acts strictly as the
 * GCS Signed URL gatekeeper and BigQuery PO & Ledger API.
 */
app.get('/', (_req, res) => {
  res.status(200).json({
    service: 'gcp-invoice-service',
    role: 'GCS Signed URL intake forwarder + BigQuery PO & Ledger API',
    project: process.env.GCP_PROJECT_ID || 'northstar-invoice-demo-2026',
    bucket: process.env.GCS_BUCKET || 'unset',
    uiUrl: process.env.VERCEL_APP_URL || null,
  });
});

/**
 * Shared Upload Route: Writes uploaded PDF into GCS.
 * Does NOT process inline—Eventarc asynchronously triggers POST /intake-vercel on OBJECT_FINALIZE.
 */
app.post('/upload', upload.single('invoice'), async (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'Please select a PDF file to upload.' });
      return;
    }

    const uploaded = await uploadInvoicePdf(req.file.buffer, req.file.originalname);
    res.status(200).json({ ok: true, ...uploaded });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

/**
 * Part 2 NEW Route: Thin Eventarc GCS OBJECT_FINALIZE forwarder.
 * Generates a short-lived (15-min) read-only GCS Signed URL using Cloud Run's IAM
 * service account and forwards lightweight metadata to Vercel Workflows (POST /api/intake).
 * Keeps private GCS permissions strictly inside GCP.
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
 * Part 1 Legacy Route: Direct Vertex AI Gemini processing on Cloud Run (kept for reference/comparison)
 */
app.post('/intake', async (req, res) => {
  const runStart = Date.now();
  const createdAt = new Date(runStart).toISOString();
  const runId = crypto.randomUUID();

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
      res.status(200).json({ runId, status: 'failed', errorType: extraction.errorType });
      return;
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
      res.status(200).json({ runId, status: 'auto_approved', invoice });
      return;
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
    res.status(200).json({ runId, status: 'exception_manual', reason: decision.reason });
  } catch (err) {
    console.error(`[intake] run=${runId} unexpected error:`, err);
    res.status(200).json({ runId, status: 'error', message: (err as Error).message });
  }
});

const port = Number(process.env.PORT || 8080);
app.listen(port, () => {
  console.log(`gcp-invoice-service listening on port ${port}`);
});

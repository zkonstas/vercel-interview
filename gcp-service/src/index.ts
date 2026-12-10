import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';
import {
  getRecentDashboardData,
  insertExceptionRow,
  insertLedgerRow,
  insertRunRow,
  lookupPurchaseOrder,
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

app.get('/healthz', (_req, res) => {
  res.status(200).json({ ok: true });
});

/**
 * Route 1: Minimal HTML Upload UI + live BigQuery readout (Part 1 pure-GCP baseline)
 */
app.get('/', async (req, res) => {
  const message = typeof req.query.message === 'string' ? req.query.message : undefined;
  const error = typeof req.query.error === 'string' ? req.query.error : undefined;

  try {
    const data = await getRecentDashboardData();
    const html = renderHomePage({
      bucket: getBucketName(),
      model: process.env.GEMINI_MODEL || 'gemini-3.5-flash',
      message,
      error,
      ...data,
    });
    res.status(200).type('html').send(html);
  } catch (err) {
    const html = renderHomePage({
      bucket: process.env.GCS_BUCKET || 'unset',
      model: process.env.GEMINI_MODEL || 'gemini-3.5-flash',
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
 * Route 2: Writes uploaded PDF into GCS. Does NOT process inline—Eventarc
 * asynchronously triggers POST /intake on GCS OBJECT_FINALIZE.
 */
app.post('/upload', upload.single('invoice'), async (req, res) => {
  try {
    if (!req.file) {
      res.redirect('/?error=' + encodeURIComponent('Please select a PDF file to upload.'));
      return;
    }

    const uploaded = await uploadInvoicePdf(req.file.buffer, req.file.originalname);
    const msg = `Uploaded ${uploaded.gcsUri}. Eventarc will trigger POST /intake asynchronously—refresh in ~5-10 seconds.`;
    res.redirect('/?message=' + encodeURIComponent(msg));
  } catch (err) {
    res.redirect('/?error=' + encodeURIComponent(`Upload failed: ${(err as Error).message}`));
  }
});

/**
 * Route 3: Eventarc GCS OBJECT_FINALIZE handler.
 * Parses event -> generates short-lived Signed URL -> fetches PDF ->
 * calls Vertex AI Gemini directly -> reconciles against BigQuery POs ->
 * logs result + baseline telemetry.
 */
app.post('/intake', async (req, res) => {
  const runStart = Date.now();
  const createdAt = new Date(runStart).toISOString();
  const runId = crypto.randomUUID();

  // Support both CloudEvent JSON payloads (binary-mode Eventarc puts object in req.body)
  // and structured-mode CloudEvents where object sits under req.body.data.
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
    // Step 1: Generate short-lived Signed URL via Cloud Run's IAM service account
    const signedUrl = await getSignedReadUrl(bucket, objectName);
    const pdfBuffer = await downloadPdfFromSignedUrl(signedUrl);

    // Step 2: Direct Vertex AI Gemini call with hand-rolled retries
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

    // Step 3: Lookup Purchase Order directly in BigQuery (Part 1 pure-GCP baseline)
    const po = await lookupPurchaseOrder(invoice.poNumber);

    // Step 4: Deterministic reconciliation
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

    // Current-state dead-end: write to exceptions table for manual Finance review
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
    // Return 200 to prevent infinite Eventarc retry storm during demo debugging
    res.status(200).json({ runId, status: 'error', message: (err as Error).message });
  }
});

const port = Number(process.env.PORT || 8080);
app.listen(port, () => {
  console.log(`gcp-invoice-service listening on port ${port}`);
});

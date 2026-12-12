import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import {
  getDirectResultByGcsUri,
  getRecentDashboardData,
  insertApprovalEventRow,
  insertExceptionRow,
  insertLedgerRow,
  insertRunRow,
  lookupPurchaseOrder,
  resetDemoTables,
  type ApprovalEventRow,
  type DirectReconciliationResult,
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
import { CURRENT_STATE_SAMPLES, renderHomePage } from './ui.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SAMPLES_DIR = path.resolve(__dirname, '../samples');

export type SystemStageId = 'gcs' | 'eventarc' | 'cloud_run' | 'agent_platform' | 'bigquery';
export type SystemStageStatus = 'idle' | 'active' | 'done' | 'warning' | 'exception';

export interface SystemStageState {
  id: SystemStageId;
  status: SystemStageStatus;
  detail: string;
}

function createInitialStages(): SystemStageState[] {
  return [
    { id: 'gcs', status: 'idle', detail: 'Idle' },
    { id: 'eventarc', status: 'idle', detail: 'Eventarc' },
    { id: 'cloud_run', status: 'idle', detail: 'Idle' },
    { id: 'agent_platform', status: 'idle', detail: 'Gemini Flash' },
    { id: 'bigquery', status: 'idle', detail: 'Idle' },
  ];
}

const liveStagesMap = new Map<string, SystemStageState[]>();
function setStageState(
  gcsUri: string,
  stageId: SystemStageId,
  status: SystemStageStatus,
  detail: string
): void {
  const existing = liveStagesMap.get(gcsUri) ?? createInitialStages();
  const next = existing.map((stage) =>
    stage.id === stageId ? { ...stage, status, detail } : stage
  );
  liveStagesMap.set(gcsUri, next);
  if (liveStagesMap.size > 100) {
    const oldestKey = liveStagesMap.keys().next().value;
    if (oldestKey) liveStagesMap.delete(oldestKey);
  }
}

const directResultCache = new Map<string, DirectReconciliationResult>();
function cacheDirectResult(result: DirectReconciliationResult): void {
  directResultCache.set(result.gcsUri, result);
  if (directResultCache.size > 100) {
    const oldestKey = directResultCache.keys().next().value;
    if (oldestKey) directResultCache.delete(oldestKey);
  }
}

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
 * Part 1 Current-State UI (100% GCP):
 * Minimal invoice selector + side-by-side Invoice vs. BigQuery PO reconciliation view.
 */
app.get('/', (_req, res) => {
  res.status(200).type('html').send(renderHomePage());
});

/**
 * Download one of the bundled sample vendor invoice PDFs.
 */
app.get('/samples/:filename', async (req, res) => {
  const filename = String(req.params.filename || '').trim();
  const sample = CURRENT_STATE_SAMPLES.find((item) => item.filename === filename);
  if (!sample) {
    res.status(404).json({ error: 'Sample invoice not found' });
    return;
  }

  try {
    const filePath = path.join(SAMPLES_DIR, sample.filename);
    const pdfBuffer = await fs.readFile(filePath);
    res
      .status(200)
      .setHeader('Content-Type', 'application/pdf')
      .setHeader('Content-Disposition', `attachment; filename="${sample.filename}"`)
      .send(pdfBuffer);
  } catch (err) {
    console.error('[GET /samples] Failed to read sample PDF:', err);
    res.status(500).json({ error: 'Failed to load sample PDF' });
  }
});

/**
 * Upload one of the bundled sample PDFs into GCS with the `gcp-` prefix so
 * Eventarc triggers the direct GCP reconciliation pipeline.
 * When LOCAL_PREVIEW=true (local dev only; never set on Cloud Run), simulates
 * the async reconciliation locally so UI edits can be previewed without Eventarc.
 */
app.post('/reconcile-sample', async (req, res) => {
  const sampleId = typeof req.body?.sampleId === 'string' ? req.body.sampleId.trim() : '';
  const simulateOutage = Boolean(req.body?.simulateOutage);
  const sample = CURRENT_STATE_SAMPLES.find((item) => item.id === sampleId);
  if (!sample) {
    res.status(400).json({ error: 'Invalid sample invoice selection' });
    return;
  }

  if (process.env.LOCAL_PREVIEW === 'true') {
    const objectName = `invoices/${Date.now()}-gcp-${simulateOutage ? 'outage-' : ''}${sample.filename}`;
    const gcsUri = `gs://local-preview/${objectName}`;
    const runId = crypto.randomUUID();

    setStageState(gcsUri, 'gcs', 'done', 'PDF stored');
    setStageState(gcsUri, 'eventarc', 'active', 'Eventarc');

    if (simulateOutage) {
      setTimeout(() => {
        setStageState(gcsUri, 'eventarc', 'done', 'Eventarc');
        setStageState(gcsUri, 'cloud_run', 'active', 'Reading invoice PDF...');
      }, 400);

      setTimeout(() => {
        setStageState(gcsUri, 'cloud_run', 'active', 'Calling model (1/3)...');
        setStageState(gcsUri, 'agent_platform', 'active', 'Attempt 1/3...');
      }, 850);

      setTimeout(() => {
        setStageState(gcsUri, 'cloud_run', 'active', 'Retrying (2/3)...');
        setStageState(gcsUri, 'agent_platform', 'active', 'Retry 2/3...');
      }, 1450);

      setTimeout(() => {
        setStageState(gcsUri, 'cloud_run', 'active', 'Retrying (3/3)...');
        setStageState(gcsUri, 'agent_platform', 'active', 'Retry 3/3...');
      }, 2050);

      setTimeout(() => {
        setStageState(gcsUri, 'agent_platform', 'exception', '503 Outage · No failover');
        setStageState(gcsUri, 'cloud_run', 'active', 'Logging exception...');
        setStageState(gcsUri, 'bigquery', 'active', 'Saving exception...');
      }, 2650);

      setTimeout(() => {
        setStageState(gcsUri, 'cloud_run', 'done', 'Failed (no failover)');
        setStageState(gcsUri, 'bigquery', 'warning', 'Held for manual review');
        cacheDirectResult({
          runId,
          gcsUri,
          status: 'provider_outage',
          matched: false,
          reason:
            'Agent Platform (Gemini) unavailable after 3 retry attempts (HTTP 503). No fallback provider configured.',
          destination: 'finance_recon.invoice_exceptions',
          thresholdUsd: 5000,
          modelVersion: 'gemini-3.5-flash',
          totalDurationMs: 3100,
          invoice: {
            invoiceNumber: sample.invoiceNumber,
            poNumber: null,
            vendorName: null,
            totalAmount: null,
            currency: null,
          },
          purchaseOrder: null,
        });
      }, 3100);

      res.status(200).json({
        ok: true,
        sampleId: sample.id,
        filename: sample.filename,
        objectName,
        gcsUri,
        stages: liveStagesMap.get(gcsUri) ?? createInitialStages(),
      });
      return;
    }

    if (sample.id === 'inv-109') {
      setTimeout(() => {
        setStageState(gcsUri, 'eventarc', 'done', 'Eventarc');
        setStageState(gcsUri, 'cloud_run', 'active', 'Reading invoice PDF...');
      }, 400);

      setTimeout(() => {
        setStageState(gcsUri, 'cloud_run', 'active', 'Calling model (1/3)...');
        setStageState(gcsUri, 'agent_platform', 'active', 'Attempt 1/3...');
      }, 850);

      setTimeout(() => {
        setStageState(gcsUri, 'cloud_run', 'active', 'Retrying (2/3)...');
        setStageState(gcsUri, 'agent_platform', 'active', 'Retry 2/3...');
      }, 1500);

      setTimeout(() => {
        setStageState(gcsUri, 'cloud_run', 'active', 'Retrying (3/3)...');
        setStageState(gcsUri, 'agent_platform', 'active', 'Retry 3/3...');
      }, 2150);

      setTimeout(() => {
        setStageState(gcsUri, 'agent_platform', 'done', 'Returned untyped output');
        setStageState(gcsUri, 'cloud_run', 'warning', 'Parse error · 3 retries');
        setStageState(gcsUri, 'bigquery', 'active', 'Saving exception...');
      }, 2800);

      setTimeout(() => {
        setStageState(gcsUri, 'bigquery', 'warning', 'Held for manual review');
        cacheDirectResult({
          runId,
          gcsUri,
          status: 'failed',
          matched: false,
          reason:
            'Invalid amount type after 3 retry attempts (expected number, received "USD 1,950.00 (Net 30)")',
          destination: 'finance_recon.invoice_exceptions',
          thresholdUsd: 5000,
          modelVersion: 'gemini-3.5-flash',
          totalDurationMs: 3250,
          invoice: {
            invoiceNumber: 'INV-109',
            poNumber: 'PO-5008',
            vendorName: 'Harborline Drayage',
            totalAmount: null,
            currency: 'USD',
          },
          purchaseOrder: null,
          parseIssues: {
            amount: 'Invalid ("USD 1,950.00 (Net 30)")',
          },
        });
      }, 3250);

      res.status(200).json({
        ok: true,
        sampleId: sample.id,
        filename: sample.filename,
        objectName,
        gcsUri,
        stages: liveStagesMap.get(gcsUri) ?? createInitialStages(),
      });
      return;
    }

    setTimeout(() => {
      setStageState(gcsUri, 'eventarc', 'done', 'Eventarc');
      setStageState(gcsUri, 'cloud_run', 'active', 'Reading invoice PDF...');
    }, 450);

    setTimeout(() => {
      setStageState(gcsUri, 'cloud_run', 'active', 'Waiting on Gemini...');
      setStageState(gcsUri, 'agent_platform', 'active', 'Extracting PDF...');
    }, 950);

    setTimeout(() => {
      setStageState(gcsUri, 'agent_platform', 'done', '1.4s · Gemini Flash');
      setStageState(gcsUri, 'cloud_run', 'active', 'Reconciling...');
      setStageState(gcsUri, 'bigquery', 'active', 'Lookup PO & save...');
    }, 2200);

    setTimeout(() => {
      setStageState(gcsUri, 'cloud_run', 'done', 'Completed');
      if (sample.id === 'inv-101') {
        setStageState(gcsUri, 'bigquery', 'done', 'Auto-approved');
        cacheDirectResult({
          runId,
          gcsUri,
          status: 'matched',
          matched: true,
          reason: 'Exact match against PO-5001 within auto-approval limit',
          destination: 'finance_recon.invoice_ledger',
          thresholdUsd: 5000,
          modelVersion: 'gemini-3.5-flash',
          totalDurationMs: 2700,
          invoice: {
            invoiceNumber: 'INV-101',
            poNumber: 'PO-5001',
            vendorName: 'Acme Freight Logistics',
            totalAmount: 1200,
            currency: 'USD',
          },
          purchaseOrder: {
            poNumber: 'PO-5001',
            vendorName: 'Acme Freight Logistics',
            expectedAmount: 1200,
            currency: 'USD',
          },
        });
      } else if (sample.id === 'inv-103') {
        setStageState(gcsUri, 'bigquery', 'warning', 'Held for manual review');
        cacheDirectResult({
          runId,
          gcsUri,
          status: 'over_threshold',
          matched: false,
          reason: 'Invoice amount ($6,400.00) exceeds $5,000.00 auto-approval threshold',
          destination: 'finance_recon.invoice_exceptions',
          thresholdUsd: 5000,
          modelVersion: 'gemini-3.5-flash',
          totalDurationMs: 2700,
          invoice: {
            invoiceNumber: 'INV-103',
            poNumber: 'PO-5003',
            vendorName: 'Pacific Container Corp',
            totalAmount: 6400,
            currency: 'USD',
          },
          purchaseOrder: {
            poNumber: 'PO-5003',
            vendorName: 'Pacific Container Corp',
            expectedAmount: 6400,
            currency: 'USD',
          },
        });
      } else {
        setStageState(gcsUri, 'bigquery', 'warning', 'Held for manual review');
        cacheDirectResult({
          runId,
          gcsUri,
          status: 'po_mismatch',
          matched: false,
          reason: 'Invoice amount ($3,850.00) does not match PO PO-5002 expected amount ($3,200.00)',
          destination: 'finance_recon.invoice_exceptions',
          thresholdUsd: 5000,
          modelVersion: 'gemini-3.5-flash',
          totalDurationMs: 2700,
          invoice: {
            invoiceNumber: 'INV-102',
            poNumber: 'PO-5002',
            vendorName: 'Summit Cold Chain',
            totalAmount: 3850,
            currency: 'USD',
          },
          purchaseOrder: {
            poNumber: 'PO-5002',
            vendorName: 'Summit Cold Chain',
            expectedAmount: 3200,
            currency: 'USD',
          },
        });
      }
    }, 2700);

    res.status(200).json({
      ok: true,
      sampleId: sample.id,
      filename: sample.filename,
      objectName,
      gcsUri,
      stages: liveStagesMap.get(gcsUri) ?? createInitialStages(),
    });
    return;
  }

  try {
    const filePath = path.join(SAMPLES_DIR, sample.filename);
    const pdfBuffer = await fs.readFile(filePath);
    const uploadPrefix = simulateOutage
      ? 'gcp-outage-'
      : sample.id === 'inv-109'
        ? 'gcp-parsefail-'
        : 'gcp-';
    const uploaded = await uploadInvoicePdf(pdfBuffer, `${uploadPrefix}${sample.filename}`);
    setStageState(uploaded.gcsUri, 'gcs', 'done', 'PDF stored');
    setStageState(uploaded.gcsUri, 'eventarc', 'active', 'Eventarc');
    res.status(200).json({
      ok: true,
      sampleId: sample.id,
      filename: sample.filename,
      objectName: uploaded.name,
      gcsUri: uploaded.gcsUri,
      stages: liveStagesMap.get(uploaded.gcsUri) ?? createInitialStages(),
    });
  } catch (err) {
    console.error('[POST /reconcile-sample] Failed:', err);
    res.status(500).json({ error: (err as Error).message });
  }
});

/**
 * Poll for a completed direct GCP reconciliation result + live system stage status.
 * Reads from the local cache first and falls back to BigQuery for multi-instance safety.
 */
app.get('/reconcile-result', async (req, res) => {
  const gcsUri = typeof req.query.gcsUri === 'string' ? req.query.gcsUri.trim() : '';
  if (!gcsUri || !gcsUri.startsWith('gs://')) {
    res.status(400).json({ error: 'Valid gcsUri query parameter is required' });
    return;
  }

  const stages = liveStagesMap.get(gcsUri) ?? createInitialStages();
  const cached = directResultCache.get(gcsUri);
  if (cached) {
    res.status(200).json({ ready: true, stages, result: cached });
    return;
  }

  if (process.env.LOCAL_PREVIEW === 'true') {
    res.status(200).json({ ready: false, stages });
    return;
  }

  try {
    const fromBigQuery = await getDirectResultByGcsUri(gcsUri);
    if (fromBigQuery) {
      setStageState(gcsUri, 'gcs', 'done', 'PDF stored');
      setStageState(gcsUri, 'eventarc', 'done', 'Eventarc');
      if (fromBigQuery.status === 'provider_outage') {
        setStageState(gcsUri, 'agent_platform', 'exception', '503 Outage · No failover');
        setStageState(gcsUri, 'cloud_run', 'done', 'Failed (no failover)');
      } else if (fromBigQuery.status === 'failed') {
        setStageState(gcsUri, 'agent_platform', 'done', 'Returned untyped output');
        setStageState(gcsUri, 'cloud_run', 'warning', 'Parse error · 3 retries');
      } else {
        setStageState(gcsUri, 'cloud_run', 'done', 'Completed');
        setStageState(gcsUri, 'agent_platform', 'done', fromBigQuery.modelVersion || 'Gemini Flash');
      }
      setStageState(
        gcsUri,
        'bigquery',
        fromBigQuery.matched ? 'done' : 'warning',
        fromBigQuery.matched ? 'Auto-approved' : 'Held for manual review'
      );
      cacheDirectResult(fromBigQuery);
      res.status(200).json({
        ready: true,
        stages: liveStagesMap.get(gcsUri) ?? createInitialStages(),
        result: fromBigQuery,
      });
      return;
    }
    res.status(200).json({ ready: false, stages });
  } catch (err) {
    console.error('[GET /reconcile-result] Query error:', err);
    res.status(500).json({ error: (err as Error).message });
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
    directResultCache.clear();
    liveStagesMap.clear();
    await resetDemoTables();
    const data = await getRecentDashboardData();
    res.status(200).json({ ok: true, data });
  } catch (err) {
    console.error('[POST /reset] Error:', err);
    res.status(500).json({ error: (err as Error).message });
  }
});

/**
 * Current State UI reset endpoint: clears cached runs/stages and resets BigQuery baseline.
 */
app.post('/reset-demo', async (_req, res) => {
  try {
    directResultCache.clear();
    liveStagesMap.clear();
    if (process.env.LOCAL_PREVIEW !== 'true') {
      await resetDemoTables();
    }
    res.status(200).json({ ok: true });
  } catch (err) {
    console.error('[POST /reset-demo] Error:', err);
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

  setStageState(gcsUri, 'gcs', 'done', 'PDF stored');
  setStageState(gcsUri, 'eventarc', 'done', 'Eventarc');
  setStageState(gcsUri, 'cloud_run', 'active', 'Reading invoice PDF...');

  try {
    const signedUrl = await getSignedReadUrl(bucket, objectName);
    const pdfBuffer = await downloadPdfFromSignedUrl(signedUrl);
    const lowerObj = objectName.toLowerCase();
    const simulateOutage = lowerObj.includes('-outage-');
    const simulateParseError = !simulateOutage && lowerObj.includes('-parsefail-');
    setStageState(gcsUri, 'cloud_run', 'active', 'Waiting on Gemini...');
    setStageState(gcsUri, 'agent_platform', 'active', 'Extracting PDF...');

    const extraction = await extractInvoiceWithGemini(pdfBuffer, {
      simulateParseError,
      simulateOutage,
      onAttempt: (attempt, maxAttempts) => {
        if (attempt === 1) {
          setStageState(gcsUri, 'cloud_run', 'active', `Calling model (1/${maxAttempts})...`);
          setStageState(gcsUri, 'agent_platform', 'active', `Attempt 1/${maxAttempts}...`);
        } else {
          setStageState(gcsUri, 'cloud_run', 'active', `Retrying (${attempt}/${maxAttempts})...`);
          setStageState(gcsUri, 'agent_platform', 'active', `Retry ${attempt}/${maxAttempts}...`);
        }
      },
    });

    if (!extraction.success || !extraction.data) {
      const isParseError = extraction.errorType === 'json_parse_error';
      const isOutage = simulateOutage || extraction.errorType === 'model_error' || extraction.errorType === 'rate_limit_429';
      const retryLabel =
        extraction.retryCount > 0
          ? `Parse error · ${extraction.retryCount + 1} retries`
          : 'Parse error';
      if (isParseError) {
        setStageState(gcsUri, 'agent_platform', 'done', 'Returned untyped output');
        setStageState(gcsUri, 'cloud_run', 'warning', retryLabel);
      } else {
        setStageState(
          gcsUri,
          'agent_platform',
          'exception',
          simulateOutage ? '503 Outage · No failover' : extraction.errorType || 'Model error'
        );
        setStageState(gcsUri, 'cloud_run', 'done', 'Failed (no failover)');
      }
      setStageState(gcsUri, 'bigquery', 'active', 'Saving exception...');
      const completedAt = new Date().toISOString();
      const totalDurationMs = Date.now() - runStart;
      const invMatch = objectName.match(/INV-\d+/i);
      const fallbackInvoiceId = invMatch
        ? invMatch[0].toUpperCase()
        : simulateParseError
          ? 'INV-109'
          : objectName.split('/').pop() || runId;

      await Promise.all([
        insertExceptionRow({
          run_id: runId,
          invoice_id: fallbackInvoiceId,
          po_number: simulateParseError ? 'PO-5008' : null,
          vendor_name: simulateParseError ? 'Harborline Drayage' : null,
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

      setStageState(gcsUri, 'bigquery', 'warning', 'Held for manual review');
      console.error(`[intake] run=${runId} extraction failed: ${extraction.rawError}`);
      cacheDirectResult({
        runId,
        gcsUri,
        status: isOutage ? 'provider_outage' : 'failed',
        matched: false,
        reason: extraction.rawError || 'Extraction failed after retries',
        destination: 'finance_recon.invoice_exceptions',
        thresholdUsd: Number(process.env.APPROVAL_THRESHOLD_USD || '5000'),
        modelVersion: extraction.modelVersion,
        totalDurationMs,
        invoice: {
          invoiceNumber: fallbackInvoiceId,
          poNumber: simulateParseError ? 'PO-5008' : null,
          vendorName: simulateParseError ? 'Harborline Drayage' : null,
          totalAmount: null,
          currency: isOutage ? null : 'USD',
        },
        purchaseOrder: null,
        parseIssues: isOutage
          ? undefined
          : {
              amount: simulateParseError
                ? 'Invalid ("USD 1,950.00 (Net 30)")'
                : 'Unparseable amount',
            },
      });
      return { runId, status: 'failed', errorType: extraction.errorType };
    }

    const modelSec = (extraction.modelLatencyMs / 1000).toFixed(1);
    setStageState(gcsUri, 'agent_platform', 'done', `${modelSec}s · Gemini Flash`);
    setStageState(gcsUri, 'cloud_run', 'active', 'Reconciling...');
    setStageState(gcsUri, 'bigquery', 'active', 'Lookup PO & save...');

    const invoice = extraction.data;
    const po = await lookupPurchaseOrder(invoice.poNumber);
    const decision = reconcileInvoice(invoice, po);
    const completedAt = new Date().toISOString();
    const totalDurationMs = Date.now() - runStart;
    const thresholdUsd = Number(process.env.APPROVAL_THRESHOLD_USD || '5000');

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
      setStageState(gcsUri, 'cloud_run', 'done', 'Completed');
      setStageState(gcsUri, 'bigquery', 'done', 'Auto-approved');
      cacheDirectResult({
        runId,
        gcsUri,
        status: 'matched',
        matched: true,
        reason: decision.details,
        destination: 'finance_recon.invoice_ledger',
        thresholdUsd,
        modelVersion: extraction.modelVersion,
        totalDurationMs,
        invoice: {
          invoiceNumber: invoice.invoiceNumber,
          poNumber: invoice.poNumber,
          vendorName: invoice.vendorName,
          totalAmount: invoice.totalAmount,
          currency: invoice.currency || 'USD',
        },
        purchaseOrder: {
          poNumber: po.po_number,
          vendorName: po.vendor_name,
          expectedAmount: Number(po.expected_amount),
          currency: po.currency || 'USD',
        },
      });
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

    setStageState(gcsUri, 'cloud_run', 'done', 'Completed');
    setStageState(gcsUri, 'bigquery', 'warning', 'Held for manual review');

    cacheDirectResult({
      runId,
      gcsUri,
      status:
        decision.reason === 'po_mismatch' ||
        decision.reason === 'over_threshold' ||
        decision.reason === 'po_not_found'
          ? decision.reason
          : 'failed',
      matched: false,
      reason: decision.details,
      destination: 'finance_recon.invoice_exceptions',
      thresholdUsd,
      modelVersion: extraction.modelVersion,
      totalDurationMs,
      invoice: {
        invoiceNumber: invoice.invoiceNumber,
        poNumber: invoice.poNumber,
        vendorName: invoice.vendorName,
        totalAmount: invoice.totalAmount,
        currency: invoice.currency || 'USD',
      },
      purchaseOrder: po
        ? {
            poNumber: po.po_number,
            vendorName: po.vendor_name,
            expectedAmount: Number(po.expected_amount),
            currency: po.currency || 'USD',
          }
        : null,
    });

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

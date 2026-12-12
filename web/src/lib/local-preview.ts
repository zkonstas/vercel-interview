import crypto from 'node:crypto';
import type {
  ApprovalEvent,
  DashboardSnapshot,
  LedgerEntry,
  PurchaseOrder,
  RunTelemetry,
  WorkflowStageEvent,
} from './schemas';

export function isLocalPreview(): boolean {
  return process.env.LOCAL_PREVIEW === 'true';
}

const PREVIEW_POS: PurchaseOrder[] = [
  { po_number: 'PO-5001', vendor_name: 'Acme Freight Logistics', expected_amount: 1200, currency: 'USD' },
  { po_number: 'PO-5002', vendor_name: 'Summit Cold Chain', expected_amount: 3200, currency: 'USD' },
  { po_number: 'PO-5003', vendor_name: 'Pacific Container Corp', expected_amount: 6400, currency: 'USD' },
  { po_number: 'PO-5004', vendor_name: 'Acme Freight Logistics', expected_amount: 1200, currency: 'USD' },
  { po_number: 'PO-5006', vendor_name: 'Summit Cold Chain', expected_amount: 3200, currency: 'USD' },
  { po_number: 'PO-5007', vendor_name: 'Pacific Container Corp', expected_amount: 6400, currency: 'USD' },
  { po_number: 'PO-5008', vendor_name: 'Harborline Drayage', expected_amount: 1950, currency: 'USD' },
];

interface PreviewStreamRecord {
  events: WorkflowStageEvent[];
  done: boolean;
  listeners: Set<(ev: WorkflowStageEvent | null) => void>;
}

interface PreviewStore {
  pendingApprovals: ApprovalEvent[];
  ledger: LedgerEntry[];
  runs: RunTelemetry[];
  objectToRunId: Map<string, string>;
  streams: Map<string, PreviewStreamRecord>;
}

const globalForPreview = globalThis as unknown as { __northstarPreview?: PreviewStore };

function getStore(): PreviewStore {
  if (!globalForPreview.__northstarPreview) {
    globalForPreview.__northstarPreview = {
      pendingApprovals: [],
      ledger: [],
      runs: [],
      objectToRunId: new Map(),
      streams: new Map(),
    };
  }
  return globalForPreview.__northstarPreview;
}

function pushEvent(runId: string, event: Omit<WorkflowStageEvent, 'ts'>, close = false): void {
  const store = getStore();
  let rec = store.streams.get(runId);
  if (!rec) {
    rec = { events: [], done: false, listeners: new Set() };
    store.streams.set(runId, rec);
  }
  const full: WorkflowStageEvent = { ...event, ts: new Date().toISOString() };
  rec.events.push(full);
  for (const listener of rec.listeners) {
    listener(full);
  }
  if (close) {
    rec.done = true;
    for (const listener of rec.listeners) {
      listener(null);
    }
    rec.listeners.clear();
  }
}

export function getLocalPreviewSnapshot(): DashboardSnapshot {
  const store = getStore();
  return {
    purchaseOrders: PREVIEW_POS,
    pendingApprovals: [...store.pendingApprovals],
    ledger: [...store.ledger],
    exceptions: [],
    runs: [...store.runs],
    comparison: [],
  };
}

export function resetLocalPreview(): DashboardSnapshot {
  const store = getStore();
  store.pendingApprovals = [];
  store.ledger = [];
  store.runs = [];
  store.objectToRunId.clear();
  store.streams.clear();
  return getLocalPreviewSnapshot();
}

export function resolveLocalPreviewRunId(objectName: string): string | null {
  return getStore().objectToRunId.get(objectName) ?? null;
}

export function startLocalPreviewRun(params: {
  sampleId: string;
  filename: string;
  simulatePrimaryFailure: boolean;
}): { bucket: string; name: string; objectName: string; gcsUri: string } {
  const store = getStore();
  const objectName = `invoices/${Date.now()}-${params.filename}`;
  const gcsUri = `gs://local-preview/${objectName}`;
  const runId = `wrun_preview_${crypto.randomBytes(6).toString('hex')}`;

  store.objectToRunId.set(objectName, runId);
  store.streams.set(runId, { events: [], done: false, listeners: new Set() });

  const model = params.simulatePrimaryFailure ? 'openai/gpt-5-mini' : 'google/gemini-3.5-flash';
  const provider = params.simulatePrimaryFailure ? 'openai' : 'vertex';
  const fallbackUsed = params.simulatePrimaryFailure;

  const specs: Record<
    string,
    {
      invoiceId: string;
      poNumber: string;
      vendorName: string;
      invoiceAmount: number;
      poAmount: number | null;
      approved: boolean;
      reason: string;
      details: string;
    }
  > = {
    'inv-101': {
      invoiceId: 'INV-101',
      poNumber: 'PO-5001',
      vendorName: 'Acme Freight Logistics',
      invoiceAmount: 1200,
      poAmount: 1200,
      approved: true,
      reason: 'auto_approved',
      details: 'Exact match against PO-5001 within auto-approval limit',
    },
    'inv-103': {
      invoiceId: 'INV-103',
      poNumber: 'PO-5003',
      vendorName: 'Pacific Container Corp',
      invoiceAmount: 6400,
      poAmount: 6400,
      approved: false,
      reason: 'over_threshold',
      details: 'Amount $6,400.00 exceeds $5,000.00 auto-approval limit',
    },
    'inv-102': {
      invoiceId: 'INV-102',
      poNumber: 'PO-5002',
      vendorName: 'Summit Cold Chain',
      invoiceAmount: 3850,
      poAmount: 3200,
      approved: false,
      reason: 'po_mismatch',
      details: 'Billed $3,850.00 vs PO-5002 expected $3,200.00 ($650.00 difference)',
    },
    'inv-109': {
      invoiceId: 'INV-109',
      poNumber: 'PO-5008',
      vendorName: 'Harborline Drayage',
      invoiceAmount: 1950,
      poAmount: 1950,
      approved: true,
      reason: 'auto_approved',
      details: 'Exact match against PO-5008 within auto-approval limit',
    },
  };

  const spec = specs[params.sampleId] ?? specs['inv-101'];

  setTimeout(() => {
    pushEvent(runId, {
      type: 'intake_started',
      runId,
      detail: `Signed URL received for ${objectName}`,
    });
  }, 350);

  setTimeout(() => {
    pushEvent(runId, {
      type: 'ai_started',
      runId,
      model,
      fallbackUsed,
      detail: fallbackUsed ? `Failing over to ${model}` : `Extracting via ${model}`,
    });
  }, 850);

  setTimeout(() => {
    pushEvent(runId, {
      type: 'po_tool_called',
      runId,
      poNumber: spec.poNumber,
      detail: `AI SDK tool lookupPurchaseOrder(${spec.poNumber})`,
    });
  }, 1550);

  setTimeout(() => {
    pushEvent(runId, {
      type: 'ai_completed',
      runId,
      invoiceId: spec.invoiceId,
      poNumber: spec.poNumber,
      vendorName: spec.vendorName,
      invoiceAmount: spec.invoiceAmount,
      poAmount: spec.poAmount,
      model,
      provider,
      fallbackUsed,
      latencyMs: 1400,
      costUsd: fallbackUsed ? 0.0011 : 0,
      detail: `Extracted ${spec.invoiceId}`,
    });
  }, 2200);

  if (spec.approved) {
    setTimeout(() => {
      pushEvent(runId, {
        type: 'bigquery_committing',
        runId,
        invoiceId: spec.invoiceId,
        status: 'auto_approved',
        detail: 'Writing auto_approved to BigQuery',
      });
    }, 2600);

    setTimeout(() => {
      const now = new Date().toISOString();
      store.ledger.unshift({
        run_id: runId,
        invoice_id: spec.invoiceId,
        po_number: spec.poNumber,
        vendor_name: spec.vendorName,
        invoice_amount: spec.invoiceAmount,
        po_amount: spec.poAmount ?? 0,
        status: 'auto_approved',
        gcs_uri: gcsUri,
        approved_by: 'vercel_workflow_auto',
        processed_at: now,
      });
      store.runs.unshift({
        run_id: runId,
        invoice_id: spec.invoiceId,
        po_number: spec.poNumber,
        gcs_uri: gcsUri,
        pipeline_source: 'vercel_workflow',
        status: 'auto_approved',
        total_duration_ms: 2950,
        model_latency_ms: 1400,
        human_wait_ms: null,
        model_provider: provider,
        model_version: model,
        fallback_used: fallbackUsed,
        input_tokens: 2260,
        output_tokens: 590,
        estimated_cost_usd: fallbackUsed ? 0.0011 : 0,
        retry_count: 0,
        error_type: null,
        created_at: now,
        completed_at: now,
      });
      pushEvent(
        runId,
        {
          type: 'completed',
          runId,
          invoiceId: spec.invoiceId,
          poNumber: spec.poNumber,
          model,
          provider,
          fallbackUsed,
          latencyMs: 1400,
          costUsd: fallbackUsed ? 0.0011 : 0,
          status: 'auto_approved',
          detail: `Committed ${spec.invoiceId}`,
        },
        true
      );
    }, 3000);
  } else {
    setTimeout(() => {
      const now = new Date().toISOString();
      store.pendingApprovals.unshift({
        run_id: runId,
        hook_token: `invoice:${runId}`,
        event_type: 'paused',
        invoice_id: spec.invoiceId,
        po_number: spec.poNumber,
        vendor_name: spec.vendorName,
        invoice_amount: spec.invoiceAmount,
        po_amount: spec.poAmount,
        reason: spec.reason,
        details: spec.details,
        gcs_uri: gcsUri,
        model_used: model,
        fallback_used: fallbackUsed,
        cost_usd: fallbackUsed ? 0.0011 : 0,
        reviewer: null,
        review_note: null,
        created_at: now,
      });
      pushEvent(runId, {
        type: 'paused_for_human',
        runId,
        invoiceId: spec.invoiceId,
        poNumber: spec.poNumber,
        invoiceAmount: spec.invoiceAmount,
        poAmount: spec.poAmount,
        model,
        fallbackUsed,
        costUsd: fallbackUsed ? 0.0011 : 0,
        reason: spec.reason,
        detail: spec.details,
      });
    }, 2600);
  }

  return { bucket: 'local-preview', name: objectName, objectName, gcsUri };
}

export function resumeLocalPreviewApproval(params: {
  hookToken: string;
  approved: boolean;
  reviewer: string;
}): { ok: boolean; runId?: string; error?: string } {
  const store = getStore();
  const idx = store.pendingApprovals.findIndex((p) => p.hook_token === params.hookToken);
  if (idx === -1) {
    return { ok: false, error: 'Pending approval not found' };
  }
  const item = store.pendingApprovals[idx];
  store.pendingApprovals.splice(idx, 1);

  const finalStatus = params.approved ? 'approved_by_human' : 'rejected';
  const runId = item.run_id;

  pushEvent(runId, {
    type: 'human_resumed',
    runId,
    invoiceId: item.invoice_id,
    reviewer: params.reviewer || 'Finance Ops',
    status: finalStatus,
    detail: `${params.approved ? 'Approved' : 'Rejected'} by ${params.reviewer || 'Finance Ops'}`,
  });

  setTimeout(() => {
    pushEvent(runId, {
      type: 'bigquery_committing',
      runId,
      invoiceId: item.invoice_id,
      status: finalStatus,
      detail: `Writing ${finalStatus} to BigQuery`,
    });
  }, 450);

  setTimeout(() => {
    const now = new Date().toISOString();
    if (params.approved) {
      store.ledger.unshift({
        run_id: runId,
        invoice_id: item.invoice_id,
        po_number: item.po_number || '',
        vendor_name: item.vendor_name || '',
        invoice_amount: item.invoice_amount ?? 0,
        po_amount: item.po_amount ?? 0,
        status: 'approved_by_human',
        gcs_uri: item.gcs_uri,
        approved_by: params.reviewer || 'Finance Ops',
        processed_at: now,
      });
    }
    store.runs.unshift({
      run_id: runId,
      invoice_id: item.invoice_id,
      po_number: item.po_number,
      gcs_uri: item.gcs_uri,
      pipeline_source: 'vercel_workflow',
      status: finalStatus,
      total_duration_ms: 8200,
      model_latency_ms: 1400,
      human_wait_ms: 4800,
      model_provider: item.fallback_used ? 'openai' : 'vertex',
      model_version: item.model_used || 'google/gemini-3.5-flash',
      fallback_used: Boolean(item.fallback_used),
      input_tokens: 2260,
      output_tokens: 590,
      estimated_cost_usd: item.cost_usd ?? 0,
      retry_count: 0,
      error_type: params.approved ? null : item.reason,
      created_at: item.created_at,
      completed_at: now,
    });
    pushEvent(
      runId,
      {
        type: 'completed',
        runId,
        invoiceId: item.invoice_id,
        poNumber: item.po_number ?? undefined,
        model: item.model_used ?? undefined,
        fallbackUsed: Boolean(item.fallback_used),
        latencyMs: 1400,
        costUsd: item.cost_usd ?? 0,
        status: finalStatus,
        detail: params.approved ? 'Committed to BigQuery' : 'Rejected and closed',
      },
      true
    );
  }, 950);

  return { ok: true, runId };
}

export function createLocalPreviewStreamResponse(runId: string): Response {
  const store = getStore();
  const rec = store.streams.get(runId);
  if (!rec) {
    return Response.json({ error: 'Workflow run not found' }, { status: 404 });
  }

  const encoder = new TextEncoder();
  let listenerRef: ((ev: WorkflowStageEvent | null) => void) | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const ev of rec.events) {
        controller.enqueue(encoder.encode(`${JSON.stringify(ev)}\n`));
      }
      if (rec.done) {
        controller.close();
        return;
      }
      listenerRef = (ev) => {
        try {
          if (ev === null) {
            controller.close();
          } else {
            controller.enqueue(encoder.encode(`${JSON.stringify(ev)}\n`));
          }
        } catch {
          // Ignore closed controller
        }
      };
      rec.listeners.add(listenerRef);
    },
    cancel() {
      if (listenerRef) {
        rec.listeners.delete(listenerRef);
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

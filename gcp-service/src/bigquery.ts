import { BigQuery } from '@google-cloud/bigquery';

const bigquery = new BigQuery();

function getDataset(): string {
  return process.env.BQ_DATASET || 'finance_recon';
}

function getLocation(): string {
  return process.env.GCP_REGION || 'us-central1';
}

export interface PurchaseOrderRow {
  po_number: string;
  vendor_name: string;
  expected_amount: number;
  currency: string;
}

export interface LedgerRow {
  run_id: string;
  invoice_id: string;
  po_number: string;
  vendor_name: string;
  invoice_amount: number;
  po_amount: number;
  status: string;
  gcs_uri: string;
  approved_by: string;
  processed_at: string;
}

export interface ExceptionRow {
  run_id: string;
  invoice_id: string;
  po_number: string | null;
  vendor_name: string | null;
  invoice_amount: number | null;
  po_amount: number | null;
  exception_reason: string;
  raw_error: string | null;
  gcs_uri: string;
  created_at: string;
}

export interface RunTelemetryRow {
  run_id: string;
  invoice_id: string;
  po_number: string | null;
  gcs_uri: string;
  pipeline_source: 'gcp_direct' | 'vercel_workflow';
  status: string;
  total_duration_ms: number;
  model_latency_ms: number;
  human_wait_ms: number | null;
  model_provider: string;
  model_version: string;
  fallback_used: boolean;
  input_tokens: number;
  output_tokens: number;
  estimated_cost_usd: number;
  retry_count: number;
  error_type: string | null;
  created_at: string;
  completed_at: string;
}

export interface ApprovalEventRow {
  run_id: string;
  hook_token: string;
  event_type: 'paused' | 'approved' | 'rejected' | 'cancelled';
  invoice_id: string;
  po_number: string | null;
  vendor_name: string | null;
  invoice_amount: number | null;
  po_amount: number | null;
  reason: string;
  details: string | null;
  gcs_uri: string;
  model_used: string | null;
  fallback_used: boolean | null;
  cost_usd: number | null;
  reviewer: string | null;
  review_note: string | null;
  created_at: string;
}

export interface ComparisonRow {
  pipeline_source: string;
  runs: number;
  auto_approved: number;
  human_approved: number;
  rejected: number;
  exceptions_dead_end: number;
  avg_total_ms: number;
  avg_model_wait_ms: number;
  avg_human_wait_ms: number | null;
  failovers: number;
  total_cost_usd: number;
}

export async function lookupPurchaseOrder(
  poNumber: string
): Promise<PurchaseOrderRow | null> {
  const dataset = getDataset();
  const [rows] = await bigquery.query({
    query: `
      SELECT po_number, vendor_name, expected_amount, currency
      FROM \`${dataset}.purchase_orders\`
      WHERE po_number = @poNumber
      LIMIT 1
    `,
    params: { poNumber },
    location: getLocation(),
  });

  if (!rows.length) {
    return null;
  }
  return rows[0] as PurchaseOrderRow;
}

export async function insertLedgerRow(row: LedgerRow): Promise<void> {
  const dataset = getDataset();
  await bigquery.query({
    query: `
      INSERT INTO \`${dataset}.invoice_ledger\`
        (run_id, invoice_id, po_number, vendor_name, invoice_amount, po_amount, status, gcs_uri, approved_by, processed_at)
      VALUES
        (@run_id, @invoice_id, @po_number, @vendor_name, @invoice_amount, @po_amount, @status, @gcs_uri, @approved_by, TIMESTAMP(@processed_at))
    `,
    params: {
      run_id: row.run_id,
      invoice_id: row.invoice_id,
      po_number: row.po_number,
      vendor_name: row.vendor_name,
      invoice_amount: row.invoice_amount,
      po_amount: row.po_amount,
      status: row.status,
      gcs_uri: row.gcs_uri,
      approved_by: row.approved_by,
      processed_at: row.processed_at,
    },
    types: {
      run_id: 'STRING',
      invoice_id: 'STRING',
      po_number: 'STRING',
      vendor_name: 'STRING',
      invoice_amount: 'FLOAT64',
      po_amount: 'FLOAT64',
      status: 'STRING',
      gcs_uri: 'STRING',
      approved_by: 'STRING',
      processed_at: 'STRING',
    },
    location: getLocation(),
  });
}

export async function insertExceptionRow(row: ExceptionRow): Promise<void> {
  const dataset = getDataset();
  await bigquery.query({
    query: `
      INSERT INTO \`${dataset}.invoice_exceptions\`
        (run_id, invoice_id, po_number, vendor_name, invoice_amount, po_amount, exception_reason, raw_error, gcs_uri, created_at)
      VALUES
        (@run_id, @invoice_id, @po_number, @vendor_name, @invoice_amount, @po_amount, @exception_reason, @raw_error, @gcs_uri, TIMESTAMP(@created_at))
    `,
    params: {
      run_id: row.run_id,
      invoice_id: row.invoice_id,
      po_number: row.po_number,
      vendor_name: row.vendor_name,
      invoice_amount: row.invoice_amount,
      po_amount: row.po_amount,
      exception_reason: row.exception_reason,
      raw_error: row.raw_error,
      gcs_uri: row.gcs_uri,
      created_at: row.created_at,
    },
    types: {
      run_id: 'STRING',
      invoice_id: 'STRING',
      po_number: 'STRING',
      vendor_name: 'STRING',
      invoice_amount: 'FLOAT64',
      po_amount: 'FLOAT64',
      exception_reason: 'STRING',
      raw_error: 'STRING',
      gcs_uri: 'STRING',
      created_at: 'STRING',
    },
    location: getLocation(),
  });
}

export async function insertRunRow(row: RunTelemetryRow): Promise<void> {
  const dataset = getDataset();
  await bigquery.query({
    query: `
      INSERT INTO \`${dataset}.invoice_runs\`
        (run_id, invoice_id, po_number, gcs_uri, pipeline_source, status, total_duration_ms, model_latency_ms, human_wait_ms, model_provider, model_version, fallback_used, input_tokens, output_tokens, estimated_cost_usd, retry_count, error_type, created_at, completed_at)
      VALUES
        (@run_id, @invoice_id, @po_number, @gcs_uri, @pipeline_source, @status, @total_duration_ms, @model_latency_ms, @human_wait_ms, @model_provider, @model_version, @fallback_used, @input_tokens, @output_tokens, @estimated_cost_usd, @retry_count, @error_type, TIMESTAMP(@created_at), TIMESTAMP(@completed_at))
    `,
    params: {
      run_id: row.run_id,
      invoice_id: row.invoice_id,
      po_number: row.po_number,
      gcs_uri: row.gcs_uri,
      pipeline_source: row.pipeline_source,
      status: row.status,
      total_duration_ms: Math.round(row.total_duration_ms),
      model_latency_ms: Math.round(row.model_latency_ms),
      human_wait_ms: row.human_wait_ms === null ? null : Math.round(row.human_wait_ms),
      model_provider: row.model_provider,
      model_version: row.model_version,
      fallback_used: row.fallback_used,
      input_tokens: Math.round(row.input_tokens),
      output_tokens: Math.round(row.output_tokens),
      estimated_cost_usd: row.estimated_cost_usd,
      retry_count: Math.round(row.retry_count),
      error_type: row.error_type,
      created_at: row.created_at,
      completed_at: row.completed_at,
    },
    types: {
      run_id: 'STRING',
      invoice_id: 'STRING',
      po_number: 'STRING',
      gcs_uri: 'STRING',
      pipeline_source: 'STRING',
      status: 'STRING',
      total_duration_ms: 'INT64',
      model_latency_ms: 'INT64',
      human_wait_ms: 'INT64',
      model_provider: 'STRING',
      model_version: 'STRING',
      fallback_used: 'BOOL',
      input_tokens: 'INT64',
      output_tokens: 'INT64',
      estimated_cost_usd: 'FLOAT64',
      retry_count: 'INT64',
      error_type: 'STRING',
      created_at: 'STRING',
      completed_at: 'STRING',
    },
    location: getLocation(),
  });
}

export async function insertApprovalEventRow(row: ApprovalEventRow): Promise<void> {
  const dataset = getDataset();
  await bigquery.query({
    query: `
      INSERT INTO \`${dataset}.approval_events\`
        (run_id, hook_token, event_type, invoice_id, po_number, vendor_name, invoice_amount, po_amount, reason, details, gcs_uri, model_used, fallback_used, cost_usd, reviewer, review_note, created_at)
      VALUES
        (@run_id, @hook_token, @event_type, @invoice_id, @po_number, @vendor_name, @invoice_amount, @po_amount, @reason, @details, @gcs_uri, @model_used, @fallback_used, @cost_usd, @reviewer, @review_note, TIMESTAMP(@created_at))
    `,
    params: {
      run_id: row.run_id,
      hook_token: row.hook_token,
      event_type: row.event_type,
      invoice_id: row.invoice_id,
      po_number: row.po_number,
      vendor_name: row.vendor_name,
      invoice_amount: row.invoice_amount,
      po_amount: row.po_amount,
      reason: row.reason,
      details: row.details,
      gcs_uri: row.gcs_uri,
      model_used: row.model_used,
      fallback_used: row.fallback_used,
      cost_usd: row.cost_usd,
      reviewer: row.reviewer,
      review_note: row.review_note,
      created_at: row.created_at,
    },
    types: {
      run_id: 'STRING',
      hook_token: 'STRING',
      event_type: 'STRING',
      invoice_id: 'STRING',
      po_number: 'STRING',
      vendor_name: 'STRING',
      invoice_amount: 'FLOAT64',
      po_amount: 'FLOAT64',
      reason: 'STRING',
      details: 'STRING',
      gcs_uri: 'STRING',
      model_used: 'STRING',
      fallback_used: 'BOOL',
      cost_usd: 'FLOAT64',
      reviewer: 'STRING',
      review_note: 'STRING',
      created_at: 'STRING',
    },
    location: getLocation(),
  });
}

export async function getRecentDashboardData(): Promise<{
  purchaseOrders: PurchaseOrderRow[];
  pendingApprovals: ApprovalEventRow[];
  ledger: LedgerRow[];
  exceptions: ExceptionRow[];
  runs: RunTelemetryRow[];
  comparison: ComparisonRow[];
}> {
  const dataset = getDataset();
  const location = getLocation();

  const [[purchaseOrders], [pendingApprovals], [ledger], [exceptions], [runs], [comparison]] =
    await Promise.all([
      bigquery.query({
        query: `SELECT po_number, vendor_name, expected_amount, currency FROM \`${dataset}.purchase_orders\` ORDER BY po_number ASC LIMIT 25`,
        location,
      }),
      bigquery.query({
        query: `
          SELECT
            run_id, hook_token, event_type, invoice_id, po_number, vendor_name,
            invoice_amount, po_amount, reason, details, gcs_uri, model_used,
            fallback_used, cost_usd, reviewer, review_note,
            CAST(created_at AS STRING) AS created_at
          FROM \`${dataset}.approval_events\`
          QUALIFY ROW_NUMBER() OVER (PARTITION BY run_id ORDER BY created_at DESC) = 1
          ORDER BY created_at DESC
          LIMIT 30
        `,
        location,
      }),
      bigquery.query({
        query: `SELECT run_id, invoice_id, po_number, vendor_name, invoice_amount, po_amount, status, gcs_uri, approved_by, CAST(processed_at AS STRING) AS processed_at FROM \`${dataset}.invoice_ledger\` ORDER BY processed_at DESC LIMIT 30`,
        location,
      }),
      bigquery.query({
        query: `SELECT run_id, invoice_id, po_number, vendor_name, invoice_amount, po_amount, exception_reason, raw_error, gcs_uri, CAST(created_at AS STRING) AS created_at FROM \`${dataset}.invoice_exceptions\` ORDER BY created_at DESC LIMIT 20`,
        location,
      }),
      bigquery.query({
        query: `SELECT run_id, invoice_id, po_number, gcs_uri, pipeline_source, status, total_duration_ms, model_latency_ms, human_wait_ms, model_provider, model_version, fallback_used, input_tokens, output_tokens, estimated_cost_usd, retry_count, error_type, CAST(created_at AS STRING) AS created_at, CAST(completed_at AS STRING) AS completed_at FROM \`${dataset}.invoice_runs\` ORDER BY created_at DESC LIMIT 30`,
        location,
      }),
      bigquery.query({
        query: `
          SELECT
            pipeline_source,
            COUNT(*) AS runs,
            COUNTIF(status = 'auto_approved') AS auto_approved,
            COUNTIF(status = 'approved_by_human') AS human_approved,
            COUNTIF(status = 'rejected') AS rejected,
            COUNTIF(status = 'exception_manual') AS exceptions_dead_end,
            CAST(ROUND(AVG(total_duration_ms)) AS INT64) AS avg_total_ms,
            CAST(ROUND(AVG(model_latency_ms)) AS INT64) AS avg_model_wait_ms,
            CAST(ROUND(AVG(human_wait_ms)) AS INT64) AS avg_human_wait_ms,
            COUNTIF(fallback_used) AS failovers,
            ROUND(SUM(estimated_cost_usd), 6) AS total_cost_usd
          FROM \`${dataset}.invoice_runs\`
          GROUP BY pipeline_source
          ORDER BY pipeline_source ASC
        `,
        location,
      }),
    ]);

  const onlyPaused = (pendingApprovals as ApprovalEventRow[]).filter(
    (row) => row.event_type === 'paused'
  );

  return {
    purchaseOrders: purchaseOrders as PurchaseOrderRow[],
    pendingApprovals: onlyPaused,
    ledger: ledger as LedgerRow[],
    exceptions: exceptions as ExceptionRow[],
    runs: runs as RunTelemetryRow[],
    comparison: comparison as ComparisonRow[],
  };
}

/**
 * Stateless demo reset: appends closing 'cancelled' events to `approval_events`
 * for any currently paused workflows without truncating or deleting any BigQuery
 * tables (all audit rows remain strictly append-only).
 */
export async function closeOpenApprovalEvents(): Promise<void> {
  const dataset = getDataset();
  const location = getLocation();

  await bigquery.query({
    query: `
      INSERT INTO \`${dataset}.approval_events\`
        (run_id, hook_token, event_type, invoice_id, po_number, vendor_name, invoice_amount, po_amount, reason, details, gcs_uri, model_used, fallback_used, cost_usd, reviewer, review_note, created_at)
      SELECT
        run_id,
        hook_token,
        'cancelled' AS event_type,
        invoice_id,
        po_number,
        vendor_name,
        invoice_amount,
        po_amount,
        reason,
        details,
        gcs_uri,
        model_used,
        fallback_used,
        cost_usd,
        'Demo Reset' AS reviewer,
        'Closed by Reset demo' AS review_note,
        CURRENT_TIMESTAMP() AS created_at
      FROM (
        SELECT *
        FROM \`${dataset}.approval_events\`
        QUALIFY ROW_NUMBER() OVER (PARTITION BY run_id ORDER BY created_at DESC) = 1
      )
      WHERE event_type = 'paused'
    `,
    location,
  });
}

export interface DirectReconciliationResult {
  runId: string;
  gcsUri: string;
  status: 'matched' | 'po_mismatch' | 'over_threshold' | 'po_not_found' | 'provider_outage' | 'failed';
  matched: boolean;
  reason: string;
  destination: string;
  thresholdUsd: number;
  modelVersion: string | null;
  totalDurationMs: number | null;
  invoice: {
    invoiceNumber: string | null;
    poNumber: string | null;
    vendorName: string | null;
    totalAmount: number | null;
    currency: string | null;
  };
  purchaseOrder: {
    poNumber: string;
    vendorName: string;
    expectedAmount: number;
    currency: string;
  } | null;
  parseIssues?: {
    poRef?: string;
    amount?: string;
  };
}

/**
 * Multi-instance fallback for polling direct GCP reconciliation results by gcs_uri.
 */
export async function getDirectResultByGcsUri(
  gcsUri: string
): Promise<DirectReconciliationResult | null> {
  const dataset = getDataset();
  const location = getLocation();
  const thresholdUsd = Number(process.env.APPROVAL_THRESHOLD_USD || '5000');

  const [[ledgerRows], [exceptionRows], [runRows]] = await Promise.all([
    bigquery.query({
      query: `
        SELECT run_id, invoice_id, po_number, vendor_name, invoice_amount, po_amount, status, gcs_uri
        FROM \`${dataset}.invoice_ledger\`
        WHERE gcs_uri = @gcsUri
        ORDER BY processed_at DESC
        LIMIT 1
      `,
      params: { gcsUri },
      location,
    }),
    bigquery.query({
      query: `
        SELECT run_id, invoice_id, po_number, vendor_name, invoice_amount, po_amount, exception_reason, raw_error, gcs_uri
        FROM \`${dataset}.invoice_exceptions\`
        WHERE gcs_uri = @gcsUri
        ORDER BY created_at DESC
        LIMIT 1
      `,
      params: { gcsUri },
      location,
    }),
    bigquery.query({
      query: `
        SELECT run_id, model_version, total_duration_ms
        FROM \`${dataset}.invoice_runs\`
        WHERE gcs_uri = @gcsUri AND pipeline_source = 'gcp_direct'
        ORDER BY created_at DESC
        LIMIT 1
      `,
      params: { gcsUri },
      location,
    }),
  ]);

  const runRow = (runRows[0] as { run_id?: string; model_version?: string; total_duration_ms?: number } | undefined);
  const ledgerRow = ledgerRows[0] as LedgerRow | undefined;
  const excRow = exceptionRows[0] as ExceptionRow | undefined;

  if (!ledgerRow && !excRow) {
    return null;
  }

  const poNumber = ledgerRow?.po_number ?? excRow?.po_number ?? null;
  const po = poNumber ? await lookupPurchaseOrder(poNumber) : null;

  if (ledgerRow) {
    return {
      runId: ledgerRow.run_id,
      gcsUri,
      status: 'matched',
      matched: true,
      reason: `Exact match against ${ledgerRow.po_number} within the $${thresholdUsd.toLocaleString('en-US')} auto-approval limit.`,
      destination: 'finance_recon.invoice_ledger',
      thresholdUsd,
      modelVersion: runRow?.model_version ?? null,
      totalDurationMs: runRow?.total_duration_ms ?? null,
      invoice: {
        invoiceNumber: ledgerRow.invoice_id,
        poNumber: ledgerRow.po_number,
        vendorName: ledgerRow.vendor_name,
        totalAmount: Number(ledgerRow.invoice_amount),
        currency: po?.currency ?? 'USD',
      },
      purchaseOrder: po
        ? {
            poNumber: po.po_number,
            vendorName: po.vendor_name,
            expectedAmount: Number(po.expected_amount),
            currency: po.currency,
          }
        : {
            poNumber: ledgerRow.po_number,
            vendorName: ledgerRow.vendor_name,
            expectedAmount: Number(ledgerRow.po_amount),
            currency: 'USD',
          },
    };
  }

  const reasonCode = excRow!.exception_reason;
  const normalizedStatus: DirectReconciliationResult['status'] =
    reasonCode === 'po_mismatch' ||
    reasonCode === 'over_threshold' ||
    reasonCode === 'po_not_found'
      ? reasonCode
      : reasonCode === 'model_error' || reasonCode === 'rate_limit_429'
        ? 'provider_outage'
        : 'failed';

  return {
    runId: excRow!.run_id,
    gcsUri,
    status: normalizedStatus,
    matched: false,
    reason: excRow!.raw_error || reasonCode,
    destination: 'finance_recon.invoice_exceptions',
    thresholdUsd,
    modelVersion: runRow?.model_version ?? null,
    totalDurationMs: runRow?.total_duration_ms ?? null,
    invoice: {
      invoiceNumber: excRow!.invoice_id,
      poNumber: excRow!.po_number,
      vendorName: excRow!.vendor_name,
      totalAmount: excRow!.invoice_amount !== null ? Number(excRow!.invoice_amount) : null,
      currency: normalizedStatus === 'provider_outage' ? null : (po?.currency ?? 'USD'),
    },
    purchaseOrder:
      normalizedStatus === 'failed' || normalizedStatus === 'provider_outage'
        ? null
        : po
          ? {
              poNumber: po.po_number,
              vendorName: po.vendor_name,
              expectedAmount: Number(po.expected_amount),
              currency: po.currency,
            }
          : null,
    parseIssues:
      normalizedStatus === 'failed'
        ? {
            amount: 'Invalid ("USD 1,950.00 (Net 30)")',
          }
        : undefined,
  };
}

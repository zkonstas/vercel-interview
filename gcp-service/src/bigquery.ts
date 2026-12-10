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
  event_type: 'paused' | 'approved' | 'rejected';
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
  await bigquery.dataset(getDataset()).table('invoice_ledger').insert([row]);
}

export async function insertExceptionRow(row: ExceptionRow): Promise<void> {
  await bigquery.dataset(getDataset()).table('invoice_exceptions').insert([row]);
}

export async function insertRunRow(row: RunTelemetryRow): Promise<void> {
  await bigquery.dataset(getDataset()).table('invoice_runs').insert([row]);
}

export async function insertApprovalEventRow(row: ApprovalEventRow): Promise<void> {
  await bigquery.dataset(getDataset()).table('approval_events').insert([row]);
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
 * Resets BigQuery tables back to the pristine Part 1 baseline (INV-101, INV-102, INV-103)
 * while preserving the 6 Purchase Orders (PO-5001..PO-5004, PO-5006, PO-5007).
 * Uses CREATE OR REPLACE TABLE so reset works immediately even when streaming buffers are warm.
 */
export async function resetDemoTables(): Promise<void> {
  const dataset = getDataset();
  const location = getLocation();

  await Promise.all([
    bigquery.query({
      query: `
        CREATE OR REPLACE TABLE \`${dataset}.invoice_runs\` AS
        SELECT * FROM \`${dataset}.invoice_runs\`
        WHERE pipeline_source = 'gcp_direct' AND invoice_id IN ('INV-101', 'INV-102', 'INV-103')
      `,
      location,
    }),
    bigquery.query({
      query: `
        CREATE OR REPLACE TABLE \`${dataset}.invoice_ledger\` AS
        SELECT * FROM \`${dataset}.invoice_ledger\`
        WHERE invoice_id = 'INV-101'
      `,
      location,
    }),
    bigquery.query({
      query: `
        CREATE OR REPLACE TABLE \`${dataset}.invoice_exceptions\` AS
        SELECT * FROM \`${dataset}.invoice_exceptions\`
        WHERE invoice_id IN ('INV-102', 'INV-103')
      `,
      location,
    }),
    bigquery.query({
      query: `
        CREATE OR REPLACE TABLE \`${dataset}.approval_events\` (
          run_id STRING NOT NULL,
          hook_token STRING NOT NULL,
          event_type STRING NOT NULL,
          invoice_id STRING NOT NULL,
          po_number STRING,
          vendor_name STRING,
          invoice_amount FLOAT64,
          po_amount FLOAT64,
          reason STRING NOT NULL,
          details STRING,
          gcs_uri STRING NOT NULL,
          model_used STRING,
          fallback_used BOOL,
          cost_usd FLOAT64,
          reviewer STRING,
          review_note STRING,
          created_at TIMESTAMP NOT NULL
        )
      `,
      location,
    }),
  ]);
}

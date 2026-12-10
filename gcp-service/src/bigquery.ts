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

export async function getRecentDashboardData(): Promise<{
  purchaseOrders: PurchaseOrderRow[];
  ledger: LedgerRow[];
  exceptions: ExceptionRow[];
  runs: RunTelemetryRow[];
}> {
  const dataset = getDataset();
  const location = getLocation();

  const [[purchaseOrders], [ledger], [exceptions], [runs]] = await Promise.all([
    bigquery.query({
      query: `SELECT po_number, vendor_name, expected_amount, currency FROM \`${dataset}.purchase_orders\` ORDER BY po_number ASC LIMIT 20`,
      location,
    }),
    bigquery.query({
      query: `SELECT run_id, invoice_id, po_number, vendor_name, invoice_amount, po_amount, status, gcs_uri, approved_by, CAST(processed_at AS STRING) AS processed_at FROM \`${dataset}.invoice_ledger\` ORDER BY processed_at DESC LIMIT 20`,
      location,
    }),
    bigquery.query({
      query: `SELECT run_id, invoice_id, po_number, vendor_name, invoice_amount, po_amount, exception_reason, raw_error, gcs_uri, CAST(created_at AS STRING) AS created_at FROM \`${dataset}.invoice_exceptions\` ORDER BY created_at DESC LIMIT 20`,
      location,
    }),
    bigquery.query({
      query: `SELECT run_id, invoice_id, po_number, gcs_uri, pipeline_source, status, total_duration_ms, model_latency_ms, human_wait_ms, model_provider, model_version, fallback_used, input_tokens, output_tokens, estimated_cost_usd, retry_count, error_type, CAST(created_at AS STRING) AS created_at, CAST(completed_at AS STRING) AS completed_at FROM \`${dataset}.invoice_runs\` ORDER BY created_at DESC LIMIT 20`,
      location,
    }),
  ]);

  return {
    purchaseOrders: purchaseOrders as PurchaseOrderRow[],
    ledger: ledger as LedgerRow[],
    exceptions: exceptions as ExceptionRow[],
    runs: runs as RunTelemetryRow[],
  };
}

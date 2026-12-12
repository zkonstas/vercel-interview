import { z } from 'zod';

export const InvoiceLineItemSchema = z.object({
  description: z.string(),
  quantity: z.number(),
  unitPrice: z.number(),
  amount: z.number(),
});

/**
 * Single provider-agnostic Zod schema enforced by Vercel AI SDK Output.object().
 * Replaces hand-written JSON.parse() and manual field checks from Part 1, and works
 * identically whether AI Gateway routes to Google Gemini or fails over to Anthropic Claude.
 */
export const InvoiceSchema = z.object({
  invoiceNumber: z.string().describe('Invoice identifier such as INV-101'),
  vendorName: z.string().describe('Vendor / supplier legal name'),
  poNumber: z.string().describe('Purchase Order reference such as PO-5001'),
  totalAmount: z
    .number()
    .describe('Final numeric USD total due as a pure number without currency text, words, or payment terms'),
  currency: z.string().describe('3-letter currency code, e.g. USD'),
  lineItems: z.array(InvoiceLineItemSchema),
});

export type ExtractedInvoice = z.infer<typeof InvoiceSchema>;

export interface PurchaseOrder {
  po_number: string;
  vendor_name: string;
  expected_amount: number;
  currency: string;
}

export interface ApprovalEvent {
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

export interface LedgerEntry {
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

export interface ExceptionEntry {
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

export interface RunTelemetry {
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

export interface PipelineComparison {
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

export interface WorkflowStageEvent {
  type:
    | 'intake_started'
    | 'ai_started'
    | 'po_tool_called'
    | 'ai_completed'
    | 'paused_for_human'
    | 'human_resumed'
    | 'bigquery_committing'
    | 'completed';
  runId: string;
  ts: string;
  invoiceId?: string;
  poNumber?: string;
  vendorName?: string;
  invoiceAmount?: number;
  poAmount?: number | null;
  model?: string;
  provider?: string;
  fallbackUsed?: boolean;
  latencyMs?: number;
  costUsd?: number;
  reason?: string;
  reviewer?: string;
  status?: string;
  detail?: string;
}

export interface DashboardSnapshot {
  purchaseOrders: PurchaseOrder[];
  pendingApprovals: ApprovalEvent[];
  ledger: LedgerEntry[];
  exceptions: ExceptionEntry[];
  runs: RunTelemetry[];
  comparison: PipelineComparison[];
}

export interface ActiveFlight {
  kind: 'uploading' | 'resuming';
  invoiceHint: string;
  objectName?: string;
  fileName?: string;
  simulateFailover: boolean;
  startedAtMs: number;
  baselineRunIds: string[];
  baselinePendingIds: string[];
  targetRunId?: string;
  decision?: 'approved' | 'rejected';
}

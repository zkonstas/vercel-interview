import { generateText, isStepCount, Output, tool } from 'ai';
import { createHook, getWorkflowMetadata, getWritable } from 'workflow';
import { z } from 'zod';
import {
  lookupPurchaseOrderFromGcp,
  recordApprovalEventOnGcp,
  recordLedgerAndRunOnGcp,
} from '@/lib/gcp-client';
import {
  InvoiceSchema,
  type ExtractedInvoice,
  type PurchaseOrder,
  type WorkflowStageEvent,
} from '@/lib/schemas';

export interface InvoiceWorkflowInput {
  bucket: string;
  objectName: string;
  gcsUri: string;
  signedUrl: string;
  simulatePrimaryFailure: boolean;
}

export interface HumanDecisionPayload {
  approved: boolean;
  reviewer: string;
  note: string;
}

interface ExtractionStepResult {
  invoice: ExtractedInvoice;
  po: PurchaseOrder | null;
  modelLatencyMs: number;
  modelProvider: string;
  modelVersion: string;
  fallbackUsed: boolean;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  gatewayGenerationId: string | null;
}

const PRIMARY_MODEL = 'google/gemini-3.5-flash';
const FALLBACK_MODEL = 'openai/gpt-5-mini';

/**
 * Writes a newline-delimited JSON stage event to Vercel Workflow's built-in
 * durable stream (Redis-backed on Vercel). Must only be called inside "use step"
 * functions because workflow functions must stay deterministic for replay.
 */
async function emitStageEvent(event: Omit<WorkflowStageEvent, 'ts'>): Promise<void> {
  try {
    const writable = getWritable<string>();
    const writer = writable.getWriter();
    await writer.write(`${JSON.stringify({ ...event, ts: new Date().toISOString() })}\n`);
    writer.releaseLock();
  } catch (err) {
    // Telemetry streaming should never fail the financial workflow itself
    console.warn('[workflow-stream] Failed to emit stage event:', (err as Error).message);
  }
}

/**
 * Step 1 ("use step"): Runs with full Node.js access and automatic durable retries.
 * - Downloads PDF bytes via the short-lived GCS Signed URL issued by Cloud Run.
 * - Uses Vercel AI SDK (generateText + Output.object(Zod) + tool calling) routed through
 *   Vercel AI Gateway with automatic cross-provider failover and unified cost telemetry.
 * - Emits live stage progress into the durable Workflow stream via getWritable().
 */
async function extractAndLookupPoStep(
  runId: string,
  input: InvoiceWorkflowInput
): Promise<ExtractionStepResult> {
  'use step';

  console.log(
    `[workflow-step] extractAndLookupPoStep starting for ${input.gcsUri} (simulatePrimaryFailure=${input.simulatePrimaryFailure})`
  );

  await emitStageEvent({
    type: 'intake_started',
    runId,
    detail: `Signed URL received for ${input.objectName}`,
  });

  const pdfRes = await fetch(input.signedUrl);
  if (!pdfRes.ok) {
    throw new Error(`Failed to fetch PDF from GCS Signed URL: HTTP ${pdfRes.status}`);
  }
  const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());

  await emitStageEvent({
    type: 'ai_started',
    runId,
    model: input.simulatePrimaryFailure ? FALLBACK_MODEL : PRIMARY_MODEL,
    fallbackUsed: input.simulatePrimaryFailure,
    detail: input.simulatePrimaryFailure
      ? `Primary unavailable — failing over to ${FALLBACK_MODEL}`
      : `Extracting structured Zod invoice via ${PRIMARY_MODEL}`,
  });

  let lookedUpPo: PurchaseOrder | null = null;
  const startMs = Date.now();

  // When simulatePrimaryFailure is toggled ON for the live demo, we restrict the
  // eligible provider pool to ['azure', 'openai'] (excluding Google/Vertex) so
  // primary `google/gemini-3.5-flash` cannot route via Vertex and AI Gateway
  // automatically fails over to `openai/gpt-5-mini` without changing app code.
  const gatewayOptions: {
    models: string[];
    only?: string[];
  } = {
    models: [FALLBACK_MODEL],
  };
  if (input.simulatePrimaryFailure) {
    gatewayOptions.only = ['azure', 'openai'];
  }

  const result = await generateText({
    model: PRIMARY_MODEL,
    providerOptions: {
      gateway: gatewayOptions,
    },
    tools: {
      lookupPurchaseOrder: tool({
        description:
          'Look up an existing Purchase Order in Northstar BigQuery via the internal Cloud Run PO API.',
        inputSchema: z.object({
          poNumber: z
            .string()
            .describe('Purchase Order number extracted from the invoice, e.g. PO-5001'),
        }),
        execute: async ({ poNumber }) => {
          console.log(`[workflow-step] AI SDK tool lookupPurchaseOrder(${poNumber}) -> Cloud Run`);
          await emitStageEvent({
            type: 'po_tool_called',
            runId,
            poNumber,
            detail: `AI SDK tool lookupPurchaseOrder(${poNumber}) → Cloud Run`,
          });
          const normalizedPo = poNumber.trim();
          const po =
            !normalizedPo || isUnreadablePo(normalizedPo)
              ? null
              : await lookupPurchaseOrderFromGcp(normalizedPo);
          lookedUpPo = po;
          return po
            ? { found: true, po }
            : { found: false, message: `PO ${poNumber} not found in BigQuery` };
        },
      }),
    },
    stopWhen: isStepCount(4),
    output: Output.object({
      schema: InvoiceSchema,
    }),
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'file',
            data: pdfBytes,
            mediaType: 'application/pdf',
          },
          {
            type: 'text',
            text: 'Extract the invoice fields from this PDF. Also call the lookupPurchaseOrder tool with the extracted PO number to verify the PO against our GCP backend, then return the final structured invoice object.',
          },
        ],
      },
    ],
  });

  const modelLatencyMs = Date.now() - startMs;
  const invoice = result.output;

  // Deterministic safeguard: if the model skipped the tool call, call Cloud Run directly
  // so reconciliation always verifies against BigQuery truth.
  if (lookedUpPo === null && invoice.poNumber && !isUnreadablePo(invoice.poNumber)) {
    await emitStageEvent({
      type: 'po_tool_called',
      runId,
      poNumber: invoice.poNumber,
      detail: `Verifying ${invoice.poNumber} against Cloud Run BigQuery API`,
    });
    lookedUpPo = await lookupPurchaseOrderFromGcp(invoice.poNumber);
  }

  const gatewayMeta = (result.providerMetadata?.gateway ?? {}) as Record<string, unknown>;
  const routing = (gatewayMeta.routing ?? {}) as Record<string, unknown>;

  const finalProvider =
    (typeof routing.finalProvider === 'string' && routing.finalProvider) ||
    (input.simulatePrimaryFailure ? 'azure' : 'vertex');

  const providerLower = finalProvider.toLowerCase();
  const fallbackUsed =
    input.simulatePrimaryFailure ||
    providerLower.includes('openai') ||
    providerLower.includes('azure');

  const resolvedModel = fallbackUsed
    ? FALLBACK_MODEL
    : (typeof routing.resolvedProviderApiModelId === 'string' &&
        routing.resolvedProviderApiModelId) ||
      PRIMARY_MODEL;

  const inputTokens = result.totalUsage?.inputTokens ?? result.usage?.inputTokens ?? 0;
  const outputTokens = result.totalUsage?.outputTokens ?? result.usage?.outputTokens ?? 0;

  let estimatedCostUsd = 0;
  if (typeof gatewayMeta.cost === 'number') {
    estimatedCostUsd = gatewayMeta.cost;
  } else if (typeof gatewayMeta.cost === 'string' && !Number.isNaN(Number(gatewayMeta.cost))) {
    estimatedCostUsd = Number(gatewayMeta.cost);
  } else {
    const inRate = fallbackUsed ? 0.25 : 1.5;
    const outRate = fallbackUsed ? 2.0 : 9.0;
    estimatedCostUsd = (inputTokens / 1_000_000) * inRate + (outputTokens / 1_000_000) * outRate;
  }

  const gatewayGenerationId =
    typeof gatewayMeta.generationId === 'string' ? gatewayMeta.generationId : null;

  await emitStageEvent({
    type: 'ai_completed',
    runId,
    invoiceId: invoice.invoiceNumber,
    poNumber: invoice.poNumber,
    vendorName: invoice.vendorName,
    invoiceAmount: invoice.totalAmount,
    poAmount: lookedUpPo ? lookedUpPo.expected_amount : null,
    model: resolvedModel,
    provider: finalProvider,
    fallbackUsed,
    latencyMs: modelLatencyMs,
    costUsd: estimatedCostUsd,
    detail: `Extracted ${invoice.invoiceNumber} ($${invoice.totalAmount.toFixed(2)}) via ${resolvedModel}`,
  });

  console.log(
    `[workflow-step] Extracted ${invoice.invoiceNumber} ($${invoice.totalAmount}) via ${finalProvider}/${resolvedModel} (fallback=${fallbackUsed}, cost=$${estimatedCostUsd.toFixed(6)}, latency=${modelLatencyMs}ms)`
  );

  return {
    invoice,
    po: lookedUpPo,
    modelLatencyMs,
    modelProvider: finalProvider,
    modelVersion: resolvedModel,
    fallbackUsed,
    inputTokens,
    outputTokens,
    estimatedCostUsd,
    gatewayGenerationId,
  };
}

/**
 * Step 2 ("use step"): Persists durable approval state into BigQuery approval_events
 * via Cloud Run so paused workflows appear in the Ops Triage UI and survive refreshes/deploys.
 */
async function persistApprovalEventStep(params: {
  runId: string;
  hookToken: string;
  eventType: 'paused' | 'approved' | 'rejected';
  invoice: ExtractedInvoice;
  po: PurchaseOrder | null;
  reason: string;
  details: string;
  gcsUri: string;
  modelUsed: string;
  fallbackUsed: boolean;
  costUsd: number;
  reviewer?: string;
  reviewNote?: string;
}): Promise<void> {
  'use step';

  console.log(
    `[workflow-step] persistApprovalEventStep run=${params.runId} event=${params.eventType} invoice=${params.invoice.invoiceNumber}`
  );

  await recordApprovalEventOnGcp({
    run_id: params.runId,
    hook_token: params.hookToken,
    event_type: params.eventType,
    invoice_id: params.invoice.invoiceNumber,
    po_number: params.invoice.poNumber,
    vendor_name: params.invoice.vendorName,
    invoice_amount: params.invoice.totalAmount,
    po_amount: params.po ? params.po.expected_amount : null,
    reason: params.reason,
    details: params.details,
    gcs_uri: params.gcsUri,
    model_used: params.modelUsed,
    fallback_used: params.fallbackUsed,
    cost_usd: params.costUsd,
    reviewer: params.reviewer ?? null,
    review_note: params.reviewNote ?? null,
    created_at: new Date().toISOString(),
  });

  if (params.eventType === 'paused') {
    await emitStageEvent({
      type: 'paused_for_human',
      runId: params.runId,
      invoiceId: params.invoice.invoiceNumber,
      poNumber: params.invoice.poNumber,
      invoiceAmount: params.invoice.totalAmount,
      poAmount: params.po ? params.po.expected_amount : null,
      model: params.modelUsed,
      fallbackUsed: params.fallbackUsed,
      costUsd: params.costUsd,
      reason: params.reason,
      detail: `Paused via createHook() (${params.reason}) · 0 compute`,
    });
  } else {
    await emitStageEvent({
      type: 'human_resumed',
      runId: params.runId,
      invoiceId: params.invoice.invoiceNumber,
      reviewer: params.reviewer || 'Finance Ops',
      status: params.eventType === 'approved' ? 'approved_by_human' : 'rejected',
      detail: `${params.eventType === 'approved' ? 'Approved' : 'Rejected'} by ${params.reviewer || 'Finance Ops'} via resumeHook()`,
    });
  }
}

/**
 * Step 3 ("use step"): Writes final reconciliation decision + apples-to-apples telemetry
 * back to GCP BigQuery via Cloud Run POST /ledger.
 */
async function commitToBigQueryStep(params: {
  runId: string;
  invoice: ExtractedInvoice;
  po: PurchaseOrder | null;
  gcsUri: string;
  status: 'auto_approved' | 'approved_by_human' | 'rejected';
  approvedBy: string;
  errorType: string | null;
  extraction: ExtractionStepResult;
  workflowStartedAtMs: number;
  humanWaitMs: number | null;
}): Promise<void> {
  'use step';

  const completedAt = new Date().toISOString();
  const totalDurationMs = Math.max(1, Date.now() - params.workflowStartedAtMs);

  console.log(
    `[workflow-step] commitToBigQueryStep run=${params.runId} status=${params.status} invoice=${params.invoice.invoiceNumber}`
  );

  await emitStageEvent({
    type: 'bigquery_committing',
    runId: params.runId,
    invoiceId: params.invoice.invoiceNumber,
    status: params.status,
    detail: `Writing ${params.status} to BigQuery via Cloud Run POST /ledger`,
  });

  const shouldWriteLedger =
    params.status === 'auto_approved' || params.status === 'approved_by_human';

  await recordLedgerAndRunOnGcp({
    ledger: shouldWriteLedger
      ? {
          run_id: params.runId,
          invoice_id: params.invoice.invoiceNumber,
          po_number: params.invoice.poNumber,
          vendor_name: params.invoice.vendorName,
          invoice_amount: params.invoice.totalAmount,
          po_amount: params.po ? params.po.expected_amount : 0,
          status: params.status,
          gcs_uri: params.gcsUri,
          approved_by: params.approvedBy,
          processed_at: completedAt,
        }
      : undefined,
    run: {
      run_id: params.runId,
      invoice_id: params.invoice.invoiceNumber,
      po_number: params.invoice.poNumber,
      gcs_uri: params.gcsUri,
      pipeline_source: 'vercel_workflow',
      status: params.status,
      total_duration_ms: totalDurationMs,
      model_latency_ms: params.extraction.modelLatencyMs,
      human_wait_ms: params.humanWaitMs,
      model_provider: params.extraction.modelProvider,
      model_version: params.extraction.modelVersion,
      fallback_used: params.extraction.fallbackUsed,
      input_tokens: params.extraction.inputTokens,
      output_tokens: params.extraction.outputTokens,
      estimated_cost_usd: params.extraction.estimatedCostUsd,
      retry_count: 0,
      error_type: params.errorType,
      created_at: new Date(params.workflowStartedAtMs).toISOString(),
      completed_at: completedAt,
    },
  });

  await emitStageEvent({
    type: 'completed',
    runId: params.runId,
    invoiceId: params.invoice.invoiceNumber,
    poNumber: params.invoice.poNumber,
    model: params.extraction.modelVersion,
    provider: params.extraction.modelProvider,
    fallbackUsed: params.extraction.fallbackUsed,
    latencyMs: params.extraction.modelLatencyMs,
    costUsd: params.extraction.estimatedCostUsd,
    status: params.status,
    detail: shouldWriteLedger
      ? `Committed ${params.invoice.invoiceNumber} to BigQuery invoice_ledger`
      : `Recorded rejected run ${params.invoice.invoiceNumber} in BigQuery`,
  });
}

function isUnreadablePo(poNumber: string | null | undefined): boolean {
  const val = (poNumber ?? '').trim().toLowerCase();
  if (!val) return true;
  return (
    val.includes('unreadable') ||
    val.includes('illegible') ||
    val.includes('missing') ||
    val.includes('unknown') ||
    val === 'n/a' ||
    val === 'none'
  );
}

function fmtMoney(amount: number): string {
  return `$${amount.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function evaluateReconciliationRules(
  invoice: ExtractedInvoice,
  po: PurchaseOrder | null,
  thresholdUsd: number
): { approved: boolean; reason: string; details: string } {
  if (!po) {
    if (isUnreadablePo(invoice.poNumber)) {
      return {
        approved: false,
        reason: 'malformed_invoice',
        details: `PO reference unreadable on invoice (estimated total ${fmtMoney(invoice.totalAmount)} requires manual verification)`,
      };
    }
    return {
      approved: false,
      reason: 'po_not_found',
      details: `Purchase Order ${invoice.poNumber} was not found`,
    };
  }
  const diff = Math.abs(invoice.totalAmount - po.expected_amount);
  if (diff >= 0.01) {
    return {
      approved: false,
      reason: 'po_mismatch',
      details: `Billed ${fmtMoney(invoice.totalAmount)} vs PO ${po.po_number} expected ${fmtMoney(po.expected_amount)} (${fmtMoney(diff)} difference)`,
    };
  }
  if (invoice.totalAmount > thresholdUsd) {
    return {
      approved: false,
      reason: 'over_threshold',
      details: `Amount ${fmtMoney(invoice.totalAmount)} exceeds ${fmtMoney(thresholdUsd)} auto-approval limit`,
    };
  }
  return {
    approved: true,
    reason: 'auto_approved',
    details: `Exact match against ${po.po_number} within auto-approval limit`,
  };
}

/**
 * Durable Vercel Workflow ("use workflow"):
 * Pure orchestration layer. Survives crashes, page reloads, and new deployments.
 * Suspends at zero compute cost on exceptions via createHook() until Finance approves or rejects.
 * Streams live stage transitions via getWritable() to the Ops Triage UI.
 */
export async function invoiceReconciliationWorkflow(input: InvoiceWorkflowInput) {
  'use workflow';

  const metadata = getWorkflowMetadata();
  const runId = metadata.workflowRunId;
  const workflowStartedAtMs = Date.now();
  const thresholdUsd = 5000;

  console.log(`[workflow] Started run=${runId} for ${input.gcsUri}`);

  // Step 1: Extract structured fields via AI SDK + AI Gateway and look up PO on Cloud Run
  const extraction = await extractAndLookupPoStep(runId, input);

  // Deterministic business-rule evaluation
  const check = evaluateReconciliationRules(extraction.invoice, extraction.po, thresholdUsd);

  if (check.approved) {
    await commitToBigQueryStep({
      runId,
      invoice: extraction.invoice,
      po: extraction.po,
      gcsUri: input.gcsUri,
      status: 'auto_approved',
      approvedBy: 'vercel_workflow_auto',
      errorType: null,
      extraction,
      workflowStartedAtMs,
      humanWaitMs: null,
    });
    console.log(`[workflow] Completed run=${runId} (auto_approved)`);
    return { runId, status: 'auto_approved', invoice: extraction.invoice };
  }

  // Exception path: create durable hook and commit registration BEFORE writing to BigQuery
  // so the Ops Triage UI never races hook registration.
  using hook = createHook<HumanDecisionPayload>({
    token: `invoice:${runId}`,
  });
  await hook.getConflict();

  const pauseStartedAtMs = Date.now();
  await persistApprovalEventStep({
    runId,
    hookToken: hook.token,
    eventType: 'paused',
    invoice: extraction.invoice,
    po: extraction.po,
    reason: check.reason,
    details: check.details,
    gcsUri: input.gcsUri,
    modelUsed: extraction.modelVersion,
    fallbackUsed: extraction.fallbackUsed,
    costUsd: extraction.estimatedCostUsd,
  });

  console.log(
    `[workflow] Paused run=${runId} waiting for human approval on token=${hook.token} (${check.reason})`
  );

  // Suspends durably at zero compute cost until Finance clicks Approve or Reject
  const humanDecision = await hook;
  const humanWaitMs = Math.max(1, Date.now() - pauseStartedAtMs);

  const finalStatus = humanDecision.approved ? 'approved_by_human' : 'rejected';

  await persistApprovalEventStep({
    runId,
    hookToken: hook.token,
    eventType: humanDecision.approved ? 'approved' : 'rejected',
    invoice: extraction.invoice,
    po: extraction.po,
    reason: check.reason,
    details: check.details,
    gcsUri: input.gcsUri,
    modelUsed: extraction.modelVersion,
    fallbackUsed: extraction.fallbackUsed,
    costUsd: extraction.estimatedCostUsd,
    reviewer: humanDecision.reviewer || 'Finance Ops',
    reviewNote: humanDecision.note || '',
  });

  await commitToBigQueryStep({
    runId,
    invoice: extraction.invoice,
    po: extraction.po,
    gcsUri: input.gcsUri,
    status: finalStatus,
    approvedBy: humanDecision.reviewer || 'Finance Ops',
    errorType: check.reason,
    extraction,
    workflowStartedAtMs,
    humanWaitMs,
  });

  console.log(
    `[workflow] Resumed & completed run=${runId} (${finalStatus}, humanWait=${humanWaitMs}ms)`
  );
  return { runId, status: finalStatus, humanWaitMs };
}

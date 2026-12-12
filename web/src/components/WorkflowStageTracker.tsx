'use client';

import {
  ArrowRight,
  CheckCircle2,
  Clock,
  Cloud,
  Database,
  FileInput,
  FileText,
  Loader2,
  PauseCircle,
  Sparkles,
  XCircle,
} from 'lucide-react';
import type { ApprovalEvent, RunTelemetry, WorkflowStageEvent } from '@/lib/schemas';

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

type StageState = 'done' | 'active' | 'paused' | 'rejected' | 'pending';

interface StageView {
  id: string;
  step: string;
  title: string;
  platform: 'Trigger' | 'GCP' | 'Vercel';
  detail: string;
  subdetail?: string;
  state: StageState;
  icon: 'trigger' | 'gcs' | 'cloudrun' | 'ai' | 'hook' | 'bq';
}

interface WorkflowStageTrackerProps {
  activeFlight: ActiveFlight | null;
  streamEvents: WorkflowStageEvent[];
  selectedPending: ApprovalEvent | null;
  selectedRun: RunTelemetry | null;
}

function fmtMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '';
  if (ms >= 60000) return `${(ms / 60000).toFixed(1)}m`;
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  return `${Math.round(ms)}ms`;
}

function extractFileName(raw?: string | null): string | null {
  if (!raw) return null;
  const base = raw.split('/').pop() || raw;
  // Strip Cloud Run's leading millisecond timestamp prefix (`1796929123456-`)
  return base.replace(/^\d{10,}-/, '');
}

function StageIcon({ icon, state }: { icon: StageView['icon']; state: StageState }) {
  if (state === 'active') {
    return <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />;
  }
  if (state === 'done') {
    return <CheckCircle2 className="h-4 w-4 text-emerald-600" />;
  }
  if (state === 'paused') {
    return <PauseCircle className="h-4 w-4 text-amber-600" />;
  }
  if (state === 'rejected') {
    return <XCircle className="h-4 w-4 text-rose-600" />;
  }

  const cls = 'h-4 w-4 text-slate-400';
  switch (icon) {
    case 'trigger':
      return <FileInput className={cls} />;
    case 'gcs':
      return <FileText className={cls} />;
    case 'cloudrun':
      return <Cloud className={cls} />;
    case 'ai':
      return <Sparkles className={cls} />;
    case 'hook':
      return <Clock className={cls} />;
    case 'bq':
      return <Database className={cls} />;
  }
}

function makeTriggerStage(fileName: string, subdetail: string, state: StageState): StageView {
  return {
    id: 'trigger',
    step: '01',
    title: 'Invoice File',
    platform: 'Trigger',
    detail: fileName,
    subdetail,
    state,
    icon: 'trigger',
  };
}

function buildStagesFromStream(
  events: WorkflowStageEvent[],
  fallbackFileName: string
): StageView[] {
  const byType = new Map<WorkflowStageEvent['type'], WorkflowStageEvent>();
  for (const ev of events) {
    byType.set(ev.type, ev);
  }

  const intake = byType.get('intake_started');
  const aiStarted = byType.get('ai_started');
  const poTool = byType.get('po_tool_called');
  const aiCompleted = byType.get('ai_completed');
  const paused = byType.get('paused_for_human');
  const resumed = byType.get('human_resumed');
  const committing = byType.get('bigquery_committing');
  const completed = byType.get('completed');

  const intakeObj = intake?.detail?.replace(/^Signed URL received for\s+/i, '');
  const fileName =
    extractFileName(intakeObj) ||
    fallbackFileName ||
    completed?.invoiceId ||
    paused?.invoiceId ||
    aiCompleted?.invoiceId ||
    'Invoice PDF';

  const isRejected = completed?.status === 'rejected' || resumed?.status === 'rejected';

  const aiState: StageState = aiCompleted
    ? 'done'
    : aiStarted || poTool || intake
      ? 'active'
      : 'pending';
  const aiDetail = aiCompleted
    ? `${aiCompleted.model || 'gemini-3.5-flash'}`
    : poTool
      ? `Tool: lookupPurchaseOrder(${poTool.poNumber})`
      : aiStarted?.detail || 'Starting AI SDK extraction…';
  const aiSubdetail = aiCompleted
    ? `${aiCompleted.fallbackUsed ? 'Failover · ' : ''}${fmtMs(aiCompleted.latencyMs)} · $${Number(aiCompleted.costUsd || 0).toFixed(5)}`
    : poTool
      ? 'Calling Cloud Run GET /pos'
      : aiStarted?.fallbackUsed
        ? 'AI Gateway failover → OpenAI'
        : 'Zod schema + PO tool';

  let hookState: StageState = 'pending';
  let hookDetail = 'Auto-approve or pause';
  let hookSubdetail = 'createHook() · 0 compute';
  if (resumed) {
    hookState = isRejected ? 'rejected' : 'done';
    hookDetail = isRejected ? 'Human Rejected' : 'Human Approved';
    hookSubdetail = `${resumed.reviewer || 'Finance Ops'} · resumeHook()`;
  } else if (paused) {
    hookState = 'paused';
    hookDetail = `Paused: ${paused.reason || 'needs review'}`;
    hookSubdetail = 'createHook() · 0 compute';
  } else if (completed || committing) {
    hookState = 'done';
    hookDetail = 'Auto-approved (≤ $5k)';
    hookSubdetail = 'Exact PO match';
  }

  let bqState: StageState = 'pending';
  let bqDetail = 'Ledger + run telemetry';
  let bqSubdetail = 'Cloud Run POST /ledger';
  if (completed) {
    bqState = 'done';
    bqDetail = isRejected ? 'Rejection logged in BQ' : 'Committed to invoice_ledger';
    bqSubdetail = `Status: ${completed.status}`;
  } else if (committing) {
    bqState = 'active';
    bqDetail = 'Writing decision to BigQuery…';
    bqSubdetail = 'Cloud Run POST /ledger';
  } else if (paused) {
    bqDetail = 'Waiting for resumeHook()';
  }

  return [
    makeTriggerStage(
      fileName,
      aiCompleted?.invoiceId || paused?.invoiceId || completed?.invoiceId || 'Triggering PDF',
      'done'
    ),
    {
      id: 'gcs',
      step: '02',
      title: 'GCS Bucket',
      platform: 'GCP',
      detail: 'PDF landed in GCS',
      subdetail: 'OBJECT_FINALIZE',
      state: 'done',
      icon: 'gcs',
    },
    {
      id: 'cloudrun',
      step: '03',
      title: 'Eventarc → Cloud Run',
      platform: 'GCP',
      detail: '15-min Signed URL issued',
      subdetail: 'POST /intake-vercel',
      state: 'done',
      icon: 'cloudrun',
    },
    {
      id: 'ai',
      step: '04',
      title: 'AI SDK + AI Gateway',
      platform: 'Vercel',
      detail: aiDetail,
      subdetail: aiSubdetail,
      state: aiState,
      icon: 'ai',
    },
    {
      id: 'hook',
      step: '05',
      title: 'Rules & Human Hook',
      platform: 'Vercel',
      detail: hookDetail,
      subdetail: hookSubdetail,
      state: hookState,
      icon: 'hook',
    },
    {
      id: 'bq',
      step: '06',
      title: 'BigQuery Commit',
      platform: 'GCP',
      detail: bqDetail,
      subdetail: bqSubdetail,
      state: bqState,
      icon: 'bq',
    },
  ];
}

export function WorkflowStageTracker({
  activeFlight,
  streamEvents,
  selectedPending,
  selectedRun,
}: WorkflowStageTrackerProps) {
  let stages: StageView[];

  const fallbackFileName =
    extractFileName(activeFlight?.objectName) ||
    activeFlight?.fileName ||
    extractFileName(selectedPending?.gcs_uri) ||
    extractFileName(selectedRun?.gcs_uri) ||
    selectedPending?.invoice_id ||
    selectedRun?.invoice_id ||
    activeFlight?.invoiceHint ||
    'No file selected';

  if (streamEvents.length > 0) {
    stages = buildStagesFromStream(streamEvents, fallbackFileName);
  } else if (activeFlight?.kind === 'uploading') {
    stages = [
      makeTriggerStage(
        fallbackFileName,
        activeFlight.simulateFailover ? 'Failover test active' : 'Uploaded via UI',
        'done'
      ),
      {
        id: 'gcs',
        step: '02',
        title: 'GCS Bucket',
        platform: 'GCP',
        detail: 'PDF uploaded to GCS',
        subdetail: 'OBJECT_FINALIZE fired',
        state: 'done',
        icon: 'gcs',
      },
      {
        id: 'cloudrun',
        step: '03',
        title: 'Eventarc → Cloud Run',
        platform: 'GCP',
        detail: 'Signing URL & invoking Vercel…',
        subdetail: 'POST /intake-vercel',
        state: 'active',
        icon: 'cloudrun',
      },
      {
        id: 'ai',
        step: '04',
        title: 'AI SDK + AI Gateway',
        platform: 'Vercel',
        detail: activeFlight.simulateFailover
          ? 'Queued (Failover → GPT-5 mini)'
          : 'Queued (Gemini 2.5 Flash)',
        subdetail: 'Awaiting workflow stream',
        state: 'pending',
        icon: 'ai',
      },
      {
        id: 'hook',
        step: '05',
        title: 'Rules & Human Hook',
        platform: 'Vercel',
        detail: 'Auto-approve or pause',
        subdetail: 'createHook() · 0 compute',
        state: 'pending',
        icon: 'hook',
      },
      {
        id: 'bq',
        step: '06',
        title: 'BigQuery Commit',
        platform: 'GCP',
        detail: 'Ledger + run telemetry',
        subdetail: 'POST /ledger',
        state: 'pending',
        icon: 'bq',
      },
    ];
  } else if (activeFlight?.kind === 'resuming') {
    const approved = activeFlight.decision !== 'rejected';
    stages = [
      makeTriggerStage(fallbackFileName, activeFlight.invoiceHint, 'done'),
      {
        id: 'gcs',
        step: '02',
        title: 'GCS Bucket',
        platform: 'GCP',
        detail: 'PDF stored in GCS',
        state: 'done',
        icon: 'gcs',
      },
      {
        id: 'cloudrun',
        step: '03',
        title: 'Eventarc → Cloud Run',
        platform: 'GCP',
        detail: 'Signed URL forwarded',
        state: 'done',
        icon: 'cloudrun',
      },
      {
        id: 'ai',
        step: '04',
        title: 'AI SDK + AI Gateway',
        platform: 'Vercel',
        detail: 'Extracted & PO verified',
        state: 'done',
        icon: 'ai',
      },
      {
        id: 'hook',
        step: '05',
        title: 'Rules & Human Hook',
        platform: 'Vercel',
        detail: approved ? 'Human Approved' : 'Human Rejected',
        subdetail: 'Resumed via resumeHook()',
        state: approved ? 'done' : 'rejected',
        icon: 'hook',
      },
      {
        id: 'bq',
        step: '06',
        title: 'BigQuery Commit',
        platform: 'GCP',
        detail: approved ? 'Writing ledger & telemetry…' : 'Recording rejection telemetry…',
        subdetail: 'Cloud Run POST /ledger',
        state: 'active',
        icon: 'bq',
      },
    ];
  } else if (selectedPending) {
    stages = [
      makeTriggerStage(
        extractFileName(selectedPending.gcs_uri) || selectedPending.invoice_id,
        selectedPending.invoice_id,
        'done'
      ),
      {
        id: 'gcs',
        step: '02',
        title: 'GCS Bucket',
        platform: 'GCP',
        detail: 'PDF landed in bucket',
        subdetail: 'OBJECT_FINALIZE',
        state: 'done',
        icon: 'gcs',
      },
      {
        id: 'cloudrun',
        step: '03',
        title: 'Eventarc → Cloud Run',
        platform: 'GCP',
        detail: 'Signed URL issued',
        subdetail: 'Started Vercel Workflow',
        state: 'done',
        icon: 'cloudrun',
      },
      {
        id: 'ai',
        step: '04',
        title: 'AI SDK + AI Gateway',
        platform: 'Vercel',
        detail: selectedPending.model_used || 'google/gemini-3.5-flash',
        subdetail: selectedPending.fallback_used
          ? `Failover · $${Number(selectedPending.cost_usd || 0).toFixed(5)}`
          : `PO tool called · $${Number(selectedPending.cost_usd || 0).toFixed(5)}`,
        state: 'done',
        icon: 'ai',
      },
      {
        id: 'hook',
        step: '05',
        title: 'Rules & Human Hook',
        platform: 'Vercel',
        detail: `Paused: ${selectedPending.reason}`,
        subdetail: 'Click Approve or Reject on left',
        state: 'paused',
        icon: 'hook',
      },
      {
        id: 'bq',
        step: '06',
        title: 'BigQuery Commit',
        platform: 'GCP',
        detail: 'Waiting for resumeHook()',
        subdetail: 'POST /ledger',
        state: 'pending',
        icon: 'bq',
      },
    ];
  } else if (selectedRun) {
    const isRejected = selectedRun.status === 'rejected' || selectedRun.status === 'failed';
    const isHuman = selectedRun.status === 'approved_by_human' || selectedRun.status === 'rejected';
    const isLegacy = selectedRun.pipeline_source === 'gcp_direct';
    const runFile = extractFileName(selectedRun.gcs_uri) || selectedRun.invoice_id;

    if (isLegacy) {
      stages = [
        makeTriggerStage(runFile, `${selectedRun.invoice_id} · Part 1`, 'done'),
        {
          id: 'gcs',
          step: '02',
          title: 'GCS Bucket',
          platform: 'GCP',
          detail: 'PDF landed in bucket',
          state: 'done',
          icon: 'gcs',
        },
        {
          id: 'cloudrun',
          step: '03',
          title: 'Eventarc → Cloud Run',
          platform: 'GCP',
          detail: 'Handled directly in Cloud Run',
          subdetail: 'POST /intake (legacy)',
          state: 'done',
          icon: 'cloudrun',
        },
        {
          id: 'ai',
          step: '04',
          title: 'Vertex AI Direct',
          platform: 'GCP',
          detail: selectedRun.model_version,
          subdetail: `${fmtMs(selectedRun.model_latency_ms)} · no failover`,
          state: 'done',
          icon: 'ai',
        },
        {
          id: 'hook',
          step: '05',
          title: 'No Durable Pause',
          platform: 'GCP',
          detail:
            selectedRun.status === 'auto_approved'
              ? 'Matched within $5k'
              : `Unresolved: ${selectedRun.error_type || 'exception'}`,
          subdetail:
            selectedRun.status === 'auto_approved' ? 'Auto-approved' : 'Dumped to exceptions table',
          state: selectedRun.status === 'auto_approved' ? 'done' : 'paused',
          icon: 'hook',
        },
        {
          id: 'bq',
          step: '06',
          title: 'BigQuery Write',
          platform: 'GCP',
          detail:
            selectedRun.status === 'auto_approved'
              ? 'Written to invoice_ledger'
              : 'Stuck in invoice_exceptions',
          subdetail: `$${Number(selectedRun.estimated_cost_usd || 0).toFixed(5)}`,
          state: selectedRun.status === 'auto_approved' ? 'done' : 'paused',
          icon: 'bq',
        },
      ];
    } else {
      stages = [
        makeTriggerStage(runFile, selectedRun.invoice_id, 'done'),
        {
          id: 'gcs',
          step: '02',
          title: 'GCS Bucket',
          platform: 'GCP',
          detail: 'PDF landed in bucket',
          subdetail: 'OBJECT_FINALIZE',
          state: 'done',
          icon: 'gcs',
        },
        {
          id: 'cloudrun',
          step: '03',
          title: 'Eventarc → Cloud Run',
          platform: 'GCP',
          detail: 'Signed URL issued',
          subdetail: 'POST /intake-vercel',
          state: 'done',
          icon: 'cloudrun',
        },
        {
          id: 'ai',
          step: '04',
          title: 'AI SDK + AI Gateway',
          platform: 'Vercel',
          detail: selectedRun.model_version,
          subdetail: `${selectedRun.fallback_used ? 'Failover · ' : ''}${fmtMs(selectedRun.model_latency_ms)} · $${Number(selectedRun.estimated_cost_usd || 0).toFixed(5)}`,
          state: 'done',
          icon: 'ai',
        },
        {
          id: 'hook',
          step: '05',
          title: 'Rules & Human Hook',
          platform: 'Vercel',
          detail: isHuman
            ? selectedRun.status === 'approved_by_human'
              ? `Approved after ${fmtMs(selectedRun.human_wait_ms)}`
              : `Rejected after ${fmtMs(selectedRun.human_wait_ms)}`
            : 'Auto-approved (≤ $5k)',
          subdetail: isHuman ? 'createHook() → resumeHook()' : 'Exact PO match',
          state: isRejected ? 'rejected' : 'done',
          icon: 'hook',
        },
        {
          id: 'bq',
          step: '06',
          title: 'BigQuery Commit',
          platform: 'GCP',
          detail: isRejected ? 'Logged rejection in runs' : 'Committed to invoice_ledger',
          subdetail: `${selectedRun.input_tokens}/${selectedRun.output_tokens} tok`,
          state: 'done',
          icon: 'bq',
        },
      ];
    }
  } else {
    stages = [
      makeTriggerStage('Waiting for file…', 'Send an invoice on the left', 'pending'),
      {
        id: 'gcs',
        step: '02',
        title: 'GCS Bucket',
        platform: 'GCP',
        detail: 'Vendor PDF lands',
        subdetail: 'OBJECT_FINALIZE',
        state: 'pending',
        icon: 'gcs',
      },
      {
        id: 'cloudrun',
        step: '03',
        title: 'Eventarc → Cloud Run',
        platform: 'GCP',
        detail: 'Issues 15-min Signed URL',
        subdetail: 'POST /intake-vercel',
        state: 'pending',
        icon: 'cloudrun',
      },
      {
        id: 'ai',
        step: '04',
        title: 'AI SDK + AI Gateway',
        platform: 'Vercel',
        detail: 'Zod extraction + PO tool',
        subdetail: 'Gemini primary / GPT-5 mini fallback',
        state: 'pending',
        icon: 'ai',
      },
      {
        id: 'hook',
        step: '05',
        title: 'Rules & Human Hook',
        platform: 'Vercel',
        detail: 'Auto-approve or pause',
        subdetail: 'createHook() · 0 compute',
        state: 'pending',
        icon: 'hook',
      },
      {
        id: 'bq',
        step: '06',
        title: 'BigQuery Commit',
        platform: 'GCP',
        detail: 'Ledger + telemetry',
        subdetail: 'Cloud Run POST /ledger',
        state: 'pending',
        icon: 'bq',
      },
    ];
  }

  return (
    <section className="mb-6 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
      {/* 6-Stage Pipeline Stepper */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-6">
        {stages.map((stage, idx) => {
          const cardStyle =
            stage.state === 'active'
              ? 'border-indigo-400 bg-indigo-50/60 ring-2 ring-indigo-200/70'
              : stage.state === 'paused'
                ? 'border-amber-400 bg-amber-50/70 ring-2 ring-amber-200/70'
                : stage.state === 'done'
                  ? 'border-emerald-200 bg-emerald-50/35'
                  : stage.state === 'rejected'
                    ? 'border-rose-300 bg-rose-50/60'
                    : 'border-slate-200 bg-slate-50/60 opacity-80';

          const platformPill =
            stage.platform === 'Vercel'
              ? 'bg-slate-900 text-white'
              : stage.platform === 'GCP'
                ? 'bg-sky-100 text-sky-800'
                : 'bg-indigo-100 text-indigo-800';

          return (
            <div key={stage.id} className="relative flex items-stretch">
              <div
                className={`flex w-full min-w-0 flex-col justify-between rounded-lg border p-3 transition ${cardStyle}`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5">
                    <StageIcon icon={stage.icon} state={stage.state} />
                    <span className="font-mono text-[10px] font-semibold text-slate-400">
                      {stage.step}
                    </span>
                  </div>
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${platformPill}`}
                  >
                    {stage.platform}
                  </span>
                </div>

                <div className="mt-2 min-w-0">
                  <div className="text-xs font-semibold text-slate-900">{stage.title}</div>
                  <div
                    className="mt-0.5 truncate text-[11px] font-medium text-slate-700"
                    title={stage.detail}
                  >
                    {stage.detail}
                  </div>
                  {stage.subdetail && (
                    <div
                      className="mt-0.5 truncate font-mono text-[10px] text-slate-500"
                      title={stage.subdetail}
                    >
                      {stage.subdetail}
                    </div>
                  )}
                </div>
              </div>

              {idx < stages.length - 1 && (
                <div className="pointer-events-none hidden items-center px-0.5 text-slate-300 lg:flex">
                  <ArrowRight className="h-3.5 w-3.5 shrink-0" />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

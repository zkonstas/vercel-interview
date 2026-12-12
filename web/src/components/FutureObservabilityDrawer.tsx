'use client';

import type {
  ActiveFlight,
  ApprovalEvent,
  RunTelemetry,
  WorkflowStageEvent,
} from '@/lib/schemas';

type NodeStatus = 'idle' | 'active' | 'done' | 'warning' | 'exception';

interface NodeState {
  status: NodeStatus;
  detail: string;
}

interface DiagramStates {
  gcs: NodeState;
  eventarc: NodeStatus;
  cloudRun: NodeState;
  bqConn: NodeStatus;
  bigquery: NodeState;
  bridgeConn: NodeStatus;
  opsUi: NodeState;
  hitlConn: NodeStatus;
  workflow: NodeState;
  modelConn: NodeStatus;
  aiGateway: NodeState;
  vertexConn: NodeStatus;
  agentPlatform: NodeState;
  openaiConn: NodeStatus;
  openai: NodeState;
  activeInvoiceId: string | null;
  pipelineHint: string;
}

function defaultStates(): DiagramStates {
  return {
    gcs: { status: 'idle', detail: 'Idle' },
    eventarc: 'idle',
    cloudRun: { status: 'idle', detail: 'Idle' },
    bqConn: 'idle',
    bigquery: { status: 'idle', detail: 'Idle' },
    bridgeConn: 'idle',
    opsUi: { status: 'idle', detail: 'Idle' },
    hitlConn: 'idle',
    workflow: { status: 'idle', detail: 'Idle' },
    modelConn: 'idle',
    aiGateway: { status: 'idle', detail: 'Idle' },
    vertexConn: 'idle',
    agentPlatform: { status: 'idle', detail: 'Gemini 3.5 Flash' },
    openaiConn: 'idle',
    openai: { status: 'idle', detail: 'Standby failover' },
    activeInvoiceId: null,
    pipelineHint: 'Select an invoice and press Reconcile to trace execution',
  };
}

function computeDiagramStates(params: {
  activeFlight: ActiveFlight | null;
  streamEvents: WorkflowStageEvent[];
  selectedPending: ApprovalEvent | null;
  selectedRun: RunTelemetry | null;
}): DiagramStates {
  const { activeFlight, streamEvents, selectedPending, selectedRun } = params;
  const s = defaultStates();

  // 1) Live Durable Stream events (highest fidelity, real-time)
  if (streamEvents.length > 0) {
    const has = (type: WorkflowStageEvent['type']) =>
      streamEvents.some((e) => e.type === type);
    const lastOf = (type: WorkflowStageEvent['type']) =>
      [...streamEvents].reverse().find((e) => e.type === type);

    const aiStarted = lastOf('ai_started');
    const poCalled = lastOf('po_tool_called');
    const aiCompleted = lastOf('ai_completed');
    const paused = lastOf('paused_for_human');
    const resumed = lastOf('human_resumed');
    const committing = lastOf('bigquery_committing');
    const completed = lastOf('completed');

    const fallbackUsed = Boolean(
      completed?.fallbackUsed ??
        paused?.fallbackUsed ??
        aiCompleted?.fallbackUsed ??
        aiStarted?.fallbackUsed ??
        activeFlight?.simulateFailover
    );

    const latestInvoiceFromStream = [...streamEvents]
      .reverse()
      .find((e) => Boolean(e.invoiceId))?.invoiceId;
    s.activeInvoiceId =
      latestInvoiceFromStream ??
      activeFlight?.invoiceHint ??
      selectedPending?.invoice_id ??
      selectedRun?.invoice_id ??
      null;

    s.gcs = { status: 'done', detail: 'PDF stored' };
    s.eventarc = 'done';
    s.cloudRun = { status: 'done', detail: 'Forwarded to Vercel' };
    s.bridgeConn = 'done';
    s.workflow = { status: 'active', detail: 'Running...' };
    s.pipelineHint = 'Vercel Workflows is active';

    if (has('ai_started') && !has('ai_completed')) {
      s.modelConn = 'active';
      s.aiGateway = {
        status: 'active',
        detail: fallbackUsed ? 'Failing over...' : 'Routing...',
      };
      if (fallbackUsed) {
        s.vertexConn = 'exception';
        s.agentPlatform = { status: 'exception', detail: 'Primary unavailable' };
        s.openaiConn = 'active';
        s.openai = { status: 'active', detail: 'Extracting PDF...' };
        s.pipelineHint = 'AI Gateway failing over to OpenAI GPT-5 mini';
      } else {
        s.vertexConn = 'active';
        s.agentPlatform = { status: 'active', detail: 'Extracting PDF...' };
        s.pipelineHint = 'Agent Platform (Gemini 3.5 Flash) is active';
      }
    }

    if (has('po_tool_called') && !has('ai_completed')) {
      s.workflow = { status: 'active', detail: `Tool: lookupPO(${poCalled?.poNumber || ''})` };
      s.bridgeConn = 'active';
      s.cloudRun = { status: 'active', detail: `GET /pos/${poCalled?.poNumber || ''}` };
      s.bqConn = 'active';
      s.bigquery = { status: 'active', detail: 'Looking up PO...' };
      s.pipelineHint = 'Looking up PO via Cloud Run -> BigQuery';
    }

    if (has('ai_completed')) {
      s.modelConn = 'done';
      s.aiGateway = {
        status: fallbackUsed ? 'warning' : 'done',
        detail: fallbackUsed ? 'Failover routed' : 'Routed',
      };
      if (fallbackUsed) {
        s.vertexConn = 'exception';
        s.agentPlatform = { status: 'exception', detail: 'Unavailable (503)' };
        s.openaiConn = 'done';
        s.openai = { status: 'done', detail: 'Completed' };
      } else {
        s.vertexConn = 'done';
        s.agentPlatform = { status: 'done', detail: 'Gemini 3.5 Flash' };
      }
      if (has('po_tool_called')) {
        s.bqConn = 'done';
        s.bigquery = { status: 'done', detail: 'PO verified' };
      }
    }

    if (has('paused_for_human') && !has('human_resumed') && !has('completed')) {
      s.workflow = { status: 'warning', detail: 'Waiting for approval' };
      s.hitlConn = 'warning';
      s.opsUi = { status: 'warning', detail: 'Awaiting human approval' };
      s.bigquery = { status: 'warning', detail: 'Pending approval' };
      s.bqConn = 'warning';
      s.pipelineHint = 'Waiting for human approval';
    }

    if (has('human_resumed') && !has('completed')) {
      s.opsUi = {
        status: 'done',
        detail: resumed?.status === 'rejected' ? 'Rejected' : 'Approved',
      };
      s.hitlConn = 'active';
      s.workflow = { status: 'active', detail: 'Resuming...' };
      s.bridgeConn = 'active';
      s.cloudRun = { status: 'active', detail: 'Saving decision...' };
      s.bqConn = 'active';
      s.bigquery = { status: 'active', detail: 'Committing decision...' };
      s.pipelineHint = 'Resuming workflow';
    }

    if (has('bigquery_committing') && !has('completed')) {
      s.workflow = { status: 'active', detail: 'Committing...' };
      s.bridgeConn = 'active';
      s.cloudRun = { status: 'active', detail: 'Saving decision...' };
      s.bqConn = 'active';
      s.bigquery = { status: 'active', detail: `Saving ${committing?.status || 'result'}...` };
      s.pipelineHint = 'Writing decision via Cloud Run -> BigQuery';
    }

    if (has('completed')) {
      const finalStatus = completed?.status || 'auto_approved';
      const isRejected = finalStatus === 'rejected';
      const isHuman = finalStatus === 'approved_by_human' || isRejected;

      s.workflow = { status: 'done', detail: 'Completed' };
      s.bridgeConn = 'done';
      s.cloudRun = { status: 'done', detail: 'Ledger updated' };
      s.bqConn = isRejected ? 'warning' : 'done';
      s.bigquery = {
        status: isRejected ? 'warning' : 'done',
        detail:
          finalStatus === 'auto_approved'
            ? 'Auto-approved'
            : finalStatus === 'approved_by_human'
              ? 'Approved by human'
              : 'Rejected & closed',
      };
      if (isHuman) {
        s.hitlConn = isRejected ? 'warning' : 'done';
        s.opsUi = {
          status: isRejected ? 'warning' : 'done',
          detail: isRejected ? 'Rejected' : 'Approved',
        };
      } else {
        s.opsUi = { status: 'idle', detail: 'No approval needed' };
      }
      s.pipelineHint = 'All steps completed';
    }

    return s;
  }

  // 2) Active flight before first stream event arrives
  if (activeFlight?.kind === 'uploading') {
    s.activeInvoiceId = activeFlight.invoiceHint;
    s.gcs = { status: 'done', detail: 'PDF stored' };
    s.eventarc = 'active';
    s.cloudRun = { status: 'active', detail: 'Forwarding to Vercel...' };
    s.bridgeConn = 'active';
    s.workflow = { status: 'active', detail: 'Starting...' };
    if (activeFlight.simulateFailover) {
      s.vertexConn = 'exception';
      s.agentPlatform = { status: 'exception', detail: 'Outage simulated' };
    }
    s.pipelineHint = 'Eventarc forwarding to Cloud Run -> Vercel Workflow';
    return s;
  }

  if (activeFlight?.kind === 'resuming') {
    s.activeInvoiceId = activeFlight.invoiceHint;
    s.gcs = { status: 'done', detail: 'PDF stored' };
    s.eventarc = 'done';
    s.aiGateway = { status: 'done', detail: 'Routed' };
    s.agentPlatform = { status: 'done', detail: 'Gemini 3.5 Flash' };
    s.vertexConn = 'done';
    s.modelConn = 'done';
    s.opsUi = {
      status: 'done',
      detail: activeFlight.decision === 'rejected' ? 'Rejected' : 'Approved',
    };
    s.hitlConn = 'active';
    s.workflow = { status: 'active', detail: 'Resuming...' };
    s.bridgeConn = 'active';
    s.cloudRun = { status: 'active', detail: 'Saving decision...' };
    s.bqConn = 'active';
    s.bigquery = { status: 'active', detail: 'Writing final decision...' };
    s.pipelineHint = 'Resuming durable workflow';
    return s;
  }

  // 3) Reconstructed from a durably paused BigQuery approval (survives hard page reload!)
  if (selectedPending) {
    const fallbackUsed = Boolean(selectedPending.fallback_used);
    s.activeInvoiceId = selectedPending.invoice_id;
    s.gcs = { status: 'done', detail: 'PDF stored' };
    s.eventarc = 'done';
    s.cloudRun = { status: 'done', detail: 'PO verified' };
    s.bridgeConn = 'done';
    s.modelConn = 'done';
    s.aiGateway = {
      status: fallbackUsed ? 'warning' : 'done',
      detail: fallbackUsed ? 'Failover routed' : 'Routed',
    };
    if (fallbackUsed) {
      s.vertexConn = 'exception';
      s.agentPlatform = { status: 'exception', detail: 'Unavailable (503)' };
      s.openaiConn = 'done';
      s.openai = { status: 'done', detail: 'Completed' };
    } else {
      s.vertexConn = 'done';
      s.agentPlatform = { status: 'done', detail: 'Gemini 3.5 Flash' };
    }
    s.workflow = { status: 'warning', detail: 'Waiting for approval' };
    s.hitlConn = 'warning';
    s.opsUi = { status: 'warning', detail: 'Awaiting human approval' };
    s.bqConn = 'warning';
    s.bigquery = { status: 'warning', detail: 'Pending approval' };
    s.pipelineHint = 'Waiting for human approval';
    return s;
  }

  // 4) Reconstructed from a completed Vercel Workflow run
  if (selectedRun && selectedRun.pipeline_source === 'vercel_workflow') {
    const fallbackUsed = Boolean(selectedRun.fallback_used);
    const isRejected = selectedRun.status === 'rejected';
    const isHuman = selectedRun.status === 'approved_by_human' || isRejected;

    s.activeInvoiceId = selectedRun.invoice_id;
    s.gcs = { status: 'done', detail: 'PDF stored' };
    s.eventarc = 'done';
    s.cloudRun = { status: 'done', detail: 'Ledger updated' };
    s.bridgeConn = 'done';
    s.modelConn = 'done';
    s.aiGateway = {
      status: fallbackUsed ? 'warning' : 'done',
      detail: fallbackUsed ? 'Failover routed' : 'Routed',
    };
    if (fallbackUsed) {
      s.vertexConn = 'exception';
      s.agentPlatform = { status: 'exception', detail: 'Unavailable (503)' };
      s.openaiConn = 'done';
      s.openai = { status: 'done', detail: 'Completed' };
    } else {
      s.vertexConn = 'done';
      s.agentPlatform = { status: 'done', detail: 'Gemini 3.5 Flash' };
    }
    s.workflow = { status: 'done', detail: 'Completed' };
    s.bqConn = isRejected ? 'warning' : 'done';
    s.bigquery = {
      status: isRejected ? 'warning' : 'done',
      detail:
        selectedRun.status === 'auto_approved'
          ? 'Auto-approved'
          : selectedRun.status === 'approved_by_human'
            ? 'Approved by human'
            : 'Rejected & closed',
    };
    if (isHuman) {
      s.hitlConn = isRejected ? 'warning' : 'done';
      s.opsUi = {
        status: isRejected ? 'warning' : 'done',
        detail: isRejected ? 'Rejected' : 'Approved',
      };
    } else {
      s.opsUi = { status: 'idle', detail: 'No approval needed' };
    }
    s.pipelineHint = 'All steps completed';
    return s;
  }

  return s;
}

function nodeBoxClass(status: NodeStatus, dashed = false): string {
  const base = `flex flex-col gap-0.5 rounded-[6px] border px-2.5 py-2 min-w-0 transition-colors ${
    dashed ? 'border-dashed' : ''
  }`;
  if (status === 'active') return `${base} border-[#171717] bg-[#fafafa]`;
  if (status === 'done') return `${base} border-[#bbf7d0] bg-[#f0fdf4]`;
  if (status === 'warning') return `${base} border-[#fde68a] bg-[#fffbeb]`;
  if (status === 'exception') return `${base} border-[#fecaca] bg-[#fef2f2]`;
  return `${base} border-[#eaeaea] bg-white`;
}

function detailTextClass(status: NodeStatus): string {
  if (status === 'active') return 'text-[11px] leading-[15px] font-medium text-[#171717] truncate';
  if (status === 'done') return 'text-[11px] leading-[15px] text-[#0a7b3e] truncate';
  if (status === 'warning') return 'text-[11px] leading-[15px] font-medium text-[#b45309] truncate';
  if (status === 'exception') return 'text-[11px] leading-[15px] text-[#c62828] truncate';
  return 'text-[11px] leading-[15px] text-[#666666] truncate';
}

function connColorClass(status: NodeStatus): string {
  if (status === 'active') return 'text-[#171717]';
  if (status === 'done') return 'text-[#0a7b3e]';
  if (status === 'warning') return 'text-[#b45309]';
  if (status === 'exception') return 'text-[#c62828]';
  return 'text-[#bdbdbd]';
}

function NodeIcon({ status }: { status: NodeStatus }) {
  if (status === 'active') {
    return (
      <span
        className="inline-block h-3 w-3 shrink-0 animate-spin rounded-full border-[1.5px] border-[#d4d4d4] border-t-[#171717]"
        aria-hidden="true"
      />
    );
  }
  if (status === 'done') {
    return (
      <svg
        width="13"
        height="13"
        viewBox="0 0 16 16"
        fill="none"
        className="shrink-0 text-[#0a7b3e]"
        aria-hidden="true"
      >
        <path
          d="M3.5 8.5L6.5 11.5L12.5 4.5"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (status === 'warning') {
    return (
      <svg
        width="13"
        height="13"
        viewBox="0 0 16 16"
        fill="none"
        className="shrink-0 text-[#b45309]"
        aria-hidden="true"
      >
        <path
          d="M8 2.2L14.2 13H1.8L8 2.2Z"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
        <path
          d="M8 6.3V9.3"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <circle cx="8" cy="11.3" r="0.8" fill="currentColor" />
      </svg>
    );
  }
  if (status === 'exception') {
    return (
      <svg
        width="13"
        height="13"
        viewBox="0 0 16 16"
        fill="none"
        className="shrink-0 text-[#c62828]"
        aria-hidden="true"
      >
        <path
          d="M4.5 4.5L11.5 11.5M11.5 4.5L4.5 11.5"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  return (
    <svg width="8" height="8" viewBox="0 0 8 8" fill="none" className="shrink-0" aria-hidden="true">
      <circle cx="4" cy="4" r="2.5" fill="#d4d4d4" />
    </svg>
  );
}

function ArchNode({
  title,
  state,
  dashed = false,
}: {
  title: string;
  state: NodeState;
  dashed?: boolean;
}) {
  return (
    <div className={nodeBoxClass(state.status, dashed)}>
      <div className="flex items-center justify-between gap-1.5">
        <span className="truncate text-[12px] leading-[16px] font-medium text-[#171717]">
          {title}
        </span>
        <NodeIcon status={state.status} />
      </div>
      <span className={detailTextClass(state.status)}>{state.detail}</span>
    </div>
  );
}

const TARGET_KPIS = [
  {
    label: 'AP Triage Cost',
    value: '$4,000 / mo',
    delta: '$16,000 / mo saved (80%)',
  },
  {
    label: 'AP Ops Time',
    value: '65 hrs / mo',
    delta: '265 hrs / mo saved (80%)',
  },
  {
    label: 'Approval Cycle',
    value: '3 days',
    delta: '8 days faster (73%)',
  },
  {
    label: 'Eng Maintenance Time',
    value: '5 hrs / mo',
    delta: '30 hrs / mo saved (86%)',
  },
];

export function FutureObservabilityDrawer({
  open,
  onToggle,
  activeFlight,
  streamEvents,
  selectedPending,
  selectedRun,
}: {
  open: boolean;
  onToggle: () => void;
  activeFlight: ActiveFlight | null;
  streamEvents: WorkflowStageEvent[];
  selectedPending: ApprovalEvent | null;
  selectedRun: RunTelemetry | null;
}) {
  const s = computeDiagramStates({
    activeFlight,
    streamEvents,
    selectedPending,
    selectedRun,
  });

  return (
    <aside
      aria-label="Observability panel"
      className="mx-auto mt-auto w-[min(912px,calc(100%-32px))] overflow-hidden rounded-t-[8px] border border-b-0 border-[#171717] bg-white"
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls="future-obs-body"
        className="block w-full cursor-pointer border-0 bg-[#171717] text-left text-[#ededed] transition-colors hover:bg-[#262626] focus-visible:outline-2 focus-visible:outline-[#171717]"
      >
        <span className="flex items-center justify-between gap-4 px-5 py-3">
          <span className="inline-flex min-w-0 items-center gap-2.5">
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
              className={`shrink-0 text-[#ededed] transition-transform duration-150 ${
                open ? 'rotate-180' : ''
              }`}
            >
              <path
                d="M4 10L8 6L12 10"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span className="text-[13px] leading-[18px] font-medium text-[#ededed]">
              Observability
            </span>
          </span>
          <span className="shrink-0 text-[13px] leading-[18px] font-medium text-[#ededed]">
            {open ? 'Close' : 'Open'}
          </span>
        </span>
      </button>

      {open && (
        <div
          id="future-obs-body"
          className="border-t border-[#eaeaea] bg-white"
        >
          <div className="px-6 pt-5 pb-12">
            {/* Active Invoice Context Above Metrics */}
            <div className="mb-4 flex items-center gap-2 border-b border-[#eaeaea] pb-3 text-[13px] leading-[18px]">
              <span className="text-[#4d4d4d]">Invoice:</span>
              <span className="font-mono font-medium text-[#171717]">
                {s.activeInvoiceId || 'None'}
              </span>
            </div>

            {/* Top 4 KPIs (After + Value Realized) */}
            <div className="grid grid-cols-2 gap-4 border-b border-[#eaeaea] pb-4 sm:grid-cols-4">
              {TARGET_KPIS.map((kpi, idx) => (
                <div
                  key={kpi.label}
                  className={`min-w-0 ${
                    idx < TARGET_KPIS.length - 1 ? 'sm:border-r sm:border-[#eaeaea] sm:pr-4' : ''
                  }`}
                >
                  <div className="mb-0.5 text-[12px] leading-[16px] text-[#4d4d4d]">
                    {kpi.label}
                  </div>
                  <div className="text-[19px] leading-[24px] font-medium tracking-[-0.02em] text-[#171717] tabular-nums">
                    {kpi.value}
                  </div>
                  <div className="mt-0.5 text-[12px] leading-[16px] font-medium text-[#0a7b3e]">
                    {kpi.delta}
                  </div>
                </div>
              ))}
            </div>

            {/* Live Target-State Architecture Diagram */}
            <div className="mt-4 mb-2.5 flex items-baseline justify-between gap-3">
              <span className="text-[13px] leading-[18px] font-medium text-[#4d4d4d]">
                Active systems
              </span>
              <span className="text-[12px] leading-[16px] text-[#666666]">{s.pipelineHint}</span>
            </div>

            {/* Desktop Unified Cross-Cloud Diagram (Arrows Connect Node-to-Node Across Cloud Borders) */}
            <div className="hidden md:grid md:grid-cols-[minmax(0,1fr)_72px_minmax(0,1fr)_72px_minmax(0,1fr)] md:gap-x-1 md:px-3.5">
              {/* Google Cloud Outer Band Backdrop (Rows 1-4) */}
              <div
                aria-hidden="true"
                className="pointer-events-none z-0 -mx-3.5 col-start-1 col-end-6 row-start-1 row-end-5 rounded-[8px] border border-[#eaeaea] bg-[#fafafa]"
              />

              {/* Row 1: Google Cloud Band Header */}
              <div className="z-10 col-start-1 col-end-6 row-start-1 flex items-center gap-2 pt-2.5 pb-2 text-[11px] leading-[14px] font-medium">
                <span className="text-[#171717]">Google Cloud</span>
                <span className="text-[#666666]">Stays in Place</span>
              </div>

              {/* Row 2: Cloud Storage -> Cloud Run <-> BigQuery */}
              <div className="z-10 col-start-1 row-start-2">
                <ArchNode title="Cloud Storage" state={s.gcs} />
              </div>

              <div
                className={`z-10 col-start-2 row-start-2 flex flex-col items-center justify-center gap-0.5 ${connColorClass(
                  s.eventarc
                )}`}
                aria-hidden="true"
              >
                <span className="text-[10px] leading-[13px] font-medium whitespace-nowrap">
                  1. Eventarc
                </span>
                <svg width="56" height="10" viewBox="0 0 56 10" fill="none">
                  <path d="M2 5H50" stroke="currentColor" strokeWidth="1.3" />
                  <path d="M47 2L53 5L47 8Z" fill="currentColor" />
                </svg>
              </div>

              <div className="z-10 col-start-3 row-start-2">
                <ArchNode title="Cloud Run" state={s.cloudRun} />
              </div>

              <div
                className={`z-10 col-start-4 row-start-2 flex flex-col items-center justify-center gap-0.5 ${connColorClass(
                  s.bqConn
                )}`}
                aria-hidden="true"
              >
                <span className="text-[10px] leading-[13px] font-medium whitespace-nowrap">
                  POs &amp; Ledger
                </span>
                <svg width="56" height="10" viewBox="0 0 56 10" fill="none">
                  <path d="M8 2L2 5L8 8Z" fill="currentColor" />
                  <path d="M8 5H48" stroke="currentColor" strokeWidth="1.3" />
                  <path d="M48 2L54 5L48 8Z" fill="currentColor" />
                </svg>
              </div>

              <div className="z-10 col-start-5 row-start-2">
                <ArchNode title="BigQuery" state={s.bigquery} />
              </div>

              {/* Row 3: Agent Platform (Below BigQuery, Inside Google Cloud Band) */}
              <div className="z-10 col-start-5 row-start-3 pt-2.5">
                <ArchNode title="Agent Platform" state={s.agentPlatform} />
              </div>

              {/* Row 4: Google Cloud Band Bottom Inner Padding */}
              <div aria-hidden="true" className="col-start-1 col-end-6 row-start-4 h-3" />

              {/* Row 5: Inter-Cloud Space Between Google Cloud and Vercel Bands */}
              <div aria-hidden="true" className="col-start-1 col-end-6 row-start-5 h-10" />

              {/* Vercel Outer Band Backdrop (Rows 6-8) */}
              <div
                aria-hidden="true"
                className="pointer-events-none z-0 -mx-3.5 col-start-1 col-end-6 row-start-6 row-end-9 rounded-[8px] border border-[#171717] bg-white"
              />

              {/* Row 6: Vercel Band Header */}
              <div className="z-10 col-start-1 col-end-3 row-start-6 flex items-center gap-2 pt-2.5 pb-2 text-[11px] leading-[14px] font-medium whitespace-nowrap">
                <span className="text-[#171717]">Vercel</span>
                <span className="text-[#666666]">Fluid Compute · Durable AI &amp; Ops Layer</span>
              </div>

              {/* Row 7: Ops Triage UI <-> Vercel Workflows & AI SDK -> AI Gateway */}
              <div className="z-10 col-start-1 row-start-7">
                <ArchNode title="Ops Triage UI" state={s.opsUi} />
              </div>

              <div
                className={`z-10 col-start-2 row-start-7 flex flex-col items-center justify-center gap-0.5 ${connColorClass(
                  s.hitlConn
                )}`}
                aria-hidden="true"
              >
                <span className="text-[10px] leading-[13px] font-medium whitespace-nowrap">
                  5. Pause · 6. Act
                </span>
                <svg width="56" height="10" viewBox="0 0 56 10" fill="none">
                  <path d="M8 2L2 5L8 8Z" fill="currentColor" />
                  <path d="M8 5H48" stroke="currentColor" strokeWidth="1.3" />
                  <path d="M48 2L54 5L48 8Z" fill="currentColor" />
                </svg>
              </div>

              <div className="z-10 col-start-3 row-start-7">
                <ArchNode title="Vercel Workflows & AI SDK" state={s.workflow} />
              </div>

              <div
                className={`z-10 col-start-4 row-start-7 flex flex-col items-center justify-center gap-0.5 ${connColorClass(
                  s.modelConn
                )}`}
                aria-hidden="true"
              >
                <span className="text-[10px] leading-[13px] font-medium whitespace-nowrap">
                  3. Model Call
                </span>
                <svg width="56" height="10" viewBox="0 0 56 10" fill="none">
                  <path d="M2 5H50" stroke="currentColor" strokeWidth="1.3" />
                  <path d="M47 2L53 5L47 8Z" fill="currentColor" />
                </svg>
              </div>

              <div className="z-10 col-start-5 row-start-7">
                <ArchNode title="AI Gateway" state={s.aiGateway} />
              </div>

              {/* Row 8: Vercel Band Bottom Inner Padding */}
              <div aria-hidden="true" className="col-start-1 col-end-6 row-start-8 h-3" />

              {/* Row 9: Space Between Vercel Band and OpenAI Failover Box */}
              <div aria-hidden="true" className="col-start-1 col-end-6 row-start-9 h-9" />

              {/* Row 10: OpenAI GPT-5 mini Failover Node */}
              <div className="z-10 col-start-5 row-start-10">
                <ArchNode title="OpenAI GPT-5 mini" state={s.openai} dashed />
              </div>

              {/* Continuous Vertical Arrow 1: Cloud Run <-> Vercel Workflows & AI SDK (Rows 3-6) */}
              <div
                aria-hidden="true"
                className={`pointer-events-none z-10 col-start-3 row-start-3 row-end-7 flex flex-col items-center py-0.5 ${connColorClass(
                  s.bridgeConn
                )}`}
              >
                <svg width="10" height="6" viewBox="0 0 10 6" fill="none" className="shrink-0">
                  <path d="M1.5 6L5 0.5L8.5 6Z" fill="currentColor" />
                </svg>
                <div className="w-[1.5px] flex-1 bg-current" />
                <svg width="10" height="6" viewBox="0 0 10 6" fill="none" className="shrink-0">
                  <path d="M1.5 0L5 5.5L8.5 0Z" fill="currentColor" />
                </svg>
              </div>
              <div
                aria-hidden="true"
                className={`z-20 col-start-3 row-start-5 flex items-center justify-center ${connColorClass(
                  s.bridgeConn
                )}`}
              >
                <span className="rounded border border-[#eaeaea] bg-white px-2 py-0.5 text-[10px] leading-[13px] font-medium whitespace-nowrap">
                  2. Intake · 4. PO · 7. Ledger
                </span>
              </div>

              {/* Continuous Vertical Arrow 2: AI Gateway -> Agent Platform (Rows 4-6) */}
              <div
                aria-hidden="true"
                className={`pointer-events-none z-10 col-start-5 row-start-4 row-end-7 flex flex-col items-center pt-0.5 ${connColorClass(
                  s.vertexConn
                )}`}
              >
                <svg width="10" height="6" viewBox="0 0 10 6" fill="none" className="shrink-0">
                  <path d="M1.5 6L5 0.5L8.5 6Z" fill="currentColor" />
                </svg>
                <div className="w-[1.5px] flex-1 bg-current" />
              </div>
              <div
                aria-hidden="true"
                className={`z-20 col-start-5 row-start-5 flex items-center justify-center ${connColorClass(
                  s.vertexConn
                )}`}
              >
                <span className="rounded border border-[#eaeaea] bg-white px-2 py-0.5 text-[10px] leading-[13px] font-medium whitespace-nowrap">
                  Primary (BYOK)
                </span>
              </div>

              {/* Continuous Vertical Dashed Arrow 3: AI Gateway -> OpenAI GPT-5 mini (Rows 8-9) */}
              <div
                aria-hidden="true"
                className={`pointer-events-none z-10 col-start-5 row-start-8 row-end-10 flex flex-col items-center pb-0.5 ${connColorClass(
                  s.openaiConn
                )}`}
              >
                <div className="w-0 flex-1 border-l-[1.5px] border-dashed border-current" />
                <svg width="10" height="6" viewBox="0 0 10 6" fill="none" className="shrink-0">
                  <path d="M1.5 0L5 5.5L8.5 0Z" fill="currentColor" />
                </svg>
              </div>
              <div
                aria-hidden="true"
                className={`z-20 col-start-5 row-start-9 flex items-center justify-center ${connColorClass(
                  s.openaiConn
                )}`}
              >
                <span className="rounded border border-[#eaeaea] bg-white px-2 py-0.5 text-[10px] leading-[13px] font-medium whitespace-nowrap">
                  Auto-Failover
                </span>
              </div>
            </div>

            {/* Mobile Stacked Fallback */}
            <div className="flex flex-col gap-2 md:hidden">
              <div className="rounded-[8px] border border-[#eaeaea] bg-[#fafafa] px-3.5 py-2.5">
                <div className="mb-2 flex items-center gap-2 text-[11px] leading-[14px] font-medium">
                  <span className="text-[#171717]">Google Cloud</span>
                  <span className="text-[#666666]">Stays in Place</span>
                </div>
                <div className="grid grid-cols-1 gap-2">
                  <ArchNode title="Cloud Storage" state={s.gcs} />
                  <ArchNode title="Cloud Run" state={s.cloudRun} />
                  <ArchNode title="BigQuery" state={s.bigquery} />
                  <ArchNode title="Agent Platform" state={s.agentPlatform} />
                </div>
              </div>

              <div className="rounded-[8px] border border-[#171717] bg-white px-3.5 py-2.5">
                <div className="mb-2 flex items-center gap-2 text-[11px] leading-[14px] font-medium">
                  <span className="text-[#171717]">Vercel</span>
                  <span className="text-[#666666]">Fluid Compute · Durable AI &amp; Ops Layer</span>
                </div>
                <div className="grid grid-cols-1 gap-2">
                  <ArchNode title="Ops Triage UI" state={s.opsUi} />
                  <ArchNode title="Vercel Workflows & AI SDK" state={s.workflow} />
                  <ArchNode title="AI Gateway" state={s.aiGateway} />
                </div>
              </div>

              <ArchNode title="OpenAI GPT-5 mini" state={s.openai} dashed />
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
